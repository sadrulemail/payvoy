import {
  currencyOf,
  findLookalikes,
  hasValidChecksum,
  isAddress,
  nameSimilarity,
  SAME_PARTY,
  screenName,
  shortAddress,
  ZERO_ADDRESS,
  type Currency,
  type Hex,
  type ScreeningMatch,
} from '@payvoy/core';
import type { Queryable } from '../db/client.js';
import type { Actor } from '../domain.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { eventActor, type HistoryService } from './history.js';
import type { OrderRow, OrderService } from './orders.js';
import type { OrganizationService, OrgRow } from './organizations.js';
import { groupWarnings, iso, lower, many, one, requireAccount, sentence, type Context } from './util.js';

export interface PayeeInput {
  name: string;
  isPerson?: boolean;
  country?: string | null;
  email?: string | null;
  currency?: Currency | null;
  /** Either a wallet address, or a Payvoy customer found by name. */
  address?: string;
  orgId?: string;
}

/** What is known about an address before any money goes there. */
export interface PayeeCheck {
  address: Hex;
  /** Reasons not to use the address at all. */
  problems: string[];
  /** Things a person should look into first. */
  warnings: string[];
  /** What speaks for it. */
  facts: string[];
  /** The Payvoy customer behind the address, where its name may be shown. */
  customer: { id: string; name: string; kind: string; country: string } | null;
  payeeId: string | null;
  matches: ScreeningMatch[];
}

export interface PayeeRow {
  id: string;
  org_id: string;
  name: string;
  checked_name: string;
  former_name: string | null;
  renamed_at: Date | null;
  is_person: boolean;
  country: string;
  email: string | null;
  address: Hex;
  currency: Currency;
  linked_org_id: string | null;
  known_from: Date | null;
  checks: { warnings?: string[]; facts?: string[] };
  archived_at: Date | null;
  created_at: Date;
}

type Known = Pick<PayeeRow, 'name' | 'address' | 'linked_org_id'>;

interface PayeeListRow extends PayeeRow {
  pending_order: string | null;
  payments: number;
  last_paid_at: Date | null;
  in_review: boolean;
}

/** An input after every check, ready to be saved. */
interface ResolvedPayee {
  name: string;
  check: PayeeCheck;
  country: string;
  isPerson: boolean;
  email: string | null;
  currency: Currency;
  linkedOrgId: string | null;
}

/** Below this share of common words, a name counts as somebody else's. */
const NAME_MATCH = 0.5;
export const namesFit = (one: string, other: string): boolean => nameSimilarity(one, other) >= NAME_MATCH;
/** Long enough for a bill that was entered twice, too short for what comes back every month. */
const SAME_AGAIN_DAYS = 14;
/** How long everybody who pays a renamed payee is told about the old name. */
const RENAMED_DAYS = 30;
const DAY = 86_400_000;
const dayText = (date: Date): string =>
  date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });

/**
 * The address book. Most money lost in company payments is lost before the payment: someone changes the account details
 * on an invoice, or an address is copied from the wrong place. So every new address is checked here, administrators
 * confirm it, and the account contract itself treats it as new for a while.
 */
export class PayeeService {
  constructor(
    private readonly ctx: Context,
    private readonly organizations: OrganizationService,
    private readonly orders: OrderService,
    private readonly history: HistoryService,
  ) {}

