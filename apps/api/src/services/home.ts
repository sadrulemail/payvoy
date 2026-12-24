import { addDays, CURRENCIES, dateOf, type Currency } from '@payvoy/core';
import type { Actor } from '../domain.js';
import type { EscrowService } from './escrow.js';
import type { FxService } from './fx.js';
import type { HistoryService } from './history.js';
import type { IndexerService } from './indexer.js';
import type { KeeperService } from './keeper.js';
import type { LedgerService } from './ledger.js';
import type { OrderService } from './orders.js';
import { requireOperator, type OrganizationService } from './organizations.js';
import type { SignerService } from './signers.js';
import { billDue, many, one, rateAt, type Context } from './util.js';

interface Parts {
  organizations: OrganizationService;
  signers: SignerService;
  orders: OrderService;
  ledger: LedgerService;
  escrow: EscrowService;
  fx: FxService;
  history: HistoryService;
  indexer: IndexerService;
  keeper: KeeperService;
}

interface Total {
  currency: Currency;
  amount: number;
}

/** The first page after signing in: what is there, what is going on, and what waits for this person. */
export class HomeService {
  constructor(
    private readonly ctx: Context,
    private readonly parts: Parts,
  ) {}

  async get(actor: Actor) {
    switch (actor.orgKind) {
      case 'operator':
        return { kind: 'operator' as const, ...(await this.operator(actor)) };
      case 'maker':
        return { kind: 'maker' as const, desk: await this.parts.fx.desk(actor) };
      case 'arbiter':
        return { kind: 'arbiter' as const, deals: await this.parts.escrow.list(actor) };
      default:
        return { kind: 'account' as const, ...(await this.account(actor)) };
    }
  }

  // ------------------------------------------------------------------ companies and people

  private async account(actor: Actor) {
    const { organizations, signers, orders, ledger, escrow } = this.parts;
    const { db, clock } = this.ctx;
    const organisation = await organizations.get(actor.orgId);
    const today = dateOf(clock.now());
    const soon = addDays(today, 7);
    if (!organisation.openedTx) return { organisation, opened: false as const };

    const [balances, inbox, bills, invoices, deals, runs, setup, cashflow, recent] = await Promise.all([
      ledger.balances(actor),
      orders.inbox(actor),
      many<Total & { overdue: number; soon: number }>(
        db,
        `SELECT b.currency, sum(${billDue('$4')})::bigint AS amount,
           (count(*) FILTER (WHERE b.due_on < $2))::int AS overdue, (count(*) FILTER (WHERE b.due_on >= $2))::int AS soon
         FROM bills b LEFT JOIN invoices i ON i.id = b.invoice_id
         WHERE b.org_id = $1 AND b.status = 'open' AND b.due_on <= $3 GROUP BY b.currency ORDER BY amount DESC`,
        [actor.orgId, today, soon, clock.now()],
      ),
      many<Total & { overdue: number }>(
        db,
        `SELECT currency, sum(amount - paid)::bigint AS amount, count(*)::int AS overdue FROM invoices
         WHERE org_id = $1 AND status IN ('open', 'part_paid') AND due_on < $2 GROUP BY currency ORDER BY amount DESC`,
        [actor.orgId, today],
      ),
      escrow.list(actor),
      one<{ drafts: number; incomplete: number }>(
        db,
        `SELECT (count(*) FILTER (WHERE status = 'draft'))::int AS drafts,
           (count(*) FILTER (WHERE status = 'incomplete'))::int AS incomplete FROM pay_runs WHERE org_id = $1`,
        [actor.orgId],
      ),
      this.setup(actor),
      this.cashflow(actor.orgId, organisation.currency),
      ledger.entries(actor, { limit: 8, offset: 0 }),
    ]);
    const signer = await signers.activeOf(actor);
    const behind = actor.role === 'admin' ? await signers.behind(actor.orgId) : [];
    return {
      organisation,
      opened: true as const,
      balances,
      todo: {
        approvals: {
          yours: inbox.filter((entry) => entry.canApprove).length,
          all: inbox.length,
          first: inbox.slice(0, 4),
        },
        bills: { totals: bills, overdue: total(bills, 'overdue'), soon: total(bills, 'soon') },
        invoices: { totals: invoices, overdue: total(invoices, 'overdue') },
        deals: deals.filter((deal) => deal.yourMove.length > 0),
        runs: runs ?? { drafts: 0, incomplete: 0 },
        keysBehind: behind.map(({ name }) => name),
      },
      yourKey: signer?.roles ? signers.view(signer) : null,
      setup,
      cashflow,
      recent,
    };
  }

