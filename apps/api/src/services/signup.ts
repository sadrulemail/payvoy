import type { Currency, OrgKind } from '@payvoy/core';
import type { Actor } from '../domain.js';
import { badRequest } from '../lib/errors.js';
import { eventActor, SYSTEM_ACTOR } from './history.js';
import type { OrganizationService } from './organizations.js';
import type { UserService } from './users.js';
import { requireAdmin, requireKind, type Context } from './util.js';

export interface SignupInput {
  organisation: { name: string; kind: OrgKind; country: string; currency?: Currency | null };
  person: { name: string; email: string; password: string };
}

/** New customers. Payvoy checks who they are before anything else; the account opens with their own key afterwards. */
export class SignupService {
  constructor(
    private readonly ctx: Context,
    private readonly organizations: OrganizationService,
    private readonly users: UserService,
  ) {}

  private register(input: SignupInput, admittedBy?: Actor): Promise<{ orgId: string; userId: string }> {
    return this.ctx.db.transaction(async (tx) => {
      const orgId = await this.organizations.create(
        tx,
        { ...input.organisation, email: input.person.email.trim().toLowerCase() },
        admittedBy ? eventActor(admittedBy) : SYSTEM_ACTOR,
      );
      const person = { ...input.person, role: 'admin' as const };
      const userId = await this.users.create(orgId, person, tx, admittedBy !== undefined);
      return { orgId, userId };
    });
  }

  /**
   * Open to everyone. On the demo network a sign-up is approved by itself, unless the name is on a watch list; in
   * production a person at the operator looks at every one.
   */
  async signUp(input: SignupInput): Promise<string> {
    const { kind } = input.organisation;
    if (kind !== 'company' && kind !== 'person') {
      throw badRequest('Liquidity providers and arbiters are admitted by Payvoy. Write to us.');
    }
    const { orgId, userId } = await this.register(input);
    if (this.ctx.config.demoMode && !(await this.organizations.hasOpenHit(orgId))) {
      await this.organizations.activate(orgId, SYSTEM_ACTOR);
    }
    return userId;
  }

  /** The operator admits a liquidity provider or an arbiter. */
  async admit(actor: Actor, input: SignupInput) {
    requireKind(actor, 'operator');
    requireAdmin(actor);
    const { kind } = input.organisation;
    if (kind !== 'maker' && kind !== 'arbiter')
      throw badRequest('Companies and people sign up by themselves.');
    const { orgId } = await this.register(input, actor);
    if (!(await this.organizations.hasOpenHit(orgId)))
      await this.organizations.activate(orgId, eventActor(actor));
    return this.organizations.get(orgId);
  }
}
