import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import {
  SIGNER_ROLES,
  type ApprovalPolicy,
  type Currency,
  type Hex,
  type HumanRole,
  type OrgKind,
} from '@payvoy/core';
import { expect } from 'vitest';
import { foundryBin } from '../../../scripts/foundry.mjs';
import { buildApp } from '../src/app.js';
import { createChainGateway } from '../src/chain/index.js';
import { ANVIL_DEV_PRIVATE_KEY, loadConfig } from '../src/config.js';
import { createDatabase } from '../src/db/client.js';
import { migrate } from '../src/db/migrate.js';
import { createSettingsStore } from '../src/lib/settings.js';
import { SYSTEM_ACTOR } from '../src/services/history.js';
import { chainRoles } from '../src/services/organizations.js';

export const PASSWORD = 'correct-horse-battery';
export const DAY = 86_400;
export const M = 1_000_000;
/** The tests begin here, on a Monday morning, and move forward with `travel`. */
const START = '2027-01-11T09:00:00Z';

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
}

/** A private Anvil node per test file: the tests use the real contracts, not a stand-in. */
async function startChain(start: string) {
  const port = await freePort();
  const at = String(Math.floor(Date.parse(start) / 1000));
  // Without --prune-history Anvil leaves the state after every block on disk, and the tests never look back.
  const args = ['--port', String(port), '--timestamp', at, '--silent', '--prune-history'];
  const node = spawn(foundryBin('anvil'), args, { stdio: 'ignore' });
  const url = `http://127.0.0.1:${port}`;
  const rpc = async (method: string, params: unknown[] = []) => {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    return ((await response.json()) as { result: unknown }).result;
  };
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const ready = await rpc('eth_chainId').then(Boolean, () => false);
    if (ready) return { url, rpc, stop: () => void node.kill() };
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  node.kill();
  throw new Error('Anvil did not start');
}

/** Everyone in the tests. The first person of an organisation is its administrator. */
const CAST = {
  operator: { kind: 'operator', name: 'Test Operator', country: 'GB', people: { operator: 'admin' } },
  buyer: {
    kind: 'company',
    name: 'Blackwater Tools Ltd',
    country: 'IE',
    people: { buyer: 'admin', approver: 'approver', member: 'member', viewer: 'viewer' },
  },
  supplier: {
    kind: 'company',
    name: 'Ocotillo Metalworks SA de CV',
    country: 'MX',
    people: { supplier: 'admin' },
  },
  outsider: { kind: 'company', name: 'Outside Trading Ltd', country: 'GB', people: { outsider: 'admin' } },
  person: { kind: 'person', name: 'Ana Moura', country: 'BR', people: { person: 'admin' } },
  maker: { kind: 'maker', name: 'Test Liquidity', country: 'GB', people: { maker: 'admin' } },
  arbiter: { kind: 'arbiter', name: 'Test Arbitration', country: 'CH', people: { arbiter: 'admin' } },
} as const satisfies Record<
  string,
  { kind: OrgKind; name: string; country: string; people: Record<string, HumanRole> }
>;
export type OrgKey = keyof typeof CAST;
export type Person = OrgKey | 'approver' | 'member' | 'viewer';
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
// Test code reads many response shapes; the assertions check them.
export type Json = any;

/** The buyer's rules: one approval up to 1,000 dollars a day, two above. An address waits a day before it is known. */
export const POLICY: ApprovalPolicy = {
  adminApprovals: 1,
  newPayeeApprovals: 1,
  payeeDelay: DAY,
  tiers: [
    { upTo: 1_000 * M, approvals: 1 },
    { upTo: null, approvals: 2 },
  ],
};

