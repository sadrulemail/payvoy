import { createHmac, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { WEBHOOK_EVENTS, type JsonObject, type WebhookEvent } from '@payvoy/core';
import type { Queryable } from '../db/client.js';
import type { Actor } from '../domain.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { isInternalAddress, postExternal } from '../lib/outbound.js';
import { eventActor, type HistoryService } from './history.js';
import { iso, many, one, requireAdmin, type Context } from './util.js';

const MAX_WEBHOOKS = 5;
const MAX_ATTEMPTS = 8;
const TIMEOUT_MS = 5_000;

/** Seconds to wait before the next attempt: 10 s, 30 s, 90 s … up to about 6 hours. */
const backoff = (attempts: number) => Math.min(10 * 3 ** (attempts - 1), 6 * 3600);

/** Signature header in the form `t=<unix seconds>,v1=<hex HMAC-SHA256 of "t.body">`, as Stripe and others use. */
export function signPayload(secret: string, timestamp: number, body: string): string {
  return `t=${timestamp},v1=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

/** An early answer for addresses that can never work. Delivery checks again when it connects. */
function checkUrl(url: string, external: boolean) {
  const { protocol, hostname } = new URL(url);
  if (protocol !== 'https:' && (external || protocol !== 'http:'))
    throw badRequest('Webhooks are delivered over HTTPS.');
  const host = hostname.replace(/^\[|\]$/g, '');
  if (
    external &&
    (/(^|\.)(localhost|local|internal)$/i.test(host) || (isIP(host) && isInternalAddress(host)))
  ) {
    throw badRequest('Webhooks cannot point to a private network address.');
  }
}

/**
 * Signed webhooks for a customer's own systems: an order waits for approval, an invoice was paid, a milestone moved on.
 * Deliveries are retried with backoff and listed for the admin.
 */
export class WebhookService {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;

  constructor(
    private readonly ctx: Context,
    private readonly history: HistoryService,
  ) {}

  async list(actor: Actor) {
    requireAdmin(actor);
    const hooks = await many<{
      id: string;
      url: string;
      events: string[];
      active: boolean;
      created_at: Date;
    }>(
      this.ctx.db,
      'SELECT id, url, events, active, created_at FROM webhooks WHERE org_id = $1 ORDER BY created_at',
      [actor.orgId],
    );
    const deliveries = await many<{
      id: string;
      webhook_id: string;
      event: string;
      status: string;
      attempts: number;
      response_code: number | null;
      last_error: string | null;
      created_at: Date;
      delivered_at: Date | null;
    }>(
      this.ctx.db,
      `SELECT d.* FROM webhook_deliveries d JOIN webhooks w ON w.id = d.webhook_id
       WHERE w.org_id = $1 ORDER BY d.created_at DESC LIMIT 30`,
      [actor.orgId],
    );
    return {
      events: WEBHOOK_EVENTS,
      webhooks: hooks.map((hook) => ({
        id: hook.id,
        url: hook.url,
        events: hook.events,
        active: hook.active,
        createdAt: iso(hook.created_at),
      })),
      deliveries: deliveries.map((delivery) => ({
        id: delivery.id,
        webhookId: delivery.webhook_id,
        event: delivery.event,
        status: delivery.status,
        attempts: delivery.attempts,
        responseCode: delivery.response_code,
        lastError: delivery.last_error,
        createdAt: iso(delivery.created_at),
        deliveredAt: iso(delivery.delivered_at),
      })),
    };
  }

  /** Registers an endpoint. The signing secret is shown once. */
  async create(actor: Actor, input: { url: string; events: WebhookEvent[] }) {
    requireAdmin(actor);
    checkUrl(input.url, !this.ctx.config.webhooks.allowInternal);
    const count = await one<{ n: number }>(
      this.ctx.db,
      'SELECT count(*)::int AS n FROM webhooks WHERE org_id = $1 AND active',
      [actor.orgId],
    );
    if ((count?.n ?? 0) >= MAX_WEBHOOKS) throw conflict(`An organisation can have ${MAX_WEBHOOKS} webhooks.`);
    const secret = `whsec_${randomBytes(24).toString('base64url')}`;
    const id = await this.ctx.db.transaction(async (tx) => {
      const row = await one<{ id: string }>(
        tx,
        'INSERT INTO webhooks (org_id, url, events, secret_enc) VALUES ($1, $2, $3, $4) RETURNING id',
        [actor.orgId, input.url, [...new Set(input.events)], this.ctx.vault.encrypt(secret)],
      );
      await this.history.append(tx, {
        type: 'admin.changed',
        actor: eventActor(actor),
        subject: { type: 'webhook', id: row!.id },
        data: { change: 'Webhook added', url: input.url, events: input.events },
      });
      return row!.id;
    });
    return { id, secret, ...(await this.list(actor)) };
  }

  async remove(actor: Actor, id: string) {
    requireAdmin(actor);
    const hook = await one(this.ctx.db, 'SELECT 1 FROM webhooks WHERE id = $1 AND org_id = $2', [
      id,
      actor.orgId,
    ]);
    if (!hook) throw notFound('Webhook');
    await this.ctx.db.transaction(async (tx) => {
      await tx.query('UPDATE webhooks SET active = false WHERE id = $1', [id]);
      await tx.query(
        `UPDATE webhook_deliveries SET status = 'failed', last_error = 'Webhook removed' WHERE webhook_id = $1 AND status = 'pending'`,
        [id],
      );
      await this.history.append(tx, {
        type: 'admin.changed',
        actor: eventActor(actor),
        subject: { type: 'webhook', id },
        data: { change: 'Webhook removed' },
      });
    });
    return this.list(actor);
  }

  /** Sends a test event to one endpoint now. */
  async test(actor: Actor, id: string) {
    requireAdmin(actor);
    const hook = await one<{ id: string }>(
      this.ctx.db,
      'SELECT id FROM webhooks WHERE id = $1 AND org_id = $2 AND active',
      [id, actor.orgId],
    );
    if (!hook) throw notFound('Webhook');
    await this.ctx.db.query(
      'INSERT INTO webhook_deliveries (webhook_id, event, payload) VALUES ($1, $2, $3)',
      [id, 'webhook.test', JSON.stringify({ message: 'Test delivery from Payvoy' })],
    );
    await this.deliverDue();
    return this.list(actor);
  }

  /** Queues an event for every organisation that listens to it. Call it inside the transaction of the change. */
  async enqueue(
    tx: Queryable,
    orgIds: (string | null)[],
    event: WebhookEvent,
    data: JsonObject,
  ): Promise<void> {
    const targets = [...new Set(orgIds.filter((id): id is string => !!id))];
    if (!targets.length) return;
    await tx.query(
      `INSERT INTO webhook_deliveries (webhook_id, event, payload)
       SELECT w.id, $2, $3 FROM webhooks w WHERE w.org_id = ANY($1::uuid[]) AND w.active AND $2 = ANY(w.events)`,
      [targets, event, JSON.stringify({ ...data, occurredAt: this.ctx.clock.now().toISOString() })],
    );
  }

  /** Delivers what is due. One run at a time. */
  deliverDue(): Promise<void> {
    this.running ??= this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async run(): Promise<void> {
    const due = await many<{
      id: string;
      event: string;
      payload: JsonObject;
      attempts: number;
      url: string;
      secret_enc: string;
    }>(
      this.ctx.db,
      `SELECT d.id, d.event, d.payload, d.attempts, w.url, w.secret_enc FROM webhook_deliveries d
       JOIN webhooks w ON w.id = d.webhook_id
       WHERE d.status = 'pending' AND d.next_attempt_at <= now() ORDER BY d.created_at LIMIT 25`,
    );
    for (const delivery of due) {
      const body = JSON.stringify({ id: delivery.id, type: delivery.event, data: delivery.payload });
      const timestamp = Math.floor(Date.now() / 1000);
      const attempts = delivery.attempts + 1;
      let code: number | null = null;
      let error: string | null = null;
      try {
        code = await postExternal(delivery.url, {
          headers: {
            'content-type': 'application/json',
            'user-agent': 'Payvoy-Webhooks/1.0',
            'payvoy-event': delivery.event,
            'payvoy-delivery': delivery.id,
            'payvoy-signature': signPayload(this.ctx.vault.decrypt(delivery.secret_enc), timestamp, body),
          },
          body,
          timeoutMs: TIMEOUT_MS,
          allowInternal: this.ctx.config.webhooks.allowInternal,
        });
        if (code < 200 || code > 299) error = `Answered ${code}`;
      } catch (cause) {
        error = cause instanceof Error ? cause.message.slice(0, 200) : 'Delivery failed';
      }
      if (!error) {
        await this.ctx.db.query(
          `UPDATE webhook_deliveries SET status = 'delivered', attempts = $2, response_code = $3, delivered_at = now(), last_error = NULL WHERE id = $1`,
          [delivery.id, attempts, code],
        );
      } else {
        await this.ctx.db.query(
          `UPDATE webhook_deliveries SET status = $2, attempts = $3, response_code = $4, last_error = $5,
             next_attempt_at = now() + make_interval(secs => $6) WHERE id = $1`,
          [
            delivery.id,
            attempts >= MAX_ATTEMPTS ? 'failed' : 'pending',
            attempts,
            code,
            error,
            backoff(attempts),
          ],
        );
      }
    }
  }

  start(): void {
    const seconds = this.ctx.config.webhooks.intervalSeconds;
    if (seconds <= 0 || this.timer) return;
    this.timer = setInterval(() => {
      this.deliverDue().catch((error: unknown) =>
        this.ctx.log.error({ err: error }, 'Webhook delivery failed'),
      );
    }, seconds * 1000);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running?.catch(() => undefined);
  }
}
