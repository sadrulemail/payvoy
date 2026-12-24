import {
  policyProblem,
  ROLES,
  SIGNER_KINDS,
  SIGNER_ROLES,
  signerIdOf,
  tierForChain,
  ZERO_ADDRESS,
  type ApprovalPolicy,
  type Hex,
  type HumanRole,
} from '@payvoy/core';
import type { Queryable } from '../db/client.js';
import type { Actor } from '../domain.js';
import { hashPassword } from '../lib/crypto.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import type { OrderRow, OrderService } from './orders.js';
import { chainRoles, type OrganizationService } from './organizations.js';
import type { NewKey, PasskeyInput, SignerRow, SignerService, WalletInput } from './signers.js';
import type { UserInput, UserService } from './users.js';
import { many, one, requireAccount, requireAdmin, type Context } from './util.js';

export type KeyInput =
  { method: 'hosted' } | ({ method: 'passkey' } & PasskeyInput) | ({ method: 'wallet' } & WalletInput);

/** For whoever approves a key that Payvoy keeps: it is as safe as the way its owner signs in. */
const askThem = (name: string, givenOut: boolean) =>
  givenOut
    ? `Until ${name} has chosen a password of their own, whoever gave it out can sign in as them. Ask ${name}, in person or by phone, whether this is right.`
    : `Whoever can sign in as ${name} can use this key. Ask ${name}, in person or by phone, whether this is right.`;

/**
 * The people behind an account, their keys and the approval rules. The contract keeps the real list of signers, so every
 * change that touches a key is an order administrators approve; only what concerns signing in to Payvoy changes at once.
 */
export class TeamService {
  constructor(
    private readonly ctx: Context,
    private readonly users: UserService,
    private readonly signers: SignerService,
    private readonly organizations: OrganizationService,
    private readonly orders: OrderService,
  ) {
    orders.onDone('set_signer', (order) => this.retireOldKeys(order));
  }

  async overview(actor: Actor) {
    const [organisation, people, keys, behind, waiting] = await Promise.all([
      this.organizations.get(actor.orgId),
      this.users.team(actor),
      this.signers.list(actor.orgId),
      this.signers.behind(actor.orgId),
      many<{ id: string; title: string; kind: string; signer: string | null }>(
        this.ctx.db,
        `SELECT id, title, kind, links->>'signerId' AS signer FROM orders WHERE org_id = $1 AND status = 'awaiting_approval'
           AND kind IN ('set_signer', 'set_policy', 'set_guardian', 'set_frozen', 'cancel_recovery') ORDER BY created_at`,
        [actor.orgId],
      ),
    ]);
    return {
      organisation,
      people: people.map((person) => ({
        ...person,
        keys: keys.filter((key) => key.userId === person.id),
        keyIsBehind: behind.some(({ id }) => id === person.id),
      })),
      otherKeys: keys.filter((key) => key.userId === null),
      hostedKeys: this.ctx.config.hostedKeys,
      waiting: waiting.map(({ id, title, kind, signer }) => ({ id, title, kind, signerRowId: signer })),
    };
  }

  // ------------------------------------------------------------------ keys

  private async readKey(actor: Actor, input: KeyInput): Promise<NewKey> {
    if (input.method === 'hosted') return this.signers.newHosted();
    const key =
      input.method === 'passkey'
        ? await this.signers.readPasskey(actor, input)
        : await this.signers.readWallet(actor, input);
    // People come back to a wallet they had before, or try it again after an administrator said no.
    const before = await one<{ id: string }>(
      this.ctx.db,
      `SELECT id FROM signers WHERE org_id = $1 AND signer_id = $2 AND status = 'removed'`,
      [actor.orgId, signerIdOf(key)],
    );
    return { ...key, id: before?.id ?? key.id };
  }

  /** Opens the account of a new customer with the administrator's own key. Payvoy pays for the transaction. */
  async openAccount(actor: Actor, input: KeyInput) {
    requireAccount(actor);
    requireAdmin(actor);
    const org = await this.organizations.row(actor.orgId);
    if (org.opened_tx) throw conflict('This account is already open.');
    const key = await this.readKey(actor, input);
    await this.ctx.db.transaction(async (tx) => {
      // Keys from an attempt that did not finish were never on the chain.
      await tx.query(`UPDATE signers SET status = 'removed' WHERE org_id = $1`, [actor.orgId]);
      await this.signers.insert(
        tx,
        { orgId: actor.orgId, userId: actor.userId, roles: chainRoles('admin') },
        key,
      );
      await this.signers.insert(
        tx,
        { orgId: actor.orgId, userId: null, roles: SIGNER_ROLES.office },
        this.signers.newOffice(),
      );
    });
    await this.organizations.openAccount(actor.orgId);
    await this.orders.sync();
    return this.organizations.get(actor.orgId);
  }

