import { randomBytes, randomUUID } from 'node:crypto';
import {
  addDays,
  dateOf,
  disclose,
  documentHash,
  endOfDay,
  fromSeconds,
  INVOICE_FIELD_LABELS,
  invoiceFields,
  invoiceIdOf,
  invoiceTotals,
  MAX_MICRO,
  newSeed,
  suggestTreatment,
  toSeconds,
  writeUbl,
  ZERO_ADDRESS,
  type Currency,
  type Hex,
  type InvoiceDocument,
  type InvoiceLine,
  type InvoiceStatus,
  type InvoiceTerms,
  type Party,
  type TaxTreatment,
} from '@payvoy/core';
import { ChainRejection, explorerTxUrl } from '../chain/index.js';
import type { Actor } from '../domain.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import type { HistoryService } from './history.js';
import type { OrderService } from './orders.js';
import type { OrganizationService, OrgRow } from './organizations.js';
import { iso, many, one, requireAccount, type Context, type Page } from './util.js';

export interface InvoiceInput {
  /** A Payvoy customer gets the invoice in their account; for anyone else there is a link. */
  customerOrgId?: string | null;
  customer?: Party;
  /** Left empty, the next number is used. */
  number?: string | null;
  currency: Currency;
  issuedOn?: string | null;
  dueOn: string;
  lines: InvoiceLine[];
  taxTreatment?: TaxTreatment;
  reference?: string | null;
  notes?: string | null;
  discount?: { percent: number; until: string } | null;
}

/** The part of `Settlement.getInvoice` that is shown. */
interface OnChainInvoice {
  issuer: Hex;
  status: number;
  payee: Hex;
  token: Hex;
  amount: bigint;
  paid: bigint;
  dueAt: bigint;
  documentHash: Hex;
}
/** By the contract's `InvoiceStatus`, in which 0 means that there is no such invoice. */
const REGISTERED_STATUSES = [null, 'open', 'paid', 'cancelled'] as const;

export interface InvoiceRow {
  id: string;
  org_id: string;
  customer_org_id: string | null;
  number: string;
  currency: Currency;
  amount: number;
  issued_on: string;
  due_on: string;
  document: InvoiceDocument;
  seed_enc: string;
  document_hash: Hex;
  chain_id_hash: Hex;
  pay_address: Hex;
  terms: InvoiceTerms;
  link_token: string;
  status: Exclude<InvoiceStatus, 'overdue'>;
  paid: number;
  to_collect: Currency[];
  order_id: string | null;
  issued_tx: string | null;
  issued_block: number | null;
  issued_at: Date | null;
  paid_at: Date | null;
  created_at: Date;
}

/** Above this share the contract refuses an early payment discount. */
const MAX_DISCOUNT_PERCENT = 50;

/**
 * Invoices. The document stays between the two companies; its fingerprint, the amount and the terms go on the chain.
 * Every invoice has an address of its own, so whoever pays there needs no reference and no account: the settlement
 * contract knows which invoice the money is for.
 */
export class InvoiceService {
  constructor(
    private readonly ctx: Context,
    private readonly organizations: OrganizationService,
    private readonly orders: OrderService,
    private readonly history: HistoryService,
  ) {}

  // ------------------------------------------------------------------ issuing

  private partyOf(org: OrgRow): Party {
    return {
      name: org.name,
      country: org.country,
      address: [org.address_line, org.city].filter(Boolean).join(', ') || null,
      taxId: org.tax_id,
      email: org.email,
    };
  }

  /** The number after the last one of this year. Gaps would raise questions in an audit, so failed drafts leave none. */
  private async nextNumber(orgId: string, year: string): Promise<string> {
    const prefix = `INV-${year}-`;
    const row = await one<{ last: number }>(
      this.ctx.db,
      `SELECT COALESCE(max(substring(number FROM $2)::int), 0)::int AS last FROM invoices WHERE org_id = $1`,
      [orgId, `^${prefix}(\\d{1,6})$`],
    );
    return `${prefix}${String((row?.last ?? 0) + 1).padStart(4, '0')}`;
  }

