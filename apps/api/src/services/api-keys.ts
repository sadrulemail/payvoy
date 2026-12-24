import { randomBytes } from 'node:crypto';
import { API_SCOPES, type ApiScope, type OrgKind } from '@payvoy/core';
import type { Database, Queryable } from '../db/client.js';
import type { Actor } from '../domain.js';
import type { KeyVault } from '../lib/crypto.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { eventActor, type HistoryService } from './history.js';
import { iso, requireAdmin, type Context } from './util.js';

/** `pvk_` and 32 random bytes, base64url: 256 bits, so a keyed hash is enough to store it. */
const KEY_PREFIX = 'pvk_';
const KEY_PATTERN = /^pvk_[A-Za-z0-9_-]{43}$/;
const HASH_SCOPE = 'api-key';
const MAX_ACTIVE_KEYS = 25;
const SELECT = `SELECT k.*, u.name AS creator_name, a.name AS agent_name FROM api_keys k
  JOIN users u ON u.id = k.created_by LEFT JOIN agents a ON a.id = k.agent_id`;

interface ApiKeyRow {
  id: string;
  name: string;
  prefix: string;
  scopes: ApiScope[];
  last_used_at: Date | null;
  revoked_at: Date | null;
  created_at: Date;
  creator_name: string;
  agent_id: string | null;
  agent_name: string | null;
}

/**
 * API keys for an organisation's own systems: the ERP, the accounting package, a software agent. A key acts as the
 * organisation, never as a person, and reaches only the routes that name one of its scopes. It cannot approve anything:
 * payments it prepares wait for people, and a key tied to an agent spends only inside that agent's on-chain mandate.
 */
export class ApiKeyService {
  private readonly db: Database;
  private readonly vault: KeyVault;

  constructor(
    private readonly ctx: Context,
    private readonly history: HistoryService,
  ) {
    this.db = ctx.db;
    this.vault = ctx.vault;
  }

  static isApiKey(token: string): boolean {
    return token.startsWith(KEY_PREFIX);
  }

  async authenticate(token: string): Promise<(Actor & { scopes: ApiScope[] }) | null> {
    if (!KEY_PATTERN.test(token)) return null;
    const { rows } = await this.db.query<{
      id: string;
      name: string;
      org_id: string;
      org_name: string;
      org_kind: OrgKind;
      org_country: string;
      scopes: ApiScope[];
      created_by: string;
      agent_id: string | null;
    }>(
      `SELECT k.id, k.name, k.org_id, o.name AS org_name, o.kind AS org_kind,
         o.country AS org_country, k.scopes, k.created_by, k.agent_id
       FROM api_keys k
       JOIN organizations o ON o.id = k.org_id AND o.status = 'active'
       JOIN users u ON u.id = k.created_by AND u.active
       WHERE k.key_hash = $1 AND k.revoked_at IS NULL`,
      [this.vault.secretHash(HASH_SCOPE, token)],
    );
    const row = rows[0];
    if (!row) return null;
    // Last use is kept to the minute, so a busy integration does not write on every request.
    await this.db.query(
      `UPDATE api_keys SET last_used_at = $2
       WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < $2::timestamptz - interval '1 minute')`,
      [row.id, this.ctx.clock.now()],
    );
    return {
      userId: row.created_by,
      name: `${row.org_name} system (${row.name})`,
      role: 'system',
      orgId: row.org_id,
      orgName: row.org_name,
      orgKind: row.org_kind,
      country: row.org_country,
      apiKeyId: row.id,
      ...(row.agent_id ? { agentId: row.agent_id } : {}),
      scopes: row.scopes,
    };
  }

  async list(actor: Actor) {
    requireAdmin(actor);
    const { orgId } = actor;
    const { rows } = await this.db.query<ApiKeyRow>(
      `${SELECT} WHERE k.org_id = $1 ORDER BY k.revoked_at IS NOT NULL, k.created_at DESC`,
      [orgId],
    );
    return { apiKeys: rows.map((row) => this.toView(row)), scopes: API_SCOPES };
  }

  async create(actor: Actor, input: { name: string; scopes: ApiScope[]; agentId?: string | null }) {
    requireAdmin(actor);
    const { orgId } = actor;
    const agentId = input.agentId ?? null;
    if (input.scopes.includes('agent:pay') !== (agentId !== null)) {
      throw badRequest('A key that sends payments belongs to one agent. Choose which.');
    }
    if (agentId) {
      const { rows } = await this.db.query('SELECT 1 FROM agents WHERE id = $1 AND org_id = $2', [
        agentId,
        orgId,
      ]);
      if (!rows[0]) throw notFound('Agent');
    }
    const key = `${KEY_PREFIX}${randomBytes(32).toString('base64url')}`;
    const prefix = key.slice(0, KEY_PREFIX.length + 8);
    const id = await this.db.transaction(async (tx) => {
      await tx.query('SELECT id FROM organizations WHERE id = $1 FOR UPDATE', [orgId]);
      const { rows: counted } = await tx.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM api_keys WHERE org_id = $1 AND revoked_at IS NULL',
        [orgId],
      );
      if ((counted[0]?.count ?? 0) >= MAX_ACTIVE_KEYS) {
        throw conflict(
          `An organisation can have at most ${MAX_ACTIVE_KEYS} active API keys. Revoke one first.`,
        );
      }
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO api_keys (org_id, created_by, name, prefix, key_hash, scopes, agent_id, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [
          orgId,
          actor.userId,
          input.name.trim(),
          prefix,
          this.vault.secretHash(HASH_SCOPE, key),
          [...new Set(input.scopes)],
          agentId,
          this.ctx.clock.now(),
        ],
      );
      await this.audit(tx, actor, rows[0]!.id, 'created', input.name.trim(), input.scopes);
      return rows[0]!.id;
    });
    return { apiKey: await this.get(orgId, id), key };
  }

  async revoke(actor: Actor, id: string) {
    requireAdmin(actor);
    const { orgId } = actor;
    const key = await this.get(orgId, id);
    if (key.status === 'active') {
      await this.db.transaction(async (tx) => {
        await tx.query('UPDATE api_keys SET revoked_at = $2 WHERE id = $1', [id, this.ctx.clock.now()]);
        await this.audit(tx, actor, id, 'revoked', key.name, key.scopes);
      });
    }
    return this.get(orgId, id);
  }

  private audit(tx: Queryable, actor: Actor, id: string, change: string, name: string, scopes: ApiScope[]) {
    return this.history.append(tx, {
      type: 'admin.changed',
      actor: eventActor(actor),
      subject: { type: 'api-key', id },
      data: { change: `API key ${change}`, name, scopes },
    });
  }

  private async get(orgId: string, id: string) {
    const { rows } = await this.db.query<ApiKeyRow>(`${SELECT} WHERE k.id = $1 AND k.org_id = $2`, [
      id,
      orgId,
    ]);
    if (!rows[0]) throw notFound('API key');
    return this.toView(rows[0]);
  }

  private toView(row: ApiKeyRow) {
    return {
      id: row.id,
      name: row.name,
      prefix: row.prefix,
      scopes: row.scopes,
      status: row.revoked_at ? ('revoked' as const) : ('active' as const),
      lastUsedAt: iso(row.last_used_at),
      revokedAt: iso(row.revoked_at),
      createdAt: iso(row.created_at),
      createdBy: row.creator_name,
      agent: row.agent_id ? { id: row.agent_id, name: row.agent_name } : null,
    };
  }
}
