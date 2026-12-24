import {
  formatMoney,
  getMerkleProof,
  isCurrency,
  makePayslip,
  MAX_MICRO,
  newReference,
  payLineTree,
  portion,
  readAmount,
  readCsv,
  textToBytes32,
  toMicro,
  ZERO_HASH,
  type Currency,
  type DeductionRule,
  type Hex,
  type PayExtra,
  type PayLineData,
  type Payslip,
  type RunStatus,
} from '@payvoy/core';
import { ChainRejection, explorerTxUrl, quoteForChain } from '../chain/index.js';
import type { Queryable } from '../db/client.js';
import type { Actor } from '../domain.js';
import { AppError, badRequest, conflict, notFound } from '../lib/errors.js';
import type { FxService } from './fx.js';
import { SYSTEM_ACTOR, type HistoryService } from './history.js';
import type { OrderRow, OrderService } from './orders.js';
import type { OrganizationService } from './organizations.js';
import { namesFit, type PayeeInput, type PayeeRow, type PayeeService } from './payees.js';
import {
  groupWarnings,
  iso,
  lower,
  many,
  one,
  requireAccount,
  requireKind,
  sentence,
  type Context,
} from './util.js';

export interface RunLineInput {
  name: string;
  address: Hex;
  currency: Currency;
  amount: number;
  payeeId?: string | null;
  personId?: string | null;
  billId?: string | null;
  invoiceId?: Hex;
  payslip?: Payslip | null;
  /** What the payee reads next to the payment. */
  reference?: string | null | undefined;
  /** The line of an earlier run that this one makes up for. */
  repeats?: string | null;
}

interface RunRow {
  id: string;
  reference: string;
  org_id: string;
  kind: 'payroll' | 'batch';
  title: string;
  period: string | null;
  funding: Currency;
  use_balances: boolean;
  status: RunStatus;
  lines_root: Hex | null;
  budgets: PlannedBudget[];
  order_id: string | null;
  order_hash?: Hex | null;
  pay_on: string | null;
  creator_name?: string | null;
  created_at: Date;
  finished_at: Date | null;
}

interface LineRow {
  id: string;
  run_id: string;
  idx: number;
  payee_id: string | null;
  person_id: string | null;
  bill_id: string | null;
  name: string;
  address: Hex;
  currency: Currency;
  amount: number;
  reference: string;
  remittance: string | null;
  invoice_hash: Hex;
  payslip: Payslip | null;
  proof: Hex[] | null;
  status: 'planned' | 'paid' | 'failed';
  error: string | null;
  attempts: number;
  receipt_id: string | null;
  tx_hash: string | null;
  paid_at: Date | null;
  repeats: string | null;
}

interface PersonRow {
  id: string;
  org_id: string;
  payee_id: string;
  contract: 'employee' | 'contractor';
  title: string;
  base_pay: number;
  deductions: DeductionRule[];
  started_on: string;
  ended_on: string | null;
  name: string;
  address: Hex;
  country: string;
  email: string | null;
  currency: Currency;
  known_from: Date | null;
}

export interface PersonInput extends PayeeInput {
  contract: 'employee' | 'contractor';
  title: string;
  basePay: number;
  deductions?: DeductionRule[];
  startedOn: string;
}

/** What a run takes from the account in one coin, and what for. */
export interface PlannedBudget {
  currency: Currency;
  maxSpend: number;
}
export interface RunPlan {
  budgets: PlannedBudget[];
  needs: {
    currency: Currency;
    amount: number;
    fee: number;
    count: number;
    source: 'balance' | 'conversion';
  }[];
  conversions: {
    currency: Currency;
    amount: number;
    cost: number;
    maxSpend: number;
    provider: string;
    spreadBps: number;
  }[];
  /** Expected cost in the funding currency, conversions included. */
  cost: number;
  short: { currency: Currency; needed: number; available: number }[];
}

/** Lines per transaction. A transaction may use 16.7 million gas since EIP-7825, and a line takes about 300,000. */
const CHUNK = 25;
const MAX_LINES = 500;
/** Runs that pay nothing any more, because the contract refuses. In every other run an open line can still be paid. */
const OVER = `('cancelled', 'stopped')`;

/** The rules behind what was withheld. A percentage stands in the label; other rules hold a fixed amount. */
const withheldAs = ({ deductions }: Payslip) =>
  deductions.map(({ label, amount }) => (label.endsWith('%)') ? label : `${label} ${amount}`)).join('; ');

const TWICE = 'This payment is on the list twice.';
const samePayment = (
  a: { address: string; currency: string; amount: number },
  b: { address: string; currency: string; amount: number },
) => a.address === b.address && a.currency === b.currency && a.amount === b.amount;

const SELECT_RUN = `SELECT r.*, o.hash AS order_hash, u.name AS creator_name FROM pay_runs r
  LEFT JOIN orders o ON o.id = r.order_id LEFT JOIN users u ON u.id = r.created_by`;
const SELECT_PERSON = `SELECT e.*, p.name, p.address, p.country, p.email, p.currency, p.known_from FROM people e
  JOIN payees p ON p.id = e.payee_id`;

/**
 * Pay runs: many payments approved as one. People sign the fingerprint of the whole list and the most it may cost. The
 * lines then follow in groups, each proven to belong to that list. A line that fails can be tried again. Within a run
 * the contract makes sure that nobody is paid twice; across runs this service does, by never putting what an open run
 * could still pay into another one.
 */
export class RunService {
  private readonly working = new Map<string, Promise<void>>();

  constructor(
    private readonly ctx: Context,
    private readonly organizations: OrganizationService,
    private readonly payees: PayeeService,
    private readonly orders: OrderService,
    private readonly fx: FxService,
    private readonly history: HistoryService,
  ) {
    orders.onDone('pay_run', (order) => this.process(order.links.runId!));
  }

