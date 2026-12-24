import { createHash } from 'node:crypto';
import {
  BPS,
  dealIdOf,
  DECISIONS,
  documentHash,
  endOfDay,
  formatMoney,
  MAX_MICRO,
  newReference,
  newSalt,
  newSeed,
  ZERO_ADDRESS,
  ZERO_HASH,
  type Currency,
  type DealStatus,
  type DealTerms,
  type Decision,
  type Hex,
  type JsonObject,
  type MilestoneStatus,
  type Outcome,
} from '@payvoy/core';
import { ChainRejection, explorerTxUrl } from '../chain/index.js';
import type { Queryable } from '../db/client.js';
import type { Actor } from '../domain.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { eventActor, type HistoryService } from './history.js';
import type { OrderService } from './orders.js';
import type { OrganizationService, OrgRow } from './organizations.js';
import { iso, many, one, requireAccount, requireKind, requireWrite, seconds, type Context } from './util.js';

export type DealRole = 'buyer' | 'seller' | 'arbiter' | 'inspector';

export interface DealInput {
  role: 'buyer' | 'seller';
  partnerOrgId: string;
  arbiterOrgId: string;
  inspectorOrgId?: string | null;
  title: string;
  scope: string;
  currency: Currency;
  arbiterFeeBps: number;
  /** What the seller gets if the arbiter does not decide in time. */
  fallbackSellerBps: number;
  reviewDays: number;
  arbiterDays: number;
  acceptDays: number;
  milestones: { title: string; details?: string | null; amount: number; dueOn: string }[];
}

export interface FileInput {
  name: string;
  type: string;
  /** Base64. */
  content: string;
}

export interface DecisionInput {
  decision: Decision;
  milestone?: number;
  sellerBps?: number;
  dueOn?: string;
  text?: string | null;
  files?: FileInput[];
}

type DocumentKind = 'evidence' | 'changes' | 'dispute' | 'statement' | 'decision';

interface DealRow {
  id: string;
  reference: string;
  title: string;
  buyer_org_id: string;
  seller_org_id: string;
  arbiter_org_id: string;
  inspector_org_id: string | null;
  proposed_by_org_id: string;
  currency: Currency;
  amount: number;
  terms: DealTerms;
  document: DealDocument;
  document_hash: Hex;
  deal_hash: Hex;
  status: DealStatus;
  buyer_agreed: boolean;
  seller_agreed: boolean;
  accept_by: Date;
  opened_tx: string | null;
  created_at: Date;
  buyer_name: string;
  seller_name: string;
  arbiter_name: string;
  inspector_name: string | null;
  /** Who has told the arbiter something, as "milestone:organisation". */
  heard: string[];
}

/** What a deal waits for one party to do, and until when. */
export interface Move {
  kind: 'agree' | 'deposit' | 'review' | 'changes' | 'late' | 'offer' | 'answer' | 'decide';
  milestone: number | null;
  title: string | null;
  until: string | null;
}

interface MilestoneRow {
  deal_id: string;
  idx: number;
  title: string;
  amount: number;
  due_at: Date;
  status: MilestoneStatus;
  outcome: Outcome;
  deadline: Date | null;
  proposer_org_id: string | null;
  proposed_bps: number | null;
  delivered: boolean;
  to_seller: number | null;
  to_buyer: number | null;
  to_arbiter: number | null;
  funded_tx: string | null;
  settled_tx: string | null;
  settled_at: Date | null;
  settled_block?: number | null;
}

interface DocumentRow {
  id: string;
  deal_id: string;
  idx: number;
  kind: DocumentKind;
  org_id: string;
  org_name: string;
  person: string | null;
  text: string;
  hash: Hex;
  tx_hash: string | null;
  created_at: Date;
}

interface DealDocument {
  title: string;
  scope: string;
  buyer: string;
  seller: string;
  arbiter: string;
  inspector: string | null;
  currency: string;
  milestones: { title: string; details: string | null; amount: number; dueOn: string }[];
  reviewDays: number;
  arbiterDays: number;
  arbiterFeePercent: number;
  fallbackSellerPercent: number;
}

/** What a decision's document is filed as. Others need none. */
const DOCUMENT_KINDS: Partial<Record<Decision, DocumentKind>> = {
  submit: 'evidence',
  request_changes: 'changes',
  dispute: 'dispute',
  resolve: 'decision',
};
const DAY = 86_400;
export const MAX_FILES = 5;
export const MAX_FILE_BYTES = 3 * 1024 * 1024;
/** How long to wait before a payout that could not be delivered is tried again. */
const CLAIM_RETRY_MS = 3_600_000;