  private signerOrder(
    actor: Actor | null,
    orgId: string,
    key: { id: string; isPasskey: boolean; x: Hex; y: Hex },
    roles: number,
    title: string,
    also?: (tx: Queryable) => Promise<void>,
    warnings: string[] = [],
  ): Promise<OrderRow> {
    return this.orders.create(
      actor,
      orgId,
      {
        kind: 'set_signer',
        message: {
          kind: key.isPasskey ? SIGNER_KINDS.passkey : SIGNER_KINDS.wallet,
          x: key.x,
          y: key.y,
          roles,
        },
        title,
        links: { signerId: key.id },
        warnings,
      },
      also,
    );
  }

  /** Puts a person's own passkey or wallet in place of the key they have now, once administrators approved. */
  async changeKey(actor: Actor, input: KeyInput) {
    requireAccount(actor);
    const roles = chainRoles(actor.role);
    if (!roles) throw forbidden('Only administrators and approvers have a key.');
    const { policy } = await this.organizations.withAccount(actor.orgId);
    const open = await one(this.ctx.db, `SELECT 1 FROM signers WHERE user_id = $1 AND status = 'pending'`, [
      actor.userId,
    ]);
    if (open) throw conflict('Another key of yours is still waiting for approval.');
    const key = await this.readKey(actor, input);
    const what =
      key.type === 'passkey' ? 'a passkey' : key.type === 'wallet' ? 'a wallet' : 'a key kept by Payvoy';
    const order = await this.signerOrder(
      actor,
      actor.orgId,
      { ...key, isPasskey: key.type === 'passkey' },
      roles,
      `${actor.name} approves with ${what} from now on`,
      (tx) => this.signers.insert(tx, { orgId: actor.orgId, userId: actor.userId, roles }, key),
      actor.role === 'admin' && policy.adminApprovals === 1
        ? []
        : [`Ask ${actor.name}, in person or by phone, whether this key is theirs.`],
    );
    return this.orders.get(actor, order.id);
  }

  /** One key per person: when a new one starts to work, the one before it goes. So does the old way to sign in. */
  private async retireOldKeys(order: OrderRow): Promise<void> {
    const fresh = await one<SignerRow>(
      this.ctx.db,
      `SELECT s.*, u.name AS user_name FROM signers s JOIN users u ON u.id = s.user_id WHERE s.id = $1 AND s.status = 'active'`,
      [order.links.signerId ?? null],
    );
    if (!fresh) return;
    if (fresh.new_password_hash || fresh.resets_two_step) {
      await this.ctx.db.transaction(async (tx) => {
        await this.users.renewSignIn(tx, fresh.user_id!, fresh.new_password_hash, fresh.resets_two_step);
        await tx.query('UPDATE signers SET new_password_hash = NULL, resets_two_step = false WHERE id = $1', [
          fresh.id,
        ]);
      });
    }
    const old = await many<SignerRow>(
      this.ctx.db,
      `SELECT s.* FROM signers s WHERE s.user_id = $1 AND s.status = 'active' AND s.id <> $2 AND s.created_at <= $3
         AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.org_id = s.org_id AND o.kind = 'set_signer'
           AND o.status IN ('awaiting_approval', 'executing') AND o.links->>'signerId' = s.id::text)`,
      [fresh.user_id, fresh.id, fresh.created_at],
    );
    for (const key of old) {
      const removal = await this.signerOrder(
        null,
        key.org_id,
        { id: key.id, isPasskey: key.kind === 'passkey', x: key.x, y: key.y },
        0,
        `Remove the old key of ${fresh.user_name}`,
      );
      // Its last act: an administrator's key kept by Payvoy can sign its own removal, which was the point of the change.
      const signsAlone = key.key_enc && key.roles & SIGNER_ROLES.admin && removal.approvals_needed === 1;
      if (signsAlone) await this.orders.signAndRun(removal, key, 'hosted');
    }
  }

  // ------------------------------------------------------------------ people

  async addMember(actor: Actor, input: UserInput) {
    requireAdmin(actor);
    if (actor.orgKind === 'person') throw badRequest('A personal account has one holder.');
    const roles = actor.orgKind === 'company' ? chainRoles(input.role) : 0;
    if (!roles || !this.ctx.config.hostedKeys) return this.users.addMember(actor, input);
    const key = this.signers.newHosted();
    let userId = '';
    await this.signerOrder(
      actor,
      actor.orgId,
      { ...key, isPasskey: false },
      roles,
      `${input.name} becomes ${ROLES[input.role].toLowerCase()}`,
      async (tx) => {
        userId = await this.users.create(actor.orgId, input, tx, true);
        await this.users.recordChange(tx, actor, userId, { change: 'Account created', role: input.role });
        await this.signers.insert(tx, { orgId: actor.orgId, userId, roles }, key);
      },
      [askThem(input.name, true)],
    );
    return this.users.get(userId);
  }

