import {
  formatMoney,
  isCurrency,
  MAX_MICRO,
  readAmount,
  readCsv,
  readPain001,
  readUbl,
  toMicro,
  XmlError,
  ZERO_HASH,
  type BillStatus,
  type Currency,
  type Hex,
  type InvoiceDocument,
} from '@payvoy/core';
import type { Queryable } from '../db/client.js';
import type { Actor } from '../domain.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import type { FxService } from './fx.js';
import type { NewOrder, OrderRow, OrderService } from './orders.js';
import type { OrganizationService } from './organizations.js';
import { namesFit, type PayeeRow, type PayeeService } from './payees.js';
import type { RunService } from './runs.js';
import {
  billDue,
  invoiceToBill,
  iso,
  lower,
  many,
  one,
  requireAccount,
  requireKind,
  requireWrite,
  type Context,
} from './util.js';

export interface PaymentInput {
  /** One of the three says who gets the money. */
  payeeId?: string;
  billId?: string;
  to?: { address: string; name: string };
  /** Not needed for a bill. */
  amount?: number;
  currency?: Currency;
  /** The coin the money comes out of. The same as `currency` when nothing is converted. */
  funding?: Currency;
  /** For colleagues only. */
  note?: string | null;
  /** Text the payee sees next to the payment. */
  remittance?: string | null;
  executeOn?: string | null;
}

export interface BillRow {
  id: string;
  org_id: string;
  supplier_name: string;
  supplier_country: string | null;
  address: Hex | null;
  payee_id: string | null;
  invoice_id: string | null;
  invoice_hash: Hex | null;
  number: string;
  currency: Currency;
  amount: number;
  paid: number;
  due_now: number;
  issued_on: string;
  due_on: string;
  source: 'payvoy' | 'ubl' | 'pain001' | 'manual' | 'api';
  document: InvoiceDocument | null;
  warnings: string[];
  status: BillStatus;
  order_id: string | null;
  receipt_id: string | null;
  paid_at: Date | null;
  created_at: Date;
}

export interface BillInput {
  supplierName: string;
  supplierCountry?: string | null;
  address?: string | null;
  payeeId?: string | null;
  number: string;
  currency: Currency;
  amount: number;
  issuedOn: string;
  dueOn: string;
}

/** One entry of an imported file, before anything is saved. */
interface ImportedBill extends BillInput {
  source: BillRow['source'];
  document: InvoiceDocument | null;
  warnings: string[];
  /** Why the entry cannot be taken over. */
  error: string | null;
}

/** `now` is the number of the parameter with the time. */
const selectBill = (now: string) => `SELECT b.*, i.chain_id_hash AS invoice_hash, ${billDue(now)} AS due_now,
  CASE WHEN i.id IS NOT NULL THEN i.paid WHEN b.status = 'paid' THEN b.amount ELSE 0 END AS paid
  FROM bills b LEFT JOIN invoices i ON i.id = b.invoice_id`;
const isDate = (text: string | null | undefined): text is string =>
  !!text && /^\d{4}-\d{2}-\d{2}$/.test(text);

/** Paying suppliers: single payments, and the bills they belong to. */
export class PaymentService {
  constructor(
    private readonly ctx: Context,
    private readonly organizations: OrganizationService,
    private readonly payees: PayeeService,
    private readonly orders: OrderService,
    private readonly fx: FxService,
    private readonly runs: RunService,
  ) {}

  // ------------------------------------------------------------------ one payment