const SELECT = `SELECT d.*, b.name AS buyer_name, s.name AS seller_name, a.name AS arbiter_name, i.name AS inspector_name,
    ARRAY(SELECT DISTINCT p.idx || ':' || p.org_id FROM deal_documents p
      WHERE p.deal_id = d.id AND p.kind IN ('dispute', 'statement')) AS heard
  FROM deals d JOIN organizations b ON b.id = d.buyer_org_id JOIN organizations s ON s.id = d.seller_org_id
  JOIN organizations a ON a.id = d.arbiter_org_id LEFT JOIN organizations i ON i.id = d.inspector_org_id`;

/**
 * Escrow deals. The buyer's money waits in a contract, milestone by milestone, and leaves it only by rules both sides
 * agreed to beforehand. Every question has an answer even if somebody stops answering: work nobody objects to counts as
 * accepted, late work can be refunded, and a silent arbiter is replaced by a split written into the deal.
 */
export class EscrowService {
  private readonly claimTried = new Map<string, number>();

  constructor(
    private readonly ctx: Context,
    private readonly organizations: OrganizationService,
    private readonly orders: OrderService,
    private readonly history: HistoryService,
  ) {}

  // ------------------------------------------------------------------ proposing

  private async party(id: string, what: string): Promise<OrgRow & { account: Hex }> {
    const row = await this.organizations.row(id);
    if (row.status !== 'active' || !row.account)
      throw badRequest(`${row.name} cannot be the ${what} at the moment.`);
    if (row.kind !== 'arbiter' && !row.opened_tx) throw badRequest(`${row.name} has no open account yet.`);
    return row as OrgRow & { account: Hex };
  }

  /** Writes a deal down on the chain. It starts once both sides agreed, each with their own approvals. */
  async propose(actor: Actor, input: DealInput) {
    requireAccount(actor);
    const { chain, db, vault, clock } = this.ctx;
    const own = await this.organizations.withAccount(actor.orgId);
    const partner = await this.party(input.partnerOrgId, input.role === 'buyer' ? 'seller' : 'buyer');
    const arbiter = await this.party(input.arbiterOrgId, 'arbiter');
    const inspector = input.inspectorOrgId ? await this.party(input.inspectorOrgId, 'inspector') : null;
    if (partner.id === own.id) throw badRequest('A deal needs two sides.');
    if (partner.kind !== 'company' && partner.kind !== 'person')
      throw badRequest('Choose a company or a person.');
    if (arbiter.kind !== 'arbiter') throw badRequest('Choose one of the listed arbiters.');
    const [buyer, seller] = input.role === 'buyer' ? [own, partner] : [partner, own];
    if (inspector && (inspector.id === seller.id || inspector.kind !== 'company')) {
      throw badRequest('The inspector has to be a company, and not the seller.');
    }
    const amount = input.milestones.reduce((sum, entry) => sum + entry.amount, 0);
    if (amount > MAX_MICRO) throw badRequest('The amount is too large.');
    const now = await chain.now();
    for (const [i, { dueOn }] of input.milestones.entries()) {
      if (endOfDay(dueOn) <= now) throw badRequest(`Milestone ${i + 1} is due in the past.`);
      if (i > 0 && dueOn < input.milestones[i - 1]!.dueOn)
        throw badRequest('List the milestones in order of their dates.');
    }

    const document: DealDocument = {
      title: input.title.trim(),
      scope: input.scope.trim(),
      buyer: buyer.name,
      seller: seller.name,
      arbiter: arbiter.name,
      inspector: inspector?.name ?? null,
      currency: input.currency,
      milestones: input.milestones.map(({ title, details, amount: value, dueOn }) => ({
        title: title.trim(),
        details: details?.trim() || null,
        amount: value,
        dueOn,
      })),
      reviewDays: input.reviewDays,
      arbiterDays: input.arbiterDays,
      arbiterFeePercent: input.arbiterFeeBps / 100,
      fallbackSellerPercent: input.fallbackSellerBps / 100,
    };
    const seed = newSeed();
    const terms: DealTerms = {
      buyer: buyer.account,
      seller: seller.account,
      arbiter: arbiter.account,
      inspector: inspector?.account ?? ZERO_ADDRESS,
      token: chain.coin(input.currency).address,
      arbiterFeeBps: input.arbiterFeeBps,
      fallbackSellerBps: input.fallbackSellerBps,
      reviewPeriod: input.reviewDays * DAY,
      arbiterPeriod: input.arbiterDays * DAY,
      acceptBy: now + input.acceptDays * DAY,
      documentHash: documentHash(document as unknown as JsonObject, seed),
      salt: newSalt(),
      milestones: input.milestones.map((entry) => ({ amount: entry.amount, dueAt: endOfDay(entry.dueOn) })),
    };
    const dealId = dealIdOf(chain.info.chainId, chain.info.contracts.escrow, terms);
    const reference = newReference();
    const id = await db.transaction(async (tx) => {
      const row = await one<{ id: string }>(
        tx,
        `INSERT INTO deals (reference, title, buyer_org_id, seller_org_id, arbiter_org_id, inspector_org_id,
           proposed_by_org_id, currency, amount, terms, document, seed_enc, document_hash, deal_hash, accept_by,
           created_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, to_timestamp($15), $16, $17) RETURNING id`,
        [
          reference,
          document.title,
          buyer.id,
          seller.id,
          arbiter.id,
          inspector?.id ?? null,
          actor.orgId,
          input.currency,
          amount,
          JSON.stringify(terms),
          JSON.stringify(document),
          vault.encrypt(seed),
          terms.documentHash,
          dealId,
          terms.acceptBy,
          actor.apiKeyId ? null : actor.userId,
          clock.now(),
        ],
      );
      for (const [i, entry] of document.milestones.entries()) {
        await tx.query(
          'INSERT INTO deal_milestones (deal_id, idx, title, amount, due_at) VALUES ($1, $2, $3, $4, to_timestamp($5))',
          [row!.id, i, entry.title, entry.amount, terms.milestones[i]!.dueAt],
        );
      }
      await this.history.append(tx, {
        type: 'deal.proposed',
        actor: eventActor(actor),
        subject: { type: 'deal', id: row!.id },
        data: { reference, dealId, milestones: terms.milestones.length },
      });
      return row!.id;
    });
    await chain.send('escrow', 'open', [
      {
        ...terms,
        acceptBy: BigInt(terms.acceptBy),
        salt: BigInt(terms.salt),
        milestones: terms.milestones.map((entry) => ({
          amount: BigInt(entry.amount),
          dueAt: BigInt(entry.dueAt),
        })),
      },
    ]);
    await this.orders.sync();
    // Whoever proposes a deal agrees with it. That is an approval like any other, so it waits in the inbox.
    const { order } = await this.decide(actor, id, { decision: 'agree' });
    return { deal: await this.get(actor, id), order };
  }