  /** What a new customer has not done yet. Empty once everything is in place. */
  private async setup(actor: Actor) {
    const row = await one<{
      hosted: number;
      people: number;
      payees: number;
      policy: boolean;
      money: boolean;
    }>(
      this.ctx.db,
      `SELECT (SELECT count(*)::int FROM signers WHERE org_id = $1 AND kind = 'hosted' AND status = 'active') AS hosted,
         (SELECT count(*)::int FROM users WHERE org_id = $1 AND active) AS people,
         (SELECT count(*)::int FROM payees WHERE org_id = $1 AND archived_at IS NULL) AS payees,
         EXISTS (SELECT 1 FROM ledger_entries WHERE org_id = $1) AS money,
         EXISTS (SELECT 1 FROM organizations WHERE id = $1 AND jsonb_array_length(policy->'tiers') > 1) AS policy`,
      [actor.orgId],
    );
    const company = actor.orgKind === 'company';
    return [
      { step: 'money', done: row!.money, applies: true },
      { step: 'payees', done: row!.payees > 0, applies: true },
      { step: 'team', done: row!.people > 1, applies: company },
      { step: 'policy', done: row!.policy, applies: company },
      { step: 'passkeys', done: row!.hosted === 0, applies: true },
    ]
      .filter((entry) => entry.applies)
      .map(({ step, done }) => ({ step, done }));
  }

  /** Money in and out per month, in the company's own currency. Exchanges between own balances do not count. */
  private async cashflow(orgId: string, home: Currency) {
    const start = `${addDays(`${dateOf(this.ctx.clock.now()).slice(0, 7)}-01`, -150).slice(0, 7)}-01`;
    const rows = await many<{ month: string; incoming: number; outgoing: number }>(
      this.ctx.db,
      `SELECT to_char(e.at, 'YYYY-MM') AS month,
         COALESCE(sum(e.amount * r.price / h.price) FILTER (WHERE e.amount > 0), 0)::bigint AS incoming,
         COALESCE(-sum(e.amount * r.price / h.price) FILTER (WHERE e.amount < 0), 0)::bigint AS outgoing
       FROM ledger_entries e ${rateAt('r', 'e.currency', 'e.at')} ${rateAt('h', '$2', 'e.at')}
       WHERE e.org_id = $1 AND e.kind <> 'conversion' AND e.at >= $3::date GROUP BY 1 ORDER BY 1`,
      [orgId, home, start],
    );
    const months: { month: string; incoming: number; outgoing: number }[] = [];
    for (let month = start; month <= dateOf(this.ctx.clock.now()); month = nextMonth(month)) {
      const key = month.slice(0, 7);
      months.push(rows.find((row) => row.month === key) ?? { month: key, incoming: 0, outgoing: 0 });
    }
    return { currency: home, months };
  }

  // ------------------------------------------------------------------ the operator

  private async operator(actor: Actor) {
    requireOperator(actor);
    const { db, chain, clock } = this.ctx;
    const [totals, queues, days, currencies, corridors, balance] = await Promise.all([
      this.totals(),
      one<{ review: number; hits: number; stuck: number; collecting: number; held: number }>(
        db,
        `SELECT (SELECT count(*)::int FROM organizations WHERE status = 'review') AS review,
           (SELECT count(*)::int FROM screening_hits WHERE status = 'open') AS hits,
           (SELECT count(*)::int FROM orders WHERE status = 'executing' AND updated_at < $1) AS stuck,
           (SELECT count(*)::int FROM invoices WHERE to_collect <> '{}') AS collecting,
           (SELECT count(*)::int FROM held_payouts WHERE amount > 0) AS held`,
        [new Date(clock.now().getTime() - 120_000)],
      ),
      many<{ day: string; usd: number; count: number }>(
        db,
        `SELECT to_char(e.paid_at, 'YYYY-MM-DD') AS day, sum(e.amount * r.price / 100000000)::bigint AS usd, count(*)::int AS count
         FROM receipts e ${rateAt('r', 'e.currency', 'e.paid_at')} WHERE e.paid_at >= $1 GROUP BY 1 ORDER BY 1`,
        [new Date(clock.now().getTime() - 90 * 86_400_000)],
      ),
      many<{ currency: Currency; usd: number; count: number }>(
        db,
        `SELECT e.currency, sum(e.amount * r.price / 100000000)::bigint AS usd, count(*)::int AS count
         FROM receipts e ${rateAt('r', 'e.currency', 'e.paid_at')} GROUP BY 1 ORDER BY 2 DESC`,
      ),
      many<{ from: string; to: string; usd: number; count: number }>(
        db,
        `SELECT a.country AS "from", b.country AS "to", sum(e.amount * r.price / 100000000)::bigint AS usd, count(*)::int AS count
         FROM receipts e JOIN organizations a ON a.id = e.payer_org_id JOIN organizations b ON b.id = e.payee_org_id
         ${rateAt('r', 'e.currency', 'e.paid_at')} WHERE a.country <> b.country GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 8`,
      ),
      this.feeBalance(),
    ]);
    const {
      anchors: [latest],
    } = await this.parts.history.anchors(1);
    return {
      totals,
      queues: queues!,
      volume: days,
      currencies,
      corridors,
      feeBalance: balance,
      system: {
        network: chain.info.network,
        chainId: chain.info.chainId,
        block: await chain.blockNumber(),
        indexed: await this.parts.indexer.position(),
        keeper: this.parts.keeper.status(),
        lastAnchor: latest ?? null,
        contracts: chain.info.contracts,
        operator: chain.info.operator,
      },
    };
  }