  /** Builds the document and checks it. Used for the preview and for the real thing. */
  private async compose(actor: Actor, input: InvoiceInput) {
    const org = await this.organizations.withAccount(actor.orgId);
    const today = dateOf(this.ctx.clock.now());
    const customer = input.customerOrgId ? await this.organizations.row(input.customerOrgId) : null;
    if (customer && (!customer.account || !customer.opened_tx || customer.status !== 'active')) {
      throw badRequest('This customer has no open account. Send them the invoice as a link instead.');
    }
    if (customer?.id === org.id) throw badRequest('Choose another customer: this is your own account.');
    const buyer = customer ? this.partyOf(customer) : input.customer;
    if (!buyer) throw badRequest('Choose a customer.');

    const issuedOn = input.issuedOn ?? today;
    if (issuedOn > addDays(today, 1)) throw badRequest('The invoice date is in the future.');
    if (input.dueOn < issuedOn || input.dueOn < today)
      throw badRequest('The due date has to be today or later.');
    const treatment = input.taxTreatment ?? suggestTreatment(org.country, buyer.country);
    if (treatment !== 'standard' && input.lines.some((line) => line.taxRate > 0)) {
      throw badRequest('With this tax treatment no line can carry tax.');
    }
    const totals = invoiceTotals(input.lines);
    if (totals.total <= 0) throw badRequest('The invoice adds up to nothing.');
    if (totals.total > MAX_MICRO) throw badRequest('The amount is too large.');
    const discount = input.discount ?? null;
    if (discount) {
      const { percent, until } = discount;
      if (
        percent <= 0 ||
        percent > MAX_DISCOUNT_PERCENT ||
        Math.abs(percent * 100 - Math.round(percent * 100)) > 1e-6
      ) {
        throw badRequest(`A discount can be up to ${MAX_DISCOUNT_PERCENT}%, with two decimals.`);
      }
      if (until < today || until > input.dueOn)
        throw badRequest('The discount has to end between today and the due date.');
    }

    const document: InvoiceDocument = {
      number: input.number?.trim() || (await this.nextNumber(org.id, issuedOn.slice(0, 4))),
      issuedOn,
      dueOn: input.dueOn,
      currency: input.currency,
      seller: this.partyOf(org),
      buyer,
      lines: input.lines,
      taxTreatment: treatment,
      reference: input.reference?.trim() || null,
      notes: input.notes?.trim() || null,
      discount,
      totals,
    };
    return { org, customer, document };
  }

  async preview(actor: Actor, input: InvoiceInput) {
    requireAccount(actor);
    const { document, customer } = await this.compose(actor, input);
    return { document, customer: customer && this.organizations.card(customer) };
  }

