import { createHash } from 'node:crypto';
import type { Actor } from '../domain.js';
import { AppError, conflict } from '../lib/errors.js';
import { one, type Context } from './util.js';

export interface SavedAnswer {
  status: number;
  body: string;
}

/**
 * Lets a program send a request again without doing the thing twice. When a connection breaks, the program cannot know
 * whether its payment went out; with a key of its own choice it simply asks again. The first request with a key is
 * carried out, and the others get its answer. Keys are remembered for a day.
 */
export class IdempotencyService {
  constructor(private readonly ctx: Context) {}

  /** The answer the first request got, or null when this is the first: then carry it out and call `finish`. */
  async begin(actor: Actor, key: string, request: unknown): Promise<SavedAnswer | null> {
    const { db } = this.ctx;
    const fingerprint = createHash('sha256').update(JSON.stringify(request)).digest('hex');
    await db.query(`DELETE FROM idempotency_keys WHERE created_at < now() - interval '24 hours'`);
    const { rows } = await db.query(
      `INSERT INTO idempotency_keys (caller, key, fingerprint) VALUES ($1, $2, $3)
       ON CONFLICT (caller, key) DO NOTHING RETURNING key`,
      [callerOf(actor), key, fingerprint],
    );
    if (rows[0]) return null;
    const first = await one<{ fingerprint: string; status: number | null; body: string | null }>(
      db,
      'SELECT fingerprint, status, body FROM idempotency_keys WHERE caller = $1 AND key = $2',
      [callerOf(actor), key],
    );
    if (first && first.fingerprint !== fingerprint) {
      throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'This key was already used for a different request.');
    }
    // Also the case after a crash: nobody knows how far the first request came, so it is not simply repeated.
    if (!first || first.status === null) {
      throw conflict(
        'The first request with this key has not finished. Try again shortly, or look whether it was carried out.',
      );
    }
    return { status: first.status, body: first.body ?? '' };
  }

  /** Keeps the answer. A refused request changed nothing, so its key can be used again. */
  async finish(actor: Actor, key: string, status: number, body: string): Promise<void> {
    const refused = status >= 400 && status < 500;
    await this.ctx.db.query(
      refused
        ? 'DELETE FROM idempotency_keys WHERE caller = $1 AND key = $2'
        : 'UPDATE idempotency_keys SET status = $3, body = $4 WHERE caller = $1 AND key = $2',
      refused ? [callerOf(actor), key] : [callerOf(actor), key, status, body],
    );
  }
}

/** Two programs may both call their first request "1". */
const callerOf = (actor: Actor) => actor.apiKeyId ?? actor.userId;
