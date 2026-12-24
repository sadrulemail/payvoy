import {
  shortAddress,
  travelRuleMessage,
  travelRuleThreshold,
  type Currency,
  type Hex,
  type ScreeningMatch,
} from '@payvoy/core';
import type { Queryable } from '../db/client.js';
import type { Actor } from '../domain.js';
import { conflict, notFound } from '../lib/errors.js';
import { eventActor, SYSTEM_ACTOR, type HistoryService } from './history.js';
import type { OrgRow } from './organizations.js';
import { iso, many, one, requireKind, toCsv, type Context, type Page } from './util.js';

export interface TravelInput {
  receiptId: Hex;
  orgId: string;
  payee: Hex;
  payeeOrgId: string | null;
  /** The name typed with the payment, for someone who is not in the address book. */
  payeeName: string | null;
  amount: number;
  currency: Currency;
  valueUsd: number;
  reference: string;
  at: Date;
}

/**
 * What the law asks of whoever moves money for others: checking names against watch lists, passing on who sends and who
 * receives (the "Travel Rule"), and keeping records an auditor can read.
 */
export class ComplianceService {
  constructor(
    private readonly ctx: Context,
    private readonly history: HistoryService,
  ) {}

  // ------------------------------------------------------------------ Travel Rule

  /** Records who sent and who received a payment, when the sender's country asks for it. Runs inside the indexer. */
  async travelRule(tx: Queryable, input: TravelInput): Promise<void> {
    const load = (id: string) => one<OrgRow>(tx, 'SELECT * FROM organizations WHERE id = $1', [id]);
    const from = await load(input.orgId);
    if (!from?.account) return;
    const threshold = travelRuleThreshold(from.country);
    if (input.valueUsd < threshold * 1e6) return;
    const to = input.payeeOrgId ? await load(input.payeeOrgId) : null;
    const payee = await one<{ name: string; is_person: boolean; country: string }>(
      tx,
      'SELECT name, is_person, country FROM payees WHERE org_id = $1 AND address = $2',
      [input.orgId, input.payee],
    );
    // An address nobody named: there is no one to describe yet, and the record says so.
    const name = to?.name ?? payee?.name ?? input.payeeName ?? `Unnamed (${shortAddress(input.payee)})`;
    const message = travelRuleMessage({
      originator: {
        name: from.name,
        isPerson: from.kind === 'person',
        country: from.country,
        address: from.address_line,
        registrationNo: from.registration_no,
        account: from.account,
      },
      beneficiary: {
        name,
        isPerson: to ? to.kind === 'person' : (payee?.is_person ?? false),
        country: to?.country ?? payee?.country ?? from.country,
        address: to?.address_line ?? null,
        registrationNo: to?.registration_no ?? null,
        account: input.payee,
      },
      amount: input.amount,
      currency: input.currency,
      reference: input.reference,
      provider: 'Payvoy',
    });
    const status = input.payeeOrgId ? 'delivered' : 'self_hosted';
    const added = await one(
      tx,
      `INSERT INTO travel_messages (receipt_id, org_id, counterparty_org_id, counterparty_name, amount, currency,
         value_usd, threshold_usd, status, message_enc, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) ON CONFLICT DO NOTHING RETURNING id`,
      [
        input.receiptId,
        input.orgId,
        input.payeeOrgId,
        name,
        input.amount,
        input.currency,
        input.valueUsd,
        threshold,
        status,
        this.ctx.vault.encrypt(JSON.stringify(message)),
        input.at,
      ],
    );
    if (!added) return;
    await this.history.append(tx, {
      type: 'travel_rule.sent',
      actor: { ...SYSTEM_ACTOR, orgId: input.orgId },
      subject: { type: 'receipt', id: input.receiptId },
      data: { status },
    });
  }

  /** Travel Rule records: the operator sees all of them, a customer their own. */
  async travelMessages(actor: Actor, page: Page) {
    const rows = await many<{
      id: string;
      receipt_id: string;
      sender: string;
      counterparty_name: string;
      amount: number;
      currency: Currency;
      value_usd: number;
      threshold_usd: number;
      status: string;
      created_at: Date;
    }>(
      this.ctx.db,
      `SELECT t.*, o.name AS sender FROM travel_messages t JOIN organizations o ON o.id = t.org_id
       JOIN receipts r ON r.receipt_id = t.receipt_id
       WHERE ($1::uuid IS NULL OR t.org_id = $1 OR t.counterparty_org_id = $1)
       ORDER BY r.number DESC LIMIT $2 OFFSET $3`,
      [ownOnly(actor), page.limit, page.offset],
    );
    return rows.map((row) => ({
      id: row.id,
      receiptId: row.receipt_id,
      sender: row.sender,
      recipient: row.counterparty_name,
      amount: row.amount,
      currency: row.currency,
      valueUsd: row.value_usd,
      thresholdUsd: row.threshold_usd,
      status: row.status,
      at: iso(row.created_at),
    }));
  }

