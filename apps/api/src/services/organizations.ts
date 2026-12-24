import {
  currencyOf,
  isCurrency,
  keccak256Hex,
  ORG_KINDS,
  SAME_PARTY,
  screenName,
  SIGNER_ROLES,
  tierForChain,
  type ApprovalPolicy,
  type Currency,
  type Hex,
  type OrgKind,
  type ScreeningMatch,
} from '@payvoy/core';
import { maxUint256, zeroAddress } from 'viem';
import { ChainRejection, MISSING_ROLE } from '../chain/errors.js';
import { roleId } from '../chain/index.js';
import { isUniqueViolation, type Queryable } from '../db/client.js';
import type { Actor } from '../domain.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { eventActor, publicName, type EventActor, type HistoryService } from './history.js';
import type { SignerRow } from './signers.js';
import { iso, many, one, requireKind, type Context, type Page } from './util.js';

export interface OrgInput {
  name: string;
  kind: OrgKind;
  country: string;
  currency?: Currency | null;
  city?: string | null;
  addressLine?: string | null;
  website?: string | null;
  email?: string | null;
  registrationNo?: string | null;
  taxId?: string | null;
}

export interface OrgRow {
  id: string;
  slug: string;
  name: string;
  kind: OrgKind;
  country: string;
  city: string | null;
  address_line: string | null;
  website: string | null;
  email: string | null;
  registration_no: string | null;
  tax_id: string | null;
  currency: Currency;
  status: 'review' | 'active' | 'suspended';
  account: Hex | null;
  wallet_key_enc: string | null;
  policy: ApprovalPolicy | null;
  frozen: boolean;
  guardian: Hex | null;
  guardian_delay: number | null;
  recovery: { signerId: Hex; kind: number; x: Hex; y: Hex; readyAt: string } | null;
  opened_tx: string | null;
  opened_block: number | null;
  reviewed_at: Date | null;
  created_at: Date;
}

/** Until a company sets its own rules: one approval, one more for a new address, which waits a day. */
export const FIRST_POLICY: ApprovalPolicy = {
  adminApprovals: 1,
  newPayeeApprovals: 1,
  payeeDelay: 86_400,
  tiers: [{ upTo: null, approvals: 1 }],
};
/** One person cannot approve twice, so there is nothing to wait for. */
const PERSON_POLICY: ApprovalPolicy = { ...FIRST_POLICY, newPayeeApprovals: 0, payeeDelay: 0 };

const slugify = (name: string) =>
  name
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .slice(0, 48) || 'account';

/**
 * Customers and service providers. A company or person gets a smart account that only their own people can move money
 * out of. Liquidity providers and arbiters use a wallet, because they act for themselves and not for customers.
 */
export class OrganizationService {
  constructor(
    private readonly ctx: Context,
    private readonly history: HistoryService,
  ) {}

  async create(tx: Queryable, input: OrgInput, actor: EventActor): Promise<string> {
    const { vault, chain, clock } = this.ctx;
    const name = input.name.trim();
    let slug = slugify(name);
    const taken = await one<{ n: number }>(
      tx,
      'SELECT count(*)::int AS n FROM organizations WHERE slug = $1 OR slug LIKE $2',
      [slug, `${slug}-%`],
    );
    if (taken?.n) slug = `${slug}-${taken.n + 1}`;
    const wallet = input.kind === 'maker' || input.kind === 'arbiter' ? chain.newWallet() : null;
    const country = input.country.toUpperCase();
    try {
      const row = await one<{ id: string }>(
        tx,
        `INSERT INTO organizations (slug, name, kind, country, city, address_line, website, email, registration_no,
           tax_id, currency, account, wallet_key_enc, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING id`,
        [
          slug,
          name,
          input.kind,
          country,
          input.city ?? null,
          input.addressLine ?? null,
          input.website ?? null,
          input.email ?? null,
          input.registrationNo ?? null,
          input.taxId ?? null,
          input.currency ?? currencyOf(country),
          input.kind === 'operator' ? chain.info.operator : (wallet?.address ?? null),
          wallet ? vault.encrypt(wallet.privateKey) : null,
          clock.now(),
        ],
      );
      const id = row!.id;
      // Somebody could also pass for a company that is here already, and send its partners invoices.
      const others = await many<{ name: string; slug: string }>(
        tx,
        `SELECT name, slug FROM organizations WHERE id <> $1 AND kind <> 'person'`,
        [id],
      );
      const here = others.map((org) => ({ name: org.name, list: 'Here already', reference: org.slug }));
      const matches = [...screenName(name), ...screenName(name, here, SAME_PARTY)];
      if (matches.length) await this.recordHit(tx, { orgId: id, name, context: 'Sign-up', matches });
      await this.history.append(tx, {
        type: 'org.created',
        actor: actor.orgId ? actor : { ...actor, orgId: id, orgName: publicName(input.kind, name) },
        subject: { type: 'organization', id },
        data: { kind: input.kind, country },
      });
      return id;
    } catch (error) {
      if (isUniqueViolation(error)) throw conflict('An organisation with this name already exists.');
      throw error;
    }
  }