  /**
   * Looks at an address from every side. Changes nothing. With `anew`, an entry of the address book is looked at as if
   * it were not there yet.
   */
  async check(
    orgId: string,
    input: { address: string; name?: string | null },
    anew?: string,
  ): Promise<PayeeCheck> {
    const { chain, db } = this.ctx;
    const text = input.address.trim();
    const check: PayeeCheck = {
      address: lower(text),
      problems: [],
      warnings: [],
      facts: [],
      customer: null,
      payeeId: null,
      matches: input.name ? screenName(input.name) : [],
    };
    if (!isAddress(text)) {
      check.problems.push('This is not a wallet address. It starts with 0x and has 40 more characters.');
      return check;
    }
    if (!hasValidChecksum(text)) {
      check.problems.push(
        'At least one character is wrong: the capital letters in the address do not fit. Copy it again.',
      );
      return check;
    }
    const { address } = check;
    const org = await this.organizations.row(orgId);
    if (address === ZERO_ADDRESS) check.problems.push('Money sent to this address is lost.');
    if (address === org.account) check.problems.push('This is your own account.');
    const coin = chain.info.coins.find((entry) => entry.address === address || entry.feed === address);
    if (coin || Object.values(chain.info.contracts).includes(address)) {
      check.problems.push(
        `This is ${coin ? `the contract of the coin ${coin.symbol}` : 'one of the platform’s own contracts'}, not a wallet. Money sent there is lost.`,
      );
    }
    if (check.problems.length) return check;

    if (await chain.read<boolean>('screening', 'isSanctioned', [address])) {
      check.problems.push('This address is blocked by the screening list, so nothing can be sent to it.');
    }
    const entry = await this.find(orgId, { address });
    const existing = entry?.id === anew ? null : entry;
    const misnamed = existing ? this.misnamed(existing, input.name) : [];
    const { invoice, customer } = await this.behind(address);
    const fits = customer && input.name ? namesFit(input.name, customer.name) : null;
    if (existing) {
      check.payeeId = existing.id;
      check.facts.push(sentence(`Already in your address book as ${existing.name}`));
      check.warnings.push(...misnamed, ...this.renamed(existing));
    } else {
      const known = await many<Known & { listed: boolean }>(
        db,
        `SELECT name, address, linked_org_id, archived_at IS NULL AS listed FROM payees WHERE org_id = $1
         UNION ALL SELECT DISTINCT COALESCE(counterparty_name, 'an earlier payment'), counterparty, NULL::uuid, false
           FROM ledger_entries WHERE org_id = $1 AND amount < 0 AND kind IN ('payment', 'invoice', 'payroll', 'withdrawal')`,
        [orgId],
      );
      const twins = new Map(findLookalikes(address, known).map((entry) => [entry.address, entry.name]));
      for (const [twin, name] of twins) {
        check.warnings.push(
          `Looks like the address of ${name} (${shortAddress(twin)}) but is a different one. Someone may want you to mix them up.`,
        );
      }
      if (input.name) {
        const listed = known.filter((row) => row.listed);
        check.warnings.push(...this.moved(listed, { name: input.name, address, customer }));
      }
    }

    if (invoice?.status === 'paid') check.warnings.push('The invoice this address was made for is paid.');
    if (invoice?.status === 'cancelled')
      check.warnings.push('The invoice this address was made for was cancelled.');
    if (customer) {
      // A company's name is public. A person's is not, so a wrong guess learns nothing beyond "no".
      const visible = customer.kind !== 'person' || fits === true;
      if (visible && !invoice) check.customer = this.customer(customer);
      if (fits === false && !misnamed.length) {
        check.warnings.push(
          visible
            ? sentence(`The address belongs to ${customer.name}, not to ${input.name}`)
            : sentence(`The address belongs to a Payvoy customer with another name than ${input.name}`),
        );
      } else if (visible) {
        check.facts.push(
          invoice
            ? `Made for one invoice of ${customer.name}, a customer Payvoy has checked. Only they can get what arrives there.`
            : `Belongs to ${customer.name}, a customer Payvoy has checked.`,
        );
      }
    } else if (!existing) {
      const paid = await one<{ n: number }>(db, 'SELECT count(*)::int AS n FROM receipts WHERE payee = $1', [
        address,
      ]);
      if (paid?.n) check.facts.push('Other Payvoy customers have paid this address before.');
      else
        check.warnings.push(
          'Nobody on Payvoy has paid this address yet. Confirm it by phone, using a number you already have.',
        );
    }
    if (check.matches.length) {
      const { name, list } = check.matches[0]!;
      const reviewed = existing
        ? await one<{ cleared: boolean | null }>(
            db,
            `SELECT bool_and(status = 'cleared') AS cleared FROM screening_hits WHERE payee_id = $1`,
            [existing.id],
          )
        : null;
      if (reviewed?.cleared)
        check.facts.push(
          `Payvoy has compared the name with ${name} on a sanctions list (${list}): not the same.`,
        );
      else
        check.warnings.push(
          `The name is close to ${name} on a sanctions list (${list}). Payvoy reviews this before anything can be paid.`,
        );
    }
    return check;
  }

