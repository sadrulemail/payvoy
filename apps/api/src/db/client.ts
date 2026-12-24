import { mkdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { whenReady } from '../lib/wait.js';

export type Row = Record<string, unknown>;

/** The part of a database connection that services use. Works the same inside and outside a transaction. */
export interface Queryable {
  query<T = Row>(text: string, params?: readonly unknown[]): Promise<{ rows: T[] }>;
  /** Runs one or more statements without parameters (migrations). */
  exec(text: string): Promise<void>;
}

export interface Database extends Queryable {
  readonly kind: 'postgres' | 'pglite';
  /** Runs `work` in a transaction. Inside it, use only the `tx` handle it receives. */
  transaction<T>(work: (tx: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const INT8_OID = 20;
const DATE_OID = 1082;

/**
 * PostgreSQL when DATABASE_URL is set; otherwise PGlite, a WebAssembly build of PostgreSQL that
 * runs in-process. Same SQL, same behaviour, no server to install for development and tests.
 */
export async function createDatabase(options: {
  url?: string | undefined;
  pgliteDataDir: string;
}): Promise<Database> {
  return options.url ? createPostgres(options.url) : createPglite(options.pgliteDataDir);
}

async function createPostgres(url: string): Promise<Database> {
  // BIGINT as a JS number (sequence values stay far below 2^53); DATE as the plain `YYYY-MM-DD` string.
  pg.types.setTypeParser(INT8_OID, (value: string) => Number(value));
  pg.types.setTypeParser(DATE_OID, (value: string) => value);
  // A day in a statement or a report is a UTC day, whatever the server is set to.
  const pool = new pg.Pool({ connectionString: url, max: 10, options: '-c timezone=UTC' });
  const log = (message: string) => process.stderr.write(`${message}\n`);
  // An idle connection that the server closes raises this event, and an unheard 'error' event ends the
  // process. The pool drops the connection and opens a new one for the next query.
  pool.on('error', (error) => log(`Lost an idle database connection: ${error.message}`));
  await whenReady('the database', () => pool.query('SELECT 1'), { log });

  const wrap = (client: pg.Pool | pg.PoolClient): Queryable => ({
    async query<T>(text: string, params?: readonly unknown[]) {
      const result = await client.query(text, params as unknown[] | undefined);
      return { rows: result.rows as T[] };
    },
    async exec(text: string) {
      await client.query(text);
    },
  });

  return {
    kind: 'postgres',
    ...wrap(pool),
    async transaction<T>(work: (tx: Queryable) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await work(wrap(client));
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

async function createPglite(dataDir: string): Promise<Database> {
  const inMemory = dataDir === 'memory://';
  if (!inMemory) mkdirSync(dataDir, { recursive: true });
  const db = await PGlite.create(inMemory ? undefined : dataDir, {
    parsers: {
      [INT8_OID]: (value: string) => Number(value),
      [DATE_OID]: (value: string) => value,
    },
  });

  await db.exec(`SET TIME ZONE 'UTC'`);

  type PgliteLike = Pick<PGlite, 'query' | 'exec'>;
  const wrap = (client: PgliteLike): Queryable => ({
    async query<T>(text: string, params?: readonly unknown[]) {
      const result = await client.query<T>(text, params as unknown[] | undefined);
      return { rows: result.rows };
    },
    async exec(text: string) {
      await client.exec(text);
    },
  });

  return {
    kind: 'pglite',
    ...wrap(db),
    transaction: <T>(work: (tx: Queryable) => Promise<T>) => db.transaction((tx) => work(wrap(tx))),
    close: () => db.close(),
  };
}

/** PostgreSQL unique-violation, used to turn duplicate inserts into 409 responses. */
export function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === '23505';
}
