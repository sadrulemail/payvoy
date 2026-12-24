import {
  approvalsForAmount,
  decisionByChain,
  MONEY_DECISIONS,
  newReference,
  newSalt,
  ORDER_KINDS,
  ORDER_STATUSES,
  ORDER_TYPES,
  orderHash,
  rolesFor,
  SIGNER_ROLES,
  textToBytes32,
  toSeconds,
  type ApprovalPolicy,
  type Currency,
  type Decision,
  type Hex,
  type OrderKind,
  type OrderMessages,
  type OrderStatus,
} from '@payvoy/core';
import { ChainRejection, explorerTxUrl, NO_QUOTE, quoteForChain, type ChainReceipt } from '../chain/index.js';
import type { Queryable } from '../db/client.js';
import type { Actor } from '../domain.js';
import { AppError, conflict, forbidden, notFound } from '../lib/errors.js';
import type { FxService } from './fx.js';
import { eventActor, SYSTEM_ACTOR, type HistoryService } from './history.js';
import type { OrganizationService, OrgRow } from './organizations.js';
import type { ApprovalProof, SignerRow, SignerService } from './signers.js';
import { iso, many, one, requireAccount, type Context, type Page } from './util.js';
import type { WebhookService } from './webhooks.js';

/** What an order is about, besides the money. */
export interface OrderLinks {
  billIds?: string[];
  payeeIds?: string[];
  runId?: string;
  invoiceId?: string;
  dealId?: string;
  milestone?: number;
  decision?: Decision;
  documentId?: string;
  signerId?: string;
  agentId?: string;
  /** The order a stop order stops. */
  stops?: string;
  /** Text the payee sees next to the payment. */
  remittance?: string;
}

export interface OrderRow {
  id: string;
  reference: string;
  org_id: string;
  kind: OrderKind;
  message: OrderMessages[OrderKind];
  hash: Hex;
  status: OrderStatus;
  title: string;
  note: string | null;
  amount: number | null;
  currency: Currency | null;
  value_usd: number | null;
  approvals_needed: number;
  approvals_why: string[];
  counterparty: string | null;
  counterparty_name: string | null;
  links: OrderLinks;
  warnings: string[];
  not_before: Date | null;
  valid_until: Date;
  created_by: string | null;
  creator_name?: string | null;
  api_key_id: string | null;
  agent_id: string | null;
  agent_name?: string | null;
  error: string | null;
  tx_hash: string | null;
  block_number: number | null;
  executed_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

interface ApprovalRow {
  order_id: string;
  signer_id: Hex;
  user_id: string | null;
  user_name: string | null;
  method: string;
  signature: Hex;
  approved_at: Date;
}

/** What the caller fills in. Validity, salt and the reference on the chain come from here. */
export interface NewOrder<K extends OrderKind = OrderKind> {
  kind: K;
  message: Omit<OrderMessages[K], 'salt' | 'validUntil' | 'notBefore' | 'memo'>;
  title: string;
  reference?: string;
  note?: string | null;
  amount?: number;
  currency?: Currency;
  counterparty?: string;
  counterpartyName?: string;
  links?: OrderLinks;
  /** What the checks found. Whoever approves has to see it, not only whoever prepared the order. */
  warnings?: string[];
  /** A calendar day; empty for as soon as enough people approved. */
  executeOn?: string | null;
}

export interface PreparedOrder {
  reference: string;
  row: Omit<OrderRow, 'id' | 'created_at' | 'updated_at' | 'status'>;
}

type Hook = (order: OrderRow) => Promise<void>;

/** The rights a key needs on the chain to approve this order. */
const rightsFor = ({ kind, message }: Pick<OrderRow, 'kind' | 'message'>): number =>
  rolesFor(kind, message as { frozen?: boolean; decision?: number }).reduce(
    (sum, role) => sum | SIGNER_ROLES[role],
    0,
  );

const VALID_DAYS = 14;
/** Planned payments leave in the morning, European time, when banks and people are awake to notice problems. */
const START_HOUR = 6;
const RETRY_SECONDS = 60;

/** Builds the tuple the contract expects from an order's fields, by its EIP-712 type. */
export function structFor(type: string, message: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    ORDER_TYPES[type]!.map((field) => {
      const base = field.type.replace('[]', '');
      const convert = (value: unknown): unknown => {
        if (ORDER_TYPES[base]) return structFor(base, value as Record<string, unknown>);
        return base.startsWith('uint') ? BigInt(value as string | number) : value;
      };
      const value = message[field.name];
      return [field.name, field.type.endsWith('[]') ? (value as unknown[]).map(convert) : convert(value)];
    }),
  );
}

/**
 * Orders: everything a company account does starts as one. An order says exactly what will happen; people sign that
 * text with their own keys; the contract checks the signatures and the company's limits and only then acts. This
 * service collects signatures and sends them in. It cannot change an order, because the signatures would no longer fit.
 */
export class OrderService {
  private readonly doneHooks = new Map<OrderKind, Hook[]>();
  private counting = false;
  /** Set by the indexer, which reads back what the contracts did. */
  sync: () => Promise<void> = async () => undefined;

  constructor(
    private readonly ctx: Context,
    private readonly organizations: OrganizationService,
    private readonly signers: SignerService,
    private readonly fx: FxService,
    private readonly history: HistoryService,
    private readonly webhooks: WebhookService,
  ) {}

  /** Runs after an order of this kind was carried out and the result was read back from the chain. */
  onDone(kind: OrderKind, hook: Hook): void {
    this.doneHooks.set(kind, [...(this.doneHooks.get(kind) ?? []), hook]);
  }

  // ------------------------------------------------------------------ how many approvals

