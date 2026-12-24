import {
  formatMoney,
  LEDGER_KINDS,
  memoText,
  receiptIdOf,
  usdMicros,
  writeCamt053,
  type Currency,
  type Hex,
  type LedgerKind,
  type ReceiptData,
} from '@payvoy/core';
import { ChainRejection, explorerTxUrl, quoteForChain } from '../chain/index.js';
import type { Actor } from '../domain.js';
import { AppError, badRequest, notFound } from '../lib/errors.js';
import type { FxRequest, FxService } from './fx.js';
import type { OrderRow, OrderService } from './orders.js';
import type { OrganizationService } from './organizations.js';
import { iso, many, one, requireAdmin, requireKind, toCsv, type Context, type Page } from './util.js';

/** What one spreadsheet holds. Leaving something out without a word would make the books wrong. */
const MAX_ROWS = 50_000;

interface EntryRow {
  id: string;
  currency: Currency;
  amount: number;
  kind: LedgerKind;
  counterparty: Hex;
  counterparty_name: string | null;
  reference: string | null;
  details: string | null;
  order_id: string | null;
  receipt_id: Hex | null;
  tx_hash: string;
  block_number: number;
  log_index: number;
  at: Date;
}

interface ReceiptRow {
  receipt_id: Hex;
  number: number;
  payer: Hex;
  payee: Hex;
  currency: Currency;
  token: Hex;
  amount: number;
  fee: number;
  invoice_hash: Hex;
  memo: Hex;
  paid_at: Date;
  tx_hash: string;
  block_number: number;
  payer_org_id: string | null;
  payee_org_id: string | null;
}

export interface EntryFilter {
  currency?: Currency;
  kind?: LedgerKind;
  from?: string;
  to?: string;
  search?: string;
}

export interface RuleInput {
  currency: Currency;
  /** Empty ends the rule. */
  into: Currency | null;
  keep: number;
  maxSpreadBps: number;
}

/** Balances, statements and receipts: the account as a bookkeeper wants to see it, and the proof that it is true. */
export class LedgerService {
  constructor(
    private readonly ctx: Context,
    private readonly organizations: OrganizationService,
    private readonly orders: OrderService,
    private readonly fx: FxService,
  ) {}

  // ------------------------------------------------------------------ balances

  /** What the account holds, read from the coins themselves and not from Payvoy's books. */
  async balances(actor: Actor) {
    const { chain } = this.ctx;
    const { account, currency: home } = await this.organizations.row(actor.orgId);
    const prices = await this.fx.prices();
    const homePrice = prices.get(home)?.price ?? 0;
    const approved = await many<Pick<OrderRow, 'kind' | 'message'>>(
      this.ctx.db,
      `SELECT kind, message FROM orders WHERE org_id = $1 AND status IN ('scheduled', 'executing')`,
      [actor.orgId],
    );
    const planned = approved.flatMap((order) => this.orders.takes(order));
    const accounts = await Promise.all(
      chain.info.coins.map(async ({ currency, symbol, name, address }) => {
        const amount = account ? await chain.balance(currency, account) : 0;
        const usd = usdMicros(amount, prices.get(currency)?.price ?? 0);
        return {
          currency,
          coin: { symbol, name, address },
          amount,
          /** Approved, but not sent yet: it is spoken for. */
          planned: planned.reduce((sum, entry) => sum + (entry.currency === currency ? entry.amount : 0), 0),
          usd,
          inHome: homePrice ? Math.round((usd * 1e8) / homePrice) : null,
        };
      }),
    );
    const usd = accounts.reduce((sum, entry) => sum + entry.usd, 0);
    return {
      account,
      home,
      totalUsd: usd,
      totalHome: homePrice ? Math.round((usd * 1e8) / homePrice) : null,
      accounts: accounts.sort((a, b) => b.usd - a.usd || a.currency.localeCompare(b.currency)),
      rules: await this.rules(actor),
    };
  }

  // ------------------------------------------------------------------ entries and statements

  private entry(row: EntryRow) {
    return {
      id: row.id,
      currency: row.currency,
      amount: row.amount,
      kind: row.kind,
      kindLabel: LEDGER_KINDS[row.kind],
      counterparty: { address: row.counterparty, name: row.counterparty_name },
      reference: row.reference,
      details: row.details,
      orderId: row.order_id,
      receiptId: row.receipt_id,
      txHash: row.tx_hash,
      blockNumber: row.block_number,
      explorerUrl: explorerTxUrl(this.ctx.chain.info, row.tx_hash),
      at: iso(row.at),
    };
  }