  /** One message in full, in the IVMS101 format providers exchange. */
  async travelMessage(actor: Actor, id: string): Promise<object> {
    const row = await one<{ message_enc: string }>(
      this.ctx.db,
      `SELECT message_enc FROM travel_messages
       WHERE id = $1 AND ($2::uuid IS NULL OR org_id = $2 OR counterparty_org_id = $2)`,
      [id, ownOnly(actor)],
    );
    if (!row) throw notFound('Travel Rule message');
    return JSON.parse(this.ctx.vault.decrypt(row.message_enc)) as object;
  }

  /** The records as a spreadsheet, for an authority's request. */
  async travelCsv(actor: Actor): Promise<string> {
    const rows = await this.travelMessages(actor, { limit: 10_000, offset: 0 });
    return toCsv(
      ['time', 'sender', 'recipient', 'amount', 'currency', 'value_usd', 'status', 'receipt_id'],
      rows.map((row) => [
        row.at,
        row.sender,
        row.recipient,
        row.amount / 1e6,
        row.currency,
        row.valueUsd / 1e6,
        row.status,
        row.receiptId,
      ]),
    );
  }

  // ------------------------------------------------------------------ screening

  async hits(actor: Actor) {
    requireKind(actor, 'operator');
    const rows = await many<{
      id: string;
      org_name: string | null;
      name: string;
      context: string;
      matches: ScreeningMatch[];
      status: string;
      reviewer: string | null;
      reviewed_at: Date | null;
      reason: string | null;
      created_at: Date;
    }>(
      this.ctx.db,
      `SELECT h.*, o.name AS org_name, u.name AS reviewer FROM screening_hits h
       LEFT JOIN organizations o ON o.id = h.org_id LEFT JOIN users u ON u.id = h.reviewed_by
       ORDER BY h.status = 'open' DESC, h.created_at DESC LIMIT 100`,
    );
    return rows.map((row) => ({
      id: row.id,
      organisation: row.org_name,
      name: row.name,
      context: row.context,
      matches: row.matches,
      status: row.status,
      reviewer: row.reviewer,
      reviewedAt: iso(row.reviewed_at),
      reason: row.reason,
      createdAt: iso(row.created_at),
    }));
  }

  /** A person decides about a possible match. A confirmed payee is blocked on the chain, for every customer. */
  async review(actor: Actor, id: string, decision: 'cleared' | 'confirmed', reason: string) {
    requireKind(actor, 'operator');
    const hit = await one<{
      org_id: string | null;
      status: string;
      payee_id: string | null;
      address: Hex | null;
    }>(
      this.ctx.db,
      `SELECT h.org_id, h.status, h.payee_id, p.address FROM screening_hits h LEFT JOIN payees p ON p.id = h.payee_id
       WHERE h.id = $1`,
      [id],
    );
    if (!hit) throw notFound('Screening match');
    if (hit.status !== 'open') throw conflict('This match was already reviewed.');
    if (decision === 'confirmed' && hit.address) {
      await this.ctx.chain.send('screening', 'setBlocked', [[hit.address], true]);
    }
    await this.ctx.db.transaction(async (tx) => {
      await tx.query(
        'UPDATE screening_hits SET status = $2, reviewed_by = $3, reviewed_at = $4, reason = $5 WHERE id = $1',
        [id, decision, actor.userId, this.ctx.clock.now(), reason],
      );
      if (decision === 'confirmed' && hit.org_id && !hit.payee_id) {
        await tx.query(`UPDATE organizations SET status = 'suspended' WHERE id = $1`, [hit.org_id]);
      }
      await this.history.append(tx, {
        type: 'screening.hit',
        actor: eventActor(actor),
        subject: { type: hit.payee_id ? 'payee' : 'organization', id: hit.payee_id ?? hit.org_id ?? id },
        data: { decision, reason, match: id },
      });
    });
    return this.hits(actor);
  }

  /** Blocks or frees an address on the screening contract. Nothing can be sent to or from a blocked one. */
  async setBlocked(actor: Actor, address: Hex, blocked: boolean, reason: string) {
    requireKind(actor, 'operator');
    const receipt = await this.ctx.chain.send('screening', 'setBlocked', [[address], blocked]);
    await this.ctx.db.transaction((tx) =>
      this.history.append(tx, {
        type: 'platform.changed',
        actor: eventActor(actor),
        subject: { type: 'platform', id: 'screening' },
        data: {
          change: blocked ? 'Address blocked' : 'Address freed',
          address,
          reason,
          txHash: receipt.txHash,
        },
      }),
    );
    return { address, blocked, txHash: receipt.txHash };
  }
}

const ownOnly = (actor: Actor) => (actor.orgKind === 'operator' ? null : actor.orgId);
