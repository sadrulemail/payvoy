import { randomInt } from 'node:crypto';
import type { Database, Queryable } from '../db/client.js';
import type { Actor } from '../domain.js';
import { verifyPassword, type KeyVault } from '../lib/crypto.js';
import { AppError, badRequest, conflict, unauthorized } from '../lib/errors.js';
import { matchTotp, newTotpSecret, otpauthUrl } from '../lib/totp.js';
import { eventActor, type HistoryService } from './history.js';
import { iso } from './util.js';

const ISSUER = 'Payvoy';
const RECOVERY_CODES = 10;
const RECOVERY_SCOPE = 'recovery-code';
// No look-alikes (0/O, 1/I/L), because people copy these from paper.
const RECOVERY_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CHALLENGE_MINUTES = 5;
/** Wrong codes in a row before the second step locks, and for how long. */
const MAX_FAILURES = 5;
const LOCK_MINUTES = 15;

interface MfaRow {
  id: string;
  email: string;
  password_hash: string;
  active: boolean;
  session_version: number;
  mfa_secret_enc: string | null;
  mfa_enabled_at: Date | null;
  mfa_last_step: number | null;
  mfa_recovery_hashes: string[];
  mfa_failed_count: number;
  mfa_locked_until: Date | null;
}

interface Challenge {
  use: 'mfa-challenge';
  sub: string;
  ver: number;
  exp: number;
}

type CodeOutcome = 'totp' | 'recovery' | 'wrong' | 'locked';

const normalise = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * Two-step sign-in with an authenticator app (TOTP) and single-use recovery codes. The secret is encrypted
 * at rest, recovery codes are stored hashed, a code works once, and repeated wrong codes lock the second
 * step for a while, so knowing the password is not enough to guess the way in.
 */
export class MfaService {
  constructor(
    private readonly db: Database,
    private readonly vault: KeyVault,
    private readonly history: HistoryService,
  ) {}

  async status(userId: string) {
    const row = await this.row(userId);
    return {
      enabled: row.mfa_enabled_at !== null,
      enabledAt: iso(row.mfa_enabled_at),
      recoveryCodesLeft: row.mfa_recovery_hashes.length,
    };
  }

  /**
   * After a correct password: null when one step is enough, otherwise a short-lived token that only the
   * second step accepts. It is encrypted, not a session token, so it opens nothing by itself.
   */
  async challenge(userId: string): Promise<string | null> {
    const row = await this.row(userId);
    if (!row.mfa_enabled_at) return null;
    const challenge: Challenge = {
      use: 'mfa-challenge',
      sub: row.id,
      ver: row.session_version,
      exp: Date.now() + CHALLENGE_MINUTES * 60_000,
    };
    return this.vault.encrypt(JSON.stringify(challenge));
  }

  /** The second step. Returns whose session to start, and how many recovery codes are left if one was used. */
  async completeChallenge(
    token: string,
    code: string,
  ): Promise<{ userId: string; recoveryCodesLeft: number | null }> {
    const challenge = this.readChallenge(token);
    const outcome = await this.db.transaction(async (tx) => {
      const row = await this.row(challenge.sub, tx, true);
      if (!row.active || !row.mfa_enabled_at || row.session_version !== challenge.ver) return null;
      return this.useCode(tx, row, code);
    });
    if (!outcome) throw expired();
    assertAccepted(outcome);
    return {
      userId: challenge.sub,
      recoveryCodesLeft: outcome === 'recovery' ? (await this.status(challenge.sub)).recoveryCodesLeft : null,
    };
  }

  /** Creates a new secret. Nothing changes at sign-in until `enable` confirms a code from the app. */
  async setup(actor: Actor, password: string) {
    const row = await this.row(actor.userId);
    if (row.mfa_enabled_at) throw conflict('Two-step sign-in is already on.');
    await assertPassword(row, password);
    const secret = newTotpSecret();
    await this.db.query('UPDATE users SET mfa_secret_enc = $2, mfa_last_step = NULL WHERE id = $1', [
      row.id,
      this.vault.encrypt(secret),
    ]);
    return { secret, otpauthUrl: otpauthUrl(secret, row.email, ISSUER) };
  }

  /** Confirms the app works, turns the second step on and signs out every session the account has. */
  async enable(actor: Actor, code: string): Promise<{ recoveryCodes: string[] }> {
    const recoveryCodes = newRecoveryCodes();
    await this.db.transaction(async (tx) => {
      const row = await this.row(actor.userId, tx, true);
      if (row.mfa_enabled_at) throw conflict('Two-step sign-in is already on.');
      if (!row.mfa_secret_enc) throw badRequest('Start the setup again.');
      const step = matchTotp(this.vault.decrypt(row.mfa_secret_enc), code, new Date(), null);
      if (step === null) {
        throw badRequest(
          'That code is not correct. Check that the clock on your phone is right and try again.',
        );
      }
      await tx.query(
        `UPDATE users SET mfa_enabled_at = now(), mfa_last_step = $2, mfa_recovery_hashes = $3,
                mfa_failed_count = 0, mfa_locked_until = NULL, session_version = session_version + 1
         WHERE id = $1`,
        [row.id, step, recoveryCodes.map((value) => this.recoveryHash(row.id, value))],
      );
      await this.audit(tx, actor, 'Two-step sign-in turned on');
    });
    return { recoveryCodes };
  }