  /**
   * A known name with new payment details is what fraud against bookkeepers looks like. Only the customer whom the
   * address book already means may turn up with another address: each invoice brings its own.
   */
  moved(book: Known[], payee: { name: string; address: Hex; customer: Pick<OrgRow, 'id'> | null }): string[] {
    const namesakes = book.filter(
      (entry) => entry.address !== payee.address && nameSimilarity(entry.name, payee.name) >= SAME_PARTY,
    );
    const { customer } = payee;
    if (!namesakes.length || (customer && namesakes.some((entry) => entry.linked_org_id === customer.id)))
      return [];
    return [
      `You know ${namesakes[0]!.name} by another payment address. Changed payment details are the most common sign of fraud: call them before you pay, on a number you already have.`,
    ];
  }

  /** The active customer who gets what arrives at an address. */
  async behind(address: Hex) {
    // An invoice's own address can only pass money on to the company that issued it, so Payvoy can vouch for it.
    const invoice = await one<{ org_id: string; status: string }>(
      this.ctx.db,
      `SELECT org_id, status FROM invoices WHERE pay_address = $1 AND status <> 'draft'`,
      [address],
    );
    const org = invoice
      ? await this.organizations.row(invoice.org_id)
      : await this.organizations.byAddress(address);
    return { invoice, customer: org?.status === 'active' ? org : null };
  }

  /** The address book says who an address belongs to. Whoever approves has to know when somebody typed another name. */
  misnamed(entry: Pick<PayeeRow, 'name'>, given: string | null | undefined): string[] {
    return !given || namesFit(given, entry.name)
      ? []
      : [sentence(`In your address book this address belongs to ${entry.name}, not to ${given}`)];
  }

  /** An address that was confirmed under one name and now carries another. */
  renamed(entry: PayeeRow): string[] {
    const former = this.formerName(entry);
    return former ? [sentence(`Until ${dayText(entry.renamed_at!)} this payee was called ${former}`)] : [];
  }

  private formerName(entry: PayeeRow): string | null {
    const since = this.ctx.clock.now().getTime() - RENAMED_DAYS * DAY;
    return entry.renamed_at && entry.renamed_at.getTime() > since ? entry.former_name : null;
  }

  /** The same amount to the same address within days is mostly a mistake. Says where the other payment is. */
  async sameAgain(
    orgId: string,
    payment: { address: Hex; amount: number; currency: Currency },
    exceptRun: string | null = null,
  ): Promise<string[]> {
    const other = await one<{ at: Date; reference: string | null }>(
      this.ctx.db,
      `SELECT paid_at AS at, NULL AS reference FROM receipts
         WHERE payer_org_id = $1 AND payee = $2 AND amount = $3 AND currency = $4 AND paid_at > $5
       UNION ALL SELECT created_at, reference FROM orders WHERE org_id = $1 AND kind = 'payment' AND counterparty = $2
         AND amount = $3 AND currency = $4 AND status IN ('awaiting_approval', 'scheduled', 'executing')
       UNION ALL SELECT r.created_at, r.reference FROM pay_lines l JOIN pay_runs r ON r.id = l.run_id
         WHERE r.org_id = $1 AND l.address = $2 AND l.amount = $3 AND l.currency = $4 AND l.status <> 'paid'
           AND r.status NOT IN ('cancelled', 'stopped') AND r.id IS DISTINCT FROM $6
       ORDER BY at DESC LIMIT 1`,
      [
        orgId,
        payment.address,
        payment.amount,
        payment.currency,
        new Date(this.ctx.clock.now().getTime() - SAME_AGAIN_DAYS * DAY),
        exceptRun,
      ],
    );
    if (!other) return [];
    if (other.reference)
      return [`The same amount for this address is on its way already: ${other.reference}.`];
    return [
      `The same amount went to this address on ${dayText(other.at)}. Make sure it is not the same bill again.`,
    ];
  }

