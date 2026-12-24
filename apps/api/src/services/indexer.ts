import {
  formatMoney,
  fromSeconds,
  OUTCOME_BY_CHAIN,
  tierFromChain,
  usdMicros,
  ZERO_ADDRESS,
  ZERO_HASH,
  type Currency,
  type Hex,
  type HistoryEventType,
  type JsonObject,
  type OrgKind,
} from '@payvoy/core';
import type { ChainEvent } from '../chain/index.js';
import { LOCAL_CHAIN_ID } from '../config.js';
import type { Queryable } from '../db/client.js';
import { AppError } from '../lib/errors.js';
import { Bookkeeper, readReceipt } from './bookkeeping.js';
import type { ComplianceService } from './compliance.js';
import {
  publicName,
  SYSTEM_ACTOR,
  type EventActor,
  type HistoryService,
  type SubjectType,
} from './history.js';
import type { OrderRow } from './orders.js';
import { invoiceToBill, lower, many, one, same, type Context } from './util.js';
import type { WebhookService } from './webhooks.js';

export interface Party {
  id: string;
  name: string;
  kind: OrgKind;
  account: Hex;
}

/** All events of one transaction, read together: a transfer only makes sense next to the receipt that explains it. */
export interface Group {
  tx: Queryable;
  at: Date;
  txHash: Hex;
  blockNumber: number;
  events: ChainEvent[];
  parties: Map<string, Party>;
  /** The order this transaction carried out, if there was one. */
  order: OrderRow | null;
}

interface DealRow {
  id: string;
  reference: string;
  buyer_org_id: string;
  seller_org_id: string;
  arbiter_org_id: string;
  buyer_agreed: boolean;
  seller_agreed: boolean;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- decoded event fields, shaped by the ABI
type Args = Record<string, any>;
type Handler = (group: Group, args: Args, event: ChainEvent) => Promise<void>;

/** Blocks per request. Providers refuse much larger ranges. */
const RANGE = 2_000;
/** How long money sent to an invoice's own address is still noticed and passed on by itself. */
const PAY_ADDRESS_DAYS = 400;

const day = (seconds: unknown) => new Date(Number(seconds) * 1000);
const plain = (value: unknown) =>
  JSON.stringify(value, (_key, entry: unknown) => (typeof entry === 'bigint' ? entry.toString() : entry));

/**
 * Reads what the contracts did and writes it down: the only place that marks something as paid, settled or active. It
 * does not matter who sent a transaction. If a customer uses their account without Payvoy, it shows up here all the same.
 */
export class IndexerService {
  private readonly books: Bookkeeper;
  private running: Promise<void> | null = null;
  private queued: Promise<void> | null = null;

  constructor(
    private readonly ctx: Context,
    private readonly history: HistoryService,
    private readonly webhooks: WebhookService,
    private readonly compliance: ComplianceService,
  ) {
    this.books = new Bookkeeper(ctx);
  }

  /** Catches up with the chain. Everything mined before the call is processed when it returns. */
  sync(): Promise<void> {
    if (!this.running) {
      this.running = this.run().finally(() => {
        this.running = null;
      });
      return this.running;
    }
    // A run under way may have looked at the chain a moment too early for this caller, so another one follows.
    this.queued ??= this.running
      .catch(() => undefined)
      .then(() => {
        this.queued = null;
        return this.sync();
      });
    return this.queued;
  }

  private get key(): string {
    return `indexer:${this.ctx.chain.info.chainId}`;
  }

  /** The last block that was read. */
  async position(): Promise<number> {
    return (await this.lastRead()).block;
  }

  /** Its number and hash, kept as `1234:0xabc…`. */
  private async lastRead(): Promise<{ block: number; hash: string | null }> {
    const row = await one<{ value: string }>(this.ctx.db, 'SELECT value FROM settings WHERE key = $1', [
      this.key,
    ]);
    const [block, hash = null] = row?.value.split(':') ?? [];
    return { block: block ? Number(block) : this.ctx.chain.info.startBlock - 1, hash };
  }