  /** Works out everything about a payment before it exists: who gets it, cost, fee and exchange rate. */
  async plan(actor: Actor, input: PaymentInput) {
    const { chain } = this.ctx;
    const { to } = input;
    if ([input.payeeId, input.billId, to].filter(Boolean).length !== 1)
      throw badRequest('Say once who gets the money: a payee, a bill, or an address with a name.');
    const org = await this.organizations.withAccount(actor.orgId);
    const bill = input.billId ? await this.billRow(actor.orgId, input.billId) : null;
    if (bill && bill.status !== 'open') throw conflict('This bill is not open any more.');
    const payeeId = input.payeeId ?? bill?.payee_id;
    const payee = payeeId
      ? await this.payees.row(actor.orgId, payeeId)
      : to
        ? await this.payees.find(actor.orgId, to)
        : null;
    // What the bill or a colleague calls the payee. The address book knows better, and the check compares the two.
    const given = to?.name.trim() ?? bill?.supplier_name;
    const name = payee?.name ?? given;
    const address = payee?.address ?? bill?.address ?? (to ? lower(to.address) : null);
    if (!address || !name)
      throw badRequest('Choose who gets the money. This bill does not say which address to pay.');
    const check = await this.payees.check(actor.orgId, {
      address: to?.address ?? address,
      name: given ?? name,
    });
    if (check.problems.length) throw badRequest(check.problems[0]!);
    await this.payees.requireCleared(actor.orgId, [{ address, name: given ?? name }]);

    const currency = bill?.currency ?? input.currency ?? payee?.currency;
    if (!currency) throw badRequest('Choose a currency.');
    const invoiceId = bill?.invoice_hash ?? ZERO_HASH;
    // An invoice says itself what is still due today, early payment discount included.
    const amount =
      invoiceId === ZERO_HASH
        ? (bill?.amount ?? input.amount ?? 0)
        : Number(await chain.read<bigint>('settlement', 'amountDue', [invoiceId]));
    if (invoiceId !== ZERO_HASH && amount === 0) throw conflict('This invoice is already paid or cancelled.');
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > MAX_MICRO)
      throw badRequest('Enter an amount above zero.');
    if (bill && ((input.amount ?? amount) !== amount || (input.currency ?? currency) !== currency))
      throw badRequest(`This bill asks for ${formatMoney(amount, currency)}. Leave the amount out.`);

    const funding = input.funding ?? currency;
    const token = chain.coin(currency).address;
    const fee = Number(await chain.read<bigint>('settlement', 'feeFor', [token, BigInt(amount)]));
    const total = amount + fee;
    const planned = !!input.executeOn;
    const conversion = funding === currency ? null : await this.fx.costOf(total, currency, funding, planned);
    const cost = conversion?.offer.sellAmount ?? total;
    const maxSpend = conversion?.maxSpend ?? total;
    const balance = await chain.balance(funding, org.account);
    const doubts = [...new Set([...(bill?.warnings ?? []), ...check.warnings])];
    const warnings = [
      ...doubts,
      ...(bill ? [] : await this.payees.sameAgain(actor.orgId, { address, amount, currency })),
    ];