  /** Works out how many people must approve, the way the contract will, and says why. */
  private async required(
    org: OrgRow & { account: Hex; policy: ApprovalPolicy },
    kind: OrderKind,
    message: object,
  ) {
    const { chain } = this.ctx;
    const { policy, account } = org;
    const usd = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
    const people = (n: number) => `${n} ${n === 1 ? 'approval' : 'approvals'}`;
    const { group } = ORDER_KINDS[kind];
    if (group === 'paperwork') return { needed: 1, why: [], valueUsd: null };
    if (group === 'settings') {
      const { frozen, perPayment } = message as { frozen?: boolean; perPayment?: number };
      const single =
        kind === 'stop_order' || kind === 'cancel_recovery' || frozen === true || perPayment === 0;
      return single
        ? { needed: 1, why: ['One person is enough to stop something.'], valueUsd: null }
        : {
            needed: policy.adminApprovals,
            why: [`Changes to the account take ${people(policy.adminApprovals)} by administrators.`],
            valueUsd: null,
          };
    }

    const now = await chain.now();
    // For something planned ahead, what counts is the day it will leave.
    const when = Math.max(now, (message as { notBefore?: number }).notBefore ?? 0);
    const value = async (token: Hex, amount: number) => this.fx.usd(amount, chain.currencyOf(token)!, now);
    let micros: number | null;
    let newPayee = false;
    let countToday = Math.floor(when / 86_400) === Math.floor(now / 86_400);
    const isNew = async (address: Hex) => {
      const from = Number(await chain.read<bigint>({ account }, 'knownFrom', [address]));
      return from === 0 || from > when;
    };
    if (kind === 'escrow_decision') {
      const m = message as OrderMessages['escrow_decision'];
      if (!MONEY_DECISIONS.includes(decisionByChain(m.decision)))
        return { needed: 1, why: [], valueUsd: null };
      const deal = await chain.read<{ token: Hex }>('escrow', 'getDeal', [m.dealId]);
      const { amount } = await chain.read<{ amount: bigint }>('escrow', 'getMilestone', [
        m.dealId,
        m.milestone,
      ]);
      micros = await value(deal.token, Number(amount));
      countToday = false;
    } else if (kind === 'payment') {
      const m = message as OrderMessages['payment'];
      micros = await value(m.fundingToken, m.maxSpend);
      newPayee = await isNew(m.payee);
    } else if (kind === 'pay_run') {
      const m = message as OrderMessages['pay_run'];
      const values = await Promise.all(m.budgets.map((budget) => value(budget.token, budget.maxSpend)));
      micros = values.includes(null) ? null : values.reduce<number>((sum, entry) => sum + entry!, 0);
      newPayee = m.newPayees;
    } else if (kind === 'conversion') {
      const m = message as OrderMessages['conversion'];
      micros = await value(m.sellToken, m.sellAmount);
    } else if (kind === 'fund_escrow') {
      const m = message as OrderMessages['fund_escrow'];
      const deal = await chain.read<{ seller: Hex }>('escrow', 'getDeal', [m.dealId]);
      micros = await value(m.token, m.maxSpend);
      newPayee = await isNew(deal.seller);
    } else {
      micros = null;
      newPayee = await isNew((message as OrderMessages['withdrawal']).to);
    }

    const { approvers } = await this.signers.counts(org.id);
    const released = new Map<number, number>();
    if (countToday) {
      for (const level of new Set(policy.tiers.map((tier) => tier.approvals))) {
        released.set(level, Number(await chain.read<bigint>({ account }, 'releasedToday', [level])));
      }
    }
    const base = approvalsForAmount(policy, micros, { approvers });
    const level = approvalsForAmount(policy, micros, {
      approvers,
      releasedToday: (approvals) => released.get(approvals) ?? 0,
    });
    const needed = approvalsForAmount(policy, micros, {
      approvers,
      newPayee,
      releasedToday: (approvals) => released.get(approvals) ?? 0,
    });
    const why: string[] = [];
    const tier = policy.tiers.find((entry) => entry.approvals === level);
    if (kind === 'withdrawal')
      why.push(`Withdrawals take as many approvals as the largest payments: ${level}.`);
    else if (micros === null)
      why.push(`There is no fresh exchange rate, so the strictest rule applies: ${people(level)}.`);
    else if (policy.tiers.length > 1) {
      why.push(
        tier?.upTo
          ? `Up to ${usd.format(tier.upTo / 1e6)} USD a day takes ${people(level)}.`
          : `Above ${usd.format((policy.tiers[policy.tiers.length - 2]!.upTo ?? 0) / 1e6)} USD a day takes ${people(level)}.`,
      );
    }
    if (level > base) {
      why.push(
        `${usd.format((released.get(base) ?? 0) / 1e6)} USD already left today, and limits count the whole day.`,
      );
    }
    if (needed > level) why.push(`${needed - level} more, because the address is new to your account.`);
    return { needed, why, valueUsd: micros };
  }

  // ------------------------------------------------------------------ creating