  private customer(org: OrgRow) {
    return { id: org.id, name: org.name, kind: org.kind, country: org.country };
  }

  /** Reads an input that names either an address or a customer. */
  private async resolve(orgId: string, input: PayeeInput): Promise<ResolvedPayee> {
    const linked = input.orgId ? await this.organizations.row(input.orgId) : null;
    if (linked && (!linked.account || linked.status !== 'active'))
      throw badRequest('This customer has no open account yet.');
    const address = linked?.account ?? input.address;
    if (!address) throw badRequest('Enter a wallet address or choose a Payvoy customer.');
    const name = (linked?.name ?? input.name).trim();
    const check = await this.check(orgId, { address, name });
    if (check.problems.length) throw badRequest(check.problems[0]!);
    const country = (input.country ?? linked?.country ?? check.customer?.country)?.toUpperCase();
    if (!country) throw badRequest('Enter the country of the payee.');
    return {
      name,
      check,
      country,
      isPerson: linked ? linked.kind === 'person' : (input.isPerson ?? false),
      email: input.email?.trim().toLowerCase() || null,
      currency: input.currency ?? linked?.currency ?? currencyOf(country),
      linkedOrgId: linked?.id ?? check.customer?.id ?? null,
    };
  }

  /**
   * Adds payees and asks the administrators to put their addresses into the account's own address book. Paying them
   * before that is possible, but takes extra approvals.
   */
  async addMany(
    actor: Actor,
    inputs: PayeeInput[],
    also?: (tx: Queryable, ids: string[]) => Promise<void>,
  ): Promise<{ ids: string[]; orderId: string | null }> {
    requireAccount(actor);
    const org = await this.organizations.withAccount(actor.orgId);
    const entries: ResolvedPayee[] = [];
    for (const input of inputs) entries.push(await this.resolve(actor.orgId, input));
    const twice = entries.find(
      (entry, i) => entries.findIndex((other) => other.check.address === entry.check.address) !== i,
    );
    if (twice) throw badRequest(`The address of ${twice.name} appears twice.`);
    const present = entries.find((entry) => entry.check.payeeId);
    if (present) throw conflict(`${present.name} is already in your address book.`);

    const news: { address: Hex; name: string }[] = [];
    const knownFrom = new Map<string, Date | null>();
    for (const { check, name } of entries) {
      const at = Number(
        await this.ctx.chain.read<bigint>({ account: org.account }, 'knownFrom', [check.address]),
      );
      knownFrom.set(check.address, at ? new Date(at * 1000) : null);
      if (!at) news.push({ address: check.address, name });
    }
    const save = async (tx: Queryable): Promise<string[]> => {
      const ids: string[] = [];
      for (const entry of entries) {
        const row = await one<{ id: string }>(
          tx,
          `INSERT INTO payees (org_id, name, checked_name, is_person, country, email, address, currency, linked_org_id,
             known_from, checks, created_by, created_at)
           VALUES ($1, $2, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
           ON CONFLICT (org_id, address) DO UPDATE SET name = EXCLUDED.name, checked_name = EXCLUDED.checked_name,
             former_name = NULL, renamed_at = NULL, is_person = EXCLUDED.is_person,
             country = EXCLUDED.country, email = EXCLUDED.email, currency = EXCLUDED.currency,
             linked_org_id = EXCLUDED.linked_org_id, checks = EXCLUDED.checks, archived_at = NULL RETURNING id`,
          [
            actor.orgId,
            entry.name,
            entry.isPerson,
            entry.country,
            entry.email,
            entry.check.address,
            entry.currency,
            entry.linkedOrgId,
            knownFrom.get(entry.check.address) ?? null,
            JSON.stringify({ warnings: entry.check.warnings, facts: entry.check.facts }),
            actor.userId,
            this.ctx.clock.now(),
          ],
        );
        ids.push(row!.id);
        if (entry.check.matches.length) {
          await this.organizations.recordHit(tx, {
            orgId: actor.orgId,
            name: entry.name,
            context: 'New payee',
            matches: entry.check.matches,
            payeeId: row!.id,
          });
        }
        await tx.query(
          `UPDATE bills SET payee_id = $3 WHERE org_id = $1 AND address = $2 AND payee_id IS NULL`,
          [actor.orgId, entry.check.address, row!.id],
        );
      }
      await also?.(tx, ids);
      return ids;
    };
    if (!news.length) return { ids: await this.ctx.db.transaction(save), orderId: null };

    let ids: string[] = [];
    const order = await this.orders.create(
      actor,
      actor.orgId,
      {
        kind: 'set_payees',
        message: { payees: news.map((entry) => entry.address), known: true },
        title:
          news.length === 1
            ? `Add ${news[0]!.name} to the address book`
            : `Add ${news.length} payees to the address book`,
        ...(news.length === 1 ? { counterparty: news[0]!.address, counterpartyName: news[0]!.name } : {}),
        warnings: groupWarnings(entries.map(({ name, check }) => ({ name, warnings: check.warnings }))),
      },
      async (tx, created) => {
        ids = await save(tx);
        await tx.query('UPDATE orders SET links = $2 WHERE id = $1', [
          created.id,
          JSON.stringify({ payeeIds: ids }),
        ]);
      },
    );
    return { ids, orderId: order.id };
  }

