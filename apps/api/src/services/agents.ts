import { randomUUID } from 'node:crypto';
import { endOfDay, formatMoney, type Currency, type Hex } from '@payvoy/core';
import type { Actor } from '../domain.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import type { ApiKeyService } from './api-keys.js';
import type { OrderRow, OrderService } from './orders.js';
import type { OrganizationService } from './organizations.js';
import type { PaymentInput, PaymentService } from './payments.js';
import { iso, many, one, requireAccount, requireAdmin, type Context } from './util.js';

export interface AgentInput {
  name: string;
  purpose: string;
  currency: Currency;
  perPayment: number;
  perPeriod: number;
  periodDays: number;
  expiresOn: string;
}

interface AgentRow {
  id: string;
  org_id: string;
  name: string;
  purpose: string;
  address: Hex;
  currency: Currency;
  per_payment: number;
  per_period: number;
  period_seconds: number;
  expires_at: Date;
  spent: number;
  period_start: Date | null;
  status: 'pending' | 'active' | 'ended';
  created_at: Date;
}

const DAY = 86_400;
const MAX_MONTHS = 13;

/**
 * Software that pays by itself, within a mandate. The limits are not a setting in Payvoy: the company's administrators
 * sign them, and the account contract checks them with every payment. A misled or stolen agent can spend at most what
 * is left of one period, and only to addresses that are already in the company's address book.
 */
export class AgentService {
  constructor(
    private readonly ctx: Context,
    private readonly organizations: OrganizationService,
    private readonly orders: OrderService,
    private readonly payments: PaymentService,
    private readonly apiKeys: ApiKeyService,
  ) {}

  /** Prepares an agent: a key to sign with, an API key to call Payvoy with, and the mandate administrators approve. */
  async create(actor: Actor, input: AgentInput) {
    requireAccount(actor);
    requireAdmin(actor);
    await this.organizations.withAccount(actor.orgId);
    const { chain, vault, clock } = this.ctx;
    const expiresAt = endOfDay(input.expiresOn);
    const now = await chain.now();
    if (input.perPayment <= 0 || input.perPeriod < input.perPayment) {
      throw badRequest('The limit for a period has to be at least as high as the one for a single payment.');
    }
    if (expiresAt <= now) throw badRequest('The mandate has to end in the future.');
    if (expiresAt > now + MAX_MONTHS * 31 * DAY)
      throw badRequest('Give a mandate for a year at most, and renew it then.');
    const wallet = chain.newWallet();
    const id = randomUUID();
    const order = await this.orders.create(
      actor,
      actor.orgId,
      {
        kind: 'set_mandate',
        message: {
          agent: wallet.address,
          token: chain.coin(input.currency).address,
          perPayment: input.perPayment,
          perPeriod: input.perPeriod,
          period: input.periodDays * DAY,
          expiresAt,
        },
        title: `Let the agent ${input.name} pay up to ${formatMoney(input.perPeriod, input.currency)} per ${periodText(input.periodDays)}`,
        counterparty: wallet.address,
        counterpartyName: input.name,
        links: { agentId: id },
      },
      async (tx) => {
        await tx.query(
          `INSERT INTO agents (id, org_id, name, purpose, address, key_enc, currency, per_payment, per_period,
             period_seconds, expires_at, status, created_by, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, to_timestamp($11), 'pending', $12, $13)`,
          [
            id,
            actor.orgId,
            input.name.trim(),
            input.purpose.trim(),
            wallet.address,
            vault.encrypt(wallet.privateKey),
            input.currency,
            input.perPayment,
            input.perPeriod,
            input.periodDays * DAY,
            expiresAt,
            actor.userId,
            clock.now(),
          ],
        );
      },
    );
    // Works for reading at once; paying needs the mandate, and the contract knows that better than this service.
    const { key } = await this.apiKeys.create(actor, {
      name: `Agent: ${input.name.trim()}`,
      scopes: ['agent:pay', 'records:read', 'payments:draft'],
      agentId: id,
    });
    return { agent: await this.get(actor, id), order: await this.orders.get(actor, order.id), key };
  }

  /** Ends an agent. Its API key stops at once, and one approval takes the mandate off the chain. */
  async end(actor: Actor, id: string) {
    requireAccount(actor);
    requireAdmin(actor);
    const row = await this.row(actor.orgId, id);
    const keys = await many<{ id: string }>(
      this.ctx.db,
      'SELECT id FROM api_keys WHERE agent_id = $1 AND revoked_at IS NULL',
      [id],
    );
    for (const key of keys) await this.apiKeys.revoke(actor, key.id);
    const setup = await one<{ id: string }>(
      this.ctx.db,
      `SELECT id FROM orders WHERE org_id = $1 AND kind = 'set_mandate' AND status = 'awaiting_approval' AND links->>'agentId' = $2`,
      [actor.orgId, id],
    );
    if (row.status === 'pending' && setup) {
      await this.orders.cancel(actor, setup.id);
      return { agent: await this.get(actor, id), order: null };
    }
    if (row.status !== 'active') throw conflict('This agent has no mandate any more.');
    if (setup) throw conflict('Ending this agent is already waiting for approval.');
    const order = await this.orders.create(actor, actor.orgId, {
      kind: 'set_mandate',
      message: {
        agent: row.address,
        token: this.ctx.chain.coin(row.currency).address,
        perPayment: 0,
        perPeriod: 0,
        period: 0,
        expiresAt: 0,
      },
      title: `End the mandate of the agent ${row.name}`,
      counterparty: row.address,
      counterpartyName: row.name,
      links: { agentId: id },
    });
    return { agent: await this.get(actor, id), order: await this.orders.get(actor, order.id) };
  }