  // ------------------------------------------------------------------ who may do what

  private roleOf(deal: DealRow, orgId: string): DealRole | null {
    if (deal.buyer_org_id === orgId) return 'buyer';
    if (deal.seller_org_id === orgId) return 'seller';
    if (deal.arbiter_org_id === orgId) return 'arbiter';
    return deal.inspector_org_id === orgId ? 'inspector' : null;
  }

  private async load(
    actor: Actor,
    id: string,
  ): Promise<{ deal: DealRow; role: DealRole; milestones: MilestoneRow[] }> {
    const deal = await one<DealRow>(this.ctx.db, `${SELECT} WHERE d.id = $1`, [id]);
    const role = deal && this.roleOf(deal, actor.orgId);
    // Someone else's deal is answered like one that does not exist.
    if (!deal || !role) throw notFound('Deal');
    const milestones = await many<MilestoneRow>(
      this.ctx.db,
      `SELECT m.*, (SELECT min(block_number) FROM chain_events e WHERE e.tx_hash = m.settled_tx) AS settled_block
       FROM deal_milestones m WHERE m.deal_id = $1 ORDER BY m.idx`,
      [id],
    );
    return { deal, role, milestones };
  }

  /** The decisions the contract would accept from this side right now. The buttons people see come from here. */
  private choices(
    deal: DealRow,
    role: DealRole,
    milestone: MilestoneRow,
    orgId: string,
    now: number,
  ): Decision[] {
    const { status, deadline, due_at, delivered, proposer_org_id: proposer } = milestone;
    const inTime = deadline === null || now <= seconds(deadline);
    const late = now > seconds(due_at);
    const active = status === 'funded' || status === 'submitted' || status === 'disputed';
    if (role === 'arbiter') return status === 'disputed' && inTime ? ['resolve'] : [];
    if (role === 'inspector') {
      return status === 'submitted'
        ? [...(['approve'] as const), ...(inTime ? (['request_changes'] as const) : [])]
        : [];
    }
    const out: Decision[] = [];
    if (role === 'buyer') {
      if (active) out.push('approve');
      if (status === 'submitted' && inTime) out.push('request_changes', 'dispute');
      if (status === 'planned' ? deal.status === 'active' : status === 'funded') out.push('extend');
      if (status === 'funded' && late) out.push('refund');
    } else {
      if (status === 'funded' && !late) out.push('submit', ...(delivered ? (['dispute'] as const) : []));
      if (active) out.push('refund');
    }
    if (active)
      out.push('propose_split', ...(proposer && proposer !== orgId ? (['accept_split'] as const) : []));
    return out;
  }

