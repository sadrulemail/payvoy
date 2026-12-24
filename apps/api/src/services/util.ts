import type { Hex, OrgKind } from '@payvoy/core';
import type { FastifyBaseLogger } from 'fastify';
import type { ChainGateway } from '../chain/index.js';
import type { Config } from '../config.js';
import type { Database, Queryable } from '../db/client.js';
import type { Actor } from '../domain.js';
import type { KeyVault } from '../lib/crypto.js';
import { forbidden } from '../lib/errors.js';

export type Logger = Pick<FastifyBaseLogger, 'info' | 'warn' | 'error'>;

/**
 * The time services write into records. The demo data sets it back to tell a story over several months; time then
 * runs on from that moment at the normal pace, so the seconds between steps stay real.
 */
export class Clock {
  private offset = 0;

  now(): Date {
    return new Date(Date.now() + this.offset);
  }

  set(at: string | null): void {
    this.offset = at ? new Date(at).getTime() - Date.now() : 0;
  }
}

/**
 * Joins the reference price a currency had at a moment, so old amounts are valued at the rate of their own day. As
 * `numeric`, because an amount times a price has more digits than a bigint holds from about 79,000 euros on.
 */
export const rateAt = (alias: string, currency: string, at: string) =>
  `JOIN LATERAL (SELECT price::numeric AS price FROM fx_rates WHERE currency = ${currency} AND at <= ${at}
     ORDER BY at DESC LIMIT 1) ${alias} ON true`;

/** What every service works with. */
export interface Context {
  config: Config;
  db: Database;
  chain: ChainGateway;
  vault: KeyVault;
  clock: Clock;
  log: Logger;
}

/** The current time as the contracts count it. */
export const seconds = (at: Date): number => Math.floor(at.getTime() / 1000);

export interface Page {
  limit: number;
  offset: number;
}

/** Addresses and hashes compare without regard to capitals. */
export const same = (a: unknown, b: unknown): boolean => String(a).toLowerCase() === String(b).toLowerCase();
export const lower = (value: unknown): Hex => String(value).toLowerCase() as Hex;

export function iso(value: Date | string): string;
export function iso(value: Date | string | null | undefined): string | null;
export function iso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

export async function one<T>(db: Queryable, sql: string, params: readonly unknown[] = []): Promise<T | null> {
  return (await db.query<T>(sql, params)).rows[0] ?? null;
}

export async function many<T>(db: Queryable, sql: string, params: readonly unknown[] = []): Promise<T[]> {
  return (await db.query<T>(sql, params)).rows;
}

/**
 * SQL: what the bill `b` still asks for at the time in the parameter `now`. An invoice on Payvoy (`i`) knows part
 * payments and its early payment discount, worked out here as the settlement contract does (`amountDue`).
 */
export const billDue = (now: string) => `CASE
  WHEN b.status = 'paid' THEN 0
  WHEN i.id IS NULL THEN b.amount
  WHEN i.status NOT IN ('open', 'part_paid') THEN 0
  ELSE greatest(0, i.amount - i.paid - CASE
    WHEN extract(epoch FROM ${now}::timestamptz) > (i.terms ->> 'discountUntil')::bigint THEN 0
    ELSE div(i.amount::numeric * (i.terms ->> 'discountBps')::int, 10000)::bigint END) END`;

/** Puts an issued invoice among the bills of a customer on Payvoy, so that it is paid through the invoice itself. */
export const invoiceToBill = (
  db: Queryable,
  bill: { invoiceId: string; orgId: string; at: Date; warnings?: string[]; by?: string | null },
) =>
  db.query(
    `INSERT INTO bills (org_id, supplier_name, supplier_country, address, payee_id, invoice_id, number, currency, amount,
       issued_on, due_on, source, document, warnings, created_by, created_at)
     SELECT $2, s.name, s.country, s.account, (SELECT id FROM payees p WHERE p.org_id = $2 AND p.address = s.account),
       i.id, i.number, i.currency, i.amount, i.issued_on, i.due_on, 'payvoy', i.document, $4, $5, $3
     FROM invoices i JOIN organizations s ON s.id = i.org_id WHERE i.id = $1 ON CONFLICT DO NOTHING`,
    [bill.invoiceId, bill.orgId, bill.at, JSON.stringify(bill.warnings ?? []), bill.by ?? null],
  );

const KIND_NAMES: Record<OrgKind, string> = {
  operator: 'the platform operator',
  company: 'companies',
  person: 'people',
  maker: 'liquidity providers',
  arbiter: 'arbiters',
};

/** Allows people with write access in an organisation of one of these kinds. */
export function requireKind(actor: Actor, ...kinds: OrgKind[]): void {
  if (!kinds.includes(actor.orgKind)) {
    throw forbidden(`Only ${kinds.map((kind) => KIND_NAMES[kind]).join(' and ')} can do this.`);
  }
  requireWrite(actor);
}

export function requireWrite(actor: Actor): void {
  if (actor.role === 'viewer') throw forbidden('Your account is read only.');
}

/** Companies and people: whoever has a smart account and orders of their own. */
export function requireAccount(actor: Actor): void {
  requireKind(actor, 'company', 'person');
}

export function requireAdmin(actor: Actor): void {
  if (actor.role !== 'admin') throw forbidden('Only administrators of your organisation can do this.');
}

/** Escapes one CSV field (RFC 4180) and defuses spreadsheet formula injection. */
export function csvField(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value);
  if (typeof value !== 'number' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function toCsv(header: string[], rows: unknown[][]): string {
  return [header, ...rows].map((row) => row.map(csvField).join(',')).join('\r\n') + '\r\n';
}

/** The same finding about many payees becomes one line, so that the unusual ones stand out. */
export function groupWarnings(found: { name: string; warnings: string[] }[]): string[] {
  if (found.length === 1) return found[0]!.warnings;
  const names = new Map<string, string[]>();
  for (const { name, warnings } of found) {
    for (const text of warnings) names.set(text, [...(names.get(text) ?? []), name]);
  }
  return [...names]
    .sort(([, a], [, b]) => a.length - b.length)
    .map(([text, who]) => `${who.length > 3 ? `${who.length} payees` : who.join(', ')}: ${text}`);
}

/** Ends a sentence, also after a name that ends with a full stop itself, such as "S.A. de C.V.". */
export const sentence = (text: string): string => (text.endsWith('.') ? text : `${text}.`);