  async entries(actor: Actor, page: Page, filter: EntryFilter = {}) {
    const rows = await many<EntryRow>(
      this.ctx.db,
      `SELECT * FROM ledger_entries WHERE org_id = $1 AND ($2::text IS NULL OR currency = $2) AND ($3::text IS NULL OR kind = $3)
         AND ($4::date IS NULL OR at >= $4::date) AND ($5::date IS NULL OR at < $5::date + 1)
         AND ($6::text IS NULL OR concat_ws(' ', counterparty_name, reference, details, counterparty) ILIKE '%' || $6 || '%')
       ORDER BY block_number DESC, log_index DESC, amount LIMIT $7 OFFSET $8`,
      [
        actor.orgId,
        filter.currency ?? null,
        filter.kind ?? null,
        filter.from ?? null,
        filter.to ?? null,
        filter.search?.trim().replace(/[\\%_]/g, '\\$&') || null,
        page.limit,
        page.offset,
      ],
    );
    return rows.map((row) => this.entry(row));
  }

  /** One currency over a period: opening balance, every movement, closing balance. */
  async statement(actor: Actor, input: { currency: Currency; from: string; to: string }) {
    const { currency, from, to } = input;
    if (to < from) throw badRequest('The end of the period is before its start.');
    const { chain, db, clock } = this.ctx;
    const org = await this.organizations.row(actor.orgId);
    if (!org.account) throw badRequest('This organisation has no account yet.');
    const before = await one<{ sum: number }>(
      db,
      `SELECT COALESCE(sum(amount), 0)::bigint AS sum FROM ledger_entries WHERE org_id = $1 AND currency = $2 AND at < $3::date`,
      [org.id, currency, from],
    );
    const rows = await many<EntryRow>(
      db,
      `SELECT * FROM ledger_entries WHERE org_id = $1 AND currency = $2 AND at >= $3::date AND at < $4::date + 1
       ORDER BY block_number, log_index, amount`,
      [org.id, currency, from, to],
    );
    const opening = before!.sum;
    let balance = opening;
    const entries = rows.map((row) => ({ ...this.entry(row), balance: (balance += row.amount) }));
    // Adding up every line ever booked has to give exactly what the coin contract says the account holds.
    const booked = await one<{ sum: number }>(
      db,
      'SELECT COALESCE(sum(amount), 0)::bigint AS sum FROM ledger_entries WHERE org_id = $1 AND currency = $2',
      [org.id, currency],
    );
    const onChain = await chain.balance(currency, org.account);
    return {
      owner: org.name,
      account: org.account,
      currency,
      coin: chain.coin(currency).symbol,
      from,
      to,
      opening,
      closing: balance,
      incoming: entries.reduce((sum, entry) => sum + Math.max(entry.amount, 0), 0),
      outgoing: entries.reduce((sum, entry) => sum + Math.min(entry.amount, 0), 0),
      entries,
      check: { booked: booked!.sum, onChain, matches: booked!.sum === onChain, at: iso(clock.now()) },
    };
  }

  /** The statement as the file banks send to accounting systems (ISO 20022 camt.053). */
  async camt053(actor: Actor, input: { currency: Currency; from: string; to: string }) {
    const statement = await this.statement(actor, input);
    const { currency, from, to, owner, account, opening, closing } = statement;
    const content = writeCamt053({
      id: `PV-${currency}-${from.replaceAll('-', '')}-${to.replaceAll('-', '')}`,
      createdAt: this.ctx.clock.now().toISOString(),
      from: `${from}T00:00:00Z`,
      to: `${to}T23:59:59Z`,
      owner,
      address: account,
      currency,
      opening,
      closing,
      entries: statement.entries.map((entry) => ({
        id: `${entry.blockNumber}-${entry.id.slice(0, 8)}`,
        at: entry.at,
        amount: entry.amount,
        counterparty: entry.counterparty.name ?? entry.counterparty.address,
        reference: entry.reference,
        details: entry.details ?? entry.kindLabel,
        kind: entry.kind,
        txHash: entry.txHash,
        blockNumber: entry.blockNumber,
      })),
    });
    return { name: `payvoy-${currency}-${from}-${to}.camt053.xml`, content };
  }