    const draft: NewOrder<'payment'> = {
      kind: 'payment',
      message: {
        payee: address,
        token,
        amount,
        fundingToken: chain.coin(funding).address,
        maxSpend,
        invoiceId,
      },
      title: bill ? `Pay bill ${bill.number} from ${name}` : `Pay ${name}`,
      note: input.note ?? null,
      amount,
      currency,
      counterparty: address,
      counterpartyName: name,
      links: {
        ...(bill ? { billIds: [bill.id] } : {}),
        ...(payee ? { payeeIds: [payee.id] } : {}),
        ...(input.remittance?.trim()
          ? { remittance: input.remittance.trim() }
          : bill
            ? { remittance: `Bill ${bill.number}` }
            : {}),
      },
      warnings,
      executeOn: input.executeOn ?? null,
    };
    return {
      org,
      bill,
      payee,
      address,
      name,
      facts: check.facts,
      /** What a person has to look at before this is paid. */
      doubts,
      amount,
      currency,
      funding,
      fee,
      conversion,
      cost,
      maxSpend,
      balance,
      draft,
    };
  }

  /** The same numbers a payment would have, without creating it. */
  async preview(actor: Actor, input: PaymentInput) {
    requireAccount(actor);
    const plan = await this.plan(actor, input);
    const { row } = await this.orders.prepare(actor, actor.orgId, plan.draft);
    return {
      to: { name: plan.name, address: plan.address },
      amount: plan.amount,
      currency: plan.currency,
      fee: plan.fee,
      funding: plan.funding,
      cost: plan.cost,
      maxSpend: plan.maxSpend,
      conversion: plan.conversion && {
        provider: plan.conversion.offer.makerName,
        rate: plan.conversion.offer.buyAmount / plan.conversion.offer.sellAmount,
        spreadBps: plan.conversion.offer.spreadBps,
        toleranceBps: plan.conversion.tolerance,
      },
      balance: plan.balance,
      enough: plan.balance >= plan.cost,
      approvals: { needed: row.approvals_needed, why: row.approvals_why },
      valueUsd: row.value_usd,
      warnings: row.warnings,
      facts: plan.facts,
      executeOn: input.executeOn ?? null,
    };
  }

  async create(actor: Actor, input: PaymentInput) {
    requireAccount(actor);
    const { bill, balance, cost, funding, draft } = await this.plan(actor, input);
    if (!input.executeOn && balance < cost) {
      throw conflict(
        `This takes ${formatMoney(cost, funding)}, and the account holds ${formatMoney(balance, funding)}. Add money, plan it for later or pay from another currency.`,
      );
    }
    const order = await this.orders.create(actor, actor.orgId, draft, (tx, created) =>
      this.takeBill(tx, bill, created, 'in_approval'),
    );
    return this.orders.get(actor, order.id);
  }

  /** Reserves a bill for one order, so that two people cannot pay it at the same time. */
  async takeBill(
    tx: Queryable,
    bill: BillRow | null,
    order: OrderRow,
    status: 'in_approval' | 'scheduled',
  ): Promise<void> {
    if (!bill) return;
    const taken = await one(
      tx,
      `UPDATE bills SET status = $3, order_id = $2 WHERE id = $1 AND status = 'open' RETURNING id`,
      [bill.id, order.id, status],
    );
    if (!taken) throw conflict('Someone else is paying this bill already.');
  }

  /** Sends money out without any Payvoy service, to a wallet or exchange of the company's own, for example. */
  async withdraw(
    actor: Actor,
    input: { address: string; name: string; currency: Currency; amount: number; note?: string | null },
  ) {
    requireAccount(actor);
    const org = await this.organizations.withAccount(actor.orgId);
    const check = await this.payees.check(actor.orgId, { address: input.address, name: input.name });
    if (check.problems.length) throw badRequest(check.problems[0]!);
    await this.payees.requireCleared(actor.orgId, [{ address: check.address, name: input.name }]);
    const balance = await this.ctx.chain.balance(input.currency, org.account);
    if (balance < input.amount) throw conflict(`The account holds ${formatMoney(balance, input.currency)}.`);
    const order = await this.orders.create(actor, actor.orgId, {
      kind: 'withdrawal',
      message: {
        to: check.address,
        token: this.ctx.chain.coin(input.currency).address,
        amount: input.amount,
      },
      title: `Withdraw to ${input.name}`,
      note: input.note ?? null,
      amount: input.amount,
      currency: input.currency,
      counterparty: check.address,
      counterpartyName: input.name,
      warnings: check.warnings,
    });
    return this.orders.get(actor, order.id);
  }

  // ------------------------------------------------------------------ bills

  private async billRow(orgId: string, id: string): Promise<BillRow> {
    const row = await one<BillRow>(this.ctx.db, `${selectBill('$3')} WHERE b.id = $1 AND b.org_id = $2`, [
      id,
      orgId,
      this.ctx.clock.now(),
    ]);
    if (!row) throw notFound('Bill');
    return row;
  }

  private billView(row: BillRow, payee: Pick<PayeeRow, 'known_from'> | null, now: Date) {
    const today = now.toISOString().slice(0, 10);
    return {
      id: row.id,
      supplier: { name: row.supplier_name, country: row.supplier_country, address: row.address },
      payeeId: row.payee_id,
      payeeKnown: !!payee?.known_from && payee.known_from <= now,
      number: row.number,
      currency: row.currency,
      /** As written on the bill. */
      amount: row.amount,
      /** What paying it takes today: less than the amount after part payments or with an early payment discount. */
      dueNow: row.due_now,
      paid: row.paid,
      issuedOn: row.issued_on,
      dueOn: row.due_on,
      overdue: row.due_on < today && row.status !== 'paid' && row.status !== 'dismissed',
      source: row.source,
      warnings: row.warnings,
      status: row.status,
      invoiceId: row.invoice_hash ?? null,
      orderId: row.order_id,
      receiptId: row.receipt_id,
      paidAt: iso(row.paid_at),
      createdAt: iso(row.created_at),
    };
  }

  async bills(actor: Actor, filter: { status?: BillStatus | 'unpaid' } = {}) {
    const now = this.ctx.clock.now();
    const rows = await many<BillRow & { known_from: Date | null }>(
      this.ctx.db,
      `SELECT b.*, p.known_from FROM (${selectBill('$3')}) b LEFT JOIN payees p ON p.id = b.payee_id WHERE b.org_id = $1
         AND ($2::text IS NULL OR b.status = $2 OR ($2 = 'unpaid' AND b.status IN ('open', 'in_approval', 'scheduled')))
       ORDER BY b.status = 'paid', CASE WHEN b.status = 'paid' THEN NULL ELSE b.due_on END, b.paid_at DESC, b.created_at DESC
       LIMIT 300`,
      [actor.orgId, filter.status ?? null, now],
    );
    return rows.map((row) => this.billView(row, row, now));
  }

  async bill(actor: Actor, id: string) {
    const row = await this.billRow(actor.orgId, id);
    const payee = row.payee_id ? await this.payees.row(actor.orgId, row.payee_id) : null;
    return { ...this.billView(row, payee, this.ctx.clock.now()), document: row.document };
  }

  /** Compares a new bill with what is already there: fraud and double payments show up in these differences. */
  private async inspect(orgId: string, input: BillInput) {
    const warnings: string[] = [];
    const address = input.address ? lower(input.address) : null;
    const name = input.supplierName.trim();
    const book = await this.payees.book(orgId);
    const payees = [...book.values()];
    const chosen = payees.find((row) => row.id === input.payeeId);
    if (input.payeeId && !chosen) throw notFound('Payee');
    const byAddress = address ? book.get(address) : undefined;
    if (byAddress) warnings.push(...this.payees.misnamed(byAddress, name));
    else if (address) {
      const { customer } = await this.payees.behind(address);
      // A payee chosen by hand is meant, whatever the bill calls them.
      const meant = chosen ? { name: chosen.name, book: [chosen] } : { name, book: payees };
      warnings.push(...this.payees.moved(meant.book, { name: meant.name, address, customer }));
    }
    const twin = await one<{ number: string; paid_at: Date | null }>(
      this.ctx.db,
      `SELECT number, paid_at FROM bills WHERE org_id = $1 AND lower(number) = lower($2) AND status <> 'dismissed'
         AND (lower(supplier_name) = lower($3) OR address = $4)`,
      [orgId, input.number.trim(), input.supplierName.trim(), address],
    );
    if (twin) {
      warnings.push(
        `You already have bill ${twin.number} from this supplier${twin.paid_at ? ', and it is paid' : ''}.`,
      );
    }
    const byName = chosen ?? payees.find((row) => row.name.toLowerCase() === name.toLowerCase());
    return { warnings, payee: byAddress ?? (address ? null : byName) ?? null };
  }

  private async saveBill(
    actor: Actor,
    input: BillInput,
    extra: Pick<ImportedBill, 'source' | 'document' | 'warnings'>,
  ) {
    const { payee } = await this.inspect(actor.orgId, input);
    const row = await one<{ id: string }>(
      this.ctx.db,
      `INSERT INTO bills (org_id, supplier_name, supplier_country, address, payee_id, number, currency, amount, issued_on,
         due_on, source, document, warnings, created_by, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING id`,
      [
        actor.orgId,
        input.supplierName.trim(),
        input.supplierCountry ?? payee?.country ?? null,
        input.address ? lower(input.address) : (payee?.address ?? null),
        payee?.id ?? null,
        input.number.trim(),
        input.currency,
        input.amount,
        input.issuedOn,
        input.dueOn,
        extra.source,
        extra.document ? JSON.stringify(extra.document) : null,
        JSON.stringify(extra.warnings),
        actor.apiKeyId ? null : actor.userId,
        this.ctx.clock.now(),
      ],
    );
    return row!.id;
  }

  async addBill(actor: Actor, input: BillInput) {
    requireKind(actor, 'company', 'person');
    if (input.dueOn < input.issuedOn) throw badRequest('The due date is before the bill’s own date.');
    const { warnings } = await this.inspect(actor.orgId, input);
    const id = await this.saveBill(actor, input, {
      source: actor.apiKeyId ? 'api' : 'manual',
      document: null,
      warnings,
    });
    return this.bill(actor, id);
  }

  /**
   * Takes over an invoice from its link. For customers whom the supplier did not know as a Payvoy company; the others
   * have it among their bills already.
   */
  async billFromLink(actor: Actor, linkToken: string) {
    requireAccount(actor);
    const org = await this.organizations.withAccount(actor.orgId);
    const invoice = await one<{
      id: string;
      org_id: string;
      customer_org_id: string | null;
      status: string;
      customer: string;
    }>(
      this.ctx.db,
      `SELECT id, org_id, customer_org_id, status, document -> 'buyer' ->> 'name' AS customer FROM invoices
       WHERE link_token = $1 AND status <> 'draft'`,
      [linkToken],
    );
    if (!invoice) throw notFound('Invoice');
    if (invoice.org_id === actor.orgId) throw conflict('This is your own invoice.');
    if (invoice.customer_org_id && invoice.customer_org_id !== actor.orgId)
      throw conflict(
        'This invoice was issued to another Payvoy customer. Only they can pay it from an account.',
      );
    const taken = () =>
      one<{ id: string; status: string }>(
        this.ctx.db,
        'SELECT id, status FROM bills WHERE org_id = $1 AND invoice_id = $2',
        [actor.orgId, invoice.id],
      );
    const before = await taken();
    if (!before || before.status === 'dismissed') {
      if (invoice.status === 'paid' || invoice.status === 'cancelled')
        throw conflict(`This invoice is ${invoice.status}.`);
      if (before) return this.dismissBill(actor, before.id, false);
      await invoiceToBill(this.ctx.db, {
        invoiceId: invoice.id,
        orgId: actor.orgId,
        at: this.ctx.clock.now(),
        by: actor.apiKeyId ? null : actor.userId,
        warnings: namesFit(invoice.customer, org.name)
          ? []
          : [`The invoice was issued to ${invoice.customer}. Make sure that it is meant for you.`],
      });
    }
    return this.bill(actor, (await taken())!.id);
  }

  /** Reads an e-invoice (UBL), a bank payment file (pain.001) or a spreadsheet (CSV). Saves nothing. */
  async readFile(actor: Actor, content: string): Promise<ImportedBill[]> {
    requireAccount(actor);
    const today = this.ctx.clock.now().toISOString().slice(0, 10);
    const text = content.trim();
    if (!text) throw badRequest('The file is empty.');
    let entries: (Omit<ImportedBill, 'currency'> & { currency: string })[];
    try {
      entries = text.startsWith('<')
        ? /<(?:\w+:)?Invoice[\s>]/.test(text.slice(0, 3000))
          ? [this.fromUbl(text)]
          : readPain001(text).map((entry) => ({
              supplierName: entry.name,
              supplierCountry: entry.country,
              address: entry.address,
              number: entry.details ?? entry.endToEndId ?? 'Without number',
              currency: entry.currency,
              amount: entry.amount,
              issuedOn: today,
              dueOn: isDate(entry.executeOn) ? entry.executeOn : today,
              source: 'pain001' as const,
              document: null,
              warnings: [],
              error: null,
            }))
        : this.fromCsv(text, today);
    } catch (error) {
      if (error instanceof XmlError) throw badRequest(error.message);
      throw error;
    }
    if (!entries.length) throw badRequest('The file has no entries.');
    if (entries.length > 500) throw badRequest('A file can have up to 500 entries.');
    const out: ImportedBill[] = [];
    for (const entry of entries) {
      const currency = entry.currency.toUpperCase();
      const error =
        entry.error ??
        (!isCurrency(currency) || !this.ctx.chain.info.coins.some((coin) => coin.currency === currency)
          ? `${entry.currency || 'The currency'} cannot be paid here.`
          : entry.amount <= 0 || entry.amount > MAX_MICRO
            ? 'The amount is not valid.'
            : null);
      const bill = { ...entry, currency: currency as Currency, error };
      const { warnings } = error ? { warnings: [] } : await this.inspect(actor.orgId, bill);
      const twice = out.some(
        (other) => other.number === bill.number && other.supplierName === bill.supplierName,
      );
      out.push({
        ...bill,
        warnings: [...bill.warnings, ...warnings, ...(twice ? ['The file has this bill twice.'] : [])],
      });
    }
    return out;
  }

  private fromUbl(text: string) {
    const { document, payTo, payable, warnings } = readUbl(text);
    return {
      supplierName: document.seller.name,
      supplierCountry: document.seller.country || null,
      address: payTo,
      number: document.number || 'Without number',
      currency: document.currency,
      amount: payable,
      issuedOn: document.issuedOn,
      dueOn: document.dueOn,
      source: 'ubl' as const,
      document,
      warnings,
      error:
        isDate(document.issuedOn) && isDate(document.dueOn) ? null : 'The dates in the file cannot be read.',
    };
  }

  private fromCsv(text: string, today: string) {
    const rows = readCsv(text);
    const names = Object.keys(rows[0] ?? {});
    const column = (...options: string[]) => names.find((name) => options.includes(name)) ?? '';
    const [supplier, amount, currency] = [
      column('supplier', 'name', 'payee', 'vendor', 'beneficiary'),
      column('amount', 'total', 'sum'),
      column('currency', 'ccy'),
    ];
    if (!supplier || !amount || !currency) {
      throw badRequest(
        'The spreadsheet needs the columns "supplier", "amount" and "currency". "number", "due", "address" and "country" are optional.',
      );
    }
    const [number, due, address, country] = [
      column('number', 'invoice', 'invoice_number', 'reference', 'bill'),
      column('due', 'due_date', 'due_on', 'pay_on'),
      column('address', 'wallet', 'account'),
      column('country'),
    ];
    return rows.map((row, i) => {
      const value = readAmount(row[amount] ?? '');
      return {
        supplierName: row[supplier] || 'Unnamed',
        supplierCountry: row[country]?.toUpperCase().slice(0, 2) || null,
        address: row[address] || null,
        number: row[number] || `Row ${i + 2}`,
        currency: row[currency] ?? '',
        amount: value === null ? 0 : toMicro(value),
        issuedOn: today,
        dueOn: isDate(row[due]) ? row[due] : today,
        source: 'manual' as const,
        document: null,
        warnings: [],
        error:
          value === null
            ? `"${row[amount]}" is not an amount.`
            : row[supplier]
              ? null
              : 'The supplier is missing.',
      };
    });
  }

  /** Saves the entries of a file that have no error. */
  async importFile(actor: Actor, content: string) {
    const entries = await this.readFile(actor, content);
    const usable = entries.filter((entry) => entry.error === null);
    if (!usable.length) throw badRequest(`Nothing could be taken over: ${entries[0]!.error}`);
    const ids: string[] = [];
    for (const entry of usable) {
      const valid = entry.address
        ? (await this.payees.check(actor.orgId, { address: entry.address })).problems.length === 0
        : true;
      ids.push(
        await this.saveBill(actor, valid ? entry : { ...entry, address: null }, {
          ...entry,
          warnings: valid
            ? entry.warnings
            : [...entry.warnings, 'The payment address in the file is not valid, so it was left out.'],
        }),
      );
    }
    return { imported: ids.length, skipped: entries.length - usable.length, ids };
  }

  /** Says who a bill without an address is from. */
  async linkBill(actor: Actor, id: string, payeeId: string) {
    requireWrite(actor);
    const bill = await this.billRow(actor.orgId, id);
    if (bill.status !== 'open' || bill.source === 'payvoy')
      throw conflict('The payee of this bill cannot be changed.');
    const payee = await this.payees.row(actor.orgId, payeeId);
    await this.ctx.db.query('UPDATE bills SET payee_id = $2, address = $3 WHERE id = $1', [
      id,
      payee.id,
      payee.address,
    ]);
    return this.bill(actor, id);
  }

  /** Puts a bill aside that will not be paid, or takes it back. */
  async dismissBill(actor: Actor, id: string, dismissed: boolean) {
    requireWrite(actor);
    await this.billRow(actor.orgId, id);
    const moved = await one(
      this.ctx.db,
      `UPDATE bills SET status = $3 WHERE id = $1 AND org_id = $2 AND status = $4 RETURNING id`,
      [id, actor.orgId, dismissed ? 'dismissed' : 'open', dismissed ? 'open' : 'dismissed'],
    );
    if (!moved) throw conflict('Only open bills can be put aside.');
    return this.bill(actor, id);
  }

  /** Pays bills: one as a payment, several as one run that is approved once. */
  async payBills(
    actor: Actor,
    input: { billIds: string[]; funding?: Currency; useBalances?: boolean; executeOn?: string | null },
  ) {
    requireAccount(actor);
    const ids = [...new Set(input.billIds)];
    if (ids.length === 1) {
      return this.create(actor, {
        billId: ids[0]!,
        executeOn: input.executeOn ?? null,
        ...(input.funding ? { funding: input.funding } : {}),
      });
    }
    const rows = await many<BillRow>(
      this.ctx.db,
      `${selectBill('$3')} WHERE b.org_id = $1 AND b.id = ANY($2::uuid[]) ORDER BY b.due_on, b.number`,
      [actor.orgId, ids, this.ctx.clock.now()],
    );
    if (rows.length !== ids.length) throw notFound('Bill');
    const org = await this.organizations.withAccount(actor.orgId);
    const lines = [];
    for (const bill of rows) {
      if (bill.status !== 'open') throw conflict(`Bill ${bill.number} is not open any more.`);
      if (!bill.address)
        throw badRequest(
          `Bill ${bill.number} does not say which address to pay. Choose a payee for it first.`,
        );
      const amount = bill.invoice_hash
        ? Number(await this.ctx.chain.read<bigint>('settlement', 'amountDue', [bill.invoice_hash]))
        : bill.amount;
      if (amount === 0) throw conflict(`Invoice ${bill.number} is already paid or cancelled.`);
      lines.push({
        name: bill.supplier_name,
        address: bill.address,
        currency: bill.currency,
        amount,
        billId: bill.id,
        invoiceId: bill.invoice_hash ?? ZERO_HASH,
      });
    }
    const runId = await this.runs.createBatch(actor, {
      title: `${rows.length} bills`,
      funding: input.funding ?? org.currency,
      useBalances: input.useBalances ?? true,
      payOn: input.executeOn ?? null,
      lines,
    });
    return this.runs.submit(actor, runId);
  }
}