  /**
   * Whoever gives somebody a new password could sign in with it, and approve with the key Payvoy keeps for that person.
   * One administrator would then count for two. So a new way to sign in starts to work together with a new key, which
   * administrators approve like any other. Until then, everything stays as it was.
   */
  private async renewAccess(
    actor: Actor,
    person: { id: string; name: string },
    roles: number,
    password: string | undefined,
    resetTwoStep: boolean,
  ): Promise<void> {
    const key = this.signers.newHosted();
    const passwordHash = password ? await hashPassword(password) : null;
    const warnings = [askThem(person.name, password !== undefined)];
    const { policy } = await this.organizations.withAccount(actor.orgId);
    const others = await one<{ n: number }>(
      this.ctx.db,
      `SELECT count(DISTINCT user_id)::int AS n FROM signers
       WHERE org_id = $1 AND status = 'active' AND roles & $2 <> 0 AND user_id <> $3`,
      [actor.orgId, SIGNER_ROLES.admin, person.id],
    );
    if ((others?.n ?? 0) < policy.adminApprovals) {
      warnings.push(
        `This takes ${policy.adminApprovals} administrators. If ${person.name} cannot sign in any more, there are too few left. Then only the recovery contact can bring in a new administrator, see Settings, Safety.`,
      );
    }
    await this.signerOrder(
      actor,
      actor.orgId,
      { ...key, isPasskey: false },
      roles,
      `${person.name} signs in anew, with a new key`,
      async (tx) => {
        await this.signers.insert(tx, { orgId: actor.orgId, userId: person.id, roles }, key);
        await tx.query('UPDATE signers SET new_password_hash = $2, resets_two_step = $3 WHERE id = $1', [
          key.id,
          passwordHash,
          resetTwoStep,
        ]);
        await this.users.recordChange(tx, actor, person.id, {
          change: 'New sign-in prepared',
          ...(password ? { password: 'New first password' } : {}),
          ...(resetTwoStep ? { twoStep: 'Turned off by an administrator' } : {}),
        });
      },
      warnings,
    );
  }

  /** Changes what someone may do. Signing in changes at once; the rights of their key change once that is approved. */
  async updateMember(
    actor: Actor,
    id: string,
    change: { role?: HumanRole; active?: boolean; password?: string; resetTwoStep?: boolean },
  ) {
    requireAdmin(actor);
    const person = (await this.users.team(actor)).find((entry) => entry.id === id);
    if (!person) throw notFound('User');
    if (id === actor.userId) throw badRequest('Ask another administrator to change your own account.');
    if (actor.orgKind !== 'company') return this.users.updateMember(actor, id, change);
    const { password, resetTwoStep = false, ...rights } = change;
    const role = change.role ?? person.role;
    const roles = (change.active ?? person.active) ? chainRoles(role) : 0;
    const held = await many<SignerRow>(
      this.ctx.db,
      `SELECT * FROM signers WHERE user_id = $1 AND status <> 'removed' ORDER BY created_at DESC`,
      [id],
    );
    const keys = held.filter(({ status }) => status === 'active');
    const newSignIn = (password !== undefined || resetTwoStep) && this.ctx.config.hostedKeys;
    const renews = newSignIn && keys[0]?.kind === 'hosted';
    if (renews && !roles) {
      // Otherwise the old key would be there again, with a new password, as soon as the role changes back.
      throw conflict(
        `The key Payvoy keeps for ${person.name} still counts. Administrators have to approve that it goes; after that, ${person.name} can get a new password.`,
      );
    }
    // Nobody approved the key yet. Whoever does should know about the new password, so the order for it is made again.
    const asksAgain =
      newSignIn && !renews && held.some(({ kind, status }) => kind === 'hosted' && status === 'pending');
    const touchesKeys = rights.role !== undefined || rights.active !== undefined || asksAgain;
    if (!touchesKeys && !renews) return this.users.updateMember(actor, id, change);
    // One key per person: whatever is older than the newest one is on its way out.
    const changes = keys
      .map((key, index) => ({ key, roles: index ? 0 : roles }))
      .filter((entry) => entry.key.roles !== entry.roles);
    if (changes.length) {
      const { policy } = await this.organizations.withAccount(actor.orgId);
      const left = await this.signers.counts(actor.orgId);
      const holds = (value: number, bit: number) => Number((value & bit) !== 0);
      for (const entry of changes) {
        left.admins += holds(entry.roles, SIGNER_ROLES.admin) - holds(entry.key.roles, SIGNER_ROLES.admin);
        left.approvers +=
          holds(entry.roles, SIGNER_ROLES.approver) - holds(entry.key.roles, SIGNER_ROLES.approver);
      }
      const problem = policyProblem(policy, left);
      if (problem) throw conflict(`${problem} Change the approval rules or add someone first.`);
    }
    if (touchesKeys || !renews) await this.users.updateMember(actor, id, renews ? rights : change);
    const updated = await this.users.get(id);
    await this.dropKeyOrders(actor, id);
    if (renews) {
      await this.renewAccess(actor, person, roles, password, resetTwoStep);
      return updated;
    }
    const title = roles
      ? `${person.name} becomes ${ROLES[role].toLowerCase()}`
      : `${person.name} can no longer approve`;
    for (const { key, roles: next } of changes) {
      await this.signerOrder(
        actor,
        actor.orgId,
        { id: key.id, isPasskey: key.kind === 'passkey', x: key.x, y: key.y },
        next,
        next === roles ? title : `Remove the old key of ${person.name}`,
        undefined,
        key.kind === 'hosted' && next & ~key.roles ? [askThem(person.name, updated.mustChoosePassword)] : [],
      );
    }
    if (roles && !keys.length && this.ctx.config.hostedKeys) {
      const key = this.signers.newHosted();
      await this.signerOrder(
        actor,
        actor.orgId,
        { ...key, isPasskey: false },
        roles,
        title,
        (tx) => this.signers.insert(tx, { orgId: actor.orgId, userId: id, roles }, key),
        [askThem(person.name, updated.mustChoosePassword)],
      );
    }
    return updated;
  }

