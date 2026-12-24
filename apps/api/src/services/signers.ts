import { randomBytes, randomUUID } from 'node:crypto';
import {
  encodePasskeySignature,
  fromBase64Url,
  passkeyKey,
  readPublicKey,
  signerIdOf,
  toBase64Url,
  verifyPasskey,
  walletKey,
  roleNames,
  type Hex,
  type SignerKey,
} from '@payvoy/core';
import { recoverAddress, recoverMessageAddress } from 'viem';
import type { Queryable } from '../db/client.js';
import type { Actor } from '../domain.js';
import { badRequest, conflict, forbidden } from '../lib/errors.js';
import { chainRoles } from './organizations.js';
import { iso, many, one, type Context } from './util.js';

export interface SignerRow {
  id: string;
  org_id: string;
  user_id: string | null;
  signer_id: Hex;
  /** `hosted` and `office` keys are ordinary wallet keys that Payvoy keeps, encrypted. */
  kind: 'hosted' | 'passkey' | 'wallet' | 'office';
  label: string;
  x: Hex;
  y: Hex;
  credential_id: string | null;
  key_enc: string | null;
  roles: number;
  status: 'pending' | 'active' | 'removed';
  /** A new way to sign in that starts to work together with this key. */
  new_password_hash: string | null;
  resets_two_step: boolean;
  last_used_at: Date | null;
  created_at: Date;
  user_name?: string | null;
}

/** How somebody proves an approval. Passkey and wallet signatures are made in the browser; Payvoy never sees a key. */
export type ApprovalProof =
  | { method: 'hosted' }
  | {
      method: 'passkey';
      credentialId: string;
      authenticatorData: string;
      clientDataJSON: string;
      signature: string;
    }
  | { method: 'wallet'; signature: string };

/** A key about to be registered. Its id is known before it is stored, so that an order can refer to it. */
export interface NewKey extends SignerKey {
  id: string;
  type: SignerRow['kind'];
  label: string;
  credentialId: string | null;
  keyEnc: string | null;
}
export interface PasskeyInput {
  token: string;
  credentialId: string;
  clientDataJSON: string;
  /** SubjectPublicKeyInfo, as `getPublicKey()` returns it in the browser. */
  publicKey: string;
  label: string;
}
export interface WalletInput {
  address: string;
  signature: string;
  label: string;
}

interface PasskeyChallenge {
  use: 'passkey';
  sub: string;
  challenge: string;
  exp: number;
}

const CHALLENGE_MINUTES = 10;

/** The keys behind an account: who holds which one, and checking what they sign. */
export class SignerService {
  /** The web address passkeys belong to. A passkey made here works on no other site. */
  readonly rpId: string;

  constructor(private readonly ctx: Context) {
    this.rpId = new URL(ctx.config.publicUrl).hostname;
  }

  /** A key Payvoy keeps for someone who has no passkey or wallet yet. Can be switched off with HOSTED_KEYS. */
  newHosted(): NewKey {
    if (!this.ctx.config.hostedKeys)
      throw forbidden('Keys kept by Payvoy are switched off here. Use a passkey.');
    return this.generate('hosted', 'Key kept by Payvoy');
  }

  /** The office key signs paperwork only: invoices and handing in work. The contract lets it move no money. */
  newOffice(): NewKey {
    return this.generate('office', 'Office key for paperwork');
  }

  private generate(type: 'hosted' | 'office', label: string): NewKey {
    const wallet = this.ctx.chain.newWallet();
    return {
      id: randomUUID(),
      type,
      label,
      ...walletKey(wallet.address),
      credentialId: null,
      keyEnc: this.ctx.vault.encrypt(wallet.privateKey),
    };
  }

  /** Stores a key. It has no rights until the account contract says so. */
  async insert(
    tx: Queryable,
    owner: { orgId: string; userId: string | null; roles: number },
    key: NewKey,
  ): Promise<void> {
    const added = await one(
      tx,
      `INSERT INTO signers (id, org_id, user_id, signer_id, kind, label, x, y, credential_id, key_enc, roles, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (org_id, signer_id) DO UPDATE SET user_id = EXCLUDED.user_id, kind = EXCLUDED.kind, label = EXCLUDED.label,
         roles = EXCLUDED.roles, status = 'pending', created_at = EXCLUDED.created_at
       WHERE signers.status = 'removed' RETURNING id`,
      [
        key.id,
        owner.orgId,
        owner.userId,
        signerIdOf(key),
        key.type,
        key.label,
        key.x,
        key.y,
        key.credentialId,
        key.keyEnc,
        owner.roles,
        this.ctx.clock.now(),
      ],
    );
    if (!added) throw conflict('This key is already registered.');
  }

