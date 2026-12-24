import {
  buildMerkleTree,
  checkHistory,
  getMerkleProof,
  HISTORY_EVENTS,
  historyHash,
  ZERO_HASH,
  type Hex,
  type HistoryEvent,
  type HistoryEventType,
  type JsonObject,
  type OrgKind,
} from '@payvoy/core';
import { explorerTxUrl } from '../chain/index.js';
import type { Queryable } from '../db/client.js';
import type { Actor } from '../domain.js';
import { notFound } from '../lib/errors.js';
import { createSettingsStore } from '../lib/settings.js';
import { iso, many, one, type Context, type Page } from './util.js';

// Arbitrary constant: one append at a time, across all API instances.
const HISTORY_LOCK = 726_051_301;

/** Who did it. Background jobs run later, so they carry this instead of the full actor. */
export type EventActor = HistoryEvent['actor'];

export const eventActor = (actor: Actor): EventActor => ({
  orgId: actor.orgId,
  orgName: publicName(actor.orgKind, actor.orgName),
  userId: actor.userId,
});

/**
 * How an organisation appears in the history. Who a customer is stays out of it: public entries would tell competitors
 * who pays whom, and an entry can never be edited. Service providers appear by name, because customers rely on them.
 */
export const publicName = (kind: OrgKind, name: string): string =>
  kind === 'company' ? 'A company' : kind === 'person' ? 'A person' : name;

/** The platform itself: the keeper and the relayer. */
export const SYSTEM_ACTOR: EventActor = { orgId: null, orgName: 'Payvoy', userId: null };

export type SubjectType =
  | 'organization'
  | 'order'
  | 'payee'
  | 'agent'
  | 'invoice'
  | 'run'
  | 'deal'
  | 'conversion'
  | 'receipt'
  | 'platform'
  | 'user'
  | 'api-key'
  | 'webhook';

export interface AppendInput {
  type: HistoryEventType;
  actor: EventActor;
  subject: { type: SubjectType; id: string };
  data?: JsonObject;
}

interface EventRow {
  id: string;
  seq: number;
  payload: HistoryEvent;
  hash: Hex;
  is_public: boolean;
  merkle_proof: Hex[] | null;
  merkle_root: Hex | null;
  tx_hash: string | null;
  block_number: number | null;
  user_name: string | null;
}

const SELECT = `SELECT e.id, e.seq, e.payload, e.hash, e.is_public, e.merkle_proof, a.merkle_root, a.tx_hash,
    a.block_number, u.name AS user_name
  FROM history_events e LEFT JOIN anchors a ON a.id = e.anchor_id
  LEFT JOIN users u ON u.id = (e.payload->'actor'->>'userId')::uuid`;

/**
 * The record of what people and the platform did: who prepared, approved or rejected an order, who changed a setting,
 * what the contracts then did. Each entry includes the hash of the entry before it, and Merkle roots over the entries
 * are anchored on the chain without gaps, so an entry can be neither changed nor left out afterwards.
 */