  /** A later change takes the place of one that nobody approved yet, so that no order for outdated rights stays open. */
  private async dropKeyOrders(actor: Actor, userId: string): Promise<void> {
    const open = await many<OrderRow>(
      this.ctx.db,
      `SELECT o.* FROM orders o JOIN signers s ON s.id::text = o.links->>'signerId'
       WHERE o.org_id = $1 AND o.kind = 'set_signer' AND o.status = 'awaiting_approval' AND s.user_id = $2`,
      [actor.orgId, userId],
    );
    for (const order of open) {
      await this.ctx.db.transaction((tx) =>
        this.orders.close(tx, order, 'cancelled', 'A later change took its place.', actor),
      );
    }
  }

  // ------------------------------------------------------------------ rules of the account

  private async setting(actor: Actor, draft: Parameters<OrderService['create']>[2]) {
    requireAccount(actor);
    requireAdmin(actor);
    const order = await this.orders.create(actor, actor.orgId, draft);
    return this.orders.get(actor, order.id);
  }

  async proposePolicy(actor: Actor, policy: ApprovalPolicy) {
    const problem = policyProblem(policy, await this.signers.counts(actor.orgId));
    if (problem) throw badRequest(problem);
    return this.setting(actor, {
      kind: 'set_policy',
      message: { ...policy, tiers: policy.tiers.map(tierForChain) },
      title: 'New approval rules',
    });
  }

  async proposeGuardian(actor: Actor, address: Hex | null, delayDays: number) {
    const { account } = await this.organizations.withAccount(actor.orgId);
    if (address === account) throw badRequest('The recovery contact has to be someone outside this account.');
    return this.setting(actor, {
      kind: 'set_guardian',
      message: { guardian: address ?? ZERO_ADDRESS, delay: address ? delayDays * 86_400 : 0 },
      title: address ? 'Name a recovery contact' : 'Remove the recovery contact',
    });
  }

  /** Stops all money at once, or lets it move again. Freezing takes one person, lifting it the administrators. */
  async setFrozen(actor: Actor, frozen: boolean) {
    requireAccount(actor);
    if (!frozen) requireAdmin(actor);
    const order = await this.orders.create(actor, actor.orgId, {
      kind: 'set_frozen',
      message: { frozen },
      title: frozen ? 'Freeze the account' : 'Unfreeze the account',
    });
    return this.orders.get(actor, order.id);
  }

  async stopRecovery(actor: Actor) {
    requireAccount(actor);
    const { recovery } = await this.organizations.row(actor.orgId);
    if (!recovery) throw notFound('Recovery');
    const order = await this.orders.create(actor, actor.orgId, {
      kind: 'cancel_recovery',
      message: { signerId: recovery.signerId },
      title: 'Stop the recovery',
    });
    return this.orders.get(actor, order.id);
  }
}