  /** How many people hold each right at the moment, as the contract counts them. */
  async counts(orgId: string, db: Queryable = this.ctx.db): Promise<{ admins: number; approvers: number }> {
    const row = await one<{ admins: number; approvers: number }>(
      db,
      `SELECT (count(*) FILTER (WHERE roles & 1 <> 0))::int AS admins, (count(*) FILTER (WHERE roles & 2 <> 0))::int AS approvers
       FROM signers WHERE org_id = $1 AND status = 'active'`,
      [orgId],
    );
    return row ?? { admins: 0, approvers: 0 };
  }

  /**
   * The key a person approves with today, and what it may do: never more than their role in the company. The role changes
   * at once, while the contract hears of it only when the order for it is approved.
   */
  async activeOf({ userId, role }: Pick<Actor, 'userId' | 'role'>): Promise<SignerRow | null> {
    const key = await one<SignerRow>(
      this.ctx.db,
      `SELECT * FROM signers WHERE user_id = $1 AND status = 'active' ORDER BY created_at DESC LIMIT 1`,
      [userId],
    );
    return key && { ...key, roles: key.roles & chainRoles(role) };
  }

  async office(orgId: string, db: Queryable = this.ctx.db): Promise<SignerRow> {
    const row = await one<SignerRow>(
      db,
      `SELECT * FROM signers WHERE org_id = $1 AND kind = 'office' AND status = 'active' LIMIT 1`,
      [orgId],
    );
    if (!row) throw conflict('The office key of this account was removed, so nobody can issue paperwork.');
    return row;
  }

  sign(row: SignerRow, digest: Hex): Promise<Hex> {
    if (!row.key_enc) throw badRequest('This key is on your own device. Approve there.');
    return this.ctx.chain.signDigest(this.ctx.vault.decrypt(row.key_enc) as Hex, digest);
  }

  /** Turns what the browser sent into the signature the contract checks, and refuses anything that does not fit. */
  async signature(row: SignerRow, digest: Hex, proof: ApprovalProof): Promise<Hex> {
    if (proof.method === 'hosted') {
      if (row.kind !== 'hosted') throw badRequest('Approve with your own passkey or wallet.');
      if (!this.ctx.config.hostedKeys) throw forbidden('Keys kept by Payvoy are switched off here.');
      return this.sign(row, digest);
    }
    if (proof.method === 'passkey') {
      if (row.kind !== 'passkey' || row.credential_id !== proof.credentialId) {
        throw badRequest('This is not the passkey registered for you.');
      }
      const assertion = {
        authenticatorData: fromBase64Url(proof.authenticatorData),
        clientDataJSON: new TextDecoder().decode(fromBase64Url(proof.clientDataJSON)),
        signature: fromBase64Url(proof.signature),
      };
      if (!verifyPasskey(assertion, { x: row.x, y: row.y, digest, rpId: this.rpId })) {
        throw badRequest('The passkey signature does not match this order. Try again.');
      }
      return encodePasskeySignature(assertion);
    }
    if (row.kind !== 'wallet') throw badRequest('No wallet is registered for you.');
    const signature = proof.signature as Hex;
    const signer = await recoverAddress({ hash: digest, signature }).catch(() => null);
    if (!signer || walletKey(signer).x !== row.x) {
      throw badRequest('The signature was made with a different wallet, or for a different order.');
    }
    return signature;
  }

  /** What the browser needs to create a passkey. The challenge comes back encrypted, so nothing has to be stored. */
  passkeyOptions(actor: Actor, email: string) {
    const challenge = randomBytes(32).toString('base64url');
    const token: PasskeyChallenge = {
      use: 'passkey',
      sub: actor.userId,
      challenge,
      exp: Date.now() + CHALLENGE_MINUTES * 60_000,
    };
    return {
      token: this.ctx.vault.encrypt(JSON.stringify(token)),
      challenge,
      rp: { id: this.rpId, name: 'Payvoy' },
      user: { id: toBase64Url(new TextEncoder().encode(actor.userId)), name: email, displayName: actor.name },
    };
  }

