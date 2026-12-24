import { ORG_KINDS, ROLES, type HumanRole, type OrgKind, type Role } from '@payvoy/core';
import { isUniqueViolation, type Queryable } from '../db/client.js';
import type { Actor } from '../domain.js';
import { hashPassword, verifyPassword } from '../lib/crypto.js';
import { AppError, badRequest, conflict, notFound, unauthorized } from '../lib/errors.js';
import { eventActor, type HistoryService } from './history.js';
import { iso, many, one, requireAdmin, type Context } from './util.js';

interface UserRow {
  id: string;
  org_id: string;
  org_name: string;
  org_slug: string;
  org_kind: OrgKind;
  org_country: string;
  org_status: 'review' | 'active' | 'suspended';
  org_opened: boolean;
  email: string;
  name: string;
  role: Role;
  title: string | null;
  password_hash: string;
  must_choose_password: boolean;
  active: boolean;
  session_version: number;
  mfa_enabled_at: Date | null;
  last_login_at: Date | null;
}

export interface SessionState {
  active: boolean;
  revoked: boolean;
  version: number;
  /** Their password is one that an administrator gave out. */
  mustChoosePassword: boolean;
  actor: Actor;
}

export interface UserInput {
  email: string;
  name: string;
  role: HumanRole;
  title?: string | null;
  password: string;
}

const SELECT = `SELECT u.*, o.name AS org_name, o.slug AS org_slug, o.kind AS org_kind, o.country AS org_country,
    o.status AS org_status, o.opened_tx IS NOT NULL AS org_opened FROM users u JOIN organizations o ON o.id = u.org_id`;

// Verified against when the email is unknown, so a failed sign-in takes the same time either way.
const DUMMY_HASH = 'scrypt$16384$8$5$AAAAAAAAAAAAAAAAAAAAAA==$' + 'A'.repeat(86) + '==';

export class UserService {
  constructor(
    private readonly ctx: Context,
    private readonly history: HistoryService,
  ) {}

  /** Checks an email address and password. The caller decides whether a second step follows. */
  async authenticate(email: string, password: string): Promise<string> {
    const user = await one<UserRow>(this.ctx.db, `${SELECT} WHERE u.email = $1`, [
      email.trim().toLowerCase(),
    ]);
    const valid = await verifyPassword(password, user?.password_hash ?? DUMMY_HASH);
    if (!user || !valid || !user.active) throw unauthorized('The email address or password is not correct.');
    return user.id;
  }

  /** Called when a session starts, after the second step if the account has one. */
  async recordLogin(userId: string): Promise<void> {
    await this.ctx.db.query('UPDATE users SET last_login_at = now() WHERE id = $1', [userId]);
  }

  async sessionVersion(userId: string): Promise<number> {
    const row = await one<{ session_version: number }>(
      this.ctx.db,
      'SELECT session_version FROM users WHERE id = $1',
      [userId],
    );
    return row?.session_version ?? 0;
  }

  async sessionState(userId: string, tokenId: string): Promise<SessionState | null> {
    const user = await one<UserRow & { revoked: boolean }>(
      this.ctx.db,
      `SELECT s.*, EXISTS (SELECT 1 FROM revoked_tokens t WHERE t.jti = $2) AS revoked
       FROM (${SELECT}) s WHERE s.id = $1`,
      [userId, tokenId],
    );
    if (!user) return null;
    return {
      active: user.active,
      revoked: user.revoked,
      version: user.session_version,
      mustChoosePassword: user.must_choose_password,
      actor: {
        userId: user.id,
        name: user.name,
        // People of a suspended organisation can still look, but change nothing.
        role: user.org_status === 'suspended' ? 'viewer' : user.role,
        orgId: user.org_id,
        orgName: user.org_name,
        orgKind: user.org_kind,
        country: user.org_country,
      },
    };
  }

  async revokeToken(tokenId: string, expiresAt: number): Promise<void> {
    await this.ctx.db.query(
      'INSERT INTO revoked_tokens (jti, expires_at) VALUES ($1, to_timestamp($2)) ON CONFLICT DO NOTHING',
      [tokenId, expiresAt],
    );
    await this.ctx.db.query('DELETE FROM revoked_tokens WHERE expires_at < now()');
  }

  async get(id: string) {
    const row = await one<UserRow>(this.ctx.db, `${SELECT} WHERE u.id = $1`, [id]);
    if (!row) throw notFound('User');
    return this.view(row);
  }