  /**
   * Fills in an order and works out its hash. Reads the chain and the database, so call it outside a transaction. An
   * agent's payment needs no approvals: the contract holds it to the mandate instead.
   */
  async prepare<K extends OrderKind>(
    actor: Actor | null,
    orgId: string,
    draft: NewOrder<K>,
    agentId: string | null = null,
  ): Promise<PreparedOrder> {
    const org = await this.organizations.withAccount(orgId);
    const { chain } = this.ctx;
    const now = await chain.now();
    const reference = draft.reference ?? newReference();
    const start = draft.executeOn ? toSeconds(`${draft.executeOn}T0${START_HOUR}:00:00Z`) : 0;
    const notBefore = start > now ? start : 0;
    const fields = ORDER_TYPES[ORDER_KINDS[draft.kind].type]!.map((field) => field.name);
    const message = {
      ...draft.message,
      ...(fields.includes('memo') ? { memo: textToBytes32(reference) } : {}),
      ...(fields.includes('notBefore') ? { notBefore } : {}),
      validUntil: Math.max(now, notBefore) + VALID_DAYS * 86_400,
      salt: newSalt(),
    } as unknown as OrderMessages[K];
    const { needed, why, valueUsd } = agentId
      ? { needed: 0, why: ['Sent by an agent inside its mandate.'], valueUsd: null }
      : await this.required(org, draft.kind, message);
    return {
      reference,
      row: {
        reference,
        org_id: orgId,
        kind: draft.kind,
        message,
        hash: orderHash(chain.info.chainId, org.account, draft.kind, message),
        title: draft.title,
        note: draft.note?.trim() || null,
        amount: draft.amount ?? null,
        currency: draft.currency ?? null,
        value_usd: valueUsd,
        approvals_needed: needed,
        approvals_why: why,
        counterparty: draft.counterparty?.toLowerCase() ?? null,
        counterparty_name: draft.counterpartyName ?? null,
        links: draft.links ?? {},
        warnings: [...new Set(draft.warnings)],
        not_before: notBefore ? new Date(notBefore * 1000) : null,
        valid_until: new Date(message.validUntil * 1000),
        // Something a system prepared was prepared by nobody, so any approver may approve it.
        created_by: actor && !actor.apiKeyId ? actor.userId : null,
        api_key_id: actor?.apiKeyId ?? null,
        agent_id: agentId,
        error: null,
        tx_hash: null,
        block_number: null,
        executed_at: null,
      },
    };
  }

  async insert(tx: Queryable, actor: Actor | null, prepared: PreparedOrder): Promise<OrderRow> {
    const { row } = prepared;
    const now = this.ctx.clock.now();
    const order = await one<OrderRow>(
      tx,
      `INSERT INTO orders (reference, org_id, kind, message, hash, status, title, note, amount, currency, value_usd,
         approvals_needed, approvals_why, counterparty, counterparty_name, links, not_before, valid_until, created_by,
         api_key_id, agent_id, created_at, updated_at, warnings)
       VALUES ($1, $2, $3, $4, $5, $22, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18,
         $19, $20, $21, $21, $23) RETURNING *`,
      [
        row.reference,
        row.org_id,
        row.kind,
        JSON.stringify(row.message),
        row.hash,
        row.title,
        row.note,
        row.amount,
        row.currency,
        row.value_usd,
        row.approvals_needed,
        JSON.stringify(row.approvals_why),
        row.counterparty,
        row.counterparty_name,
        JSON.stringify(row.links),
        row.not_before,
        row.valid_until,
        row.created_by,
        row.api_key_id,
        row.agent_id,
        now,
        row.agent_id ? 'executing' : 'awaiting_approval',
        JSON.stringify(row.warnings),
      ],
    );
    await this.history.append(tx, {
      type: 'order.created',
      actor: actor ? eventActor(actor) : { ...SYSTEM_ACTOR, orgId: row.org_id },
      subject: { type: 'order', id: order!.id },
      data: {
        reference: row.reference,
        kind: row.kind,
        hash: row.hash,
        approvalsNeeded: row.approvals_needed,
      },
    });
    if (ORDER_KINDS[row.kind].group !== 'paperwork' && !row.agent_id) {
      await this.webhooks.enqueue(tx, [row.org_id], 'order.awaiting_approval', {
        reference: row.reference,
        title: row.title,
        approvalsNeeded: row.approvals_needed,
      });
    }
    return order!;
  }

  /** Prepares an order and stores it, with whatever belongs to it in the same transaction. */
  async create<K extends OrderKind>(
    actor: Actor | null,
    orgId: string,
    draft: NewOrder<K>,
    also?: (tx: Queryable, order: OrderRow) => Promise<void>,
  ): Promise<OrderRow> {
    const prepared = await this.prepare(actor, orgId, draft);
    return this.ctx.db.transaction(async (tx) => {
      const order = await this.insert(tx, actor, prepared);
      await also?.(tx, order);
      return order;
    });
  }

  /** Paperwork: signed by the office key and carried out at once. Throws if the contract refuses it. */
  async runPaperwork(order: OrderRow): Promise<void> {
    await this.signAndRun(order, await this.signers.office(order.org_id), 'office');
  }

  /** Signs with a key Payvoy keeps and sends the order at once, for a step the key's owner already asked for. */
  async signAndRun(order: OrderRow, signer: SignerRow, method: 'office' | 'hosted'): Promise<void> {
    const signature = await this.signers.sign(signer, order.hash);
    await this.ctx.db.transaction(async (tx) => {
      await this.addApproval(tx, order, signer, method, signature);
      await this.setStatus(tx, order, 'executing');
    });
    await this.execute(order.id, true);
  }

  /** Sends a payment an agent asked for, signed with the agent's own key. Throws if the contract refuses it. */
  async payAsAgent(
    actor: Actor,
    agentId: string,
    draft: NewOrder<'payment'>,
    also?: (tx: Queryable, order: OrderRow) => Promise<void>,
  ): Promise<OrderRow> {
    const prepared = await this.prepare(actor, actor.orgId, draft, agentId);
    const order = await this.ctx.db.transaction(async (tx) => {
      const created = await this.insert(tx, actor, prepared);
      await also?.(tx, created);
      return created;
    });
    await this.execute(order.id, true);
    return order;
  }

  // ------------------------------------------------------------------ approving