  /** Reads a passkey made in the browser. */
  readPasskey(actor: Actor, input: PasskeyInput): NewKey {
    this.checkChallenge(actor, input.token, input.clientDataJSON);
    let point: { x: Hex; y: Hex };
    try {
      point = readPublicKey(fromBase64Url(input.publicKey));
    } catch {
      throw badRequest('This device made a kind of passkey that cannot sign payments (P-256 is needed).');
    }
    return {
      id: randomUUID(),
      type: 'passkey',
      label: input.label,
      ...passkeyKey(point.x, point.y),
      credentialId: input.credentialId,
      keyEnc: null,
    };
  }

  private checkChallenge(actor: Actor, token: string, clientDataJSON: string): void {
    try {
      const expected = JSON.parse(this.ctx.vault.decrypt(token)) as Partial<PasskeyChallenge>;
      const client = JSON.parse(new TextDecoder().decode(fromBase64Url(clientDataJSON))) as {
        type?: string;
        challenge?: string;
        origin?: string;
      };
      if (
        expected.use === 'passkey' &&
        expected.sub === actor.userId &&
        (expected.exp ?? 0) > Date.now() &&
        client.type === 'webauthn.create' &&
        client.challenge === expected.challenge &&
        client.origin &&
        new URL(client.origin).hostname === this.rpId
      ) {
        return;
      }
    } catch {
      // Altered or not ours: the same answer as an expired one.
    }
    throw badRequest('The passkey setup has expired. Start again.');
  }

  /** The sentence a wallet signs to show that it belongs to this person. */
  walletStatement(actor: Actor): string {
    return `Payvoy: use this wallet to approve payments of ${actor.orgName}.\nAccount holder: ${actor.name}\nReference: ${actor.userId}`;
  }

  async readWallet(actor: Actor, input: WalletInput): Promise<NewKey> {
    const signer = await recoverMessageAddress({
      message: this.walletStatement(actor),
      signature: input.signature as Hex,
    }).catch(() => null);
    if (signer?.toLowerCase() !== input.address.toLowerCase()) {
      throw badRequest('The signature does not come from this wallet.');
    }
    return {
      id: randomUUID(),
      type: 'wallet',
      label: input.label,
      ...walletKey(input.address.toLowerCase() as Hex),
      credentialId: null,
      keyEnc: null,
    };
  }

  view(row: SignerRow) {
    return {
      id: row.id,
      signerId: row.signer_id,
      kind: row.kind,
      label: row.label,
      person: row.user_name ?? null,
      userId: row.user_id,
      credentialId: row.credential_id,
      address: row.kind === 'passkey' ? null : `0x${row.x.slice(-40)}`,
      roles: roleNames(row.roles),
      status: row.status,
      lastUsedAt: iso(row.last_used_at),
      createdAt: iso(row.created_at),
    };
  }

  /**
   * Whose key can do something else on the chain than their role says. That is so when administrators turned down a
   * change, or did not answer in time: the contract then goes by what was before.
   */
  behind(orgId: string): Promise<{ id: string; name: string }[]> {
    return many(
      this.ctx.db,
      `SELECT DISTINCT u.id, u.name FROM signers s JOIN users u ON u.id = s.user_id
       WHERE s.org_id = $1 AND s.status = 'active' AND s.roles <> CASE
           WHEN NOT u.active OR EXISTS (SELECT 1 FROM signers n WHERE n.user_id = s.user_id AND n.status = 'active'
             AND n.created_at > s.created_at) THEN 0
           WHEN u.role = 'admin' THEN $2 WHEN u.role = 'approver' THEN $3 ELSE 0 END
         AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.org_id = $1 AND o.kind = 'set_signer'
           AND o.status IN ('awaiting_approval', 'executing') AND o.links->>'signerId' = s.id::text)
       ORDER BY u.name`,
      [orgId, chainRoles('admin'), chainRoles('approver')],
    );
  }

  async list(orgId: string) {
    const rows = await many<SignerRow>(
      this.ctx.db,
      `SELECT s.*, u.name AS user_name FROM signers s LEFT JOIN users u ON u.id = s.user_id
       WHERE s.org_id = $1 AND s.status <> 'removed' ORDER BY s.kind = 'office', u.name, s.created_at`,
      [orgId],
    );
    return rows.map((row) => this.view(row));
  }
}