  /** What the platform has earned and holds. */
  private async feeBalance() {
    const { chain } = this.ctx;
    const all = await Promise.all(
      chain.info.coins.map(async ({ currency }) => ({
        currency,
        amount: await chain.balance(currency, chain.info.operator),
      })),
    );
    return all.filter((entry) => entry.amount > 0);
  }

  private async totals() {
    const now = this.ctx.clock.now();
    const row = await one<{
      companies: number;
      people: number;
      payments: number;
      usd: number;
      fees: number;
      invoices: number;
      countries: number;
      escrow: number;
      converted: number;
      last30: number;
    }>(
      this.ctx.db,
      `SELECT (SELECT count(*)::int FROM organizations WHERE kind = 'company' AND opened_tx IS NOT NULL) AS companies,
         (SELECT count(*)::int FROM organizations WHERE kind = 'person' AND opened_tx IS NOT NULL) AS people,
         (SELECT count(*)::int FROM organizations WHERE opened_tx IS NOT NULL) AS accounts,
         (SELECT count(DISTINCT country)::int FROM organizations WHERE opened_tx IS NOT NULL) AS countries,
         (SELECT count(*)::int FROM invoices WHERE issued_tx IS NOT NULL) AS invoices,
         (SELECT COALESCE(sum(m.amount * p.price / 100000000), 0)::bigint FROM deal_milestones m JOIN deals d ON d.id = m.deal_id
            ${rateAt('p', 'd.currency', '$2')}
            WHERE m.status IN ('funded', 'submitted', 'disputed')) AS escrow,
         (SELECT COALESCE(sum(c.sell_amount * r.price / 100000000), 0)::bigint FROM conversions c
            ${rateAt('r', 'c.sell_currency', 'c.at')}) AS converted,
         count(*)::int AS payments, COALESCE(sum(e.amount * r.price / 100000000), 0)::bigint AS usd,
         COALESCE(sum(e.fee * r.price / 100000000), 0)::bigint AS fees,
         COALESCE(sum(e.amount * r.price / 100000000) FILTER (WHERE e.paid_at >= $1), 0)::bigint AS last30
       FROM receipts e ${rateAt('r', 'e.currency', 'e.paid_at')}`,
      [new Date(now.getTime() - 30 * 86_400_000), now],
    );
    return row!;
  }

  // ------------------------------------------------------------------ for everyone

  /** The figures on the public start page. Sums only: nobody can tell from them who paid whom. */
  async publicStats() {
    const { payments, usd, invoices, countries, companies, escrow, converted } = await this.totals();
    return {
      payments,
      volumeUsd: usd,
      invoices,
      countries,
      companies,
      inEscrowUsd: escrow,
      convertedUsd: converted,
      currencies: this.ctx.chain.info.coins.map(({ currency, symbol }) => ({
        currency,
        symbol,
        name: CURRENCIES[currency].name,
      })),
    };
  }
}

const total = <K extends string>(rows: Record<K, number>[], key: K): number =>
  rows.reduce((sum, row) => sum + row[key], 0);

const nextMonth = (date: string): string => {
  const at = new Date(`${date.slice(0, 7)}-01T00:00:00Z`);
  at.setUTCMonth(at.getUTCMonth() + 1);
  return at.toISOString().slice(0, 10);
};