  /** A payment an agent decides on. The contract checks the mandate; the checks here only give clearer answers. */
  async pay(actor: Actor, input: Omit<PaymentInput, 'funding' | 'executeOn'>) {
    if (!actor.agentId) throw forbidden('Only an agent’s API key can do this.');
    const agent = await this.row(actor.orgId, actor.agentId);
    if (agent.status !== 'active' || agent.expires_at.getTime() / 1000 < (await this.ctx.chain.now())) {
      throw forbidden(
        agent.status === 'pending'
          ? 'The mandate of this agent is not approved yet.'
          : 'The mandate of this agent has ended.',
      );
    }
    const { bill, draft, doubts, cost, address, name } = await this.payments.plan(actor, {
      ...input,
      funding: agent.currency,
    });
    const { account } = await this.organizations.withAccount(actor.orgId);
    if (!(await this.ctx.chain.read<boolean>({ account }, 'isKnownPayee', [address]))) {
      throw forbidden(
        `${name} is not in the address book yet, or was added too recently. An agent cannot pay new addresses.`,
      );
    }
    if (doubts.length) {
      throw forbidden(`A person has to look at this payment first: ${doubts[0]}`);
    }
    if (cost > agent.per_payment) {
      throw forbidden(
        `This costs ${formatMoney(cost, agent.currency)}. The mandate allows ${formatMoney(agent.per_payment, agent.currency)} per payment.`,
      );
    }
    const order = await this.orders.payAsAgent(actor, agent.id, draft, (tx, created: OrderRow) =>
      this.payments.takeBill(tx, bill, created, 'scheduled'),
    );
    return this.orders.get(actor, order.id);
  }

  // ------------------------------------------------------------------ views

  private async row(orgId: string, id: string): Promise<AgentRow> {
    const row = await one<AgentRow>(this.ctx.db, 'SELECT * FROM agents WHERE id = $1 AND org_id = $2', [
      id,
      orgId,
    ]);
    if (!row) throw notFound('Agent');
    return row;
  }

  private view(row: AgentRow, now: Date) {
    // A new period starts with the first payment after the old one ended; until then the whole limit is free again.
    const periodOver =
      !row.period_start || now.getTime() >= row.period_start.getTime() + row.period_seconds * 1000;
    const spent = periodOver ? 0 : row.spent;
    const expired = row.status === 'active' && row.expires_at < now;
    return {
      id: row.id,
      name: row.name,
      purpose: row.purpose,
      address: row.address,
      currency: row.currency,
      perPayment: row.per_payment,
      perPeriod: row.per_period,
      periodDays: row.period_seconds / DAY,
      spent,
      left: row.status === 'active' && !expired ? row.per_period - spent : 0,
      periodEndsAt: periodOver
        ? null
        : iso(new Date(row.period_start!.getTime() + row.period_seconds * 1000)),
      expiresAt: iso(row.expires_at),
      status: expired ? ('ended' as const) : row.status,
      createdAt: iso(row.created_at),
    };
  }

  async list(actor: Actor) {
    const rows = await many<AgentRow>(
      this.ctx.db,
      `SELECT * FROM agents WHERE org_id = $1 ORDER BY status = 'ended', created_at DESC`,
      [actor.orgId],
    );
    const now = this.ctx.clock.now();
    return rows.map((row) => this.view(row, now));
  }

  async get(actor: Actor, id: string) {
    const row = await this.row(actor.orgId, id);
    const activity = await many<OrderRow>(
      this.ctx.db,
      'SELECT o.*, a.name AS agent_name FROM orders o JOIN agents a ON a.id = o.agent_id WHERE o.agent_id = $1 ORDER BY o.created_at DESC LIMIT 50',
      [id],
    );
    const waiting = await one<{ id: string }>(
      this.ctx.db,
      `SELECT id FROM orders WHERE org_id = $1 AND kind = 'set_mandate' AND status = 'awaiting_approval' AND links->>'agentId' = $2`,
      [actor.orgId, id],
    );
    return {
      ...this.view(row, this.ctx.clock.now()),
      pendingOrderId: waiting?.id ?? null,
      activity: activity.map((order) => this.orders.view(order, 0)),
    };
  }

  /** What an agent may do at the moment, for the agent itself. */
  async mandate(actor: Actor) {
    if (!actor.agentId) throw forbidden('Only an agent’s API key can do this.');
    return this.view(await this.row(actor.orgId, actor.agentId), this.ctx.clock.now());
  }
}

const periodText = (days: number) =>
  days === 1 ? 'day' : days === 7 ? 'week' : days === 30 ? 'month' : `${days} days`;