  /** The entry in the address book that an input means, if there is one. */
  async find(orgId: string, input: Pick<PayeeInput, 'address' | 'orgId'>): Promise<PayeeRow | null> {
    const address = input.orgId ? (await this.organizations.row(input.orgId)).account : input.address;
    if (!address) return null;
    return one<PayeeRow>(
      this.ctx.db,
      'SELECT * FROM payees WHERE org_id = $1 AND address = $2 AND archived_at IS NULL',
      [orgId, lower(address.trim())],
    );
  }

  /** The whole address book, by address. */
  async book(orgId: string): Promise<Map<Hex, PayeeRow>> {
    const rows = await many<PayeeRow>(
      this.ctx.db,
      'SELECT * FROM payees WHERE org_id = $1 AND archived_at IS NULL',
      [orgId],
    );
    return new Map(rows.map((row) => [row.address, row]));
  }

  async add(actor: Actor, input: PayeeInput) {
    const { ids, orderId } = await this.addMany(actor, [input]);
    return { payee: await this.get(actor, ids[0]!), orderId };
  }

  async row(orgId: string, id: string): Promise<PayeeRow> {
    const row = await one<PayeeRow>(this.ctx.db, 'SELECT * FROM payees WHERE id = $1 AND org_id = $2', [
      id,
      orgId,
    ]);
    if (!row) throw notFound('Payee');
    return row;
  }

  /** Refuses what sanctions screening holds back: a blocked address, and a name nobody at Payvoy has compared yet. */
  async requireCleared(orgId: string, payees: { address: Hex; name: string }[]): Promise<void> {
    const rows = await many<{ address: Hex; listed: boolean; in_review: boolean }>(
      this.ctx.db,
      `SELECT p.address, p.archived_at IS NULL AS listed,
         EXISTS (SELECT 1 FROM screening_hits h WHERE h.payee_id = p.id AND h.status <> 'cleared') AS in_review
       FROM payees p WHERE p.org_id = $1 AND p.address = ANY($2)`,
      [orgId, payees.map(({ address }) => address)],
    );
    const entries = new Map(rows.map((row) => [row.address, row]));
    // The contract would refuse a blocked address as well, but only after everybody has approved.
    const blocked = await Promise.all(
      payees.map(({ address }) => this.ctx.chain.read<boolean>('screening', 'isSanctioned', [address])),
    );
    for (const [i, { address, name }] of payees.entries()) {
      if (blocked[i])
        throw conflict(
          `The address of ${name} is blocked by the screening list, so nothing can be sent to it.`,
        );
      const entry = entries.get(address);
      if (entry?.in_review)
        throw conflict(
          `Payvoy is still reviewing a possible sanctions match for ${name}. Nothing can be paid until then.`,
        );
      const [match] = entry?.listed ? [] : screenName(name);
      if (match)
        throw conflict(
          `${name} is close to ${match.name} on a sanctions list. Add this payee to your address book first: Payvoy compares the two there.`,
        );
    }
  }