  /** Why the deal is in this party's to-do list. Empty when the others, or only time, have to move. */
  private moves(
    deal: DealRow,
    role: DealRole,
    milestones: MilestoneRow[],
    orgId: string,
    now: number,
  ): Move[] {
    if (this.agreeable(deal, role, now))
      return [{ kind: 'agree', milestone: null, title: null, until: iso(deal.accept_by) }];
    const out: Move[] = [];
    for (const entry of milestones) {
      const { idx, title, status } = entry;
      const can = new Set(this.choices(deal, role, entry, orgId, now));
      const add = (kind: Move['kind'], until: Date | null) =>
        out.push({ kind, milestone: idx, title, until: iso(until) });
      if (can.has('resolve')) add('decide', entry.deadline);
      if (can.has('request_changes')) add('review', entry.deadline);
      if (role === 'seller' && can.has('submit') && entry.delivered) add('changes', entry.due_at);
      if (role === 'buyer' && can.has('refund')) add('late', null);
      if (can.has('accept_split')) add('offer', null);
      const party = role === 'buyer' || role === 'seller';
      if (party && status === 'disputed' && !deal.heard.includes(`${idx}:${orgId}`))
        add('answer', entry.deadline);
    }
    // The next deposit is due when nothing is being worked on.
    const idle = !milestones.some(({ status }) => ['funded', 'submitted', 'disputed'].includes(status));
    const next = milestones.find(({ status }) => status === 'planned');
    if (role === 'buyer' && deal.status === 'active' && idle && next)
      out.push({ kind: 'deposit', milestone: next.idx, title: next.title, until: null });
    return out;
  }

  private agreeable(deal: DealRow, role: DealRole, now: number): boolean {
    const agreed = role === 'buyer' ? deal.buyer_agreed : role === 'seller' ? deal.seller_agreed : true;
    return deal.status === 'proposed' && !agreed && now <= seconds(deal.accept_by);
  }

  // ------------------------------------------------------------------ deciding

