import { randomBytes } from 'node:crypto';
import {
  dateOf,
  SIGNER_ROLES,
  toMicro,
  type ApprovalPolicy,
  type Currency,
  type Hex,
  type HumanRole,
} from '@payvoy/core';
import type { Actor } from '../domain.js';
import { SYSTEM_ACTOR } from '../services/history.js';
import type { Services } from '../services/index.js';
import { chainRoles, type OrgInput } from '../services/organizations.js';
import { DEMO_PASSWORD } from './accounts.js';

const DAY = 86_400;
/** Rates change once per working day, at 14:15 UTC. */
const FIXING = 14.25 * 3600;
/** A rate younger than this is good enough for the contracts, which refuse to exchange at older ones. */
const FRESH = 20 * 3600;

export interface CastMember {
  key: string;
  name: string;
  email: string;
  role: HumanRole;
  title: string;
}
export interface CastOrg extends OrgInput {
  key: string;
  people: CastMember[];
  policy?: ApprovalPolicy;
  /** What arrives on the first day, in whole units. */
  money?: Partial<Record<Currency, number>>;
}

/**
 * The people of the demo, and the time they live in. Everything they do goes through the services a customer uses, so
 * the demo's payments, receipts and deals are real transactions on the local chain, with the date they claim.
 */
export class World {
  private readonly actors = new Map<string, Actor>();
  private readonly accounts = new Map<string, Hex>();
  private nextFixing = 0;
  private ratesAt = 0;

  constructor(readonly services: Services) {}

  actor(key: string): Actor {
    const actor = this.actors.get(key);
    if (!actor) throw new Error(`Nobody called ${key} in the demo`);
    return actor;
  }
  account(key: string): Hex {
    const account = this.accounts.get(this.actor(key).orgId);
    if (!account) throw new Error(`${key} has no account in the demo`);
    return account;
  }
  /** One person of every organisation with an account of its own. */
  owners(): Actor[] {
    const seen = new Set<string>();
    return [...this.actors.values()].filter(
      (actor) => this.accounts.has(actor.orgId) && !seen.has(actor.orgId) && !!seen.add(actor.orgId),
    );
  }

  // ------------------------------------------------------------------ time

  private async moveTo(seconds: number): Promise<void> {
    const { chain, clock } = this.services;
    if (seconds > (await chain.now())) await chain.travelTo(seconds);
    clock.set(new Date(Math.max(seconds, await chain.now()) * 1000).toISOString());
  }

  private async setRates(stepDays: number): Promise<void> {
    await this.services.fx.updateRates({ force: true, stepDays });
    this.ratesAt = await this.services.chain.now();
  }

  /** Moves on to a moment. On the way the rates change every working day, and the keeper does what fell due. */
  async go(to: Date): Promise<void> {
    const target = Math.floor(to.getTime() / 1000);
    if (!this.nextFixing) this.nextFixing = Math.floor(target / DAY) * DAY + FIXING;
    while (this.nextFixing <= target) {
      const weekday = new Date(this.nextFixing * 1000).getUTCDay();
      if (weekday !== 0 && weekday !== 6) {
        await this.moveTo(this.nextFixing);
        await this.setRates(1);
        await this.keep();
        if (weekday === 5) await this.services.history.anchorAll();
      }
      this.nextFixing += DAY;
    }
    await this.moveTo(target);
    if ((await this.services.chain.now()) - this.ratesAt > FRESH) await this.setRates(0.25);
    await this.services.indexer.sync();
  }

  /** One round of the keeper. Nothing in the story may make it fail. */
  async keep(): Promise<void> {
    const { errors } = await this.services.keeper.runOnce();
    const [first] = Object.entries(errors);
    if (first) throw new Error(`The keeper could not do "${first[0]}": ${first[1]}`);
  }

  today(): string {
    return dateOf(this.services.clock.now());
  }

  // ------------------------------------------------------------------ people and accounts