  /** Issues an invoice: works out its id and address, stores it, and has the office key register it on the chain. */
  async create(actor: Actor, input: InvoiceInput) {
    requireAccount(actor);
    const { org, customer, document } = await this.compose(actor, input);
    const { chain, db, vault, clock } = this.ctx;
    const taken = await one(db, 'SELECT 1 FROM invoices WHERE org_id = $1 AND number = $2', [
      org.id,
      document.number,
    ]);
    if (taken) throw conflict(`You already have an invoice with the number ${document.number}.`);

    const seed = newSeed();
    const terms: InvoiceTerms = {
      payee: org.account,
      payer: customer?.account ?? ZERO_ADDRESS,
      token: chain.coin(input.currency).address,
      amount: document.totals.total,
      dueAt: endOfDay(document.dueOn),
      discountUntil: document.discount ? endOfDay(document.discount.until) : 0,
      discountBps: document.discount ? Math.round(document.discount.percent * 100) : 0,
      documentHash: documentHash(invoiceFields(document), seed),
    };
    const { settlement } = chain.info.contracts;
    const invoiceId = invoiceIdOf(chain.info.chainId, settlement, org.account, terms);
    const payAddress = (await chain.read<string>('settlement', 'payAddressOf', [invoiceId])).toLowerCase();
    const id = randomUUID();
    const { payee: _payee, ...message } = terms;
    const order = await this.orders.create(
      actor,
      org.id,
      {
        kind: 'invoice',
        message,
        title: `Invoice ${document.number} to ${document.buyer.name}`,
        amount: terms.amount,
        currency: input.currency,
        ...(customer ? { counterparty: customer.account! } : {}),
        counterpartyName: document.buyer.name,
        links: { invoiceId: id },
      },
      async (tx, created) => {
        await tx.query(
          `INSERT INTO invoices (id, org_id, customer_org_id, number, currency, amount, issued_on, due_on, document,
             seed_enc, document_hash, chain_id_hash, pay_address, terms, link_token, order_id, created_by, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
          [
            id,
            org.id,
            customer?.id ?? null,
            document.number,
            document.currency,
            terms.amount,
            document.issuedOn,
            document.dueOn,
            JSON.stringify(document),
            vault.encrypt(seed),
            terms.documentHash,
            invoiceId,
            payAddress,
            JSON.stringify(terms),
            randomBytes(18).toString('base64url'),
            created.id,
            actor.apiKeyId ? null : actor.userId,
            clock.now(),
          ],
        );
      },
    );
    try {
      await this.orders.runPaperwork(order);
    } catch (error) {
      // Refused for good: the draft goes, so that its number can be used again.
      if (error instanceof ChainRejection)
        await db.query(`DELETE FROM invoices WHERE id = $1 AND status = 'draft'`, [id]);
      throw error;
    }
    return this.get(actor, id);
  }

  async cancel(actor: Actor, id: string) {
    requireAccount(actor);
    const row = await this.row(actor.orgId, id);
    if (row.status === 'part_paid')
      throw conflict('Part of this invoice is paid already. Agree with the customer first.');
    if (row.status !== 'open') throw conflict('Only open invoices can be cancelled.');
    const order = await this.orders.create(actor, actor.orgId, {
      kind: 'invoice_cancellation',
      message: { invoiceId: row.chain_id_hash },
      title: `Cancel invoice ${row.number}`,
      counterpartyName: row.document.buyer.name,
      links: { invoiceId: id },
    });
    await this.orders.runPaperwork(order);
    return this.get(actor, id);
  }

  // ------------------------------------------------------------------ views

  private async row(orgId: string, id: string): Promise<InvoiceRow> {
    const row = await one<InvoiceRow>(this.ctx.db, 'SELECT * FROM invoices WHERE id = $1 AND org_id = $2', [
      id,
      orgId,
    ]);
    if (!row) throw notFound('Invoice');
    return row;
  }

  async byLink(token: string): Promise<InvoiceRow> {
    const row = await one<InvoiceRow>(
      this.ctx.db,
      `SELECT * FROM invoices WHERE link_token = $1 AND status <> 'draft'`,
      [token],
    );
    if (!row) throw notFound('Invoice');
    return row;
  }

  private status(row: InvoiceRow): InvoiceStatus {
    const today = dateOf(this.ctx.clock.now());
    return (row.status === 'open' || row.status === 'part_paid') && row.due_on < today
      ? 'overdue'
      : row.status;
  }

  private view(row: InvoiceRow) {
    return {
      id: row.id,
      number: row.number,
      customer: {
        name: row.document.buyer.name,
        country: row.document.buyer.country,
        onPayvoy: !!row.customer_org_id,
      },
      currency: row.currency,
      amount: row.amount,
      paid: row.paid,
      issuedOn: row.issued_on,
      dueOn: row.due_on,
      status: this.status(row),
      link: `${this.ctx.config.publicUrl}/pay/${row.link_token}`,
      linkToken: row.link_token,
      invoiceId: row.chain_id_hash,
      payAddress: row.pay_address,
      issuedAt: iso(row.issued_at),
      paidAt: iso(row.paid_at),
      createdAt: iso(row.created_at),
    };
  }

  async list(actor: Actor, page: Page, filter: { status?: InvoiceStatus | 'unpaid' } = {}) {
    const today = dateOf(this.ctx.clock.now());
    const rows = await many<InvoiceRow>(
      this.ctx.db,
      `SELECT * FROM invoices WHERE org_id = $1 AND ($2::text IS NULL
         OR ($2 = 'overdue' AND status IN ('open', 'part_paid') AND due_on < $3)
         OR ($2 = 'unpaid' AND status IN ('open', 'part_paid'))
         OR ($2 NOT IN ('overdue', 'unpaid') AND status = $2))
       ORDER BY created_at DESC, id LIMIT $4 OFFSET $5`,
      [actor.orgId, filter.status ?? null, today, page.limit, page.offset],
    );
    return rows.map((row) => this.view(row));
  }

  /** The money that came in for an invoice. What was paid beyond it names the invoice in its reference. */
  private async payments(row: InvoiceRow) {
    const rows = await many<{
      receipt_id: Hex;
      amount: number;
      currency: Currency;
      payer: Hex;
      invoice_hash: Hex;
      paid_at: Date;
      tx_hash: string;
      block_number: number;
    }>(
      this.ctx.db,
      `SELECT receipt_id, amount, currency, payer, invoice_hash, paid_at, tx_hash, block_number FROM receipts
       WHERE invoice_hash = $1 OR memo = $1 ORDER BY number`,
      [row.chain_id_hash],
    );
    return rows.map((entry) => ({
      receiptId: entry.receipt_id,
      amount: entry.amount,
      currency: entry.currency,
      payer: entry.payer,
      beyond: entry.invoice_hash !== row.chain_id_hash,
      at: iso(entry.paid_at),
      txHash: entry.tx_hash,
      blockNumber: entry.block_number,
      explorerUrl: explorerTxUrl(this.ctx.chain.info, entry.tx_hash),
    }));
  }

  async dueNow(row: InvoiceRow): Promise<number> {
    if (row.status !== 'open' && row.status !== 'part_paid') return 0;
    return Number(await this.ctx.chain.read<bigint>('settlement', 'amountDue', [row.chain_id_hash]));
  }

  async get(actor: Actor, id: string) {
    const row = await this.row(actor.orgId, id);
    return {
      ...this.view(row),
      document: row.document,
      documentHash: row.document_hash,
      terms: row.terms,
      dueNow: await this.dueNow(row),
      waiting: row.to_collect,
      orderId: row.order_id,
      issuedTx: row.issued_tx,
      issuedBlock: row.issued_block,
      explorerUrl: explorerTxUrl(this.ctx.chain.info, row.issued_tx),
      payments: await this.payments(row),
      history: await this.history.forSubject('invoice', id, { internal: true }),
    };
  }

  /** The invoice as an EN 16931 e-invoice. Its payment instructions name the invoice's own address. */
  private ublOf(row: InvoiceRow) {
    return {
      name: `${row.number.replace(/[^\w.-]+/g, '_')}.xml`,
      content: writeUbl(row.document, {
        account: `eip155:${this.ctx.chain.info.chainId}:${row.pay_address}`,
        coin: this.ctx.chain.coin(row.currency).symbol,
      }),
    };
  }
  async ubl(actor: Actor, id: string) {
    return this.ublOf(await this.row(actor.orgId, id));
  }
  async ublByLink(token: string) {
    return this.ublOf(await this.byLink(token));
  }

  /**
   * Shows some fields of an invoice and proves them, while the others stay hidden: a bank financing the invoice, say,
   * sees the customer and the total but not the prices.
   */
  async disclose(actor: Actor, id: string, paths: string[]) {
    const row = await this.row(actor.orgId, id);
    const fields = invoiceFields(row.document);
    const unknown = paths.find((path) => !Object.hasOwn(fields, path));
    if (unknown || !paths.length) {
      throw badRequest(unknown ? `There is no field "${unknown}".` : 'Choose at least one field to show.');
    }
    const { chainId, contracts } = this.ctx.chain.info;
    return {
      kind: 'payvoy.invoice-extract' as const,
      version: 1 as const,
      chainId,
      settlement: contracts.settlement,
      invoiceId: row.chain_id_hash,
      issuer: row.terms.payee,
      terms: row.terms,
      ...disclose(fields, this.ctx.vault.decrypt(row.seed_enc) as Hex, paths),
      labels: INVOICE_FIELD_LABELS,
    };
  }

  /**
   * What the contract itself knows about an invoice: for someone who holds an extract of it and wants to be sure that it
   * exists. All of this stands on the chain anyway; the document and the names do not.
   */
  async registered(invoiceId: Hex) {
    const { chain, db } = this.ctx;
    const found = await chain.read<OnChainInvoice>('settlement', 'getInvoice', [invoiceId]);
    const status = REGISTERED_STATUSES[found.status];
    if (!status) throw notFound('Invoice');
    const row = await one<{ issued_block: number | null; issued_at: Date | null }>(
      db,
      'SELECT issued_block, issued_at FROM invoices WHERE chain_id_hash = $1',
      [invoiceId],
    );
    const lower = (value: string) => value.toLowerCase() as Hex;
    return {
      invoiceId,
      status,
      issuer: lower(found.issuer),
      payee: lower(found.payee),
      token: lower(found.token),
      currency: chain.currencyOf(found.token),
      amount: Number(found.amount),
      paid: Number(found.paid),
      dueAt: fromSeconds(Number(found.dueAt)),
      documentHash: found.documentHash,
      issuedBlock: row?.issued_block ?? null,
      issuedAt: iso(row?.issued_at ?? null),
      chain: {
        chainId: chain.info.chainId,
        network: chain.info.network,
        settlement: chain.info.contracts.settlement,
      },
    };
  }

  // ------------------------------------------------------------------ the page behind the link

  /** Everything someone needs to pay this invoice from anywhere. Whoever has the link may see the document. */
  async hosted(token: string) {
    const row = await this.byLink(token);
    const { chain, config } = this.ctx;
    const coin = chain.coin(row.currency);
    const dueNow = await this.dueNow(row);
    const early = row.terms.discountBps > 0 && toSeconds(this.ctx.clock.now()) <= row.terms.discountUntil;
    return {
      ...this.view(row),
      document: row.document,
      terms: row.terms,
      dueNow,
      discountApplies: early && dueNow > 0,
      waiting: row.to_collect,
      coin: { symbol: coin.symbol, name: coin.name, address: coin.address, version: coin.version },
      network: { name: chain.info.network, chainId: chain.info.chainId, demo: chain.info.demoCoins },
      // EIP-681: wallets on a phone read this from the QR code and fill in everything.
      walletLink:
        dueNow > 0
          ? `ethereum:${coin.address}@${chain.info.chainId}/transfer?address=${row.pay_address}&uint256=${dueNow}`
          : null,
      x402Url: `${config.publicUrl}/v1/x402/invoices/${row.link_token}`,
      issuedTx: row.issued_tx,
      issuedBlock: row.issued_block,
      payments: await this.payments(row),
    };
  }

  // ------------------------------------------------------------------ money at an invoice's own address

  /** Passes on what arrived at one invoice's address. Anyone may trigger it; the money can only go to the issuer. */
  collect(row: Pick<InvoiceRow, 'chain_id_hash'>, currency: Currency) {
    return this.ctx.chain.send('settlement', 'collect', [
      row.chain_id_hash,
      this.ctx.chain.coin(currency).address,
    ]);
  }

  /** The keeper's part. */
  async collectDue(): Promise<number> {
    const { db, log } = this.ctx;
    const rows = await many<Pick<InvoiceRow, 'id' | 'number' | 'chain_id_hash' | 'to_collect'>>(
      db,
      `SELECT id, number, chain_id_hash, to_collect FROM invoices WHERE to_collect <> '{}' LIMIT 50`,
    );
    let done = 0;
    for (const row of rows) {
      for (const currency of row.to_collect) {
        try {
          await this.collect(row, currency);
          done++;
        } catch (error) {
          if (!(error instanceof ChainRejection)) throw error;
          if (error.reason === 'NothingToCollect') {
            // Somebody else was faster.
            await db.query('UPDATE invoices SET to_collect = array_remove(to_collect, $2) WHERE id = $1', [
              row.id,
              currency,
            ]);
          } else
            log.warn(
              { invoice: row.number, reason: error.message },
              'Money at a pay address could not be passed on',
            );
        }
      }
    }
    if (done) await this.orders.sync();
    return done;
  }
}