  // ------------------------------------------------------------------ people on the payroll

  private personView(row: PersonRow) {
    const slip = makePayslip(row.base_pay, [], row.deductions);
    return {
      id: row.id,
      payeeId: row.payee_id,
      name: row.name,
      address: row.address,
      country: row.country,
      email: row.email,
      currency: row.currency,
      contract: row.contract,
      title: row.title,
      basePay: row.base_pay,
      deductions: row.deductions,
      netPay: slip.net,
      startedOn: row.started_on,
      endedOn: row.ended_on,
      known: row.known_from !== null && row.known_from <= this.ctx.clock.now(),
    };
  }

  async people(actor: Actor) {
    const rows = await many<PersonRow>(
      this.ctx.db,
      `${SELECT_PERSON} WHERE e.org_id = $1 ORDER BY e.ended_on IS NOT NULL, lower(p.name)`,
      [actor.orgId],
    );
    return rows.map((row) => this.personView(row));
  }

  /**
   * Puts people on the payroll. A new address goes through the same checks and approval as any payee. Whoever is in the
   * address book already, or worked here before, needs neither.
   */
  async addPeople(actor: Actor, inputs: PersonInput[]) {
    requireKind(actor, 'company');
    for (const input of inputs) this.checkPay(input.basePay, input.deductions ?? []);
    const strangers: PersonInput[] = [];
    const known: { input: PersonInput; payee: PayeeRow }[] = [];
    for (const input of inputs) {
      const payee = await this.payees.find(actor.orgId, input);
      if (!payee) strangers.push(input);
      else if (namesFit(input.name, payee.name)) known.push({ input, payee });
      else throw conflict(`This address belongs to ${payee.name} in your address book.`);
    }
    const employ = async (tx: Queryable, input: PersonInput, payeeId: string) => {
      const row = await one(
        tx,
        `INSERT INTO people (org_id, payee_id, contract, title, base_pay, deductions, started_on, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (org_id, payee_id) DO UPDATE SET contract = EXCLUDED.contract, title = EXCLUDED.title,
           base_pay = EXCLUDED.base_pay, deductions = EXCLUDED.deductions, started_on = EXCLUDED.started_on, ended_on = NULL
         WHERE people.ended_on < EXCLUDED.started_on RETURNING id`,
        [
          actor.orgId,
          payeeId,
          input.contract,
          input.title.trim(),
          input.basePay,
          JSON.stringify(input.deductions ?? []),
          input.startedOn,
          this.ctx.clock.now(),
        ],
      );
      if (!row)
        throw conflict(
          `${input.name} is on the payroll already. Whoever comes back starts after their last day.`,
        );
    };
    const save = async (tx: Queryable, ids: string[]) => {
      for (const [i, input] of strangers.entries()) await employ(tx, input, ids[i]!);
      for (const { input, payee } of known) {
        await employ(tx, input, payee.id);
        await tx.query('UPDATE payees SET currency = COALESCE($2, currency) WHERE id = $1', [
          payee.id,
          input.currency ?? null,
        ]);
      }
    };
    let orderId: string | null = null;
    if (strangers.length) {
      const people = strangers.map((input) => ({ ...input, isPerson: true }));
      ({ orderId } = await this.payees.addMany(actor, people, save));
    } else await this.ctx.db.transaction((tx) => save(tx, []));
    return { people: await this.people(actor), orderId };
  }

  private checkPay(basePay: number, deductions: DeductionRule[]): void {
    if (makePayslip(basePay, [], deductions).net <= 0)
      throw badRequest('The deductions leave nothing to pay.');
  }

  async updatePerson(
    actor: Actor,
    id: string,
    change: { title?: string; basePay?: number; deductions?: DeductionRule[]; endedOn?: string | null },
  ) {
    requireKind(actor, 'company');
    const row = await one<PersonRow>(this.ctx.db, `${SELECT_PERSON} WHERE e.id = $1 AND e.org_id = $2`, [
      id,
      actor.orgId,
    ]);
    if (!row) throw notFound('Person');
    this.checkPay(change.basePay ?? row.base_pay, change.deductions ?? row.deductions);
    await this.ctx.db.query(
      `UPDATE people SET title = COALESCE($2, title), base_pay = COALESCE($3, base_pay),
         deductions = COALESCE($4, deductions), ended_on = CASE WHEN $5 THEN $6::date ELSE ended_on END WHERE id = $1`,
      [
        id,
        change.title?.trim() ?? null,
        change.basePay ?? null,
        change.deductions ? JSON.stringify(change.deductions) : null,
        change.endedOn !== undefined,
        change.endedOn ?? null,
      ],
    );
    return this.people(actor);
  }

  // ------------------------------------------------------------------ preparing a run

