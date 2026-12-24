import type { JsonObject } from './canonical.js';
import { canonicalize } from './canonical.js';
import type { HistoryEventType } from './codes.js';
import type { Hex } from './encoding.js';
import { sha256Hex, ZERO_HASH } from './hash.js';

/** One entry of the platform history. Its hash covers every field and the hash of the entry before it. */
export interface HistoryEvent {
  seq: number;
  id: string;
  type: HistoryEventType;
  /** ISO 8601 date-time in UTC, milliseconds precision. */
  at: string;
  /** The person appears by account id only, so no name is sealed into a history that cannot be edited. */
  actor: { orgId: string | null; orgName: string; userId: string | null };
  /** What it is about: an organisation, order, invoice, deal or pay run, by its id. */
  subject: { type: string; id: string };
  data: JsonObject;
  prevHash: Hex;
}

export function historyHash(event: HistoryEvent): Hex {
  return sha256Hex(canonicalize({ v: 1, ...event }));
}

export type ChainCheck = { ok: true; count: number } | { ok: false; count: number; brokenAt: number };

/** Recomputes a run of consecutive events: any changed, removed or reordered entry breaks the chain. */
export function checkHistory(
  events: (HistoryEvent & { hash: Hex })[],
  startHash: Hex = events[0]?.prevHash ?? ZERO_HASH,
): ChainCheck {
  let previous = startHash;
  let expectedSeq = events[0]?.seq ?? 1;
  for (const { hash, ...event } of events) {
    if (event.seq !== expectedSeq || event.prevHash !== previous || historyHash(event) !== hash) {
      return { ok: false, count: events.length, brokenAt: event.seq };
    }
    previous = hash;
    expectedSeq += 1;
  }
  return { ok: true, count: events.length };
}