  async row(id: string, db: Queryable = this.ctx.db): Promise<OrgRow> {
    const row = await one<OrgRow>(db, 'SELECT * FROM organizations WHERE id = $1', [id]);
    if (!row) throw notFound('Organisation');
    return row;
  }

  /** The row, for something that needs an open account. */
  async withAccount(id: string): Promise<OrgRow & { account: Hex; policy: ApprovalPolicy }> {
    const row = await this.row(id);
    if (row.status === 'review') {
      throw forbidden('Your sign-up is being checked. The account opens as soon as that is done.');
    }
    if (row.status === 'suspended') throw forbidden('Your organisation is suspended.');
    if (!row.opened_tx) throw conflict('Open your account first: it needs a key that can approve payments.');
    return row as OrgRow & { account: Hex; policy: ApprovalPolicy };
  }

  async byAddress(address: string, db: Queryable = this.ctx.db): Promise<OrgRow | null> {
    return one<OrgRow>(db, 'SELECT * FROM organizations WHERE account = $1', [address.toLowerCase()]);
  }

  async walletKey(orgId: string): Promise<Hex> {
    const row = await this.row(orgId);
    if (!row.wallet_key_enc) throw badRequest('This organisation has no wallet of its own.');
    return this.ctx.vault.decrypt(row.wallet_key_enc) as Hex;
  }