/** A server with an empty database and freshly deployed contracts, on a chain of its own. */
export async function startServer(env: Record<string, string> = {}, start = START) {
  const node = await startChain(start);
  const config = loadConfig({
    NODE_ENV: 'test',
    // `TEST_LOG=error` shows what the server logs.
    LOG_LEVEL: process.env.TEST_LOG ?? 'silent',
    PGLITE_DATA_DIR: 'memory://',
    JWT_SECRET: 'test-secret-test-secret-test-secret',
    KEY_ENCRYPTION_KEY: '11'.repeat(32),
    CHAIN_RPC_URL: node.url,
    CHAIN_PRIVATE_KEY: ANVIL_DEV_PRIVATE_KEY,
    CHAIN_AUTO_DEPLOY: 'true',
    DEMO_MODE: 'true',
    KEEPER_INTERVAL_SECONDS: '0',
    ANCHOR_INTERVAL_SECONDS: '0',
    WEBHOOK_INTERVAL_SECONDS: '0',
    RATE_LIMIT_LOGIN: '1000',
    RATE_LIMIT_PUBLIC: '1000',
    RATE_LIMIT_DEFAULT: '100000',
    ...env,
  });
  const db = await createDatabase(config.database);
  await migrate(db);
  const chain = await createChainGateway(config, createSettingsStore(db), { info: () => undefined });
  const { app, services } = await buildApp({ config, db, chain, logger: { level: config.logLevel } });

  async function call(
    method: Method,
    url: string,
    request: { token?: string; body?: object; headers?: Record<string, string> } = {},
  ) {
    const response = await app.inject({
      method,
      url,
      ...(request.body ? { payload: request.body } : {}),
      headers: { ...request.headers, ...(request.token ? { authorization: `Bearer ${request.token}` } : {}) },
    });
    const isJson = String(response.headers['content-type']).includes('json');
    const body: Json = isJson && response.body ? response.json() : response.body;
    return { status: response.statusCode, body, headers: response.headers };
  }
  const login = async (email: string, password = PASSWORD): Promise<Json> =>
    (await call('POST', '/v1/auth/login', { body: { email, password } })).body;
  return {
    app,
    config,
    db,
    chain,
    services,
    node,
    call,
    login,
    async close() {
      await app.close();
      await db.close();
      node.stop();
    },
  };
}