  /**
   * The block that was read last must still be the same one. A local chain that was killed comes back without its last
   * seconds, and a public one could rewrite more blocks than `CHAIN_CONFIRMATIONS` allows for. Other payments would
   * then stand in blocks that count as read, and nobody would ever notice them. So Payvoy stops there and says why.
   */
  private async isSameChain({ block, hash }: { block: number; hash: string | null }): Promise<boolean> {
    const { chain, log } = this.ctx;
    const found = hash && (await chain.blockHash(block));
    if (found === hash) {
      chain.halt(null);
      return true;
    }
    const local = chain.info.chainId === LOCAL_CHAIN_ID;
    // On a public network the node may be a moment behind the one that answered before.
    if (!found && !local) return false;
    if (!chain.halted) {
      const reason = new AppError(
        503,
        'CHAIN_CHANGED',
        local
          ? `The demo chain has lost its last blocks: Payvoy has read block ${block}, and it is gone. The chain was ` +
              'probably killed before it could save. Start both from scratch, with `docker compose down --volumes` and ' +
              '`docker compose up -d`. In development, stop the chain and delete apps/api/data.'
          : `Block ${block} is not the one Payvoy has read any more. Either the network has rewritten more blocks than ` +
              'CHAIN_CONFIRMATIONS allows for, or CHAIN_RPC_URL leads to another network. Nothing is sent until that is settled.',
      );
      chain.halt(reason);
      log.error({ block, hash, found }, reason.message);
    }
    throw chain.halted!;
  }

  private async run(): Promise<void> {
    const { chain, db, config } = this.ctx;
    const last = await this.lastRead();
    if (!(await this.isSameChain(last))) return;
    const head = (await chain.blockNumber()) - config.chain.confirmations;
    let from = last.block + 1;
    while (from <= head) {
      const to = Math.min(head, from + RANGE - 1);
      const rows = await many<Party>(
        db,
        'SELECT id, name, kind, account FROM organizations WHERE account IS NOT NULL',
      );
      const parties = new Map<string, Party>(rows.map((row) => [row.account, row]));
      const payAddresses = await many<{ pay_address: Hex }>(
        db,
        `SELECT pay_address FROM invoices WHERE created_at > $1`,
        [new Date(this.ctx.clock.now().getTime() - PAY_ADDRESS_DAYS * 86_400_000)],
      );
      const events = await chain.events(from, to, {
        accounts: rows
          .filter((row) => row.kind === 'company' || row.kind === 'person')
          .map((row) => row.account),
        holders: [...rows.map((row) => row.account), ...payAddresses.map((row) => row.pay_address)],
      });
      const times = new Map<number, Date>();
      for (const block of new Set(events.map((event) => event.blockNumber))) {
        times.set(block, day(await chain.blockTime(block)));
      }
      const hash = await chain.blockHash(to);
      await db.transaction(async (tx) => {
        for (const group of byTransaction(events)) {
          const { txHash, blockNumber } = group[0]!;
          const order = await this.orderOf(tx, group);
          const at = times.get(blockNumber)!;
          await this.apply({ tx, at, txHash, blockNumber, events: group, parties, order });
        }
        await tx.query(
          `INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE
             SET value = EXCLUDED.value, updated_at = now() WHERE split_part(settings.value, ':', 1)::int < $3`,
          [this.key, hash ? `${to}:${hash}` : String(to), to],
        );
      });
      from = to + 1;
    }
  }

  private async orderOf(tx: Queryable, events: ChainEvent[]): Promise<OrderRow | null> {
    const carried = events.find((event) => event.name === 'OrderExecuted' || event.name === 'AgentPaid');
    const line = events.find((event) => event.name === 'PayLinePaid' || event.name === 'PayLineFailed');
    const hash = carried?.args.orderHash ?? line?.args.runId;
    return hash ? one<OrderRow>(tx, 'SELECT * FROM orders WHERE hash = $1', [hash]) : null;
  }

  private async apply(group: Group): Promise<void> {
    for (const event of group.events) {
      const stored = await one(
        group.tx,
        `INSERT INTO chain_events (block_number, log_index, tx_hash, address, name, args, at)
         VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING RETURNING log_index`,
        [
          event.blockNumber,
          event.logIndex,
          event.txHash,
          event.address,
          event.name,
          plain(event.args),
          group.at,
        ],
      );
      // Seen before: by another instance, or in a run that was repeated.
      if (stored) await this.handlers[event.name]?.(group, event.args, event);
    }
  }

  // ------------------------------------------------------------------ small helpers

  private actor(party: Party | undefined): EventActor {
    return party
      ? { orgId: party.id, orgName: publicName(party.kind, party.name), userId: null }
      : SYSTEM_ACTOR;
  }

  private log(
    group: Group,
    type: HistoryEventType,
    party: Party | undefined,
    subject: [SubjectType, string],
    data: JsonObject,
  ) {
    return this.history.append(group.tx, {
      type,
      actor: this.actor(party),
      subject: { type: subject[0], id: subject[1] },
      data: { ...data, txHash: group.txHash },
    });
  }

  private byId(group: Group, orgId: string | null | undefined): Party | undefined {
    return [...group.parties.values()].find((party) => party.id === orgId);
  }

  private currency(token: unknown): Currency | null {
    return this.ctx.chain.currencyOf(String(token));
  }

  // ------------------------------------------------------------------ what each event means