  async csv(actor: Actor, filter: EntryFilter) {
    const rows = await this.entries(actor, { limit: MAX_ROWS + 1, offset: 0 }, filter);
    if (rows.length > MAX_ROWS) {
      throw badRequest(
        `There are more than ${MAX_ROWS.toLocaleString('en')} movements. Choose a shorter period.`,
      );
    }
    return {
      name: `payvoy-entries-${this.ctx.clock.now().toISOString().slice(0, 10)}.csv`,
      content: toCsv(
        [
          'time',
          'type',
          'currency',
          'amount',
          'counterparty',
          'address',
          'reference',
          'details',
          'receipt',
          'transaction',
          'block',
        ],
        rows.map((row) => [
          row.at,
          row.kindLabel,
          row.currency,
          row.amount / 1e6,
          row.counterparty.name,
          row.counterparty.address,
          row.reference,
          row.details,
          row.receiptId,
          row.txHash,
          row.blockNumber,
        ]),
      ),
    };
  }

  // ------------------------------------------------------------------ receipts

  /** A receipt the way it stands on the chain. It holds no names; the reference is an opaque code. */
  private receiptView(row: ReceiptRow) {
    const { info } = this.ctx.chain;
    return {
      receiptId: row.receipt_id,
      number: row.number,
      payer: row.payer,
      payee: row.payee,
      token: row.token,
      currency: row.currency,
      coin: this.ctx.chain.coin(row.currency).symbol,
      amount: row.amount,
      fee: row.fee,
      invoiceId: row.invoice_hash,
      memo: row.memo,
      reference: memoText(row.memo),
      paidAt: iso(row.paid_at),
      txHash: row.tx_hash,
      blockNumber: row.block_number,
      explorerUrl: explorerTxUrl(info, row.tx_hash),
      chain: { chainId: info.chainId, network: info.network, settlement: info.contracts.settlement },
    };
  }

  async receipts(actor: Actor, page: Page, direction?: 'in' | 'out') {
    const rows = await many<
      ReceiptRow & { payer_name: string | null; payee_name: string | null; details: string | null }
    >(
      this.ctx.db,
      `SELECT r.*, e.details, CASE WHEN r.payer_org_id = $1 THEN e.counterparty_name END AS payee_name,
         CASE WHEN r.payer_org_id IS DISTINCT FROM $1 THEN e.counterparty_name END AS payer_name
       FROM receipts r LEFT JOIN LATERAL (SELECT counterparty_name, details FROM ledger_entries l
         WHERE l.org_id = $1 AND l.receipt_id = r.receipt_id AND l.kind <> 'fee' LIMIT 1) e ON true
       WHERE ($2::text IS DISTINCT FROM 'in' AND r.payer_org_id = $1) OR ($2::text IS DISTINCT FROM 'out' AND r.payee_org_id = $1)
       ORDER BY r.number DESC LIMIT $3 OFFSET $4`,
      [actor.orgId, direction ?? null, page.limit, page.offset],
    );
    return rows.map((row) => ({
      ...this.receiptView(row),
      direction: row.payer_org_id === actor.orgId ? ('out' as const) : ('in' as const),
      counterparty: row.payer_org_id === actor.orgId ? row.payee_name : row.payer_name,
      details: row.details,
    }));
  }

  /** One receipt with a fresh check against the settlement contract. Open to anyone who has its number. */
  async receipt(receiptId: Hex) {
    const row = await one<ReceiptRow>(this.ctx.db, 'SELECT * FROM receipts WHERE receipt_id = $1', [
      receiptId,
    ]);
    if (!row) throw notFound('Receipt');
    const view = this.receiptView(row);
    return { ...view, check: await this.checkReceipt({ ...receiptData(row), receiptId }) };
  }

  /** Works out the id of the given data and asks the contract whether it issued a receipt with that id, and when. */
  async checkReceipt(input: ReceiptData & { receiptId?: Hex }) {
    const { chain } = this.ctx;
    const computed = receiptIdOf(chain.info.chainId, chain.info.contracts.settlement, input);
    const block = Number(await chain.read<bigint>('settlement', 'receiptBlock', [computed]));
    return {
      receiptId: computed,
      matchesId: input.receiptId ? computed === input.receiptId.toLowerCase() : null,
      issued: block > 0,
      // The contract is open to every coin, so a real receipt can be about a worthless one with a familiar name.
      currency: chain.currencyOf(input.token),
      blockNumber: block || null,
      blockTime: block ? iso(new Date((await chain.blockTime(block)) * 1000)) : null,
    };
  }

  // ------------------------------------------------------------------ converting