  private async rows(orgId: string, id: string | null): Promise<PayeeListRow[]> {
    return many<PayeeListRow>(
      this.ctx.db,
      `SELECT p.*,
         (SELECT o.id FROM orders o WHERE o.org_id = p.org_id AND o.kind = 'set_payees' AND o.status = 'awaiting_approval'
            AND o.links->'payeeIds' ? p.id::text LIMIT 1) AS pending_order,
         (SELECT count(*)::int FROM receipts r WHERE r.payer_org_id = p.org_id AND r.payee = p.address) AS payments,
         (SELECT max(r.paid_at) FROM receipts r WHERE r.payer_org_id = p.org_id AND r.payee = p.address) AS last_paid_at,
         EXISTS (SELECT 1 FROM screening_hits h WHERE h.payee_id = p.id AND h.status <> 'cleared') AS in_review
       FROM payees p WHERE p.org_id = $1 AND ($2::uuid IS NULL OR p.id = $2) AND (p.archived_at IS NULL OR p.id = $2)
       ORDER BY lower(p.name)`,
      [orgId, id],
    );
  }

  private view(row: PayeeListRow, now: number) {
    const known = row.known_from !== null && row.known_from.getTime() / 1000 <= now;
    return {
      id: row.id,
      name: row.name,
      isPerson: row.is_person,
      country: row.country,
      email: row.email,
      address: row.address,
      currency: row.currency,
      isCustomer: row.linked_org_id !== null,
      /** `known` payees cost no extra approvals. `waiting` ones are confirmed, but too recently. */
      standing: known
        ? 'known'
        : row.known_from
          ? 'waiting'
          : row.pending_order
            ? 'in_approval'
            : 'unconfirmed',
      knownFrom: iso(row.known_from),
      /** An order about this address that still waits: to add it, or to remove one the contract knows. */
      pendingOrderId: row.pending_order,
      inReview: row.in_review,
      /** What was found on the day the payee was added. */
      warnings: row.checks.warnings ?? [],
      facts: row.checks.facts ?? [],
      /** For a month after an administrator gave the address another name. */
      formerName: this.formerName(row),
      payments: row.payments,
      lastPaidAt: iso(row.last_paid_at),
      archived: row.archived_at !== null,
      createdAt: iso(row.created_at),
    };
  }

  async list(actor: Actor) {
    const now = await this.ctx.chain.now();
    return (await this.rows(actor.orgId, null)).map((row) => this.view(row, now));
  }

  async get(actor: Actor, id: string) {
    const [row] = await this.rows(actor.orgId, id);
    if (!row) throw notFound('Payee');
    const payments = await many<{
      receipt_id: string;
      amount: number;
      currency: Currency;
      paid_at: Date;
      tx_hash: string;
    }>(
      this.ctx.db,
      `SELECT receipt_id, amount, currency, paid_at, tx_hash FROM receipts WHERE payer_org_id = $1 AND payee = $2
       ORDER BY number DESC LIMIT 20`,
      [actor.orgId, row.address],
    );
    return {
      ...this.view(row, await this.ctx.chain.now()),
      history: payments.map((entry) => ({
        receiptId: entry.receipt_id,
        amount: entry.amount,
        currency: entry.currency,
        at: iso(entry.paid_at),
        txHash: entry.tx_hash,
      })),
    };
  }