/** The server with everyone from the cast, their accounts open and some money in them. */
export async function createTestNetwork(env: Record<string, string> = {}) {
  const server = await startServer(env);
  const { app, config, db, chain, services, node, call, login, close } = server;
  const ids = {} as Record<OrgKey, string>;
  const accounts = {} as Record<OrgKey, Hex>;
  const userIds = {} as Record<Person, string>;
  const tokens = {} as Record<Person, string>;

  /** Calls as somebody and expects success. Use `refused` to look at refusals. */
  async function as(who: Person, method: Method, url: string, body?: object): Promise<Json> {
    const response = await call(method, url, { token: tokens[who], ...(body ? { body } : {}) });
    expect(response.status, `${who} ${method} ${url}: ${JSON.stringify(response.body)}`).toBeLessThan(300);
    return response.body;
  }
  async function refused(who: Person, method: Method, url: string, body?: object) {
    const response = await call(method, url, { token: tokens[who], ...(body ? { body } : {}) });
    expect(response.status, JSON.stringify(response.body)).toBeGreaterThanOrEqual(400);
    return { status: response.status, ...response.body.error } as {
      status: number;
      code: string;
      message: string;
      details: Json;
    };
  }

  /** Moves the chain and the clock of the services on, and keeps the rates fresh, as the keeper would have. */
  async function travel(seconds: number, moved: { staleRates?: boolean } = {}) {
    const target = Math.max(Math.floor(services.clock.now().getTime() / 1000), await chain.now()) + seconds;
    await chain.travelTo(target);
    services.clock.set(new Date(target * 1000).toISOString());
    if (!moved.staleRates) await services.fx.updateRates({ force: true });
    await services.indexer.sync();
  }
  const today = (offset = 0) =>
    new Date(services.clock.now().getTime() + offset * DAY * 1000).toISOString().slice(0, 10);

  services.clock.set(START);
  await services.fx.updateRates({ force: true });
  const cast = Object.entries(CAST) as [
    OrgKey,
    { kind: OrgKind; name: string; country: string; people: Record<string, HumanRole> },
  ][];
  for (const [key, { people, ...org }] of cast) {
    ids[key] = await services.organizations.create(db, org, SYSTEM_ACTOR);
    for (const [person, role] of Object.entries(people)) {
      userIds[person as Person] = await services.users.create(ids[key], {
        email: `${person}@example.com`,
        name: person === key ? `${org.name} admin` : `The ${person}`,
        role,
        password: PASSWORD,
      });
      if (org.kind === 'company' || org.kind === 'person') {
        if (chainRoles(role)) {
          await services.signers.insert(
            db,
            { orgId: ids[key], userId: userIds[person as Person], roles: chainRoles(role) },
            services.signers.newHosted(),
          );
        }
      }
    }
    if (org.kind !== 'operator') await services.organizations.activate(ids[key], SYSTEM_ACTOR);
    if (org.kind === 'company' || org.kind === 'person') {
      await services.signers.insert(
        db,
        { orgId: ids[key], userId: null, roles: SIGNER_ROLES.office },
        services.signers.newOffice(),
      );
      if (key === 'buyer') await services.organizations.setFirstPolicy(db, ids[key], POLICY);
      await services.organizations.openAccount(ids[key]);
    }
    accounts[key] = (await services.organizations.row(ids[key])).account!;
  }
  await db.query(`UPDATE organizations SET status = 'active' WHERE kind = 'operator'`);
  await services.indexer.sync();
  await Promise.all(
    (Object.keys(userIds) as Person[]).map(async (person) => {
      tokens[person] = (await login(`${person}@example.com`)).token;
    }),
  );
  for (const currency of ['USD', 'EUR', 'GBP', 'SGD', 'MXN', 'BRL'] as const) {
    await as('maker', 'POST', '/v1/balances/demo-money', { currency, amount: 2_000_000 });
  }
  await as('buyer', 'POST', '/v1/balances/demo-money', { currency: 'EUR', amount: 100_000 });
  await as('buyer', 'POST', '/v1/balances/demo-money', { currency: 'USD', amount: 100_000 });

  const balance = (who: OrgKey, currency: Currency): Promise<number> =>
    chain.balance(currency, accounts[who]);

  /** Approves with the keys Payvoy keeps for these people, one after the other. */
  async function approve(order: Json, ...people: Person[]): Promise<Json> {
    let last: Json = order;
    for (const person of people) {
      last = await as(person, 'POST', `/v1/orders/${order.id}/approve`, { method: 'hosted' });
    }
    return last;
  }

  /** Puts an address in the buyer's address book and waits until it counts as known. */
  async function knownPayee(input: {
    name: string;
    address?: Hex;
    orgId?: string;
    country?: string;
    currency?: Currency;
  }): Promise<string> {
    const added = await as('buyer', 'POST', '/v1/payees', { payees: [{ country: 'IE', ...input }] });
    await approve({ id: added.orderId }, 'buyer');
    await travel(DAY + 60);
    return added.ids[0];
  }

  /** A statement of one currency has to add up to what the coin contract says, at every point of a test. */
  async function booksMatch(who: Person, currencies: Currency[] = ['EUR', 'USD', 'MXN']) {
    for (const currency of currencies) {
      const { check } = await as(
        who,
        'GET',
        `/v1/statement?currency=${currency}&from=2027-01-01&to=2028-12-31`,
      );
      expect(check.booked, `${who} ${currency}`).toBe(check.onChain);
    }
  }

  return {
    app,
    config,
    db,
    chain,
    services,
    node,
    ids,
    accounts,
    userIds,
    tokens,
    call,
    login,
    as,
    refused,
    travel,
    today,
    balance,
    approve,
    knownPayee,
    booksMatch,
    close,
  };
}
export type TestNetwork = Awaited<ReturnType<typeof createTestNetwork>>;