  /** Signs an organisation up, checks it, and opens its account with the keys of its people. */
  async open(org: CastOrg): Promise<void> {
    const { db, organizations, users, signers, indexer } = this.services;
    const { key: _key, people, policy, money, ...input } = org;
    const orgId = await organizations.create(db, input, SYSTEM_ACTOR);
    const hasAccount = org.kind === 'company' || org.kind === 'person';
    for (const { key, ...person } of people) {
      const userId = await users.create(orgId, { ...person, password: DEMO_PASSWORD });
      const roles = chainRoles(person.role);
      if (hasAccount && roles) await signers.insert(db, { orgId, userId, roles }, signers.newHosted());
      this.actors.set(key, {
        userId,
        name: person.name,
        role: person.role,
        orgId,
        orgName: org.name,
        orgKind: org.kind,
        country: org.country,
      });
    }
    await organizations.activate(orgId, SYSTEM_ACTOR);
    if (hasAccount) {
      await signers.insert(db, { orgId, userId: null, roles: SIGNER_ROLES.office }, signers.newOffice());
      if (policy) await organizations.setFirstPolicy(db, orgId, policy);
      await organizations.openAccount(orgId);
      this.accounts.set(orgId, (await organizations.row(orgId)).account!);
      await indexer.sync();
    }
    await this.deposit(people[0]!.key, money ?? {});
  }

  /** Money that comes in from outside, as a payment service would deliver it. */
  async deposit(key: string, money: Partial<Record<Currency, number>>): Promise<void> {
    const { chain, organizations, indexer } = this.services;
    const { account } = await organizations.row(this.actor(key).orgId);
    for (const [currency, amount] of Object.entries(money) as [Currency, number][]) {
      await chain.mint(currency, account!, toMicro(amount));
    }
    await indexer.sync();
  }

  /** Approves with the keys of these people until the order has enough. Returns it as it is afterwards. */
  async approve(order: { id: string; status: string }, ...people: string[]) {
    if (order.status !== 'awaiting_approval') return order;
    for (const key of people) {
      const after = await this.services.orders.approve(this.actor(key), order.id, { method: 'hosted' });
      if (after.status !== 'awaiting_approval') {
        if (after.status !== 'done' && after.status !== 'scheduled') {
          throw new Error(`"${after.title}" ended as ${after.status}: ${after.error ?? 'no reason given'}`);
        }
        return after;
      }
    }
    throw new Error(`Order ${order.id} needs more approvals than ${people.join(' and ')} can give`);
  }

  // ------------------------------------------------------------------ looking things up

  async payee(key: string, name: string): Promise<string> {
    const found = (await this.services.payees.list(this.actor(key))).find((payee) => payee.name === name);
    if (!found) throw new Error(`${name} is not in the address book of ${key}`);
    return found.id;
  }

  /** The open bill of a supplier that is due first. */
  async bill(key: string, supplier: string): Promise<string> {
    const open = await this.services.payments.bills(this.actor(key), { status: 'open' });
    const [first] = open
      .filter((bill) => bill.supplier.name === supplier)
      .sort((a, b) => a.dueOn.localeCompare(b.dueOn));
    if (!first) throw new Error(`${key} has no open bill from ${supplier}`);
    return first.id;
  }

  /** A customer without a Payvoy account sends money from an ordinary wallet. */
  async payFromOutside(currency: Currency, to: Hex, amount: number): Promise<void> {
    const { chain, indexer, keeper } = this.services;
    const wallet = chain.newWallet();
    const value = toMicro(amount);
    await chain.mint(currency, wallet.address, value);
    const [validAfter, validBefore] = [0, (await chain.now()) + 600];
    const nonce = `0x${randomBytes(32).toString('hex')}` as Hex;
    const signature = await chain.signTransfer(wallet.privateKey, currency, {
      to,
      value,
      validAfter,
      validBefore,
      nonce,
    });
    await chain.send({ coin: currency }, 'transferWithAuthorization', [
      wallet.address,
      to,
      BigInt(value),
      BigInt(validAfter),
      BigInt(validBefore),
      nonce,
      signature,
    ]);
    await indexer.sync();
    await keeper.runOnce();
  }
}
