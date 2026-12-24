import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_ACCOUNTS, DEMO_PASSWORD } from '../src/seed/accounts.js';
import { assertDemoComplete, isDatabaseEmpty, seedDemoData, STORY_DAYS } from '../src/seed/demo.js';
import { startServer, type Json } from './helpers.js';

let net: Awaited<ReturnType<typeof startServer>>;
const lines: string[] = [];

beforeAll(async () => {
  net = await startServer({}, new Date(Date.now() - (STORY_DAYS + 4) * 86_400_000).toISOString());
  const say = (message: unknown) => {
    lines.push(String(message));
    if (process.env.TEST_LOG) console.log(message);
  };
  // It checks itself: every statement has to equal the chain, and no order may have failed.
  await seedDemoData(net.services, { info: say, warn: say, error: say } as never);
}, 300_000);
afterAll(() => net?.close());

describe('the demo network', () => {
  it('is complete, and ends in the present', async () => {
    expect(await isDatabaseEmpty(net.db)).toBe(false);
    await assertDemoComplete(net.db);
    expect(Math.abs((await net.chain.now()) - Date.now() / 1000)).toBeLessThan(120);
    expect(lines.at(-1)).toMatch(/Demo network ready/);
  });

  it('lets everybody on the sign-in page in, with something to see', async () => {
    const { body: meta } = await net.call('GET', '/v1/meta');
    expect(meta.demo.accounts).toHaveLength(DEMO_ACCOUNTS.length);
    const homes: Json = {};
    for (const { email, person } of DEMO_ACCOUNTS) {
      const { token, user } = await net.login(email, DEMO_PASSWORD);
      expect(user.name).toBe(person);
      const home = await net.call('GET', '/v1/home', { token });
      expect(home.status, JSON.stringify(home.body)).toBe(200);
      homes[email.split('@')[0]!] = home.body;
    }
    // The finance director finds payments, a pay run and an escrow decision waiting.
    expect(homes.maeve.todo.approvals.yours).toBeGreaterThanOrEqual(3);
    expect(homes.maeve.todo.deals.length).toBeGreaterThanOrEqual(2);
    expect(homes.judith.deals.some((deal: Json) => deal.yourMove[0]?.kind === 'decide')).toBe(true);
    expect(homes.ops.queues).toMatchObject({ review: 1, stuck: 0, collecting: 0 });
    expect(homes.ops.queues.hits).toBeGreaterThanOrEqual(2);
    expect(homes.desk.desk.totals.trades).toBeGreaterThan(10);
  });

  it('has a past: every date belongs to the story, not to the loading', async () => {
    // These are about the server itself, and about the sign-ins above.
    const real = new Set(['settings.updated_at', 'schema_migrations.applied_at', 'users.last_login_at']);
    const { rows: columns } = await net.db.query<{ table: string; column: string }>(
      `SELECT table_name AS table, column_name AS column FROM information_schema.columns
       WHERE table_schema = 'public' AND data_type = 'timestamp with time zone' ORDER BY 1, 2`,
    );
    const late: string[] = [];
    for (const { table, column } of columns) {
      const { rows } = await net.db.query<{ first: Date | null }>(
        `SELECT min(${column}) AS first FROM ${table}`,
      );
      const first = rows[0]!.first;
      const name = `${table}.${column}`;
      // Dates to come, like the end of a mandate, are fine.
      const age = first ? Date.now() - first.getTime() : -1;
      if (age > 0 && age < 3_600_000 && !real.has(name)) late.push(name);
    }
    expect(late).toEqual([]);
  });
});