  /** Turns part of a balance into another currency. */
  async convert(actor: Actor, input: FxRequest & { note?: string | null }) {
    requireKind(actor, 'company', 'person');
    const org = await this.organizations.withAccount(actor.orgId);
    const { chain } = this.ctx;
    const { sellAmount, minBuyAmount, offers } = await this.fx.preview(input);
    if (!offers.length || sellAmount === null || minBuyAmount === null) {
      throw badRequest('No liquidity provider can exchange this amount at the moment.');
    }
    const balance = await chain.balance(input.sell, org.account);
    if (balance < sellAmount) {
      throw badRequest(
        `This takes ${formatMoney(sellAmount, input.sell)}, and the account holds ${formatMoney(balance, input.sell)}.`,
      );
    }
    const sellToken = chain.coin(input.sell).address;
    const buyToken = chain.coin(input.buy).address;
    const twin = await one<{ reference: string }>(
      this.ctx.db,
      `SELECT reference FROM orders WHERE org_id = $1 AND kind = 'conversion' AND message ->> 'sellToken' = $2
         AND message ->> 'buyToken' = $3 AND status IN ('awaiting_approval', 'scheduled', 'executing')
       ORDER BY created_at DESC LIMIT 1`,
      [actor.orgId, sellToken, buyToken],
    );
    const order = await this.orders.create(actor, actor.orgId, {
      kind: 'conversion',
      message: { sellToken, buyToken, sellAmount, minBuyAmount },
      title: `Convert ${formatMoney(sellAmount, input.sell)} into ${input.buy}`,
      note: input.note ?? null,
      amount: sellAmount,
      currency: input.sell,
      counterpartyName: offers[0]!.provider,
      warnings: twin
        ? [
            `${twin.reference} exchanges ${input.sell} into ${input.buy} too, and has not been carried out yet. Make sure this is not the same exchange again.`,
          ]
        : [],
    });
    return this.orders.get(actor, order.id);
  }

  async rules(actor: Actor) {
    const rows = await many<{
      currency: Currency;
      into_currency: Currency;
      keep: number;
      max_spread_bps: number;
      since: Date;
    }>(this.ctx.db, 'SELECT * FROM convert_rules WHERE org_id = $1 ORDER BY currency', [actor.orgId]);
    return rows.map((row) => ({
      currency: row.currency,
      into: row.into_currency,
      keep: row.keep,
      maxSpreadBps: row.max_spread_bps,
      since: iso(row.since),
    }));
  }

  /** "Whatever arrives in US dollars becomes euros": a standing rule the account contract enforces by itself. */
  async setRule(actor: Actor, input: RuleInput) {
    requireKind(actor, 'company', 'person');
    requireAdmin(actor);
    if (input.into === input.currency) throw badRequest('Choose two different currencies.');
    const { currency, into } = input;
    const order = await this.orders.create(actor, actor.orgId, {
      kind: 'set_auto_convert',
      message: {
        token: this.fx.tokenOf(currency),
        into: this.fx.tokenOf(into),
        keep: into ? input.keep : 0,
        maxSpreadBps: into ? input.maxSpreadBps : 0,
      },
      title: into ? `Convert incoming ${currency} into ${into}` : `Stop converting ${currency}`,
    });
    return this.orders.get(actor, order.id);
  }

  /** The keeper's part: carries out standing rules. The contract refuses a rate worse than the rule allows. */
  async runRules(): Promise<number> {
    const { db, chain, log } = this.ctx;
    const rows = await many<{ account: Hex; currency: Currency; into_currency: Currency; keep: number }>(
      db,
      `SELECT o.account, r.currency, r.into_currency, r.keep FROM convert_rules r JOIN organizations o ON o.id = r.org_id
       WHERE o.status = 'active' AND NOT o.frozen`,
    );
    let done = 0;
    for (const rule of rows) {
      const extra = (await chain.balance(rule.currency, rule.account)) - rule.keep;
      if (extra < MIN_CONVERSION) continue;
      try {
        const { quote, signature } = await this.fx.quote(rule.account, {
          sell: rule.currency,
          buy: rule.into_currency,
          sellAmount: extra,
        });
        await chain.send({ account: rule.account }, 'autoConvert', [quoteForChain(quote), signature]);
        done++;
      } catch (error) {
        // No provider for this amount, or a rate the rule does not accept: the money stays and is tried again.
        if (!(error instanceof ChainRejection || error instanceof AppError)) throw error;
        log.info(
          { rule: `${rule.currency}-${rule.into_currency}`, reason: error.message },
          'A conversion rule waits',
        );
      }
    }
    if (done) await this.orders.sync();
    return done;
  }
}

/** Below one unit a conversion is not worth a transaction. */
const MIN_CONVERSION = 1_000_000;

const receiptData = (row: ReceiptRow): ReceiptData => ({
  payer: row.payer,
  payee: row.payee,
  token: row.token,
  amount: row.amount,
  fee: row.fee,
  invoiceId: row.invoice_hash,
  memo: row.memo,
  paidAt: Math.floor(row.paid_at.getTime() / 1000),
  number: row.number,
});