  async disable(actor: Actor, password: string, code: string): Promise<void> {
    const current = await this.row(actor.userId);
    if (!current.mfa_enabled_at) throw conflict('Two-step sign-in is already off.');
    await assertPassword(current, password);
    const outcome = await this.db.transaction(async (tx) => {
      const result = await this.useCode(tx, await this.row(actor.userId, tx, true), code);
      if (result === 'totp' || result === 'recovery') {
        await tx.query(
          `UPDATE users SET mfa_secret_enc = NULL, mfa_enabled_at = NULL, mfa_last_step = NULL,
                  mfa_recovery_hashes = '{}' WHERE id = $1`,
          [actor.userId],
        );
        await this.audit(tx, actor, 'Two-step sign-in turned off');
      }
      return result;
    });
    assertAccepted(outcome);
  }

  /**
   * Checks an app or recovery code and uses it up. Wrong codes are counted, and that count has to survive,
   * so this reports an outcome instead of throwing, which would roll the count back.
   */
  private async useCode(tx: Queryable, row: MfaRow, code: string): Promise<CodeOutcome> {
    if (row.mfa_locked_until && row.mfa_locked_until.getTime() > Date.now()) return 'locked';
    const step = matchTotp(this.vault.decrypt(row.mfa_secret_enc!), code, new Date(), row.mfa_last_step);
    const recovery = this.recoveryHash(row.id, code);
    if (step !== null || row.mfa_recovery_hashes.includes(recovery)) {
      await tx.query(
        `UPDATE users SET mfa_failed_count = 0, mfa_locked_until = NULL,
                mfa_last_step = COALESCE($2::bigint, mfa_last_step),
                mfa_recovery_hashes = array_remove(mfa_recovery_hashes, $3::text)
         WHERE id = $1`,
        [row.id, step, recovery],
      );
      return step !== null ? 'totp' : 'recovery';
    }
    const failures = row.mfa_failed_count + 1;
    const lock = failures >= MAX_FAILURES;
    await tx.query(
      `UPDATE users SET mfa_failed_count = $2,
              mfa_locked_until = CASE WHEN $3::boolean THEN now() + make_interval(mins => ${LOCK_MINUTES}) END
       WHERE id = $1`,
      [row.id, lock ? 0 : failures, lock],
    );
    return lock ? 'locked' : 'wrong';
  }

  private readChallenge(token: string): Challenge {
    try {
      const challenge = JSON.parse(this.vault.decrypt(token)) as Partial<Challenge>;
      if (
        challenge.use === 'mfa-challenge' &&
        typeof challenge.sub === 'string' &&
        typeof challenge.ver === 'number' &&
        typeof challenge.exp === 'number' &&
        challenge.exp > Date.now()
      ) {
        return challenge as Challenge;
      }
    } catch {
      // Altered, or not one of ours: the same answer as an expired one.
    }
    throw expired();
  }

  private recoveryHash(userId: string, code: string): string {
    return this.vault.secretHash(RECOVERY_SCOPE, `${userId}|${normalise(code)}`);
  }

  private async audit(tx: Queryable, actor: Actor, change: string): Promise<void> {
    await this.history.append(tx, {
      type: 'admin.changed',
      actor: eventActor(actor),
      subject: { type: 'user', id: actor.userId },
      data: { change },
    });
  }

  private async row(userId: string, db: Queryable = this.db, lock = false): Promise<MfaRow> {
    const { rows } = await db.query<MfaRow>(
      `SELECT id, email, password_hash, active, session_version, mfa_secret_enc, mfa_enabled_at, mfa_last_step,
              mfa_recovery_hashes, mfa_failed_count, mfa_locked_until
       FROM users WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`,
      [userId],
    );
    if (!rows[0]) throw unauthorized();
    return rows[0];
  }
}

const expired = () => unauthorized('This sign-in has expired. Start again.');

function assertAccepted(outcome: CodeOutcome): void {
  if (outcome === 'locked') {
    throw new AppError(429, 'MFA_LOCKED', `Too many wrong codes. Try again in ${LOCK_MINUTES} minutes.`);
  }
  // 403, not 401: while turning the second step off the session is fine, and a 401 would end it.
  if (outcome === 'wrong') throw new AppError(403, 'MFA_CODE_INVALID', 'That code is not correct.');
}

async function assertPassword(row: MfaRow, password: string): Promise<void> {
  if (!(await verifyPassword(password, row.password_hash))) {
    throw new AppError(403, 'PASSWORD_INCORRECT', 'The password is not correct.');
  }
}

function newRecoveryCodes(): string[] {
  return Array.from({ length: RECOVERY_CODES }, () => {
    const chars = Array.from(
      { length: 10 },
      () => RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)]!,
    ).join('');
    return `${chars.slice(0, 5)}-${chars.slice(5)}`;
  });
}