  /** Changes how a payee is described. A different address is a different payee and goes through every check again. */
  async update(
    actor: Actor,
    id: string,
    change: { name?: string; email?: string | null; country?: string; currency?: Currency },
  ) {
    requireAccount(actor);
    const row = await this.row(actor.orgId, id);
    const name = change.name?.trim() || row.name;
    const matches = name === row.name ? [] : screenName(name);
    // Approvers go by the name. A typing error can be corrected by anyone, but not one payee turned into another.
    const another = !namesFit(name, row.checked_name);
    if (another && actor.role !== 'admin')
      throw forbidden(
        `This address was confirmed as ${row.checked_name}. Only an administrator can give it another name.`,
      );
    const former = this.formerName(row) ?? row.checked_name;
    await this.ctx.db.transaction(async (tx) => {
      await tx.query('UPDATE payees SET name = $2, email = $3, country = $4, currency = $5 WHERE id = $1', [
        id,
        name,
        change.email === undefined ? row.email : change.email,
        change.country ?? row.country,
        change.currency ?? row.currency,
      ]);
      if (another) {
        await tx.query(
          'UPDATE payees SET checked_name = $2, former_name = $3, renamed_at = $4 WHERE id = $1',
          [id, name, namesFit(name, former) ? null : former, this.ctx.clock.now()],
        );
        await this.history.append(tx, {
          type: 'payee.changed',
          actor: eventActor(actor),
          subject: { type: 'payee', id: row.address },
          data: { change: 'Renamed' },
        });
      }
      if (matches.length) {
        await this.organizations.recordHit(tx, {
          orgId: actor.orgId,
          name,
          context: 'Payee renamed',
          matches,
          payeeId: id,
        });
      }
    });
    return this.get(actor, id);
  }

  /** Asks once more for the confirmation of an address, after it was turned down or nobody answered in time. */
  async askAgain(actor: Actor, id: string) {
    requireAccount(actor);
    const row = await this.row(actor.orgId, id);
    const { standing, archived } = await this.get(actor, id);
    if (archived || standing !== 'unconfirmed')
      throw conflict('There is nothing to confirm: this address is known, or already waiting for approval.');
    const { problems, warnings } = await this.check(actor.orgId, row, id);
    if (problems.length) throw badRequest(problems[0]!);
    const order = await this.orders.create(actor, actor.orgId, {
      kind: 'set_payees',
      message: { payees: [row.address], known: true },
      title: `Add ${row.name} to the address book`,
      counterparty: row.address,
      counterpartyName: row.name,
      links: { payeeIds: [id] },
      warnings: groupWarnings([{ name: row.name, warnings }]),
    });
    return { payee: await this.get(actor, id), orderId: order.id };
  }

  /** Takes a payee out of the address book, on the chain as well if it got there. */
  async remove(actor: Actor, id: string): Promise<{ orderId: string | null }> {
    requireAccount(actor);
    const row = await this.row(actor.orgId, id);
    const used = await one(this.ctx.db, 'SELECT 1 FROM people WHERE payee_id = $1 AND ended_on IS NULL', [
      id,
    ]);
    if (used) throw conflict('This payee is on your payroll. End that first.');
    const waiting = await one<OrderRow>(
      this.ctx.db,
      `SELECT * FROM orders WHERE org_id = $1 AND kind = 'set_payees' AND status = 'awaiting_approval'
         AND links->'payeeIds' ? $2`,
      [actor.orgId, id],
    );
    if (row.known_from) {
      if (waiting) throw conflict('Removing this payee is already waiting for approval.');
      // The entry stays until the contract has forgotten the address, so that turning the order down changes nothing.
      const order = await this.orders.create(actor, actor.orgId, {
        kind: 'set_payees',
        message: { payees: [row.address], known: false },
        title: `Remove ${row.name} from the address book`,
        counterparty: row.address,
        counterpartyName: row.name,
        links: { payeeIds: [id] },
      });
      return { orderId: order.id };
    }
    if (waiting && (waiting.links.payeeIds?.length ?? 0) > 1) {
      throw conflict(
        `Order ${waiting.reference} adds this payee together with others. Turn it down first, or wait until it is through.`,
      );
    }
    await this.ctx.db.transaction(async (tx) => {
      if (waiting) await this.orders.close(tx, waiting, 'cancelled', 'The payee was removed again.', actor);
      await tx.query('UPDATE payees SET archived_at = $2 WHERE id = $1', [id, this.ctx.clock.now()]);
    });
    return { orderId: null };
  }
}