  /** Stores the words and files behind a decision, encrypted, and returns the fingerprint that goes on the chain. */
  private async file(
    tx: Queryable,
    actor: Actor,
    deal: DealRow,
    idx: number,
    kind: DocumentKind,
    text: string,
    files: FileInput[],
  ): Promise<{ id: string; hash: Hex }> {
    const { vault, clock } = this.ctx;
    const contents = files.map((file) => {
      const bytes = Buffer.from(file.content, 'base64');
      if (!bytes.length || bytes.length > MAX_FILE_BYTES) {
        throw badRequest(`${file.name} is empty or larger than ${MAX_FILE_BYTES / 1024 / 1024} MB.`);
      }
      return { ...file, bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
    });
    const list = contents.map(({ name, type, bytes, sha256 }) => ({
      name,
      type,
      size: bytes.length,
      sha256,
    }));
    const seed = newSeed();
    const hash = documentHash({ deal: deal.deal_hash, milestone: idx + 1, kind, text, files: list }, seed);
    const row = await one<{ id: string }>(
      tx,
      `INSERT INTO deal_documents (deal_id, idx, kind, org_id, user_id, text, files, seed_enc, hash, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [
        deal.id,
        idx,
        kind,
        actor.orgId,
        actor.apiKeyId ? null : actor.userId,
        vault.encrypt(text),
        JSON.stringify(list),
        vault.encrypt(seed),
        hash,
        clock.now(),
      ],
    );
    for (const { name, type, bytes, sha256 } of contents) {
      await tx.query(
        `INSERT INTO deal_files (document_id, name, type, size, sha256, content_enc) VALUES ($1, $2, $3, $4, $5, $6)`,
        [row!.id, name, type, bytes.length, sha256, vault.encryptBytes(bytes)],
      );
    }
    return { id: row!.id, hash };
  }

  /**
   * One side's decision about a deal or a milestone. Handing in work is signed by the office key at once; the arbiter
   * decides from their own wallet; everything else becomes an order that people of that side approve.
   */
  async decide(actor: Actor, id: string, input: DecisionInput) {
    requireWrite(actor);
    const { deal, role, milestones } = await this.load(actor, id);
    const { decision } = input;
    const now = await this.ctx.chain.now();
    const index = input.milestone ?? 0;
    const milestone = milestones[index];
    if (!milestone) throw notFound('Milestone');

    if (decision === 'agree') {
      if (!this.agreeable(deal, role, now)) throw conflict('There is nothing to agree to any more.');
    } else if (decision === 'close') {
      if (role !== 'buyer' && role !== 'seller') throw forbidden('Only the two sides can close a deal.');
      if (deal.status === 'closed') throw conflict('This deal is closed already.');
    } else if (!this.choices(deal, role, milestone, actor.orgId, now).includes(decision)) {
      throw conflict('This is not possible at this point. Reload to see where the milestone stands.');
    }
    const open = await one(
      this.ctx.db,
      `SELECT 1 FROM orders WHERE org_id = $1 AND kind = 'escrow_decision' AND status IN ('awaiting_approval', 'executing')
         AND links->>'dealId' = $2 AND (links->>'milestone')::int = $3 AND links->>'decision' = $4`,
      [actor.orgId, id, index, decision],
    );
    if (open) throw conflict('This decision is already waiting for approval.');

    const kind = DOCUMENT_KINDS[decision];
    const text = input.text?.trim() ?? '';
    if (kind && text.length < 3)
      throw badRequest('Describe it in a few words. The other side will read this.');
    if ((input.files?.length ?? 0) > MAX_FILES) throw badRequest(`Add up to ${MAX_FILES} files.`);
    let sellerBps = 0;
    if (decision === 'propose_split' || decision === 'resolve') {
      if (input.sellerBps === undefined) throw badRequest('Say how much of the milestone the seller gets.');
      sellerBps = input.sellerBps;
    } else if (decision === 'accept_split') sellerBps = milestone.proposed_bps ?? 0;
    const dueAt = decision === 'extend' ? endOfDay(input.dueOn ?? '') : 0;
    if (decision === 'extend' && !(dueAt > seconds(milestone.due_at) && dueAt > now)) {
      throw badRequest('Choose a date after the current one.');
    }

    if (decision === 'resolve')
      return {
        deal: await this.resolve(actor, deal, index, sellerBps, text, input.files ?? []),
        order: null,
      };
    requireAccount(actor);
    const document = kind
      ? await this.ctx.db.transaction((tx) =>
          this.file(tx, actor, deal, index, kind, text, input.files ?? []),
        )
      : null;
    const about =
      decision === 'agree' || decision === 'close' ? deal.title : `${deal.title}: ${milestone.title}`;
    const [counterparty, counterpartyName] =
      role === 'buyer' ? [deal.terms.seller, deal.seller_name] : [deal.terms.buyer, deal.buyer_name];
    const order = await this.orders.create(actor, actor.orgId, {
      kind: 'escrow_decision',
      message: {
        dealId: deal.deal_hash,
        milestone: index,
        decision: DECISIONS[decision].chain,
        sellerBps,
        dueAt,
        documentHash: document?.hash ?? ZERO_HASH,
      },
      title: `${DECISIONS[decision].label}: ${about}`,
      ...(decision === 'agree' || decision === 'close'
        ? {}
        : { amount: milestone.amount, currency: deal.currency }),
      counterparty,
      counterpartyName,
      links: { dealId: id, milestone: index, decision, ...(document ? { documentId: document.id } : {}) },
    });
    if (decision === 'submit') await this.orders.runPaperwork(order);
    return { deal: await this.get(actor, id), order: await this.orders.get(actor, order.id) };
  }

  /** The arbiter signs with a wallet of their own; no company account stands behind them. */
  private async resolve(
    actor: Actor,
    deal: DealRow,
    index: number,
    sellerBps: number,
    text: string,
    files: FileInput[],
  ) {
    requireKind(actor, 'arbiter');
    const { chain, db } = this.ctx;
    const document = await db.transaction((tx) => this.file(tx, actor, deal, index, 'decision', text, files));
    const key = await this.organizations.walletKey(actor.orgId);
    await chain.send('escrow', 'resolve', [deal.deal_hash, BigInt(index), sellerBps, document.hash], key);
    await this.orders.sync();
    return this.get(actor, deal.id);
  }

  /** More evidence or an answer while a dispute is open. It stays off the chain; the history keeps its fingerprint. */
  async addStatement(
    actor: Actor,
    id: string,
    input: { milestone: number; text: string; files?: FileInput[] },
  ) {
    requireWrite(actor);
    const { deal, role, milestones } = await this.load(actor, id);
    if (role === 'arbiter') throw forbidden('The arbiter answers with a decision.');
    if (milestones[input.milestone]?.status !== 'disputed')
      throw conflict('This milestone is not in dispute.');
    if ((input.files?.length ?? 0) > MAX_FILES) throw badRequest(`Add up to ${MAX_FILES} files.`);
    await this.ctx.db.transaction(async (tx) => {
      const { hash } = await this.file(
        tx,
        actor,
        deal,
        input.milestone,
        'statement',
        input.text.trim(),
        input.files ?? [],
      );
      await this.history.append(tx, {
        type: 'milestone.stated',
        actor: eventActor(actor),
        subject: { type: 'deal', id },
        data: { reference: deal.reference, milestone: input.milestone + 1, statement: hash },
      });
    });
    return this.get(actor, id);
  }

  /** Locks the money for one or more milestones. Counts as a payment to the seller for the approval rules. */
  async fund(actor: Actor, id: string, first: number, count: number) {
    requireAccount(actor);
    const { deal, role, milestones } = await this.load(actor, id);
    if (role !== 'buyer') throw forbidden('The buyer deposits the money.');
    if (deal.status !== 'active') throw conflict('Both sides have to agree to the deal first.');
    const chosen = milestones.slice(first, first + count);
    if (chosen.length !== count || chosen.some((entry) => entry.status !== 'planned')) {
      throw conflict('Some of these milestones already have their money.');
    }
    const open = await one(
      this.ctx.db,
      `SELECT 1 FROM orders WHERE org_id = $1 AND kind = 'fund_escrow' AND status IN ('awaiting_approval', 'executing')
         AND links->>'dealId' = $2`,
      [actor.orgId, id],
    );
    if (open) throw conflict('A deposit for this deal is already waiting for approval.');
    const { chain } = this.ctx;
    const total = chosen.reduce((sum, entry) => sum + entry.amount, 0);
    const [cost, balance] = await Promise.all([
      this.depositCost(deal.currency, total),
      chain.balance(deal.currency, deal.terms.buyer),
    ]);
    if (balance < cost) {
      throw conflict(
        `The deposit takes ${formatMoney(cost, deal.currency)}, and the account holds ${formatMoney(balance, deal.currency)}. Convert or add money first.`,
      );
    }
    const order = await this.orders.create(actor, actor.orgId, {
      kind: 'fund_escrow',
      message: {
        dealId: deal.deal_hash,
        firstMilestone: first,
        milestoneCount: count,
        token: chain.coin(deal.currency).address,
        maxSpend: cost,
      },
      title: `Deposit for ${deal.title}: ${count === 1 ? chosen[0]!.title : `${count} milestones`}`,
      amount: total,
      currency: deal.currency,
      counterparty: deal.terms.seller,
      counterpartyName: deal.seller_name,
      links: { dealId: id, milestone: first },
    });
    return this.orders.get(actor, order.id);
  }

  /** What a deposit takes from the account, Payvoy's fee included. */
  private async depositCost(currency: Currency, amount: number): Promise<number> {
    const { chain } = this.ctx;
    const token = chain.coin(currency).address;
    return amount + Number(await chain.read<bigint>('settlement', 'feeFor', [token, BigInt(amount)]));
  }

  /**
   * The deposit the buyer can make next. The contract takes money for milestones that follow each other, so "all" means
   * everything from the first one without money.
   */
  private async nextDeposit(deal: DealRow, role: DealRole, milestones: MilestoneRow[]) {
    const first = milestones.findIndex(({ status }) => status === 'planned');
    if (role !== 'buyer' || deal.status !== 'active' || first < 0) return null;
    const after = milestones.slice(first).findIndex(({ status }) => status !== 'planned');
    const open = after < 0 ? milestones.slice(first) : milestones.slice(first, first + after);
    const [cost, costOfAll, held] = await Promise.all([
      this.depositCost(deal.currency, open[0]!.amount),
      this.depositCost(
        deal.currency,
        open.reduce((sum, { amount }) => sum + amount, 0),
      ),
      this.ctx.chain.balance(deal.currency, deal.terms.buyer),
    ]);
    return { first, count: open.length, cost, costOfAll, held };
  }

  // ------------------------------------------------------------------ views

  private view(deal: DealRow, role: DealRole, milestones: MilestoneRow[], orgId: string, now: number) {
    const sum = (statuses: MilestoneStatus[]) =>
      milestones
        .filter((entry) => statuses.includes(entry.status))
        .reduce((total, entry) => total + entry.amount, 0);
    return {
      id: deal.id,
      reference: deal.reference,
      title: deal.title,
      role,
      partner:
        role === 'buyer'
          ? deal.seller_name
          : role === 'seller'
            ? deal.buyer_name
            : `${deal.buyer_name} and ${deal.seller_name}`,
      currency: deal.currency,
      amount: deal.amount,
      inEscrow: sum(['funded', 'submitted', 'disputed']),
      settled: sum(['settled']),
      status: deal.status,
      milestoneCount: milestones.length,
      milestonesDone: milestones.filter((entry) => entry.status === 'settled').length,
      disputed: milestones.some((entry) => entry.status === 'disputed'),
      yourMove: this.moves(deal, role, milestones, orgId, now),
      createdAt: iso(deal.created_at),
    };
  }

  async list(actor: Actor) {
    const rows = await many<DealRow>(
      this.ctx.db,
      `${SELECT} WHERE $1 IN (d.buyer_org_id, d.seller_org_id, d.arbiter_org_id, d.inspector_org_id)
       ORDER BY d.created_at DESC LIMIT 200`,
      [actor.orgId],
    );
    const all = await many<MilestoneRow>(
      this.ctx.db,
      'SELECT * FROM deal_milestones WHERE deal_id = ANY($1::uuid[]) ORDER BY deal_id, idx',
      [rows.map((row) => row.id)],
    );
    const now = await this.ctx.chain.now();
    return rows.map((row) =>
      this.view(
        row,
        this.roleOf(row, actor.orgId)!,
        all.filter((entry) => entry.deal_id === row.id),
        actor.orgId,
        now,
      ),
    );
  }

  async get(actor: Actor, id: string) {
    const { deal, role, milestones } = await this.load(actor, id);
    const { chain, db, vault } = this.ctx;
    const now = await chain.now();
    const documents = await many<DocumentRow>(
      db,
      `SELECT d.*, o.name AS org_name, u.name AS person FROM deal_documents d JOIN organizations o ON o.id = d.org_id
       LEFT JOIN users u ON u.id = d.user_id WHERE d.deal_id = $1 ORDER BY d.created_at`,
      [id],
    );
    const files = await many<{
      id: string;
      document_id: string;
      name: string;
      type: string;
      size: number;
      sha256: string;
    }>(
      db,
      `SELECT id, document_id, name, type, size, sha256 FROM deal_files WHERE document_id = ANY($1::uuid[]) ORDER BY name`,
      [documents.map((entry) => entry.id)],
    );
    const waiting = await many<{
      id: string;
      decision: Decision | null;
      milestone: number | null;
      kind: string;
      title: string;
    }>(
      db,
      `SELECT id, kind, title, links->>'decision' AS decision, (links->>'milestone')::int AS milestone FROM orders
       WHERE org_id = $1 AND links->>'dealId' = $2 AND status = 'awaiting_approval' ORDER BY created_at`,
      [actor.orgId, id],
    );
    // An arbiter reads the two sides' papers once there is a dispute about them, and not before.
    const mayRead = (idx: number) =>
      role !== 'arbiter' ||
      documents.some((entry) => entry.idx === idx && entry.kind === 'dispute' && entry.tx_hash);
    return {
      ...this.view(deal, role, milestones, actor.orgId, now),
      dealId: deal.deal_hash,
      document: deal.document,
      documentHash: deal.document_hash,
      terms: deal.terms,
      parties: {
        buyer: { name: deal.buyer_name, account: deal.terms.buyer, agreed: deal.buyer_agreed },
        seller: { name: deal.seller_name, account: deal.terms.seller, agreed: deal.seller_agreed },
        arbiter: { name: deal.arbiter_name, account: deal.terms.arbiter },
        inspector: deal.inspector_name ? { name: deal.inspector_name, account: deal.terms.inspector } : null,
      },
      acceptBy: iso(deal.accept_by),
      canAgree: this.agreeable(deal, role, now),
      deposit: await this.nextDeposit(deal, role, milestones),
      openedTx: deal.opened_tx,
      explorerUrl: explorerTxUrl(chain.info, deal.opened_tx),
      waiting,
      milestones: milestones.map((entry) => ({
        index: entry.idx,
        title: entry.title,
        details: deal.document.milestones[entry.idx]?.details ?? null,
        amount: entry.amount,
        dueAt: iso(entry.due_at),
        status: entry.status,
        outcome: entry.outcome,
        deadline: iso(entry.deadline),
        offer:
          entry.proposed_bps === null
            ? null
            : { sellerBps: entry.proposed_bps, byYou: entry.proposer_org_id === actor.orgId },
        paidOut:
          entry.status === 'settled'
            ? { seller: entry.to_seller ?? 0, buyer: entry.to_buyer ?? 0, arbiter: entry.to_arbiter ?? 0 }
            : null,
        settledTx: entry.settled_tx,
        settledAt: iso(entry.settled_at),
        settledBlock: entry.settled_block ?? null,
        explorerUrl: explorerTxUrl(chain.info, entry.settled_tx ?? entry.funded_tx),
        choices: this.choices(deal, role, entry, actor.orgId, now),
        canState: entry.status === 'disputed' && role !== 'arbiter',
        documents: documents
          .filter((document) => document.idx === entry.idx && mayRead(entry.idx))
          .map((document) => ({
            id: document.id,
            kind: document.kind,
            from: document.org_name,
            person: document.org_id === actor.orgId ? document.person : null,
            text: vault.decrypt(document.text),
            hash: document.hash,
            onChain: document.tx_hash !== null,
            txHash: document.tx_hash,
            at: iso(document.created_at),
            files: files
              .filter((file) => file.document_id === document.id)
              .map(({ id: fileId, name, type, size, sha256 }) => ({ id: fileId, name, type, size, sha256 })),
          })),
      })),
      history: await this.history.forSubject('deal', id, { internal: true }),
    };
  }

  async readFile(actor: Actor, id: string, fileId: string) {
    const deal = await this.get(actor, id);
    const visible = deal.milestones.some((entry) =>
      entry.documents.some((document) => document.files.some((file) => file.id === fileId)),
    );
    if (!visible) throw notFound('File');
    const row = await one<{ name: string; type: string; content_enc: Uint8Array }>(
      this.ctx.db,
      'SELECT name, type, content_enc FROM deal_files WHERE id = $1',
      [fileId],
    );
    return { name: row!.name, type: row!.type, content: this.ctx.vault.decryptBytes(row!.content_enc) };
  }

  // ------------------------------------------------------------------ the keeper's part

  /** Carries out what the deal says should happen when time runs out. Anyone could; the keeper makes sure someone does. */
  async runDeadlines(): Promise<number> {
    const { chain, db, log } = this.ctx;
    const now = await chain.now();
    const due = await many<{ deal_hash: Hex; reference: string; idx: number; status: MilestoneStatus }>(
      db,
      `SELECT d.deal_hash, d.reference, m.idx, m.status FROM deal_milestones m JOIN deals d ON d.id = m.deal_id
       WHERE m.status IN ('submitted', 'disputed') AND m.deadline < to_timestamp($1) LIMIT 50`,
      [now],
    );
    let done = 0;
    for (const entry of due) {
      const call = entry.status === 'submitted' ? 'releaseAfterReview' : 'resolveByTimeout';
      try {
        await chain.send('escrow', call, [entry.deal_hash, BigInt(entry.idx)]);
        done++;
      } catch (error) {
        if (!(error instanceof ChainRejection)) throw error;
        log.warn(
          { deal: entry.reference, milestone: entry.idx + 1, reason: error.message },
          'A deadline could not be applied',
        );
      }
    }
    if (done) await this.orders.sync();
    return done;
  }

  /** Hands over shares that could not be delivered before, for example because a coin had frozen the recipient. */
  async claimHeld(): Promise<number> {
    const { chain, db } = this.ctx;
    const rows = await many<{ party: Hex; currency: Currency }>(
      db,
      'SELECT party, currency FROM held_payouts WHERE amount > 0 LIMIT 50',
    );
    let done = 0;
    for (const { party, currency } of rows) {
      const key = `${party}:${currency}`;
      if (Date.now() - (this.claimTried.get(key) ?? 0) < CLAIM_RETRY_MS) continue;
      this.claimTried.set(key, Date.now());
      try {
        await chain.send('escrow', 'claimOwed', [chain.coin(currency).address, party]);
        this.claimTried.delete(key);
        done++;
      } catch (error) {
        if (!(error instanceof ChainRejection)) throw error;
      }
    }
    if (done) await this.orders.sync();
    return done;
  }

  /** How a split reads in lists. */
  static share(bps: number): string {
    return `${bps / 100}% to the seller, ${(BPS - bps) / 100}% back to the buyer`;
  }
}