export class HistoryService {
  private inFlight: Promise<boolean> | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly ctx: Context) {}

  /** Adds an entry. Call it inside the transaction that makes the change. */
  async append(tx: Queryable, input: AppendInput): Promise<void> {
    await tx.query('SELECT pg_advisory_xact_lock($1)', [HISTORY_LOCK]);
    const last = await one<{ seq: number; hash: Hex }>(
      tx,
      'SELECT seq, hash FROM history_events ORDER BY seq DESC LIMIT 1',
    );
    const event: HistoryEvent = {
      seq: (last?.seq ?? 0) + 1,
      id: crypto.randomUUID(),
      type: input.type,
      at: this.ctx.clock.now().toISOString(),
      actor: input.actor,
      subject: input.subject,
      data: input.data ?? {},
      prevHash: last?.hash ?? ZERO_HASH,
    };
    await tx.query(
      `INSERT INTO history_events (id, seq, type, at, org_id, subject_type, subject_id, is_public, payload, hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        event.id,
        event.seq,
        event.type,
        event.at,
        event.actor.orgId,
        event.subject.type,
        event.subject.id,
        HISTORY_EVENTS[event.type].public,
        JSON.stringify(event),
        historyHash(event),
      ],
    );
  }

  private view(row: EventRow, withPeople: boolean) {
    const { payload } = row;
    return {
      id: row.id,
      seq: row.seq,
      type: payload.type,
      label: HISTORY_EVENTS[payload.type].label,
      at: payload.at,
      organisation: payload.actor.orgName,
      person: withPeople ? row.user_name : null,
      subject: payload.subject,
      isPublic: row.is_public,
      data: payload.data,
      hash: row.hash,
      anchor: row.merkle_root
        ? {
            root: row.merkle_root,
            txHash: row.tx_hash,
            blockNumber: row.block_number,
            explorerUrl: explorerTxUrl(this.ctx.chain.info, row.tx_hash),
          }
        : null,
    };
  }

  /** The timeline of one order, invoice or deal: public entries only, unless `internal`. */
  async forSubject(type: SubjectType, id: string, options: { internal: boolean; limit?: number }) {
    const rows = await many<EventRow>(
      this.ctx.db,
      `${SELECT} WHERE e.subject_type = $1 AND e.subject_id = $2 ${options.internal ? '' : 'AND e.is_public'}
       ORDER BY e.seq DESC LIMIT $3`,
      [type, id, options.limit ?? 200],
    );
    return rows.map((row) => this.view(row, options.internal));
  }

  /** What people of one organisation did. */
  async forOrganization(orgId: string, page: Page) {
    const rows = await many<EventRow>(
      this.ctx.db,
      `${SELECT} WHERE e.org_id = $1 ORDER BY e.seq DESC LIMIT $2 OFFSET $3`,
      [orgId, page.limit, page.offset],
    );
    return rows.map((row) => this.view(row, true));
  }

  /** The public record, newest first, optionally of one family of entries ("invoice.", "milestone."). */
  async recentPublic(page: Page, type?: string) {
    const rows = await many<EventRow>(
      this.ctx.db,
      `${SELECT} WHERE e.is_public AND ($3::text IS NULL OR starts_with(e.type, $3))
       ORDER BY e.seq DESC LIMIT $1 OFFSET $2`,
      [page.limit, page.offset, type ?? null],
    );
    return rows.map((row) => this.view(row, false));
  }

  /** Everything a third party needs to check one public entry against the contract. */
  async proof(id: string) {
    const row = await one<EventRow>(this.ctx.db, `${SELECT} WHERE e.id = $1 AND e.is_public`, [id]);
    if (!row) throw notFound('History entry');
    const { info } = this.ctx.chain;
    return {
      event: row.payload,
      hash: row.hash,
      proof: row.merkle_proof,
      root: row.merkle_root,
      txHash: row.tx_hash,
      chain: {
        chainId: info.chainId,
        contract: info.contracts.anchor,
        function: 'verifyHistoryEvent(bytes32,bytes32,bytes32[])',
      },
      confirmedByContract: row.merkle_root
        ? await this.ctx.chain
            .read<boolean>('anchor', 'verifyHistoryEvent', [
              row.merkle_root,
              row.hash,
              row.merkle_proof ?? [],
            ])
            .catch(() => null)
        : null,
    };
  }

  /** Recomputes every hash from the first entry to the last. */
  async verifyAll() {
    const rows = await many<{ payload: HistoryEvent; hash: Hex }>(
      this.ctx.db,
      'SELECT payload, hash FROM history_events ORDER BY seq',
    );
    return checkHistory(
      rows.map((row) => ({ ...row.payload, hash: row.hash })),
      ZERO_HASH,
    );
  }

  async anchors(limit: number) {
    const rows = await many<{
      merkle_root: Hex;
      first_seq: number;
      last_seq: number;
      tx_hash: string;
      block_number: number;
      created_at: Date;
    }>(this.ctx.db, 'SELECT * FROM anchors ORDER BY last_seq DESC LIMIT $1', [limit]);
    const totals = await one<{ events: number; pending: number }>(
      this.ctx.db,
      'SELECT count(*)::int AS events, (count(*) FILTER (WHERE anchor_id IS NULL))::int AS pending FROM history_events',
    );
    return {
      events: totals?.events ?? 0,
      pending: totals?.pending ?? 0,
      contract: this.ctx.chain.info.contracts.anchor,
      anchors: rows.map((row) => ({
        root: row.merkle_root,
        firstSeq: row.first_seq,
        lastSeq: row.last_seq,
        txHash: row.tx_hash,
        blockNumber: row.block_number,
        explorerUrl: explorerTxUrl(this.ctx.chain.info, row.tx_hash),
        createdAt: iso(row.created_at),
      })),
    };
  }

  /** Anchors the oldest entries that are not anchored yet. Returns whether there were any. */
  anchorPending(): Promise<boolean> {
    this.inFlight ??= this.anchorRun().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  async anchorAll(): Promise<void> {
    while (await this.anchorPending());
  }

  private async anchorRun(): Promise<boolean> {
    const { db, chain, config, log } = this.ctx;
    const settings = createSettingsStore(db);
    // The range is written down before it is sent. After a crash the same range is sent again, or found
    // on-chain, instead of a different one that the contract would refuse as a gap.
    const planned = Number((await settings.get('anchor_last_seq')) ?? 0);
    const pending = await many<{ id: string; seq: number; hash: Hex }>(
      db,
      'SELECT id, seq, hash FROM history_events WHERE anchor_id IS NULL ORDER BY seq LIMIT $1',
      [config.anchor.maxEvents],
    );
    if (!pending.length) return false;
    const resumed = pending.filter((event) => event.seq <= planned);
    const events = resumed.length ? resumed : pending;
    const firstSeq = events[0]!.seq;
    const lastSeq = events[events.length - 1]!.seq;
    await settings.set('anchor_last_seq', String(lastSeq));

    const tree = buildMerkleTree(events.map((event) => event.hash));
    // A run that was cut off may have sent this root already.
    const receipt =
      (await chain.find('anchor', 'HistoryAnchored', { root: tree.root })) ??
      (await chain.send('anchor', 'anchorHistory', [tree.root, BigInt(firstSeq), BigInt(lastSeq)]));

    await db.transaction(async (tx) => {
      const anchor = await one<{ id: string }>(
        tx,
        `INSERT INTO anchors (merkle_root, first_seq, last_seq, tx_hash, block_number, created_at)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [tree.root, firstSeq, lastSeq, receipt.txHash, receipt.blockNumber, this.ctx.clock.now()],
      );
      await tx.query(
        `UPDATE history_events AS e SET anchor_id = $1, merkle_index = u.idx, merkle_proof = u.proof::jsonb
         FROM unnest($2::uuid[], $3::int[], $4::text[]) AS u(id, idx, proof) WHERE e.id = u.id`,
        [
          anchor!.id,
          events.map((event) => event.id),
          events.map((_, index) => index),
          events.map((_, index) => JSON.stringify(getMerkleProof(tree, index))),
        ],
      );
    });
    log.info({ root: tree.root, events: events.length }, 'Anchored history');
    return true;
  }

  start(): void {
    const seconds = this.ctx.config.anchor.intervalSeconds;
    if (seconds <= 0 || this.timer) return;
    this.timer = setInterval(() => {
      this.anchorPending().catch((error: unknown) => this.ctx.log.error({ err: error }, 'Anchoring failed'));
    }, seconds * 1000);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.inFlight?.catch(() => undefined);
  }
}