  private async addApproval(
    tx: Queryable,
    order: OrderRow,
    signer: SignerRow,
    method: string,
    signature: Hex,
  ) {
    await tx.query(
      `INSERT INTO order_approvals (order_id, signer_id, user_id, method, signature, approved_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [order.id, signer.signer_id, signer.user_id, method, signature, this.ctx.clock.now()],
    );
  }

  private async approvals(orderId: string, db: Queryable = this.ctx.db): Promise<ApprovalRow[]> {
    return many<ApprovalRow>(
      db,
      `SELECT a.*, u.name AS user_name FROM order_approvals a LEFT JOIN users u ON u.id = a.user_id
       WHERE a.order_id = $1 AND a.counts ORDER BY a.approved_at, a.signer_id`,
      [orderId],
    );
  }

  /**
   * After a change of keys or rules, every open order is counted again. The contract refuses an order with the approval
   * of a key that has gone since, and it may now ask for fewer people than there are left, or for more.
   */
  async recount(): Promise<number> {
    if (this.counting) return 0;
    this.counting = true;
    try {
      const changed = await many<OrgRow & { rules_version: number }>(
        this.ctx.db,
        'SELECT * FROM organizations WHERE rules_version <> counted_version',
      );
      let count = 0;
      for (const org of changed) {
        const open = await many<OrderRow>(
          this.ctx.db,
          `SELECT * FROM orders WHERE org_id = $1 AND status IN ('awaiting_approval', 'scheduled') ORDER BY created_at`,
          [org.id],
        );
        for (const order of open) count += Number(await this.recountOne(org, order));
        await this.ctx.db.query('UPDATE organizations SET counted_version = $2 WHERE id = $1', [
          org.id,
          org.rules_version,
        ]);
      }
      return count;
    } finally {
      this.counting = false;
    }
  }

  private async recountOne(org: OrgRow, order: OrderRow): Promise<boolean> {
    const { needed, why } = await this.required(
      org as OrgRow & { account: Hex; policy: ApprovalPolicy },
      order.kind,
      order.message,
    );
    const now = await this.ctx.chain.now();
    const outcome = await this.ctx.db.transaction(async (tx) => {
      const row = await one<OrderRow>(
        tx,
        `SELECT * FROM orders WHERE id = $1 AND status IN ('awaiting_approval', 'scheduled') FOR UPDATE`,
        [order.id],
      );
      if (!row) return null;
      const gone = await many<{ name: string | null }>(
        tx,
        `UPDATE order_approvals a SET counts = false WHERE a.order_id = $1 AND a.counts AND NOT EXISTS (
           SELECT 1 FROM signers s WHERE s.org_id = $2 AND s.signer_id = a.signer_id AND s.status = 'active' AND s.roles & $3 <> 0)
         RETURNING (SELECT u.name FROM users u WHERE u.id = a.user_id) AS name`,
        [row.id, org.id, rightsFor(row)],
      );
      if (!gone.length && needed === row.approvals_needed) return null;
      const given = (await this.approvals(row.id, tx)).length;
      await tx.query('UPDATE orders SET approvals_needed = $2, approvals_why = $3 WHERE id = $1', [
        row.id,
        needed,
        JSON.stringify([
          ...why,
          ...gone.map(
            ({ name }) => `${name ?? 'Somebody'} approved with a key that does not count any more.`,
          ),
        ]),
      ]);
      const planned = row.not_before !== null && row.not_before.getTime() / 1000 > now;
      const enough = given > 0 && given >= needed;
      const status: OrderStatus = !enough ? 'awaiting_approval' : planned ? 'scheduled' : 'executing';
      if (status !== row.status) await this.setStatus(tx, row, status);
      await this.history.append(tx, {
        type: 'order.recounted',
        actor: { ...SYSTEM_ACTOR, orgId: org.id },
        subject: { type: 'order', id: row.id },
        data: {
          reference: row.reference,
          reason: `Keys or rules changed: ${given} of ${needed} ${needed === 1 ? 'approval' : 'approvals'}.`,
        },
      });
      if (row.status === 'scheduled' && !enough) {
        await this.webhooks.enqueue(tx, [org.id], 'order.awaiting_approval', {
          reference: row.reference,
          title: row.title,
          approvalsNeeded: needed,
        });
      }
      return status;
    });
    if (outcome === 'executing') await this.execute(order.id, false);
    return outcome !== null;
  }

  /** Why this person cannot approve the order, or null if they can. */
  private async obstacle(
    db: Queryable,
    actor: Pick<Actor, 'userId' | 'orgId' | 'apiKeyId'>,
    order: OrderRow,
    signer: SignerRow | null,
    approvals: ApprovalRow[],
  ): Promise<string | null> {
    if (actor.apiKeyId) return 'Only people can approve.';
    if (order.status !== 'awaiting_approval') {
      return `This order is not waiting for approval any more: ${ORDER_STATUSES[order.status].label.toLowerCase()}.`;
    }
    const bits = rightsFor(order);
    if (!signer || !(signer.roles & bits)) {
      return bits === SIGNER_ROLES.admin
        ? 'Only administrators approve changes to the account.'
        : 'You do not have the right to approve this.';
    }
    if (approvals.some((entry) => entry.user_id === actor.userId)) return 'You already approved this.';
    // Four eyes, where the company has four eyes: whoever prepared a payment does not approve it as well.
    const decision =
      order.kind === 'escrow_decision'
        ? decisionByChain((order.message as { decision: number }).decision)
        : null;
    const { group } = ORDER_KINDS[order.kind];
    const money = group === 'money' || (decision !== null && MONEY_DECISIONS.includes(decision));
    if (money) {
      const org = await one<{ frozen: boolean }>(db, 'SELECT frozen FROM organizations WHERE id = $1', [
        order.org_id,
      ]);
      if (org?.frozen) return 'The account is frozen. Administrators have to unfreeze it first.';
    }
    const strict = money || (group === 'settings' && order.approvals_needed > 1);
    if (strict && order.created_by === actor.userId) {
      const others = await one<{ n: number }>(
        db,
        `SELECT count(DISTINCT user_id)::int AS n FROM signers
         WHERE org_id = $1 AND status = 'active' AND roles & $2 <> 0 AND user_id IS NOT NULL AND user_id <> $3`,
        [order.org_id, bits, actor.userId],
      );
      if ((others?.n ?? 0) >= order.approvals_needed) {
        return 'You prepared this, so someone else has to approve it.';
      }
    }
    return null;
  }

  /** Adds one approval. The last one that is needed sends the order off. */
  async approve(actor: Actor, id: string, proof: ApprovalProof) {
    requireAccount(actor);
    const signer = await this.signers.activeOf(actor);
    const before = await this.row(id, actor.orgId);
    const earlier = await this.approvals(id);
    const obstacle = await this.obstacle(this.ctx.db, actor, before, signer, earlier);
    if (obstacle) {
      const over =
        before.status !== 'awaiting_approval' || earlier.some((entry) => entry.user_id === actor.userId);
      throw over ? conflict(obstacle) : forbidden(obstacle);
    }
    const signature = await this.signers.signature(signer!, before.hash, proof);
    const now = await this.ctx.chain.now();

    const ready = await this.ctx.db.transaction(async (tx) => {
      const order = await one<OrderRow>(tx, 'SELECT * FROM orders WHERE id = $1 FOR UPDATE', [id]);
      const given = await this.approvals(id, tx);
      const changed = await this.obstacle(tx, actor, order!, signer, given);
      if (changed) throw conflict(changed);
      if (order!.valid_until.getTime() / 1000 < now)
        throw conflict('This order has expired. Prepare it again.');
      await this.addApproval(tx, order!, signer!, proof.method, signature);
      await tx.query('UPDATE signers SET last_used_at = $2 WHERE id = $1', [
        signer!.id,
        this.ctx.clock.now(),
      ]);
      const enough = given.length + 1 >= order!.approvals_needed;
      const planned = order!.not_before !== null && order!.not_before.getTime() / 1000 > now;
      const status: OrderStatus = !enough ? 'awaiting_approval' : planned ? 'scheduled' : 'executing';
      await this.setStatus(tx, order!, status);
      await this.history.append(tx, {
        type: 'order.approved',
        actor: eventActor(actor),
        subject: { type: 'order', id },
        data: { reference: order!.reference, method: proof.method, approvals: given.length + 1 },
      });
      return status === 'executing';
    });
    if (ready) await this.execute(id, false);
    return this.get(actor, id);
  }

  /** Several at once, for people whose key is kept by Payvoy. Reports what did not work instead of stopping there. */
  async approveMany(actor: Actor, ids: string[]) {
    const results = [];
    for (const id of ids) {
      try {
        const { title, warnings } = await this.row(id, actor.orgId);
        if (warnings.length) {
          throw conflict(`${title}: there is something to look at first. Open this order by itself.`);
        }
        const order = await this.approve(actor, id, { method: 'hosted' });
        results.push({ id, status: order.status, error: order.error });
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        results.push({ id, status: null, error: error.message });
      }
    }
    return { results };
  }

  async reject(actor: Actor, id: string, reason: string) {
    requireAccount(actor);
    const order = await this.row(id, actor.orgId);
    if (order.status !== 'awaiting_approval')
      throw conflict('This order is not waiting for approval any more.');
    const signer = await this.signers.activeOf(actor);
    if (!signer?.roles) throw forbidden('Only people who may approve can reject.');
    await this.ctx.db.transaction((tx) => this.close(tx, order, 'rejected', reason.trim() || null, actor));
    return this.get(actor, id);
  }

  /**
   * Takes an order back. Before enough people approved, Payvoy simply drops it. Afterwards signatures exist that would
   * work if someone sent them in, so the contract itself has to be told, which takes one approval.
   */
  async cancel(actor: Actor, id: string) {
    requireAccount(actor);
    const order = await this.row(id, actor.orgId);
    if (order.status === 'awaiting_approval') {
      if (order.created_by !== actor.userId && actor.role !== 'admin') {
        throw forbidden('Only the person who prepared this, or an administrator, can take it back.');
      }
      await this.ctx.db.transaction((tx) => this.close(tx, order, 'cancelled', null, actor));
      return { order: await this.get(actor, id), stop: null };
    }
    if (order.status !== 'scheduled') throw conflict('It is too late to take this order back.');
    const stop = await this.create(actor, actor.orgId, {
      kind: 'stop_order',
      message: { orderHash: order.hash },
      title: `Stop ${order.reference}: ${order.title}`,
      links: { stops: order.id },
    });
    return { order: await this.get(actor, id), stop: await this.get(actor, stop.id) };
  }

  // ------------------------------------------------------------------ status and what hangs on it

  async setStatus(
    tx: Queryable,
    order: OrderRow,
    status: OrderStatus,
    error: string | null = null,
  ): Promise<void> {
    await tx.query('UPDATE orders SET status = $2, error = $3, updated_at = $4 WHERE id = $1', [
      order.id,
      status,
      error,
      this.ctx.clock.now(),
    ]);
    const planned = status === 'scheduled' || status === 'executing';
    if (planned || status === 'awaiting_approval') {
      await tx.query(
        `UPDATE bills SET status = $2, order_id = $1 WHERE id = ANY($3::uuid[]) AND status <> 'paid'`,
        [order.id, planned ? 'scheduled' : 'in_approval', order.links.billIds ?? []],
      );
      if (order.links.runId && order.kind === 'pay_run') {
        await tx.query(
          `UPDATE pay_runs SET status = $2 WHERE id = $1 AND status IN ('awaiting_approval', 'scheduled')`,
          [order.links.runId, planned ? 'scheduled' : 'awaiting_approval'],
        );
      }
    }
  }

  /** Ends an order that will not be carried out, and frees what was waiting for it. */
  async close(
    tx: Queryable,
    order: OrderRow,
    status: 'rejected' | 'cancelled' | 'expired' | 'failed',
    reason: string | null,
    actor: Actor | null = null,
  ): Promise<void> {
    await this.setStatus(tx, order, status, reason);
    await tx.query(
      `UPDATE bills SET status = 'open', order_id = NULL WHERE order_id = $1 AND status <> 'paid'`,
      [order.id],
    );
    if (order.kind === 'pay_run') {
      await tx.query(
        `UPDATE pay_runs SET status = 'draft', order_id = NULL WHERE order_id = $1 AND status IN ('awaiting_approval', 'scheduled')`,
        [order.id],
      );
    }
    if (order.kind === 'set_signer' && order.links.signerId) {
      await tx.query(
        `UPDATE signers SET status = 'removed', new_password_hash = NULL WHERE id = $1 AND status = 'pending'`,
        [order.links.signerId],
      );
    }
    if (order.kind === 'set_mandate' && order.links.agentId) {
      await tx.query(`UPDATE agents SET status = 'ended' WHERE id = $1 AND status = 'pending'`, [
        order.links.agentId,
      ]);
    }
    const refused = status === 'failed' || status === 'expired';
    await this.history.append(tx, {
      type: refused ? 'order.failed' : `order.${status}`,
      actor: actor ? eventActor(actor) : { ...SYSTEM_ACTOR, orgId: order.org_id },
      subject: { type: 'order', id: order.id },
      data: { reference: order.reference, ...(refused ? { reason: reason ?? status } : {}) },
    });
    if (refused) {
      await this.webhooks.enqueue(tx, [order.org_id], 'order.failed', {
        reference: order.reference,
        title: order.title,
        reason: reason ?? 'Expired',
      });
    }
  }

  // ------------------------------------------------------------------ sending

  /** Sends an order whose approvals are complete. Nobody else sends it, because only `executing` orders get here. */
  async execute(id: string, throwRefusal: boolean): Promise<void> {
    const order = (await one<OrderRow>(this.ctx.db, 'SELECT * FROM orders WHERE id = $1', [id]))!;
    if (order.status !== 'executing') return;
    try {
      await this.submit(order);
    } catch (error) {
      const refusal = error instanceof ChainRejection || error instanceof AppError ? error : null;
      if (!refusal) {
        // The network did not answer. Nobody knows whether the order arrived; the keeper looks and tries again.
        this.ctx.log.error(
          { err: error, order: order.reference },
          'Sending an order failed; it is tried again',
        );
        if (throwRefusal) throw error;
        return;
      }
      await this.refused(order, refusal);
      if (throwRefusal) throw refusal;
      return;
    }
    await this.finish(order);
  }

  /** Reads back what happened and starts what follows from it. */
  private async finish(order: OrderRow): Promise<void> {
    await this.sync();
    const done = await one<OrderRow>(this.ctx.db, `SELECT * FROM orders WHERE id = $1 AND status = 'done'`, [
      order.id,
    ]);
    if (!done) return;
    for (const hook of this.doneHooks.get(order.kind) ?? []) await hook(done);
    if (order.kind === 'set_signer' || order.kind === 'set_policy') {
      // The change itself is done either way. The keeper counts again if this does not work now.
      await this.recount().catch((error: unknown) =>
        this.ctx.log.error({ err: error }, 'Counting the approvals of open orders again failed'),
      );
    }
  }

  private async refused(order: OrderRow, refusal: ChainRejection | AppError): Promise<void> {
    if (refusal instanceof ChainRejection && refusal.reason === 'OrderAlreadyUsed') {
      // An earlier attempt did arrive.
      await this.finish(order);
      return;
    }
    await this.ctx.db.transaction(async (tx) => {
      if (refusal instanceof ChainRejection && refusal.reason === 'ApprovalsMissing') {
        // Other payments left today in the meantime, so this one now needs more people.
        await tx.query('UPDATE orders SET approvals_needed = $2, approvals_why = $3 WHERE id = $1', [
          order.id,
          Number(refusal.args[0]),
          JSON.stringify([
            `Other payments went out today, and limits count the whole day: now ${refusal.args[0]} approvals are needed.`,
          ]),
        ]);
        await this.setStatus(tx, order, 'awaiting_approval');
        return;
      }
      if (refusal instanceof ChainRejection && refusal.reason === 'NotASigner') {
        // A key went away in the last second. The keeper counts the approvals again and sends the order, or asks for more.
        await tx.query('UPDATE organizations SET rules_version = rules_version + 1 WHERE id = $1', [
          order.org_id,
        ]);
        await this.setStatus(tx, order, 'awaiting_approval');
        return;
      }
      if (refusal instanceof ChainRejection && refusal.reason === 'AccountFrozen' && !order.agent_id) {
        // Somebody pulled the emergency stop in the last second. The order waits, like every other approved one.
        await this.setStatus(tx, order, 'scheduled');
        return;
      }
      await this.close(tx, order, 'failed', refusal.message);
    });
  }

  private async submit(order: OrderRow): Promise<ChainReceipt> {
    const { chain } = this.ctx;
    const org = await this.organizations.row(order.org_id);
    const account = { account: org.account! };
    const { type, call } = ORDER_KINDS[order.kind];
    const struct = structFor(type, order.message as unknown as Record<string, unknown>);
    if (order.agent_id) {
      const agent = await one<{ key_enc: string }>(this.ctx.db, 'SELECT key_enc FROM agents WHERE id = $1', [
        order.agent_id,
      ]);
      const proof = await chain.signDigest(this.ctx.vault.decrypt(agent!.key_enc) as Hex, order.hash);
      const { quote, signature } = await this.paymentQuote(
        org.account!,
        order.message as OrderMessages['payment'],
      );
      return chain.send(account, 'payWithMandate', [struct, proof, quoteForChain(quote), signature]);
    }
    const approvals = (await this.approvals(order.id))
      .map((entry) => ({ signerId: entry.signer_id, signature: entry.signature }))
      .sort((a, b) => (a.signerId < b.signerId ? -1 : 1));

    if (order.kind === 'payment') {
      const { quote, signature } = await this.paymentQuote(
        org.account!,
        order.message as OrderMessages['payment'],
      );
      return chain.send(account, call, [struct, approvals, quoteForChain(quote), signature]);
    }
    if (order.kind === 'conversion') {
      const m = order.message as OrderMessages['conversion'];
      const { quote, signature } = await this.fx.quote(org.account!, {
        sell: chain.currencyOf(m.sellToken)!,
        buy: chain.currencyOf(m.buyToken)!,
        sellAmount: m.sellAmount,
      });
      return chain.send(account, call, [struct, approvals, quoteForChain(quote), signature]);
    }
    return chain.send(account, call, [struct, approvals]);
  }

  /** The exchange quote for a payment out of another currency, fetched at the last moment. */
  async paymentQuote(account: Hex, m: OrderMessages['payment']) {
    const { chain } = this.ctx;
    if (m.fundingToken === m.token) return { quote: NO_QUOTE, signature: '0x' as Hex };
    let amount = m.amount;
    if (!/^0x0+$/.test(m.invoiceId)) {
      const due = Number(await chain.read<bigint>('settlement', 'amountDue', [m.invoiceId]));
      amount = Math.min(amount, due);
    }
    const fee = Number(await chain.read<bigint>('settlement', 'feeFor', [m.token, BigInt(amount)]));
    return this.fx.quote(account, {
      sell: chain.currencyOf(m.fundingToken)!,
      buy: chain.currencyOf(m.token)!,
      buyAmount: amount + fee,
    });
  }

  // ------------------------------------------------------------------ the keeper's part

  /** Sends planned orders whose day has come, unless the account is frozen, and repeats those of unknown outcome. */
  async runDue(): Promise<number> {
    const now = await this.ctx.chain.now();
    const due = await many<{ id: string }>(
      this.ctx.db,
      `UPDATE orders SET status = 'executing', updated_at = $2
       WHERE status = 'scheduled' AND (not_before IS NULL OR not_before <= to_timestamp($1))
         AND NOT EXISTS (SELECT 1 FROM organizations g WHERE g.id = orders.org_id AND g.frozen) RETURNING id`,
      [now, this.ctx.clock.now()],
    );
    const stuck = await many<{ id: string }>(
      this.ctx.db,
      `SELECT id FROM orders WHERE status = 'executing' AND updated_at < $1 AND NOT (id = ANY($2::uuid[]))`,
      [new Date(this.ctx.clock.now().getTime() - RETRY_SECONDS * 1000), due.map((row) => row.id)],
    );
    for (const { id } of [...due, ...stuck]) await this.execute(id, false);
    return due.length + stuck.length;
  }

  async expire(): Promise<number> {
    const now = await this.ctx.chain.now();
    const old = await many<OrderRow>(
      this.ctx.db,
      `SELECT * FROM orders WHERE status IN ('awaiting_approval', 'scheduled') AND valid_until < to_timestamp($1) LIMIT 50`,
      [now],
    );
    for (const order of old) {
      await this.ctx.db.transaction((tx) =>
        this.close(tx, order, 'expired', 'Nobody approved this in time.'),
      );
    }
    return old.length;
  }

  // ------------------------------------------------------------------ views

  private static readonly SELECT = `SELECT o.*, u.name AS creator_name, a.name AS agent_name FROM orders o
    LEFT JOIN users u ON u.id = o.created_by LEFT JOIN agents a ON a.id = o.agent_id`;

  async row(id: string, orgId: string): Promise<OrderRow> {
    const row = await one<OrderRow>(this.ctx.db, `${OrderService.SELECT} WHERE o.id = $1 AND o.org_id = $2`, [
      id,
      orgId,
    ]);
    if (!row) throw notFound('Order');
    return row;
  }

  view(row: OrderRow, given: number) {
    return {
      id: row.id,
      reference: row.reference,
      kind: row.kind,
      kindLabel: ORDER_KINDS[row.kind].label,
      group: ORDER_KINDS[row.kind].group,
      status: row.status,
      title: row.title,
      note: row.note,
      warnings: row.warnings,
      amount: row.amount,
      currency: row.currency,
      amounts: this.amountsOf(row),
      valueUsd: row.value_usd,
      counterparty: row.counterparty ? { address: row.counterparty, name: row.counterparty_name } : null,
      approvals: { given, needed: row.approvals_needed, why: row.approvals_why },
      notBefore: iso(row.not_before),
      validUntil: iso(row.valid_until),
      createdBy: row.agent_name
        ? `Agent: ${row.agent_name}`
        : (row.creator_name ?? (row.api_key_id ? 'Connected system' : 'Payvoy')),
      createdAt: iso(row.created_at),
      executedAt: iso(row.executed_at),
      error: row.error,
      txHash: row.tx_hash,
      blockNumber: row.block_number,
      explorerUrl: explorerTxUrl(this.ctx.chain.info, row.tx_hash),
      links: row.links,
    };
  }

  /** The amount per balance. A pay run may draw on several, and a single figure would hide the others. */
  private amountsOf(row: OrderRow): { currency: Currency; amount: number }[] {
    if (row.kind === 'pay_run') return this.takes(row);
    return row.amount !== null && row.currency ? [{ currency: row.currency, amount: row.amount }] : [];
  }

  /** What an order may take out of each balance, read from the fields people signed. */
  takes({ kind, message }: Pick<OrderRow, 'kind' | 'message'>): { currency: Currency; amount: number }[] {
    const of = (token: Hex, amount: number) => ({ currency: this.ctx.chain.currencyOf(token)!, amount });
    switch (kind) {
      case 'payment': {
        const m = message as OrderMessages['payment'];
        return [of(m.fundingToken, m.maxSpend)];
      }
      case 'pay_run':
        return (message as OrderMessages['pay_run']).budgets.map((entry) => of(entry.token, entry.maxSpend));
      case 'conversion': {
        const m = message as OrderMessages['conversion'];
        return [of(m.sellToken, m.sellAmount)];
      }
      case 'withdrawal': {
        const m = message as OrderMessages['withdrawal'];
        return [of(m.token, m.amount)];
      }
      case 'fund_escrow': {
        const m = message as OrderMessages['fund_escrow'];
        return [of(m.token, m.maxSpend)];
      }
      default:
        return [];
    }
  }

  /** The proof of payment, once there is one. The receipts of a pay run are on its lines. */
  private async receiptOf(row: OrderRow) {
    if (!row.tx_hash || row.kind === 'pay_run') return null;
    const receipt = await one<{ receipt_id: Hex; amount: number; currency: Currency; paid_at: Date }>(
      this.ctx.db,
      `SELECT receipt_id, amount, currency, paid_at FROM receipts
       WHERE tx_hash = $1 AND payer_org_id = $2 ORDER BY number LIMIT 1`,
      [row.tx_hash, row.org_id],
    );
    return (
      receipt && {
        receiptId: receipt.receipt_id,
        amount: receipt.amount,
        currency: receipt.currency,
        paidAt: iso(receipt.paid_at),
      }
    );
  }

  /** One order with everything a signer needs to check it on their own: the fields, the hash and who signed so far. */
  async get(actor: Actor, id: string) {
    const row = await this.row(id, actor.orgId);
    const approvals = await this.approvals(id);
    const org = await this.organizations.row(row.org_id);
    const signer = actor.apiKeyId ? null : await this.signers.activeOf(actor);
    const obstacle = await this.obstacle(this.ctx.db, actor, row, signer, approvals);
    return {
      ...this.view(row, approvals.length),
      message: row.message,
      hash: row.hash,
      signing: { chainId: this.ctx.chain.info.chainId, account: org.account },
      names: await this.names(row),
      receipt: await this.receiptOf(row),
      signedBy: approvals.map((entry) => ({
        person: entry.user_name ?? 'Office key',
        method: entry.method,
        at: iso(entry.approved_at),
      })),
      you: {
        canApprove: obstacle === null,
        obstacle: row.status === 'awaiting_approval' ? obstacle : null,
        /** Take it back: the person who prepared it, or an administrator. Once approved, that is an order of its own. */
        canCancel:
          (row.status === 'awaiting_approval' &&
            (row.created_by === actor.userId || actor.role === 'admin')) ||
          (row.status === 'scheduled' && actor.role !== 'viewer'),
        key: signer ? this.signers.view(signer) : null,
      },
      history: await this.history.forSubject('order', id, { internal: true }),
    };
  }

  /** Names for the addresses in an order: from the company's address book, and of customers it has dealt with. */
  private async names({ org_id: orgId, message }: OrderRow): Promise<Record<string, string>> {
    const rows = await many<{ address: string; name: string }>(
      this.ctx.db,
      `SELECT address, name FROM payees WHERE org_id = $1
       UNION SELECT account, name FROM organizations WHERE account IS NOT NULL AND (id = $1 OR id IN (
         SELECT buyer_org_id FROM deals WHERE seller_org_id = $1 UNION SELECT seller_org_id FROM deals WHERE buyer_org_id = $1))`,
      [orgId],
    );
    const text = JSON.stringify(message).toLowerCase();
    return Object.fromEntries(
      rows.filter(({ address }) => text.includes(address)).map(({ address, name }) => [address, name]),
    );
  }

  async list(actor: Actor, page: Page, filter: { status?: OrderStatus | 'open'; group?: string }) {
    const kinds = Object.entries(ORDER_KINDS)
      .filter(([, info]) => (filter.group ? info.group === filter.group : info.group !== 'paperwork'))
      .map(([kind]) => kind);
    const rows = await many<OrderRow & { given: number }>(
      this.ctx.db,
      `SELECT o.*, u.name AS creator_name, a.name AS agent_name,
         (SELECT count(*)::int FROM order_approvals p WHERE p.order_id = o.id AND p.counts) AS given
       FROM orders o LEFT JOIN users u ON u.id = o.created_by LEFT JOIN agents a ON a.id = o.agent_id
       WHERE o.org_id = $1 AND o.kind = ANY($2)
         AND ($3::text IS NULL OR ($3 = 'open' AND o.status IN ('awaiting_approval', 'scheduled', 'executing')) OR o.status = $3)
       ORDER BY COALESCE(o.executed_at, o.created_at) DESC, o.created_at DESC, o.id LIMIT $4 OFFSET $5`,
      [actor.orgId, kinds, filter.status ?? null, page.limit, page.offset],
    );
    return rows.map((row) => this.view(row, row.given));
  }

  /** What waits for approval, with the ones this person can approve first. */
  async inbox(actor: Actor) {
    const rows = await many<OrderRow>(
      this.ctx.db,
      `${OrderService.SELECT} WHERE o.org_id = $1 AND o.status = 'awaiting_approval' ORDER BY o.created_at DESC LIMIT 100`,
      [actor.orgId],
    );
    const signer = await this.signers.activeOf(actor);
    const items = [];
    for (const row of rows) {
      const approvals = await this.approvals(row.id);
      const obstacle = await this.obstacle(this.ctx.db, actor, row, signer, approvals);
      items.push({ ...this.view(row, approvals.length), canApprove: obstacle === null, obstacle });
    }
    return items.sort((a, b) => Number(b.canApprove) - Number(a.canApprove));
  }
}