  private readonly handlers: Record<string, Handler> = {
    // ---- accounts
    AccountCreated: async (group, { account }) => {
      const party = group.parties.get(lower(account));
      if (!party) return;
      await group.tx.query('UPDATE organizations SET opened_tx = $2, opened_block = $3 WHERE id = $1', [
        party.id,
        group.txHash,
        group.blockNumber,
      ]);
      await this.log(group, 'account.created', party, ['organization', party.id], { account: party.account });
    },

    SignerSet: async (group, { signerId, kind, x, y, roles }, event) => {
      const party = group.parties.get(event.address);
      if (!party) return;
      const active = Number(roles) > 0;
      await group.tx.query(
        `INSERT INTO signers (org_id, signer_id, kind, label, x, y, roles, status, created_at)
         VALUES ($1, $2, $3, 'Added outside Payvoy', $4, $5, $6, $7, $8)
         ON CONFLICT (org_id, signer_id) DO UPDATE SET roles = EXCLUDED.roles, status = EXCLUDED.status`,
        [
          party.id,
          signerId,
          Number(kind) === 1 ? 'passkey' : 'wallet',
          x,
          y,
          Number(roles),
          active ? 'active' : 'removed',
          group.at,
        ],
      );
      await this.rulesChanged(group, party);
      if (group.order)
        await this.setting(group, party, active ? 'Signer set' : 'Signer removed', { signerId });
    },

    PolicySet: async (group, { adminApprovals, newPayeeApprovals, payeeDelay, tiers }, event) => {
      const party = group.parties.get(event.address);
      if (!party) return;
      const policy = {
        adminApprovals: Number(adminApprovals),
        newPayeeApprovals: Number(newPayeeApprovals),
        payeeDelay: Number(payeeDelay),
        tiers: (tiers as { upTo: bigint; approvals: number }[]).map(tierFromChain),
      };
      await group.tx.query('UPDATE organizations SET policy = $2 WHERE id = $1', [
        party.id,
        JSON.stringify(policy),
      ]);
      await this.rulesChanged(group, party);
      if (group.order) await this.setting(group, party, 'Approval rules');
    },

    PayeeSet: async (group, { payee, knownFrom }, event) => {
      const party = group.parties.get(event.address);
      if (!party) return;
      const known = Number(knownFrom) > 0;
      // The address book follows the contract: an address it forgets leaves the list, one it learns is in there.
      await group.tx.query(
        `UPDATE payees SET known_from = $3, archived_at = CASE WHEN $3::timestamptz IS NULL THEN $4::timestamptz END
         WHERE org_id = $1 AND address = $2`,
        [party.id, lower(payee), known ? day(knownFrom) : null, group.at],
      );
      await this.log(group, 'payee.changed', party, ['payee', lower(payee)], {
        change: known ? 'Added to the address book' : 'Removed from the address book',
      });
    },

    MandateSet: async (group, { agent, perPayment, perPeriod, period, expiresAt }, event) => {
      const party = group.parties.get(event.address);
      if (!party) return;
      const active = Number(perPayment) > 0;
      const row = active
        ? await one<{ id: string }>(
            group.tx,
            `UPDATE agents SET status = 'active', per_payment = $3, per_period = $4, period_seconds = $5,
               expires_at = $6, spent = 0, period_start = $7 WHERE org_id = $1 AND address = $2 RETURNING id`,
            [
              party.id,
              lower(agent),
              Number(perPayment),
              Number(perPeriod),
              Number(period),
              day(expiresAt),
              group.at,
            ],
          )
        : await one<{ id: string }>(
            group.tx,
            `UPDATE agents SET status = 'ended' WHERE org_id = $1 AND address = $2 RETURNING id`,
            [party.id, lower(agent)],
          );
      if (!row) return;
      await this.log(group, 'agent.changed', party, ['agent', row.id], {
        change: active ? 'Mandate given' : 'Mandate ended',
      });
    },

    AutoConvertSet: async (group, { token, into, keep, maxSpreadBps }, event) => {
      const party = group.parties.get(event.address);
      const currency = this.currency(token);
      if (!party || !currency) return;
      const target = same(into, ZERO_ADDRESS) ? null : this.currency(into);
      if (target) {
        await group.tx.query(
          `INSERT INTO convert_rules (org_id, currency, into_currency, keep, max_spread_bps, since)
           VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (org_id, currency) DO UPDATE SET
             into_currency = EXCLUDED.into_currency, keep = EXCLUDED.keep, max_spread_bps = EXCLUDED.max_spread_bps,
             since = EXCLUDED.since`,
          [party.id, currency, target, Number(keep), Number(maxSpreadBps), group.at],
        );
      } else {
        await group.tx.query('DELETE FROM convert_rules WHERE org_id = $1 AND currency = $2', [
          party.id,
          currency,
        ]);
      }
      await this.setting(group, party, 'Conversion rule');
    },

    GuardianSet: async (group, { guardian, delay }, event) => {
      const party = group.parties.get(event.address);
      if (!party) return;
      const none = same(guardian, ZERO_ADDRESS);
      await group.tx.query(
        'UPDATE organizations SET guardian = $2, guardian_delay = $3, recovery = NULL WHERE id = $1',
        [party.id, none ? null : lower(guardian), none ? null : Number(delay)],
      );
      await this.setting(group, party, 'Recovery contact');
    },

    RecoveryStarted: async (group, { signerId, kind, x, y, readyAt }, event) => {
      const party = group.parties.get(event.address);
      if (!party) return;
      await group.tx.query('UPDATE organizations SET recovery = $2 WHERE id = $1', [
        party.id,
        JSON.stringify({ signerId, kind: Number(kind), x, y, readyAt: fromSeconds(Number(readyAt)) }),
      ]);
      await this.setting(group, party, 'Recovery started');
    },
    RecoveryCancelled: (group, _args, event) => this.recoveryOver(group, event, 'Recovery stopped'),
    RecoveryFinished: (group, _args, event) => this.recoveryOver(group, event, 'Recovery finished'),

    // The coins have an event of the same name for frozen holders; those come from other addresses.
    FrozenSet: async (group, { frozen }, event) => {
      const party = group.parties.get(event.address);
      if (!party) return;
      await group.tx.query('UPDATE organizations SET frozen = $2 WHERE id = $1', [party.id, frozen]);
      await this.log(group, 'account.frozen', party, ['organization', party.id], { frozen: Boolean(frozen) });
    },

    // ---- orders
    OrderExecuted: (group, { orderHash, signerIds }) =>
      this.orderDone(group, orderHash, (signerIds as Hex[]).length),

    AgentPaid: async (group, { agent, orderHash, spentInPeriod }, event) => {
      const party = group.parties.get(event.address);
      await group.tx.query(
        `UPDATE agents SET spent = $3, period_start = CASE
           WHEN $4::timestamptz >= period_start + make_interval(secs => period_seconds) THEN $4::timestamptz
           ELSE period_start END WHERE org_id = $1 AND address = $2`,
        [party?.id ?? null, lower(agent), Number(spentInPeriod), group.at],
      );
      await this.orderDone(group, orderHash, 0);
    },

    OrderStopped: async (group, { orderHash }, event) => {
      const order = await one<{ id: string; reference: string }>(
        group.tx,
        'SELECT id, reference FROM orders WHERE hash = $1',
        [orderHash],
      );
      if (!order) return;
      const company = group.parties.get(event.address);
      const { rows: withdrawn } = await group.tx.query(
        `UPDATE orders SET status = 'cancelled', updated_at = $2 WHERE id = $1 AND status NOT IN ('done', 'cancelled')
         RETURNING id`,
        [order.id, group.at],
      );
      if (withdrawn.length) {
        await this.log(group, 'order.cancelled', company, ['order', order.id], {
          reference: order.reference,
        });
      }
      await group.tx.query(
        `UPDATE bills SET status = 'open', order_id = NULL WHERE order_id = $1 AND status <> 'paid'`,
        [order.id],
      );
      const run = await one<{ id: string; reference: string }>(
        group.tx,
        `UPDATE pay_runs SET status = CASE WHEN status IN ('paying', 'incomplete') THEN 'stopped' ELSE 'cancelled' END,
           finished_at = $2 WHERE order_id = $1 AND status IN ('awaiting_approval', 'scheduled', 'paying', 'incomplete')
         RETURNING id, reference`,
        [order.id, group.at],
      );
      if (run) await this.log(group, 'run.stopped', company, ['run', run.id], { reference: run.reference });
    },

    PaymentMade: (group, { receiptId }) =>
      this.settleBills(group, group.order?.links.billIds ?? [], receiptId),

    // ---- pay runs
    PayRunStarted: async (group, { runId, lineCount }, event) => {
      const run = await one<{ id: string; reference: string }>(
        group.tx,
        `UPDATE pay_runs r SET status = 'paying' FROM orders o WHERE o.id = r.order_id AND o.hash = $1
         RETURNING r.id, r.reference`,
        [runId],
      );
      if (!run) return;
      await this.log(group, 'run.started', group.parties.get(event.address), ['run', run.id], {
        reference: run.reference,
        lines: Number(lineCount),
      });
    },

    PayLinePaid: async (group, { runId, index, receiptId }) => {
      const line = await one<{ bill_id: string | null }>(
        group.tx,
        `UPDATE pay_lines l SET status = 'paid', error = NULL, receipt_id = $3, tx_hash = $4, paid_at = $5
         FROM pay_runs r JOIN orders o ON o.id = r.order_id WHERE l.run_id = r.id AND o.hash = $1 AND l.idx = $2
         RETURNING l.bill_id`,
        [runId, Number(index), receiptId, group.txHash, group.at],
      );
      if (line?.bill_id) await this.settleBills(group, [line.bill_id], receiptId);
    },

    PayLineFailed: async (group, { runId, index, reason }) => {
      await group.tx.query(
        `UPDATE pay_lines l SET status = 'failed', error = $3, attempts = attempts + 1
         FROM pay_runs r JOIN orders o ON o.id = r.order_id
         WHERE l.run_id = r.id AND o.hash = $1 AND l.idx = $2 AND l.status <> 'paid'`,
        [runId, Number(index), this.ctx.chain.explain(reason)],
      );
    },

    PayRunFinished: async (group, { runId }, event) => {
      const party = group.parties.get(event.address);
      const run = await one<{ id: string; reference: string; title: string }>(
        group.tx,
        `UPDATE pay_runs r SET status = 'paid', finished_at = $2 FROM orders o
         WHERE o.id = r.order_id AND o.hash = $1 RETURNING r.id, r.reference, r.title`,
        [runId, group.at],
      );
      if (!run || !party) return;
      await this.log(group, 'run.finished', party, ['run', run.id], { reference: run.reference });
      await this.webhooks.enqueue(group.tx, [party.id], 'run.finished', {
        reference: run.reference,
        title: run.title,
      });
    },

    // ---- invoices and receipts
    InvoiceIssued: async (group, { invoiceId }) => {
      const invoice = await one<{ id: string; org_id: string; customer_org_id: string | null }>(
        group.tx,
        `UPDATE invoices SET status = 'open', issued_tx = $2, issued_block = $3, issued_at = $4
         WHERE chain_id_hash = $1 AND status = 'draft' RETURNING id, org_id, customer_org_id`,
        [invoiceId, group.txHash, group.blockNumber, group.at],
      );
      if (!invoice) return;
      await this.invoiceLog(group, 'invoice.issued', invoice, invoiceId);
      if (!invoice.customer_org_id) return;
      // A customer on Payvoy finds the invoice among its bills, without email and without typing anything.
      await invoiceToBill(group.tx, {
        invoiceId: invoice.id,
        orgId: invoice.customer_org_id,
        at: group.at,
      });
    },

    InvoicePaid: async (group, { invoiceId, paid }) => {
      const invoice = await one<{ id: string; org_id: string; number: string; currency: Currency }>(
        group.tx,
        `UPDATE invoices SET status = 'paid', paid_at = $2 WHERE chain_id_hash = $1
         RETURNING id, org_id, number, currency`,
        [invoiceId, group.at],
      );
      if (!invoice) return;
      await group.tx.query(
        `UPDATE bills SET status = 'paid', paid_at = $2 WHERE invoice_id = $1 AND status <> 'paid'`,
        [invoice.id, group.at],
      );
      await this.invoiceLog(group, 'invoice.paid', invoice, invoiceId);
      await this.webhooks.enqueue(group.tx, [invoice.org_id], 'invoice.paid', {
        number: invoice.number,
        paid: Number(paid),
        currency: invoice.currency,
      });
    },

    InvoiceCancelled: async (group, { invoiceId }) => {
      const invoice = await one<{ id: string; org_id: string }>(
        group.tx,
        `UPDATE invoices SET status = 'cancelled' WHERE chain_id_hash = $1 RETURNING id, org_id`,
        [invoiceId],
      );
      if (!invoice) return;
      await group.tx.query(
        `UPDATE bills SET status = 'dismissed', warnings = warnings || '["The supplier cancelled this invoice."]'::jsonb
         WHERE invoice_id = $1 AND status <> 'paid'`,
        [invoice.id],
      );
      await this.invoiceLog(group, 'invoice.cancelled', invoice, invoiceId);
    },

    ReceiptIssued: (group, _args, event) => this.receipt(group, event),

    // ---- money moving
    Transfer: async (group, { from, to, value }, event) => {
      const currency = this.currency(event.address);
      if (!currency || value === 0n) return;
      for (const [own, other, sign] of [
        [lower(from), lower(to), -1],
        [lower(to), lower(from), 1],
      ] as const) {
        const party = group.parties.get(own);
        if (party) await this.books.enter(group, event, party, currency, Number(value) * sign, other);
      }
      // Money at an invoice's own address waits there until somebody passes it on; the keeper does.
      await group.tx.query(
        `UPDATE invoices SET to_collect = CASE WHEN pay_address = $1
           THEN array_append(array_remove(to_collect, $3), $3) ELSE array_remove(to_collect, $3) END
         WHERE pay_address IN ($1, $2)`,
        [lower(to), lower(from), currency],
      );
    },

    Converted: async (group, args, event) => {
      const taker = group.parties.get(lower(args.taker));
      const maker = group.parties.get(lower(args.maker));
      const [sell, buy] = [this.currency(args.sellToken), this.currency(args.buyToken)];
      if (!sell || !buy) return;
      const row = await one<{ id: string }>(
        group.tx,
        `INSERT INTO conversions (org_id, maker_org_id, order_id, reason, sell_currency, sell_amount, buy_currency,
           buy_amount, fair_amount, tx_hash, block_number, log_index, at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
        [
          taker?.id ?? null,
          maker?.id ?? null,
          group.order?.id ?? null,
          await this.conversionReason(group, taker, buy),
          sell,
          Number(args.sellAmount),
          buy,
          Number(args.buyAmount),
          Number(args.referenceAmount),
          group.txHash,
          group.blockNumber,
          event.logIndex,
          group.at,
        ],
      );
      await this.log(group, 'conversion.settled', maker, ['conversion', row!.id], {
        sold: formatMoney(Number(args.sellAmount), sell),
        bought: formatMoney(Number(args.buyAmount), buy),
      });
    },

    AnswerUpdated: async (group, { current, updatedAt }, event) => {
      const coin = this.ctx.chain.info.coins.find((entry) => entry.feed === event.address);
      if (!coin) return;
      await group.tx.query(
        `INSERT INTO fx_rates (currency, at, price) VALUES ($1, $2, $3)
         ON CONFLICT (currency, at) DO UPDATE SET price = EXCLUDED.price`,
        [coin.currency, day(updatedAt), Number(current)],
      );
    },

    // ---- escrow
    DealOpened: async (group, { dealId }) => {
      await group.tx.query('UPDATE deals SET opened_tx = $2 WHERE deal_hash = $1', [dealId, group.txHash]);
    },

    DealAgreed: async (group, { dealId, party: address }) => {
      const party = group.parties.get(lower(address));
      const deal = await one<DealRow>(
        group.tx,
        `UPDATE deals SET buyer_agreed = buyer_agreed OR buyer_org_id = $2, seller_agreed = seller_agreed OR seller_org_id = $2
         WHERE deal_hash = $1 RETURNING *`,
        [dealId, party?.id ?? null],
      );
      if (!deal) return;
      if (deal.buyer_agreed && deal.seller_agreed) {
        await group.tx.query(`UPDATE deals SET status = 'active' WHERE id = $1 AND status = 'proposed'`, [
          deal.id,
        ]);
      }
      await this.log(group, 'deal.agreed', party, ['deal', deal.id], {
        reference: deal.reference,
        side: party?.id === deal.buyer_org_id ? 'buyer' : 'seller',
      });
    },

    DealClosed: async (group, { dealId, by }) => {
      const deal = await one<DealRow>(
        group.tx,
        `UPDATE deals SET status = 'closed' WHERE deal_hash = $1 RETURNING *`,
        [dealId],
      );
      if (!deal) return;
      const party = group.parties.get(lower(by));
      await this.log(group, 'deal.closed', party, ['deal', deal.id], {
        reference: deal.reference,
        side: party?.id === deal.buyer_org_id ? 'buyer' : 'seller',
      });
    },

    MilestoneFunded: async (group, args) => {
      await this.milestone(group, args, 'milestone.funded', `status = 'funded', funded_tx = $3`, [
        group.txHash,
      ]);
    },
    MilestoneSubmitted: async (group, args) => {
      const change = `status = 'submitted', delivered = true, deadline = $3, ${NO_OFFER}`;
      await this.milestone(
        group,
        args,
        'milestone.submitted',
        change,
        [day(args.reviewUntil)],
        args.evidenceHash,
      );
    },
    ChangesRequested: async (group, args) => {
      const change = `status = 'funded', deadline = NULL, due_at = $3, ${NO_OFFER}`;
      await this.milestone(group, args, 'milestone.returned', change, [day(args.dueAt)], args.reasonHash);
    },
    MilestoneExtended: async (group, args) => {
      await this.milestone(group, args, 'milestone.extended', 'due_at = $3', [day(args.dueAt)]);
    },
    MilestoneDisputed: async (group, args) => {
      const change = `status = 'disputed', deadline = $3, ${NO_OFFER}`;
      await this.milestone(group, args, 'milestone.disputed', change, [day(args.decideBy)], args.reasonHash);
    },
    SplitProposed: async (group, args) => {
      const proposer = group.parties.get(lower(args.by))?.id ?? null;
      const change = 'proposer_org_id = $3, proposed_bps = $4';
      await this.milestone(group, args, 'milestone.offered', change, [proposer, Number(args.sellerBps)]);
    },
    MilestoneSettled: async (group, args) => {
      const deal = await this.milestone(
        group,
        args,
        'milestone.settled',
        `status = 'settled', outcome = $3, to_seller = $4, to_buyer = $5, to_arbiter = $6, deadline = NULL,
         settled_tx = $7, settled_at = $8, ${NO_OFFER}`,
        [
          outcomeOf(args),
          Number(args.toSeller),
          Number(args.toBuyer),
          Number(args.toArbiter),
          group.txHash,
          group.at,
        ],
        args.decisionHash,
      );
      if (!deal) return;
      await group.tx.query(
        `UPDATE deals SET status = 'completed' WHERE id = $1 AND status = 'active'
           AND NOT EXISTS (SELECT 1 FROM deal_milestones m WHERE m.deal_id = $1 AND m.status <> 'settled')`,
        [deal.id],
      );
    },
    PayoutHeld: async (group, { token, party, amount }) => {
      const currency = this.currency(token);
      if (!currency) return;
      await group.tx.query(
        `INSERT INTO held_payouts (party, currency, amount, since) VALUES ($1, $2, $3, $4)
         ON CONFLICT (party, currency) DO UPDATE SET amount = held_payouts.amount + EXCLUDED.amount`,
        [lower(party), currency, Number(amount), group.at],
      );
    },
    PayoutClaimed: async (group, { token, party }) => {
      await group.tx.query('UPDATE held_payouts SET amount = 0 WHERE party = $1 AND currency = $2', [
        lower(party),
        this.currency(token),
      ]);
    },
  };

  // ------------------------------------------------------------------ shared steps

  private setting(group: Group, party: Party, change: string, more: JsonObject = {}) {
    return this.log(group, 'account.changed', party, ['organization', party.id], { change, ...more });
  }

  /** Open orders are counted again after this: see `OrderService.recount`. */
  private async rulesChanged(group: Group, party: Party): Promise<void> {
    await group.tx.query('UPDATE organizations SET rules_version = rules_version + 1 WHERE id = $1', [
      party.id,
    ]);
  }

  private async recoveryOver(group: Group, event: ChainEvent, change: string): Promise<void> {
    const party = group.parties.get(event.address);
    if (!party) return;
    await group.tx.query('UPDATE organizations SET recovery = NULL WHERE id = $1', [party.id]);
    await this.setting(group, party, change);
  }

  private invoiceLog(
    group: Group,
    type: HistoryEventType,
    invoice: { id: string; org_id: string },
    invoiceId: unknown,
  ) {
    return this.log(group, type, this.byId(group, invoice.org_id), ['invoice', invoice.id], {
      invoiceId: String(invoiceId),
    });
  }

  private async orderDone(group: Group, hash: unknown, approvals: number): Promise<void> {
    const order = await one<OrderRow>(
      group.tx,
      `UPDATE orders SET status = 'done', error = NULL, tx_hash = $2, block_number = $3, executed_at = $4, updated_at = $4
       WHERE hash = $1 AND status <> 'done' RETURNING *`,
      [hash, group.txHash, group.blockNumber, group.at],
    );
    if (!order) return;
    await this.log(group, 'order.executed', this.byId(group, order.org_id), ['order', order.id], {
      reference: order.reference,
      approvals,
    });
    if (order.kind === 'invoice' || order.kind === 'invoice_cancellation') return;
    await this.webhooks.enqueue(group.tx, [order.org_id], 'order.done', {
      reference: order.reference,
      title: order.title,
      txHash: group.txHash,
    });
  }

  /** A bill is paid when its payment arrived, or, for a Payvoy invoice, when the invoice is covered in full. */
  private async settleBills(group: Group, ids: string[], receiptId: unknown): Promise<void> {
    if (!ids.length) return;
    await group.tx.query(
      `UPDATE bills b SET receipt_id = $1, paid_at = $2, status = CASE WHEN b.invoice_id IS NULL
           OR EXISTS (SELECT 1 FROM invoices i WHERE i.id = b.invoice_id AND i.status = 'paid') THEN 'paid' ELSE 'open' END
       WHERE b.id = ANY($3::uuid[])`,
      [receiptId, group.at, ids],
    );
  }

  private async receipt(group: Group, event: ChainEvent): Promise<void> {
    const { tx, parties, at } = group;
    const receipt = readReceipt(event);
    const currency = this.currency(receipt.token);
    if (!currency) return;
    const payer = parties.get(receipt.payer);
    const payee = parties.get(receipt.payee);
    await tx.query(
      `INSERT INTO receipts (receipt_id, number, payer, payee, currency, token, amount, fee, invoice_hash, memo, paid_at,
         tx_hash, block_number, payer_org_id, payee_org_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) ON CONFLICT DO NOTHING`,
      [
        receipt.receiptId,
        receipt.number,
        receipt.payer,
        receipt.payee,
        currency,
        receipt.token,
        receipt.amount,
        receipt.fee,
        receipt.invoiceId,
        receipt.memo,
        day(receipt.paidAt),
        group.txHash,
        group.blockNumber,
        payer?.id ?? null,
        payee?.id ?? null,
      ],
    );
    if (receipt.invoiceId !== ZERO_HASH) {
      await tx.query(
        `UPDATE invoices SET paid = paid + $2, status = CASE WHEN status = 'open' THEN 'part_paid' ELSE status END
         WHERE chain_id_hash = $1`,
        [receipt.invoiceId, receipt.amount],
      );
    }
    if (payer) {
      const about = await this.books.about(group, receipt);
      const rate = await one<{ price: number }>(
        tx,
        'SELECT price FROM fx_rates WHERE currency = $1 AND at <= $2 ORDER BY at DESC LIMIT 1',
        [currency, at],
      );
      await this.compliance.travelRule(tx, {
        receiptId: receipt.receiptId,
        orgId: payer.id,
        payee: receipt.payee,
        payeeOrgId: payee?.id ?? null,
        payeeName: payee ? null : await this.books.typedName(group, payer.id, receipt.payee),
        amount: receipt.amount,
        currency,
        valueUsd: usdMicros(receipt.amount, rate?.price ?? 0),
        reference: about.reference ?? '',
        at,
      });
    }
    if (payee) {
      await this.webhooks.enqueue(tx, [payee.id], 'payment.received', {
        receiptId: receipt.receiptId,
        amount: receipt.amount,
        currency,
        from: payer?.name ?? receipt.payer,
        txHash: group.txHash,
      });
    }
  }

  private async conversionReason(group: Group, taker: Party | undefined, buy: Currency): Promise<string> {
    if (group.order) return group.order.kind === 'conversion' ? 'conversion' : 'payment';
    // Two kinds of conversion need no order of their own: a pay run getting the coins it pays with, and a standing rule.
    const run = await one(
      group.tx,
      `SELECT 1 FROM pay_runs r JOIN pay_lines l ON l.run_id = r.id
       WHERE r.org_id = $1 AND r.status = 'paying' AND l.currency = $2 AND l.status <> 'paid' LIMIT 1`,
      [taker?.id ?? null, buy],
    );
    return run ? 'payroll' : 'rule';
  }

  /** Writes what happened to a milestone. `change` is SQL from this file; its values start at $3. */
  private async milestone(
    group: Group,
    args: Args,
    type: HistoryEventType,
    change: string,
    values: unknown[],
    documentHash: Hex = ZERO_HASH,
  ): Promise<DealRow | null> {
    const { tx } = group;
    const deal = await one<DealRow>(tx, 'SELECT * FROM deals WHERE deal_hash = $1', [args.dealId]);
    if (!deal) return null;
    const index = Number(args.index);
    await tx.query(`UPDATE deal_milestones SET ${change} WHERE deal_id = $1 AND idx = $2`, [
      deal.id,
      index,
      ...values,
    ]);
    if (documentHash !== ZERO_HASH) {
      await tx.query('UPDATE deal_documents SET tx_hash = $3 WHERE deal_id = $1 AND hash = $2', [
        deal.id,
        documentHash,
        group.txHash,
      ]);
    }
    const settled = type === 'milestone.settled';
    const arbiter = settled && outcomeOf(args) === 'arbiter_decided';
    const by = args.by
      ? group.parties.get(lower(args.by))
      : this.byId(group, arbiter ? deal.arbiter_org_id : group.order?.org_id);
    await this.log(group, type, by, ['deal', deal.id], {
      reference: deal.reference,
      milestone: index + 1,
      ...(settled ? { outcome: outcomeOf(args) } : {}),
    });
    await this.webhooks.enqueue(tx, [deal.buyer_org_id, deal.seller_org_id], 'milestone.changed', {
      deal: deal.reference,
      milestone: index + 1,
      event: type,
    });
    return deal;
  }
}

/** Whenever a milestone moves on, an offer to split it lapses. */
const NO_OFFER = 'proposer_org_id = NULL, proposed_bps = NULL';
const outcomeOf = (args: Args) => OUTCOME_BY_CHAIN[Number(args.outcome)] ?? 'none';

function byTransaction(events: ChainEvent[]): ChainEvent[][] {
  const groups: ChainEvent[][] = [];
  for (const event of events) {
    const last = groups[groups.length - 1];
    if (last?.[0]!.txHash === event.txHash) last.push(event);
    else groups.push([event]);
  }
  return groups;
}