  private async insertRun(
    tx: Queryable,
    actor: Actor,
    run: {
      kind: RunRow['kind'];
      title: string;
      period: string | null;
      funding: Currency;
      useBalances: boolean;
      payOn: string | null;
    },
    lines: RunLineInput[],
  ): Promise<string> {
    if (!lines.length) throw badRequest('There is nobody to pay in this run.');
    if (lines.length > MAX_LINES) throw badRequest(`A run can have up to ${MAX_LINES} payments.`);
    const row = await one<{ id: string }>(
      tx,
      `INSERT INTO pay_runs (reference, org_id, kind, title, period, funding, use_balances, pay_on, created_by, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [
        newReference(),
        actor.orgId,
        run.kind,
        run.title,
        run.period,
        run.funding,
        run.useBalances,
        run.payOn,
        actor.apiKeyId ? null : actor.userId,
        this.ctx.clock.now(),
      ],
    );
    for (const [i, line] of lines.entries()) {
      await tx.query(
        `INSERT INTO pay_lines (run_id, idx, payee_id, person_id, bill_id, name, address, currency, amount, reference,
           remittance, invoice_hash, payslip, repeats)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [
          row!.id,
          i,
          line.payeeId ?? null,
          line.personId ?? null,
          line.billId ?? null,
          line.name,
          lower(line.address),
          line.currency,
          line.amount,
          newReference(),
          line.reference?.trim() || null,
          line.invoiceId ?? ZERO_HASH,
          line.payslip ? JSON.stringify(line.payslip) : null,
          line.repeats ?? null,
        ],
      );
    }
    return row!.id;
  }

  async createBatch(
    actor: Actor,
    input: {
      title: string;
      funding: Currency;
      useBalances: boolean;
      payOn: string | null;
      lines: RunLineInput[];
    },
  ): Promise<string> {
    requireKind(actor, 'company', 'person');
    const book = await this.payees.book(actor.orgId);
    const lines = input.lines.map((line) => {
      const payeeId = book.get(lower(line.address))?.id ?? null;
      if (line.payeeId && line.payeeId !== payeeId)
        throw badRequest(`The address of ${line.name} is not the one of this payee in your address book.`);
      return { ...line, payeeId };
    });
    return this.ctx.db.transaction((tx) =>
      this.insertRun(tx, actor, { ...input, kind: 'batch', period: null }, lines),
    );
  }

  /** One at a time for each company, so that two people starting the same run at once do not both succeed. */
  private async oneAtATime(tx: Queryable, orgId: string): Promise<void> {
    await tx.query('SELECT id FROM organizations WHERE id = $1 FOR UPDATE', [orgId]);
  }

  /** People who are on a payroll run of that month, paid or still to be paid. */
  private async onPayroll(db: Queryable, orgId: string, period: string): Promise<Set<string>> {
    const rows = await many<{ person_id: string }>(
      db,
      `SELECT DISTINCT l.person_id FROM pay_lines l JOIN pay_runs r ON r.id = l.run_id
       WHERE r.org_id = $1 AND r.kind = 'payroll' AND r.period = $2 AND l.person_id IS NOT NULL
         AND (l.status = 'paid' OR r.status NOT IN ${OVER})`,
      [orgId, period],
    );
    return new Set(rows.map((row) => row.person_id));
  }

  /** What a run that has ended left unpaid, without what is paid by now or can be paid by another run. */
  private async missing(db: Queryable, run: RunRow): Promise<LineRow[]> {
    const lines = await many<LineRow>(
      db,
      `SELECT l.* FROM pay_lines l LEFT JOIN bills b ON b.id = l.bill_id
       WHERE l.run_id = $1 AND l.status <> 'paid' AND (b.id IS NULL OR b.status = 'open') AND NOT EXISTS (
         SELECT 1 FROM pay_lines x JOIN pay_runs r ON r.id = x.run_id
         WHERE (x.repeats = COALESCE(l.repeats, l.id) OR x.id = l.repeats) AND x.id <> l.id
           AND (x.status = 'paid' OR r.status NOT IN ${OVER}))
       ORDER BY l.idx`,
      [run.id],
    );
    if (run.kind !== 'payroll' || !run.period) return lines;
    const taken = await this.onPayroll(db, run.org_id, run.period);
    return lines.filter((line) => !line.person_id || !taken.has(line.person_id));
  }

  /** Starts a payroll run with everyone who is employed in that month and not on another run for it. */
  async createPayroll(
    actor: Actor,
    input: { period: string; payOn?: string | null; funding?: Currency; useBalances?: boolean },
  ) {
    requireKind(actor, 'company');
    const org = await this.organizations.withAccount(actor.orgId);
    const people = await many<PersonRow>(
      this.ctx.db,
      `${SELECT_PERSON} WHERE e.org_id = $1 AND to_char(e.started_on, 'YYYY-MM') <= $2
         AND (e.ended_on IS NULL OR to_char(e.ended_on, 'YYYY-MM') >= $2) ORDER BY lower(p.name)`,
      [actor.orgId, input.period],
    );
    const month = new Date(`${input.period}-01T00:00:00Z`).toLocaleString('en-GB', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
    const leftOut: string[] = [];
    const id = await this.ctx.db.transaction(async (tx) => {
      await this.oneAtATime(tx, actor.orgId);
      const taken = await this.onPayroll(tx, actor.orgId, input.period);
      const before = await one<{ n: number }>(
        tx,
        `SELECT count(*)::int AS n FROM pay_runs WHERE org_id = $1 AND kind = 'payroll' AND period = $2 AND status <> 'cancelled'`,
        [actor.orgId, input.period],
      );
      const waiting = people.filter((person) => !taken.has(person.id));
      if (people.length && !waiting.length) {
        throw conflict(
          `Everybody is on a payroll run for ${month} already. Something extra goes onto that run while it is a draft, or out with "Pay a list".`,
        );
      }
      leftOut.push(...people.filter((person) => taken.has(person.id)).map((person) => person.name));
      return this.insertRun(
        tx,
        actor,
        {
          kind: 'payroll',
          title: before?.n ? `Payroll ${month} (${before.n + 1})` : `Payroll ${month}`,
          period: input.period,
          funding: input.funding ?? org.currency,
          useBalances: input.useBalances ?? true,
          payOn: input.payOn ?? null,
        },
        waiting.map((person) => {
          const payslip = makePayslip(person.base_pay, [], person.deductions);
          return {
            name: person.name,
            address: person.address,
            currency: person.currency,
            amount: payslip.net,
            payeeId: person.payee_id,
            personId: person.id,
            payslip,
          };
        }),
      );
    });
    /** `leftOut` are the people another run of this month pays. */
    return { ...(await this.get(actor, id)), leftOut };
  }

  /** Reads a list of payments from a spreadsheet: name, address, amount, currency, reference. Saves nothing. */
  async readBatch(actor: Actor, content: string) {
    requireAccount(actor);
    const rows = readCsv(content);
    const names = Object.keys(rows[0] ?? {});
    const column = (...options: string[]) => names.find((name) => options.includes(name)) ?? '';
    const [name, address, amount, currency, reference] = [
      column('name', 'payee', 'beneficiary'),
      column('address', 'wallet', 'account'),
      column('amount', 'net', 'total'),
      column('currency', 'ccy'),
      column('reference', 'message', 'remittance'),
    ];
    if (!name || !address || !amount || !currency) {
      throw badRequest('The spreadsheet needs the columns "name", "address", "amount" and "currency".');
    }
    if (rows.length > MAX_LINES) throw badRequest(`A run can have up to ${MAX_LINES} payments.`);
    const lines = [];
    for (const row of rows) {
      const value = readAmount(row[amount] ?? '');
      const code = (row[currency] ?? '').toUpperCase();
      const check = await this.payees.check(actor.orgId, {
        address: row[address] ?? '',
        name: row[name] ?? '',
      });
      const currencyCode = code as Currency;
      const payable = value !== null && value > 0 && toMicro(value) <= MAX_MICRO && isCurrency(code);
      const payment = {
        address: check.address,
        currency: currencyCode,
        amount: payable ? toMicro(value) : 0,
      };
      const again: string[] = !payable
        ? []
        : lines.some((line) => samePayment(line, payment))
          ? [TWICE]
          : await this.payees.sameAgain(actor.orgId, payment);
      const error =
        check.problems[0] ??
        (!row[name]
          ? 'The name is missing.'
          : value === null || value <= 0 || toMicro(value) > MAX_MICRO
            ? `"${row[amount]}" is not an amount that can be paid.`
            : !isCurrency(code)
              ? `${code || 'The currency'} cannot be paid here.`
              : null);
      lines.push({
        name: row[name] ?? '',
        address: check.address,
        currency: code as Currency,
        amount: value === null ? 0 : toMicro(value),
        reference: (row[reference] ?? '').slice(0, 140),
        payeeId: check.payeeId,
        warnings: [...check.warnings, ...again],
        error,
      });
    }
    return lines;
  }

  private async draft(actor: Actor, id: string): Promise<RunRow> {
    requireAccount(actor);
    const run = await this.row(id, actor.orgId);
    if (run.status !== 'draft') throw conflict('This run is not a draft any more, so it cannot be changed.');
    return run;
  }

  async updateDraft(
    actor: Actor,
    id: string,
    change: { title?: string; funding?: Currency; useBalances?: boolean; payOn?: string | null },
  ) {
    await this.draft(actor, id);
    await this.ctx.db.query(
      `UPDATE pay_runs SET title = COALESCE($2, title), funding = COALESCE($3, funding),
         use_balances = COALESCE($4, use_balances), pay_on = CASE WHEN $5 THEN $6::date ELSE pay_on END WHERE id = $1`,
      [
        id,
        change.title?.trim() || null,
        change.funding ?? null,
        change.useBalances ?? null,
        change.payOn !== undefined,
        change.payOn ?? null,
      ],
    );
    return this.get(actor, id);
  }

  /** Adds a bonus, overtime or expenses to one person's pay in this run. */
  async setExtras(actor: Actor, id: string, lineId: string, extras: PayExtra[]) {
    await this.draft(actor, id);
    const line = await one<LineRow & { deductions: DeductionRule[] | null }>(
      this.ctx.db,
      `SELECT l.*, e.deductions FROM pay_lines l LEFT JOIN people e ON e.id = l.person_id WHERE l.id = $1 AND l.run_id = $2`,
      [lineId, id],
    );
    if (!line?.payslip) throw notFound('Payslip');
    const payslip = makePayslip(line.payslip.base, extras, line.deductions ?? []);
    if (payslip.net <= 0) throw badRequest('The deductions leave nothing to pay.');
    await this.ctx.db.query('UPDATE pay_lines SET payslip = $2, amount = $3 WHERE id = $1', [
      lineId,
      JSON.stringify(payslip),
      payslip.net,
    ]);
    return this.get(actor, id);
  }

  async removeLine(actor: Actor, id: string, lineId: string) {
    await this.draft(actor, id);
    await this.ctx.db.query('DELETE FROM pay_lines WHERE id = $1 AND run_id = $2', [lineId, id]);
    return this.get(actor, id);
  }

  async discard(actor: Actor, id: string): Promise<void> {
    await this.draft(actor, id);
    await this.ctx.db.query(`UPDATE pay_runs SET status = 'cancelled', finished_at = $2 WHERE id = $1`, [
      id,
      this.ctx.clock.now(),
    ]);
  }

  /** What each line costs on top. Worked out here like the contract does, so 500 lines do not take 500 questions. */
  private async feeRule(
    currencies: Currency[],
  ): Promise<(line: { currency: Currency; amount: number }) => number> {
    const { chain } = this.ctx;
    const bps = Number(await chain.read<number>('settlement', 'feeBps'));
    const caps = new Map<Currency, number>();
    for (const currency of new Set(currencies)) {
      caps.set(
        currency,
        Number(await chain.read<bigint>('settlement', 'feeCap', [chain.coin(currency).address])),
      );
    }
    return ({ currency, amount }) => {
      const fee = portion(amount, bps);
      const cap = caps.get(currency) ?? 0;
      return cap && fee > cap ? cap : fee;
    };
  }

  /** Decides which coins a run uses: what is in the account where that covers it, the rest converted. */
  private async plan(
    run: RunRow,
    lines: Pick<LineRow, 'currency' | 'amount'>[],
    account: Hex,
  ): Promise<RunPlan> {
    const { chain } = this.ctx;
    const feeOf = await this.feeRule(lines.map((line) => line.currency));
    const totals = new Map<Currency, { amount: number; fee: number; count: number }>();
    for (const line of lines) {
      const total = totals.get(line.currency) ?? { amount: 0, fee: 0, count: 0 };
      totals.set(line.currency, {
        amount: total.amount + line.amount,
        fee: total.fee + feeOf(line),
        count: total.count + 1,
      });
    }
    const plan: RunPlan = { budgets: [], needs: [], conversions: [], cost: 0, short: [] };
    let fromFunding = 0;
    for (const [currency, total] of totals) {
      const need = total.amount + total.fee;
      const balance = await chain.balance(currency, account);
      const direct = currency === run.funding || (run.use_balances && balance >= need);
      plan.needs.push({ currency, ...total, source: direct ? 'balance' : 'conversion' });
      if (currency === run.funding) {
        fromFunding += need;
        plan.cost += need;
      } else if (direct) plan.budgets.push({ currency, maxSpend: need });
      else {
        const { offer, maxSpend } = await this.fx.costOf(need, currency, run.funding, run.pay_on !== null);
        plan.conversions.push({
          currency,
          amount: need,
          cost: offer.sellAmount,
          maxSpend,
          provider: offer.makerName,
          spreadBps: offer.spreadBps,
        });
        fromFunding += maxSpend;
        plan.cost += offer.sellAmount;
      }
    }
    if (fromFunding) {
      plan.budgets.push({ currency: run.funding, maxSpend: fromFunding });
      const available = await chain.balance(run.funding, account);
      if (available < plan.cost) plan.short.push({ currency: run.funding, needed: plan.cost, available });
    }
    // The contract wants the coins in the order of their addresses, so that none can be listed twice.
    plan.budgets.sort((a, b) => (chain.coin(a.currency).address < chain.coin(b.currency).address ? -1 : 1));
    return plan;
  }

  /** What is different from each person's last payroll, so that approvers need not compare the months by hand. */
  private async payChanges(orgId: string, lines: LineRow[]): Promise<Map<string, string[]>> {
    const rows = await many<{ person_id: string; currency: Currency; payslip: Payslip }>(
      this.ctx.db,
      `SELECT DISTINCT ON (l.person_id) l.person_id, l.currency, l.payslip
       FROM pay_lines l JOIN pay_runs r ON r.id = l.run_id
       WHERE r.org_id = $1 AND r.kind = 'payroll' AND l.status = 'paid' AND l.person_id = ANY($2::uuid[])
       ORDER BY l.person_id, l.paid_at DESC`,
      [orgId, lines.map((line) => line.person_id).filter((entry) => entry !== null)],
    );
    const last = new Map(rows.map((row) => [row.person_id, row]));
    return new Map(
      lines.map(({ id, person_id, currency, payslip }) => {
        const before = last.get(person_id ?? '');
        if (!payslip) return [id, []];
        const changes = payslip.extras.map(
          (extra) => `${formatMoney(extra.amount, currency)} extra, for ${sentence(extra.label)}`,
        );
        if (!before) return [id, ['On the payroll for the first time.', ...changes]];
        if (before.currency !== currency || before.payslip.base !== payslip.base) {
          const was = formatMoney(before.payslip.base, before.currency);
          changes.push(`Base pay is ${formatMoney(payslip.base, currency)}. Last time it was ${was}.`);
        }
        if (withheldAs(before.payslip) !== withheldAs(payslip)) {
          changes.push('Something else is withheld than last time.');
        }
        return [id, changes];
      }),
    );
  }

  /** Fixes the list and asks for approval. From here on nobody can change a line without the approvals becoming void. */
  async submit(actor: Actor, id: string) {
    const run = await this.draft(actor, id);
    const { account } = await this.organizations.withAccount(actor.orgId);
    const { chain } = this.ctx;
    const lines = await this.lines(id);
    if (!lines.length) throw badRequest('There is nobody to pay in this run.');
    const plan = await this.plan(run, lines, account);
    if (plan.short.length && !run.pay_on) {
      const { currency, needed, available } = plan.short[0]!;
      throw conflict(
        `This takes ${formatMoney(needed, currency)}, and the account holds ${formatMoney(available, currency)}. Add money, plan it for later or pay from another currency.`,
      );
    }
    const now = await chain.now();
    const start = run.pay_on ? Math.max(now, Date.parse(`${run.pay_on}T06:00:00Z`) / 1000) : now;
    await this.payees.requireCleared(actor.orgId, lines);
    const knownFrom = await Promise.all(
      lines.map((line) => chain.read<bigint>({ account }, 'knownFrom', [line.address])),
    );
    const billIds = lines.map((line) => line.bill_id).filter((entry): entry is string => entry !== null);
    const bills = await many<{ id: string; number: string; warnings: string[] }>(
      this.ctx.db,
      `SELECT id, number, warnings FROM bills WHERE id = ANY($1::uuid[]) AND warnings <> '[]' ORDER BY number`,
      [billIds],
    );
    let newPayees = false;
    const book = await this.payees.book(actor.orgId);
    const changes = await this.payChanges(actor.orgId, run.kind === 'payroll' ? lines : []);
    const found: { name: string; warnings: string[] }[] = [];
    for (const [i, line] of lines.entries()) {
      const from = Number(knownFrom[i]);
      const isNew = from === 0 || from > start;
      newPayees ||= isNew;
      const entry = book.get(line.address);
      const warnings = changes.get(line.id) ?? [];
      if (isNew || !entry) warnings.push(...(await this.payees.check(actor.orgId, line)).warnings);
      else warnings.push(...this.payees.misnamed(entry, line.name), ...this.payees.renamed(entry));
      if (run.kind === 'batch' && !line.bill_id) {
        const payment = { address: line.address, currency: line.currency, amount: line.amount };
        if (lines.slice(0, i).some((other) => samePayment(other, payment))) warnings.push(TWICE);
        else warnings.push(...(await this.payees.sameAgain(actor.orgId, payment, run.id)));
      }
      // What the bill itself says is listed with its number.
      const said = bills.find((bill) => bill.id === line.bill_id)?.warnings ?? [];
      found.push({ name: line.name, warnings: warnings.filter((text) => !said.includes(text)) });
    }

    const data = lines.map((line, index) => this.lineData({ ...line, idx: index }));
    const tree = payLineTree(data);
    // A run that was turned down or taken back can be sent again. Its next order carries a number: PV-4T7K9Q2M-2.
    const { sent } = (await one<{ sent: number }>(
      this.ctx.db,
      `SELECT count(*)::int AS sent FROM orders WHERE org_id = $1 AND kind = 'pay_run' AND links ->> 'runId' = $2`,
      [actor.orgId, run.id],
    ))!;
    const [prefix, code] = run.reference.split('-');
    const order = await this.orders.create(
      actor,
      actor.orgId,
      {
        kind: 'pay_run',
        message: {
          linesRoot: tree.root,
          lineCount: lines.length,
          budgets: plan.budgets.map(({ currency, maxSpend }) => ({
            token: chain.coin(currency).address,
            maxSpend,
          })),
          purchases: plan.conversions
            .map(({ currency, amount }) => ({ token: chain.coin(currency).address, maxAmount: amount }))
            .sort((a, b) => (a.token < b.token ? -1 : 1)),
          newPayees,
        },
        title: run.title,
        reference: sent ? `${prefix}-${code}-${sent + 1}` : run.reference,
        amount: plan.cost || plan.budgets[0]!.maxSpend,
        currency: plan.cost ? run.funding : plan.budgets[0]!.currency,
        links: { runId: run.id, billIds },
        warnings: [
          ...bills.flatMap((bill) => bill.warnings.map((text) => `Bill ${bill.number}: ${text}`)),
          ...groupWarnings(found),
        ],
        executeOn: run.pay_on,
      },
      async (tx, created) => {
        const moved = await one(
          tx,
          `UPDATE pay_runs SET status = 'awaiting_approval', order_id = $2, lines_root = $3, budgets = $4, reference = $5
           WHERE id = $1 AND status = 'draft' RETURNING id`,
          [id, created.id, tree.root, JSON.stringify(plan.budgets), created.reference],
        );
        if (!moved) throw conflict('Someone else sent this run for approval already.');
        // Gaps from removed lines close here. Two steps, because two lines may never share a number.
        await tx.query('UPDATE pay_lines SET idx = idx + $2 WHERE run_id = $1', [id, MAX_LINES * 2]);
        for (const [i, line] of lines.entries()) {
          await tx.query('UPDATE pay_lines SET idx = $2, proof = $3 WHERE id = $1', [
            line.id,
            i,
            JSON.stringify(getMerkleProof(tree, i)),
          ]);
        }
        if (billIds.length) {
          const taken = await many(
            tx,
            `UPDATE bills SET status = 'in_approval', order_id = $2 WHERE id = ANY($1::uuid[]) AND status = 'open' RETURNING id`,
            [billIds, created.id],
          );
          if (taken.length !== billIds.length)
            throw conflict('Someone else is paying one of these bills already.');
        }
      },
    );
    this.ctx.log.info({ order: order.reference }, 'Pay run sent for approval');
    return this.get(actor, id);
  }

  private lineData(
    line: Pick<LineRow, 'idx' | 'address' | 'currency' | 'amount' | 'invoice_hash' | 'reference'>,
  ): PayLineData {
    return {
      index: line.idx,
      payee: line.address,
      token: this.ctx.chain.coin(line.currency).address,
      amount: line.amount,
      invoiceId: line.invoice_hash,
      memo: textToBytes32(line.reference),
    };
  }

  // ------------------------------------------------------------------ paying

  /** Pays what is left of an approved run. Safe to call at any time and as often as wanted. */
  process(id: string): Promise<void> {
    const running = this.working.get(id);
    if (running) return running;
    const work = this.pay(id).finally(() => this.working.delete(id));
    this.working.set(id, work);
    return work;
  }

  private async pay(id: string): Promise<void> {
    const { db, chain, log } = this.ctx;
    const run = await one<RunRow>(db, `${SELECT_RUN} WHERE r.id = $1`, [id]);
    if (run?.status !== 'paying' || !run.order_hash) return;
    const org = await this.organizations.row(run.org_id);
    const account = { account: org.account! };
    try {
      const open = (await this.lines(id)).filter((line) => line.status === 'planned');
      await this.convertFor(run, open, account.account);
      for (let i = 0; i < open.length; i += CHUNK) {
        const chunk = open.slice(i, i + CHUNK);
        await chain.send(account, 'payLines', [
          run.order_hash,
          chunk.map((line) => ({
            ...this.lineData(line),
            index: BigInt(line.idx),
            amount: BigInt(line.amount),
          })),
          chunk.map((line) => line.proof ?? []),
        ]);
      }
    } catch (error) {
      if (!(error instanceof ChainRejection || error instanceof AppError)) throw error;
      log.warn({ run: run.reference, reason: error.message }, 'A pay run stopped before the end');
      await this.orders.sync();
      await db.query(
        `UPDATE pay_lines SET status = 'failed', error = $2 WHERE run_id = $1 AND status = 'planned'`,
        [id, error.message],
      );
    }
    await this.orders.sync();
    await db.query(
      `UPDATE pay_runs SET status = 'incomplete' WHERE id = $1 AND status = 'paying'
         AND NOT EXISTS (SELECT 1 FROM pay_lines l WHERE l.run_id = $1 AND l.status = 'planned')`,
      [id],
    );
  }

  /** Buys the coins the lines need and the approved budget does not contain. */
  private async convertFor(run: RunRow, open: LineRow[], account: Hex): Promise<void> {
    const { chain } = this.ctx;
    const feeOf = await this.feeRule(open.map((line) => line.currency));
    const inBudget = new Set(run.budgets.map((budget) => budget.currency));
    for (const currency of new Set(open.map((line) => line.currency))) {
      if (inBudget.has(currency)) continue;
      const need = open
        .filter((line) => line.currency === currency)
        .reduce((sum, line) => sum + line.amount + feeOf(line), 0);
      const token = chain.coin(currency).address;
      const { left, mayBuy } = await chain.read<{ left: bigint; mayBuy: bigint }>(
        { account },
        'getRunBudget',
        [run.order_hash, token],
      );
      // The approvers also signed how much of each coin the run may buy. If that falls short, some lines wait.
      const buyAmount = Math.min(need - Number(left), Number(mayBuy));
      if (buyAmount <= 0) continue;
      const { quote, signature } = await this.fx.quote(account, {
        sell: run.funding,
        buy: currency,
        buyAmount,
      });
      await chain.send({ account }, 'convertForPayRun', [run.order_hash, quoteForChain(quote), signature]);
    }
  }

  /** Tries the lines again that could not be paid. */
  async retry(actor: Actor, id: string) {
    requireAccount(actor);
    const run = await this.row(id, actor.orgId);
    if (run.status !== 'incomplete')
      throw conflict('Every payment of this run went out, or it is still being paid.');
    const order = await one<OrderRow>(this.ctx.db, 'SELECT * FROM orders WHERE id = $1', [run.order_id]);
    if (order!.valid_until.getTime() / 1000 < (await this.ctx.chain.now())) {
      throw conflict('The approval of this run has expired. Pay the rest in a new run.');
    }
    await this.ctx.db.transaction(async (tx) => {
      await tx.query(
        `UPDATE pay_lines SET status = 'planned', error = NULL WHERE run_id = $1 AND status = 'failed'`,
        [id],
      );
      await tx.query(`UPDATE pay_runs SET status = 'paying' WHERE id = $1`, [id]);
    });
    await this.process(id);
    return this.get(actor, id);
  }

  /**
   * Ends runs whose approval ran out before everybody was paid. The contract takes no payment of theirs any more, so
   * the bills in them are free again.
   */
  private async endLate(): Promise<number> {
    const now = await this.ctx.chain.now();
    return this.ctx.db.transaction(async (tx) => {
      const ended = await many<{ id: string; org_id: string; reference: string; order_id: string }>(
        tx,
        `UPDATE pay_runs r SET status = 'stopped', finished_at = $2 FROM orders o
         WHERE o.id = r.order_id AND r.status = 'incomplete' AND o.valid_until < to_timestamp($1)
         RETURNING r.id, r.org_id, r.reference, r.order_id`,
        [now, this.ctx.clock.now()],
      );
      for (const run of ended) {
        await this.history.append(tx, {
          type: 'run.stopped',
          actor: { ...SYSTEM_ACTOR, orgId: run.org_id },
          subject: { type: 'run', id: run.id },
          data: { reference: run.reference, reason: 'Its approval ran out before everybody was paid.' },
        });
      }
      await tx.query(
        `UPDATE bills SET status = 'open', order_id = NULL WHERE order_id = ANY($1::uuid[]) AND status <> 'paid'`,
        [ended.map((run) => run.order_id)],
      );
      return ended.length;
    });
  }

  /** A new draft with the payments of a run that did not go out, and that nothing else can still pay. */
  async copyUnpaid(actor: Actor, id: string) {
    requireAccount(actor);
    await this.endLate();
    const run = await this.row(id, actor.orgId);
    if (['paying', 'incomplete'].includes(run.status)) {
      throw conflict(
        'The contract can still make the missing payments of this run. Stop it first, so that nobody is paid twice.',
      );
    }
    if (!['stopped', 'cancelled'].includes(run.status)) {
      throw conflict('Only a run that ended early leaves payments to repeat.');
    }
    const partly = (await this.lines(id)).some((line) => line.status === 'paid');
    const copy = await this.ctx.db.transaction(async (tx) => {
      await this.oneAtATime(tx, actor.orgId);
      const lines = await this.missing(tx, run);
      if (!lines.length)
        throw conflict('The payments this run is missing are in another run already, or paid.');
      return this.insertRun(
        tx,
        actor,
        {
          kind: run.kind,
          title: partly && !run.title.endsWith(', the rest') ? `${run.title}, the rest` : run.title,
          period: run.period,
          funding: run.funding,
          useBalances: run.use_balances,
          payOn: null,
        },
        lines.map((line) => ({
          name: line.name,
          address: line.address,
          currency: line.currency,
          amount: line.amount,
          payeeId: line.payee_id,
          personId: line.person_id,
          billId: line.bill_id,
          invoiceId: line.invoice_hash,
          payslip: line.payslip,
          reference: line.remittance,
          repeats: line.repeats ?? line.id,
        })),
      );
    });
    return this.get(actor, copy);
  }

  /** Asks the contract to stop a run that has started. Takes one approval; what was paid stays paid. */
  async stop(actor: Actor, id: string) {
    requireAccount(actor);
    const run = await this.row(id, actor.orgId);
    if (!run.order_id || !['paying', 'incomplete'].includes(run.status))
      throw conflict('This run is not being paid.');
    const order = await this.orders.create(actor, actor.orgId, {
      kind: 'stop_order',
      message: { orderHash: run.order_hash! },
      title: `Stop ${run.reference}: ${run.title}`,
      links: { stops: run.order_id },
    });
    return this.orders.get(actor, order.id);
  }

  /** The keeper's part: goes on with runs that were interrupted, and ends those whose approval ran out. */
  async processAll(): Promise<number> {
    const rows = await many<{ id: string }>(
      this.ctx.db,
      `SELECT id FROM pay_runs WHERE status = 'paying' LIMIT 20`,
    );
    for (const { id } of rows) await this.process(id);
    return rows.length + (await this.endLate());
  }

  // ------------------------------------------------------------------ views

  private async row(id: string, orgId: string): Promise<RunRow> {
    const row = await one<RunRow>(this.ctx.db, `${SELECT_RUN} WHERE r.id = $1 AND r.org_id = $2`, [
      id,
      orgId,
    ]);
    if (!row) throw notFound('Pay run');
    return row;
  }

  private lines(id: string): Promise<LineRow[]> {
    return many<LineRow>(this.ctx.db, 'SELECT * FROM pay_lines WHERE run_id = $1 ORDER BY idx', [id]);
  }

  private view(row: RunRow) {
    return {
      id: row.id,
      reference: row.reference,
      kind: row.kind,
      title: row.title,
      period: row.period,
      funding: row.funding,
      useBalances: row.use_balances,
      status: row.status,
      payOn: row.pay_on,
      orderId: row.order_id,
      createdBy: row.creator_name ?? null,
      createdAt: iso(row.created_at),
      finishedAt: iso(row.finished_at),
    };
  }

  async list(actor: Actor, kind?: RunRow['kind']) {
    const rows = await many<
      RunRow & { count: number; paid: number; totals: { currency: Currency; amount: number }[] }
    >(
      this.ctx.db,
      `SELECT r.*, u.name AS creator_name, t.count, t.paid, t.totals FROM pay_runs r LEFT JOIN users u ON u.id = r.created_by
       CROSS JOIN LATERAL (SELECT COALESCE(sum(g.n), 0)::int AS count, COALESCE(sum(g.paid), 0)::int AS paid,
           COALESCE(jsonb_agg(jsonb_build_object('currency', g.currency, 'amount', g.amount) ORDER BY g.amount DESC), '[]') AS totals
         FROM (SELECT currency, count(*) AS n, count(*) FILTER (WHERE status = 'paid') AS paid, sum(amount) AS amount
           FROM pay_lines WHERE run_id = r.id GROUP BY currency) g) t
       WHERE r.org_id = $1 AND ($2::text IS NULL OR r.kind = $2) ORDER BY r.created_at DESC LIMIT 100`,
      [actor.orgId, kind ?? null],
    );
    return rows.map((row) => ({ ...this.view(row), count: row.count, paid: row.paid, totals: row.totals }));
  }

  async get(actor: Actor, id: string) {
    const row = await this.row(id, actor.orgId);
    const lines = await this.lines(id);
    const { info } = this.ctx.chain;
    let plan: RunPlan | null = null;
    let planError: string | null = null;
    if (row.status === 'draft' && lines.length) {
      const org = await this.organizations.row(actor.orgId);
      if (org.account) {
        plan = await this.plan(row, lines, org.account).catch((error: unknown) => {
          if (!(error instanceof AppError)) throw error;
          planError = error.message;
          return null;
        });
      }
    }
    return {
      ...this.view(row),
      plan,
      planError: planError as string | null,
      budgets: row.budgets,
      linesRoot: row.lines_root,
      /** How many payments of a run that has ended could go into a new one. */
      repeatable: ['stopped', 'cancelled'].includes(row.status)
        ? (await this.missing(this.ctx.db, row)).length
        : 0,
      runId: row.order_hash ?? null,
      order:
        row.order_id && row.status === 'awaiting_approval'
          ? await this.orders.get(actor, row.order_id)
          : null,
      lines: lines.map((line) => ({
        id: line.id,
        index: line.idx,
        name: line.name,
        address: line.address,
        payeeId: line.payee_id,
        billId: line.bill_id,
        currency: line.currency,
        amount: line.amount,
        reference: line.reference,
        remittance: line.remittance,
        /** With this, the fingerprint of the list can be worked out from the lines alone. */
        invoiceId: line.invoice_hash,
        payslip: line.payslip,
        status: line.status,
        error: line.error,
        receiptId: line.receipt_id,
        txHash: line.tx_hash,
        explorerUrl: explorerTxUrl(info, line.tx_hash),
        paidAt: iso(line.paid_at),
      })),
      history: await this.history.forSubject('run', id, { internal: true }),
    };
  }

  /** For whoever was paid: their own payslips, with what is needed to check them against the chain. */
  async myPay(actor: Actor) {
    const org = await this.organizations.row(actor.orgId);
    const rows = await many<
      LineRow & {
        employer: string;
        run_title: string;
        period: string | null;
        kind: string;
        lines_root: Hex;
        run_hash: Hex;
        block_number: number;
      }
    >(
      this.ctx.db,
      `SELECT l.*, o.name AS employer, r.title AS run_title, r.period, r.kind, r.lines_root, x.hash AS run_hash, c.block_number
       FROM pay_lines l JOIN pay_runs r ON r.id = l.run_id JOIN organizations o ON o.id = r.org_id JOIN orders x ON x.id = r.order_id
       JOIN receipts c ON c.receipt_id = l.receipt_id
       WHERE l.address = $1 AND l.status = 'paid' ORDER BY c.number DESC LIMIT 100`,
      [org.account],
    );
    return rows.map((row) => ({
      id: row.id,
      employer: row.employer,
      title: row.run_title,
      period: row.period,
      kind: row.kind,
      currency: row.currency,
      amount: row.amount,
      payslip: row.payslip,
      reference: row.reference,
      receiptId: row.receipt_id,
      txHash: row.tx_hash,
      blockNumber: row.block_number,
      paidAt: iso(row.paid_at),
      proof: { runId: row.run_hash, linesRoot: row.lines_root, line: this.lineData(row), proof: row.proof },
    }));
  }
}