  /** What other customers may see: enough to recognise a business partner. */
  card(row: OrgRow) {
    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      kind: row.kind,
      kindLabel: ORG_KINDS[row.kind].label,
      country: row.country,
      city: row.city,
      currency: row.currency,
      account: row.account,
    };
  }

  view(row: OrgRow) {
    return {
      ...this.card(row),
      addressLine: row.address_line,
      website: row.website,
      email: row.email,
      registrationNo: row.registration_no,
      taxId: row.tax_id,
      status: row.status,
      policy: row.policy,
      frozen: row.frozen,
      guardian: row.guardian ? { address: row.guardian, delay: row.guardian_delay } : null,
      recovery: row.recovery,
      openedTx: row.opened_tx,
      openedBlock: row.opened_block,
      createdAt: iso(row.created_at),
    };
  }

  async get(id: string) {
    return this.view(await this.row(id));
  }

  /** Finds business partners by name, for "pay a Payvoy customer". A person is found only by the full name. */
  async search(actor: Actor, query: string) {
    const text = query.trim();
    if (text.length < 2) return [];
    const rows = await many<OrgRow>(
      this.ctx.db,
      `SELECT * FROM organizations WHERE status = 'active' AND opened_tx IS NOT NULL AND id <> $2
         AND ((kind = 'company' AND (name ILIKE '%' || $1 || '%' OR slug = lower($1))) OR (kind = 'person' AND lower($1) IN (lower(name), slug)))
       ORDER BY name LIMIT 8`,
      [text.replace(/[\\%_]/g, '\\$&'), actor.orgId],
    );
    return rows.map((row) => this.card(row));
  }

  async arbiters() {
    const rows = await many<OrgRow>(
      this.ctx.db,
      `SELECT * FROM organizations WHERE kind = 'arbiter' AND status = 'active' ORDER BY name`,
    );
    return rows.map((row) => this.card(row));
  }

  /** The operator's directory. */
  async list(actor: Actor, page: Page, kind?: OrgKind) {
    requireOperator(actor);
    const rows = await many<OrgRow & { people: number }>(
      this.ctx.db,
      `SELECT o.*, (SELECT count(*)::int FROM users u WHERE u.org_id = o.id AND u.active) AS people
       FROM organizations o WHERE ($3::text IS NULL OR o.kind = $3)
       ORDER BY o.status = 'review' DESC, o.kind, o.name LIMIT $1 OFFSET $2`,
      [page.limit, page.offset, kind ?? null],
    );
    return rows.map((row) => ({ ...this.view(row), people: row.people }));
  }

  /** Marks a sign-up as checked. A liquidity provider can quote from here on; others open their account next. */
  async activate(id: string, actor: EventActor): Promise<void> {
    const row = await this.row(id);
    if (row.kind === 'maker') await this.admitMaker(row);
    await this.ctx.db.transaction(async (tx) => {
      await tx.query(`UPDATE organizations SET status = 'active', reviewed_at = $2 WHERE id = $1`, [
        id,
        this.ctx.clock.now(),
      ]);
      await this.history.append(tx, {
        type: 'org.changed',
        actor,
        subject: { type: 'organization', id },
        data: { change: 'Sign-up approved' },
      });
    });
  }

  /** True when a person has to look at a possible sanctions match first. */
  async hasOpenHit(id: string): Promise<boolean> {
    const hit = await one(
      this.ctx.db,
      `SELECT 1 FROM screening_hits WHERE org_id = $1 AND status <> 'cleared' AND payee_id IS NULL`,
      [id],
    );
    return hit !== null;
  }

  async setStatus(actor: Actor, id: string, status: 'active' | 'suspended') {
    requireKind(actor, 'operator');
    if (id === actor.orgId) throw badRequest('The operator cannot suspend itself.');
    const row = await this.row(id);
    if (row.status === 'review' && status === 'active') {
      if (await this.hasOpenHit(id))
        throw conflict('A possible sanctions match is still open. Review it first.');
      await this.activate(id, eventActor(actor));
    } else {
      await this.ctx.db.transaction(async (tx) => {
        await tx.query('UPDATE organizations SET status = $2 WHERE id = $1', [id, status]);
        await this.history.append(tx, {
          type: 'org.changed',
          actor: eventActor(actor),
          subject: { type: 'organization', id },
          data: { change: status === 'active' ? 'Reinstated' : 'Suspended' },
        });
      });
    }
    return this.get(id);
  }

  /**
   * Creates the smart account with the keys of everyone who approves. Its address follows from exactly these settings,
   * so it is known, and watched by the indexer, before the transaction is sent.
   */
  async openAccount(id: string): Promise<void> {
    const row = await this.row(id);
    if (row.status !== 'active') throw forbidden('Your sign-up is still being checked.');
    if (row.opened_tx) throw conflict('This account is already open.');
    const { db, chain } = this.ctx;
    const signers = await many<SignerRow>(
      db,
      `SELECT * FROM signers WHERE org_id = $1 AND status = 'pending' ORDER BY created_at, id`,
      [row.id],
    );
    const policy = row.policy ?? (row.kind === 'person' ? PERSON_POLICY : FIRST_POLICY);
    const setup = {
      signers: signers.map((signer) => ({
        kind: signer.kind === 'passkey' ? 1 : 0,
        x: signer.x,
        y: signer.y,
        roles: signer.roles,
      })),
      policy: {
        ...policy,
        tiers: policy.tiers.map((tier) => ({
          upTo: BigInt(tierForChain(tier).upTo),
          approvals: tier.approvals,
        })),
      },
      guardian: zeroAddress,
      guardianDelay: 0,
    };
    const salt = keccak256Hex(row.id);
    const account = (await chain.read<string>('factory', 'addressOf', [setup, salt])).toLowerCase();
    await db.query('UPDATE organizations SET account = $2, policy = $3 WHERE id = $1', [
      row.id,
      account,
      JSON.stringify(policy),
    ]);
    // A start that was cut off may have opened it already.
    if (!(await chain.read<boolean>('factory', 'isAccount', [account]))) {
      await chain.send('factory', 'create', [setup, salt]);
    }
  }

  /** Sets the first rules before the account opens. Afterwards only the account's own administrators can change them. */
  async setFirstPolicy(tx: Queryable, id: string, policy: ApprovalPolicy): Promise<void> {
    await tx.query('UPDATE organizations SET policy = $2 WHERE id = $1 AND opened_tx IS NULL', [
      id,
      JSON.stringify(policy),
    ]);
  }

  /** Lets a liquidity provider quote, and lets the exchange contract take what it sold. */
  private async admitMaker(row: OrgRow): Promise<void> {
    const { chain, vault, db } = this.ctx;
    const key = vault.decrypt(row.wallet_key_enc!) as Hex;
    const role = [roleId('MAKER_ROLE'), row.account] as const;
    // For real money a multisig administers the contracts. It grants the role itself, and the server only looks.
    if (!(await chain.read<boolean>('fx', 'hasRole', role))) {
      try {
        await chain.send('fx', 'grantRole', role);
      } catch (error) {
        if (!(error instanceof ChainRejection && error.reason === MISSING_ROLE)) throw error;
        throw conflict(
          `${row.name} is registered and waits. Payvoy may not admit providers to the exchange contract itself: grant ` +
            `MAKER_ROLE on ${chain.info.contracts.fx} to ${row.account} with the wallet that administers it, then ` +
            'release them under Organisations.',
        );
      }
    }
    for (const { currency } of chain.info.coins) {
      await chain.send({ coin: currency }, 'approve', [chain.info.contracts.fx, maxUint256], key);
    }
    await db.query(
      'INSERT INTO fx_desks (org_id, spread_bps, max_usd) VALUES ($1, 25, 250000000000) ON CONFLICT DO NOTHING',
      [row.id],
    );
  }

  async recordHit(
    tx: Queryable,
    hit: { orgId: string | null; name: string; context: string; matches: ScreeningMatch[]; payeeId?: string },
  ): Promise<void> {
    await tx.query(
      `INSERT INTO screening_hits (org_id, name, context, matches, payee_id, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        hit.orgId,
        hit.name,
        hit.context,
        JSON.stringify(hit.matches),
        hit.payeeId ?? null,
        this.ctx.clock.now(),
      ],
    );
  }

  async updateProfile(
    actor: Actor,
    change: Partial<
      Pick<OrgInput, 'city' | 'addressLine' | 'website' | 'email' | 'registrationNo' | 'taxId' | 'currency'>
    >,
  ) {
    if (actor.role !== 'admin') throw forbidden('Only administrators can change the company details.');
    if (change.currency && !isCurrency(change.currency)) throw badRequest('Unknown currency.');
    const fields = (Object.keys(PROFILE_COLUMNS) as (keyof typeof PROFILE_COLUMNS)[]).filter(
      (field) => change[field] !== undefined,
    );
    if (!fields.length) return this.get(actor.orgId);
    await this.ctx.db.transaction(async (tx) => {
      // What was not sent stays as it is; what was sent empty is cleared.
      await tx.query(
        `UPDATE organizations SET ${fields.map((field, i) => `${PROFILE_COLUMNS[field]} = $${i + 2}`).join(', ')} WHERE id = $1`,
        [actor.orgId, ...fields.map((field) => change[field] ?? null)],
      );
      await this.history.append(tx, {
        type: 'org.changed',
        actor: eventActor(actor),
        subject: { type: 'organization', id: actor.orgId },
        data: { change: 'Company details', fields: [...fields].sort() },
      });
    });
    return this.get(actor.orgId);
  }
}

const PROFILE_COLUMNS = {
  city: 'city',
  addressLine: 'address_line',
  website: 'website',
  email: 'email',
  registrationNo: 'registration_no',
  taxId: 'tax_id',
  currency: 'currency',
} as const;

export function requireOperator(actor: Actor): void {
  if (actor.orgKind !== 'operator') throw forbidden('Only the platform operator sees this.');
}

/** What a person's role in the company allows their key to do on the chain. */
export const chainRoles = (role: string): number =>
  role === 'admin'
    ? SIGNER_ROLES.admin | SIGNER_ROLES.approver
    : role === 'approver'
      ? SIGNER_ROLES.approver
      : 0;