  /** `givenOut` says that somebody else chose the password, so it only serves to choose another one. */
  async create(
    orgId: string,
    input: UserInput,
    db: Queryable = this.ctx.db,
    givenOut = false,
  ): Promise<string> {
    try {
      const row = await one<{ id: string }>(
        db,
        `INSERT INTO users (org_id, email, name, role, title, password_hash, created_at, must_choose_password)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [
          orgId,
          input.email.trim().toLowerCase(),
          input.name,
          input.role,
          input.title ?? null,
          await hashPassword(input.password),
          this.ctx.clock.now(),
          givenOut,
        ],
      );
      return row!.id;
    } catch (error) {
      if (isUniqueViolation(error)) throw conflict('This email address already has an account.');
      throw error;
    }
  }

  async team(actor: Actor) {
    const rows = await many<UserRow>(
      this.ctx.db,
      `${SELECT} WHERE u.org_id = $1 ORDER BY u.active DESC, u.name`,
      [actor.orgId],
    );
    return rows.map((row) => ({
      ...this.view(row),
      active: row.active,
      twoStep: row.mfa_enabled_at !== null,
    }));
  }

  async addMember(actor: Actor, input: UserInput) {
    requireAdmin(actor);
    const id = await this.ctx.db.transaction(async (tx) => {
      const userId = await this.create(actor.orgId, input, tx, true);
      await this.recordChange(tx, actor, userId, { change: 'Account created', role: input.role });
      return userId;
    });
    return this.get(id);
  }

  /** Puts a new first password in place, or turns two-step sign-in off, for someone who lost theirs. */
  async renewSignIn(tx: Queryable, userId: string, passwordHash: string | null, resetTwoStep: boolean) {
    await tx.query(
      `UPDATE users SET password_hash = COALESCE($2, password_hash),
         must_choose_password = must_choose_password OR $2::text IS NOT NULL,
         session_version = session_version + 1 WHERE id = $1`,
      [userId, passwordHash],
    );
    if (!resetTwoStep) return;
    await tx.query(
      `UPDATE users SET mfa_secret_enc = NULL, mfa_enabled_at = NULL, mfa_last_step = NULL,
         mfa_recovery_hashes = '{}', mfa_failed_count = 0, mfa_locked_until = NULL WHERE id = $1`,
      [userId],
    );
  }

  async updateMember(
    actor: Actor,
    id: string,
    change: {
      role?: UserInput['role'] | undefined;
      active?: boolean | undefined;
      /** A new first password, for someone who lost theirs. */
      password?: string | undefined;
      /** Turns two-step sign-in off, for someone who lost the phone and the recovery codes. */
      resetTwoStep?: boolean | undefined;
    },
  ) {
    requireAdmin(actor);
    if (id === actor.userId) throw badRequest('Ask another administrator to change your own account.');
    const passwordHash = change.password ? await hashPassword(change.password) : null;
    await this.ctx.db.transaction(async (tx) => {
      // Signing the person out makes the change effective at once.
      const row = await one<{ id: string; role: string; active: boolean }>(
        tx,
        `UPDATE users SET role = COALESCE($3, role), active = COALESCE($4, active),
           session_version = session_version + 1 WHERE id = $1 AND org_id = $2 RETURNING id, role, active`,
        [id, actor.orgId, change.role ?? null, change.active ?? null],
      );
      if (!row) throw notFound('User');
      if (passwordHash || change.resetTwoStep) {
        await this.renewSignIn(tx, id, passwordHash, change.resetTwoStep ?? false);
      }
      await this.recordChange(tx, actor, id, {
        change: 'Account changed',
        role: row.role,
        active: row.active,
        ...(passwordHash ? { password: 'New first password' } : {}),
        ...(change.resetTwoStep ? { twoStep: 'Turned off by an administrator' } : {}),
      });
    });
    return this.get(id);
  }

  /** Changes your own password and ends every session you have. The caller starts a new one. */
  async changePassword(actor: Actor, current: string, next: string): Promise<void> {
    const row = await one<{ password_hash: string }>(
      this.ctx.db,
      'SELECT password_hash FROM users WHERE id = $1',
      [actor.userId],
    );
    // 403, not 401: the session is fine, and a 401 would end it.
    if (!row || !(await verifyPassword(current, row.password_hash))) {
      throw new AppError(403, 'PASSWORD_INCORRECT', 'The current password is not correct.');
    }
    if (current === next) throw badRequest('Choose a password you have not used here.');
    const hash = await hashPassword(next);
    await this.ctx.db.transaction(async (tx) => {
      await tx.query(
        `UPDATE users SET password_hash = $2, must_choose_password = false, session_version = session_version + 1
         WHERE id = $1`,
        [actor.userId, hash],
      );
      await this.recordChange(tx, actor, actor.userId, { change: 'Password changed' });
    });
  }

  recordChange(tx: Queryable, actor: Actor, userId: string, data: Record<string, string | boolean>) {
    return this.history.append(tx, {
      type: 'admin.changed',
      actor: eventActor(actor),
      subject: { type: 'user', id: userId },
      data,
    });
  }

  private view(row: UserRow) {
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
      roleLabel: ROLES[row.role],
      title: row.title,
      mustChoosePassword: row.must_choose_password,
      lastLoginAt: iso(row.last_login_at),
      organization: {
        id: row.org_id,
        name: row.org_name,
        slug: row.org_slug,
        kind: row.org_kind,
        kindLabel: ORG_KINDS[row.org_kind].label,
        country: row.org_country,
        status: row.org_status,
        /** Whether its account on the chain is open. */
        opened: row.org_opened,
      },
    };
  }
}
