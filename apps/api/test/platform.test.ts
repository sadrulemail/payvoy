import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Hex } from '@payvoy/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { roleId } from '../src/chain/index.js';
import { loggable } from '../src/lib/log.js';
import { isInternalAddress, postExternal } from '../src/lib/outbound.js';
import { signPayload } from '../src/services/webhooks.js';
import { createTestNetwork, DAY, M, type Json, type TestNetwork } from './helpers.js';

let net: TestNetwork;
beforeAll(async () => {
  net = await createTestNetwork({ WEBHOOK_ALLOW_INTERNAL: 'true' });
});
afterAll(() => net.close());

const courier = `0x${'b7'.repeat(20)}` as Hex;

describe('an agent with a mandate', () => {
  let key: string;
  let agentId: string;
  let payeeId: string;
  let count = 0;
  const pay = (body: object, repeatKey = `payment-${++count}`) =>
    net.call('POST', '/v1/agent/payments', {
      token: key,
      body,
      headers: { 'idempotency-key': repeatKey },
    });

  it('can pay nothing before administrators signed the mandate', async () => {
    payeeId = await net.knownPayee({ name: 'Bann Couriers', address: courier });
    const created = await net.as('buyer', 'POST', '/v1/agents', {
      name: 'Freight desk',
      purpose: 'Pays courier bills',
      currency: 'USD',
      perPayment: 200 * M,
      perPeriod: 500 * M,
      periodDays: 7,
      expiresOn: net.today(90),
    });
    ({ key } = created);
    agentId = created.agent.id;
    expect(created.agent.status).toBe('pending');
    expect((await pay({ payeeId, amount: 20 * M, currency: 'USD' })).status).toBe(403);
    await net.approve(created.order, 'buyer');
    expect((await net.as('buyer', 'GET', `/v1/agents/${agentId}`)).status).toBe('active');
  });

  it('pays by itself within the limits, and the contract counts', async () => {
    const paid = await pay({ payeeId, amount: 150 * M, currency: 'USD', note: 'Waybill 12' });
    expect(paid.status, JSON.stringify(paid.body)).toBe(201);
    expect(paid.body).toMatchObject({ status: 'done', createdBy: 'Agent: Freight desk' });
    expect(await net.chain.balance('USD', courier)).toBe(150 * M);
    // The limit for one payment includes the fee.
    expect((await pay({ payeeId, amount: 200 * M, currency: 'USD' })).status).toBe(403);
    expect((await pay({ payeeId, amount: 190 * M, currency: 'USD' })).status).toBe(201);
    const over = await pay({ payeeId, amount: 190 * M, currency: 'USD' });
    expect(over.status).toBeGreaterThanOrEqual(400);
    const mandate = await net.call('GET', '/v1/agent/mandate', { token: key });
    expect(mandate.body).toMatchObject({ spent: 340.34 * M, left: 159.66 * M });
    const onChain = await net.chain.read<{ spent: bigint }>({ account: net.accounts.buyer }, 'getMandate', [
      mandate.body.address,
    ]);
    expect(Number(onChain.spent)).toBe(340.34 * M);
    await net.travel(7 * DAY);
    expect((await pay({ payeeId, amount: 190 * M, currency: 'USD' })).status).toBe(201);
    await net.booksMatch('buyer');
  });

  it('pays once, however often it sends the same request', async () => {
    const before = await net.chain.balance('USD', courier);
    const paid = async () => (await net.chain.balance('USD', courier)) - before;
    const bill = { payeeId, amount: 30 * M, currency: 'USD', note: 'Waybill 77' };

    // Two at the same time: one is carried out, the other has to wait for its answer.
    const both = await Promise.all([pay(bill, 'waybill-77'), pay(bill, 'waybill-77')]);
    const first = both.find((answer) => answer.status === 201)!;
    expect(both.map((answer) => answer.status).sort()).toEqual([201, 409]);
    expect(await paid()).toBe(30 * M);

    const again = await pay(bill, 'waybill-77');
    expect(again).toMatchObject({ status: 201, body: { id: first.body.id } });
    expect(again.headers['idempotency-replayed']).toBe('true');
    expect(await paid()).toBe(30 * M);

    // The key stands for this request. Another amount under the same key is a mistake, not a repetition.
    const other = await pay({ ...bill, amount: 31 * M }, 'waybill-77');
    expect(other).toMatchObject({ status: 422, body: { error: { code: 'IDEMPOTENCY_KEY_REUSED' } } });
    expect((await pay(bill, 'with a space')).status).toBe(400);

    // What was refused changed nothing, so its key is free.
    expect((await pay({ ...bill, amount: 201 * M }, 'waybill-78')).status).toBe(403);
    expect((await pay(bill, 'waybill-78')).status).toBe(201);
    expect(await paid()).toBe(60 * M);
  });

  it('leaves a bill that looks wrong to people', async () => {
    const bill = async (supplierName: string, number: string) =>
      (
        await net.as('member', 'POST', '/v1/bills', {
          supplierName,
          address: courier,
          number,
          currency: 'USD',
          amount: 3 * M,
          issuedOn: net.today(0),
          dueOn: net.today(7),
        })
      ).id as string;
    expect((await pay({ billId: await bill('Bann Couriers', 'BC-1') })).status).toBe(201);
    const twice = await pay({ billId: await bill('Bann Couriers', 'BC-1') });
    expect([twice.status, twice.body.error.message]).toEqual([
      403,
      'A person has to look at this payment first: You already have bill BC-1 from this supplier, and it is paid.',
    ]);
    const renamed = await pay({ billId: await bill('Foyle Haulage', 'FH-1') });
    expect(renamed.body.error.message).toMatch(/belongs to Bann Couriers, not to Foyle Haulage/);
  });

  it('has to give every payment a key of its own, or nothing is paid', async () => {
    const before = await net.chain.balance('USD', courier);
    const answer = await net.call('POST', '/v1/agent/payments', {
      token: key,
      body: { payeeId, amount: M, currency: 'USD' },
    });
    expect(answer.status).toBe(400);
    expect(answer.body.error.message).toMatch(/Idempotency-Key/);
    expect(await net.chain.balance('USD', courier)).toBe(before);
  });

  it('gets short answers over MCP, and no names beyond the payment', async () => {
    const mcp = async (name: string, args: object) => {
      const answer = await net.call('POST', '/mcp', {
        token: key,
        body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
        headers: { 'mcp-protocol-version': '2025-11-25' },
      });
      return answer.body.result as Json;
    };
    const payment = { payeeId, amount: 2 * M, currency: 'USD' };
    expect((await mcp('pay_within_mandate', payment)).isError).toBe(true);
    const paid = await mcp('pay_within_mandate', { ...payment, requestId: 'mcp-1' });
    expect(paid.structuredContent.result).toMatchObject({
      status: 'done',
      counterparty: { name: 'Bann Couriers' },
      receiptId: expect.stringMatching(/^0x/),
    });
    expect(Object.keys(paid.structuredContent.result)).not.toContain('names');
    const order = await net.as('buyer', 'GET', `/v1/orders/${paid.structuredContent.result.id}`);
    expect(Object.values(order.names)).toEqual(['Bann Couriers']);
  });

  it('cannot pay strangers, approve orders, or see settings', async () => {
    const stranger = await pay({ payeeId: undefined, amount: M, currency: 'USD' });
    expect(stranger.status).toBe(400);
    const fresh = await net.as('buyer', 'POST', '/v1/payees', {
      payees: [{ name: 'Just Met Ltd', country: 'IE', address: `0x${'b8'.repeat(20)}` }],
    });
    await net.approve({ id: fresh.orderId }, 'buyer');
    expect((await pay({ payeeId: fresh.ids[0], amount: M, currency: 'USD' })).status).toBe(403);
    const order = await net.as('member', 'POST', '/v1/payments', { payeeId, amount: M, currency: 'USD' });
    expect(
      (await net.call('POST', `/v1/orders/${order.id}/approve`, { token: key, body: { method: 'hosted' } }))
        .status,
    ).toBeGreaterThanOrEqual(401);
    for (const url of ['/v1/account', '/v1/api-keys', '/v1/agents', '/v1/home']) {
      expect((await net.call('GET', url, { token: key })).status, url).toBeGreaterThanOrEqual(401);
    }
  });

  it('stops the moment it is ended', async () => {
    const { order } = await net.as('buyer', 'POST', `/v1/agents/${agentId}/end`);
    expect((await pay({ payeeId, amount: M, currency: 'USD' })).status).toBe(401);
    await net.approve(order, 'buyer');
    expect((await net.as('buyer', 'GET', `/v1/agents/${agentId}`)).status).toBe('ended');
  });
});

describe('API keys', () => {
  it('do what their scopes say and nothing else', async () => {
    const { key } = await net.as('buyer', 'POST', '/v1/api-keys', {
      name: 'ERP',
      scopes: ['records:read', 'invoices:write'],
    });
    const status = async (method: 'GET' | 'POST', url: string, body?: object) =>
      (await net.call(method, url, { token: key, ...(body ? { body } : {}) })).status;
    expect(await status('GET', '/v1/balances')).toBe(200);
    expect(await status('GET', '/v1/statement.camt053?currency=EUR&from=2027-01-01&to=2027-12-31')).toBe(200);
    const invoice = {
      customer: { name: 'Someone Ltd', country: 'GB' },
      currency: 'EUR',
      dueOn: net.today(9),
      lines: [{ description: 'Work', quantity: 1, unitPrice: 10 * M, taxRate: 0 }],
      taxTreatment: 'export',
    };
    expect(await status('POST', '/v1/invoices', invoice)).toBe(201);
    expect(
      await status('POST', '/v1/payments/preview', {
        to: { address: courier, name: 'Bann' },
        amount: M,
        currency: 'USD',
      }),
    ).toBe(403);
    expect(
      (await net.refused('member', 'POST', '/v1/api-keys', { name: 'Mine', scopes: ['records:read'] }))
        .status,
    ).toBe(403);
    expect(
      (await net.refused('buyer', 'POST', '/v1/api-keys', { name: 'Agent', scopes: ['agent:pay'] })).status,
    ).toBe(400);
    const keys = await net.as('buyer', 'GET', '/v1/api-keys');
    expect(JSON.stringify(keys)).not.toContain(key);
    const row = (Array.isArray(keys) ? keys : keys.apiKeys).find((entry: Json) => entry.name === 'ERP');
    await net.as('buyer', 'DELETE', `/v1/api-keys/${row.id}`);
    expect(await status('GET', '/v1/balances')).toBe(401);
  });
});

describe('webhooks', () => {
  it('arrive signed', async () => {
    const received: { signature: string; body: string }[] = [];
    const server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => (body += chunk));
      request.on('end', () => {
        received.push({ signature: String(request.headers['payvoy-signature']), body });
        response.end('ok');
      });
    }).listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
    const { secret } = await net.as('supplier', 'POST', '/v1/webhooks', {
      url,
      events: ['payment.received'],
    });
    const payeeId = await net.knownPayee({ name: 'Ocotillo Metalworks SA de CV', orgId: net.ids.supplier });
    const order = await net.as('member', 'POST', '/v1/payments', {
      payeeId,
      amount: 30 * M,
      currency: 'USD',
    });
    await net.approve(order, 'approver');
    await net.services.webhooks.deliverDue();
    server.close();
    expect(received).toHaveLength(1);
    expect(JSON.parse(received[0]!.body)).toMatchObject({
      type: 'payment.received',
      data: { amount: 30 * M, currency: 'USD' },
    });
    const timestamp = Number(/t=(\d+)/.exec(received[0]!.signature)![1]);
    expect(received[0]!.signature).toBe(signPayload(secret, timestamp, received[0]!.body));
  });

  it('never go to an internal address in production', async () => {
    for (const address of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '::1', '::ffff:10.0.0.1', 'fd00::1']) {
      expect(isInternalAddress(address), address).toBe(true);
    }
    expect(isInternalAddress('93.184.216.34')).toBe(false);
    const post = (url: string) =>
      postExternal(url, { headers: {}, body: '{}', timeoutMs: 3000, allowInternal: false });
    await expect(post('http://169.254.169.254/latest/meta-data')).rejects.toThrow(/internal/);
    await expect(post('http://localhost:9/')).rejects.toThrow(/internal/);
  });
});

describe('the MCP endpoint', () => {
  const CURRENT = '2026-07-28';
  const rpc = (method: string, params: object = {}, headers: Record<string, string> = {}, token?: string) =>
    net.call('POST', '/mcp', {
      body: { jsonrpc: '2.0', id: 1, method, params },
      headers,
      ...(token ? { token } : {}),
    });
  const modern = (
    method: string,
    params: Record<string, unknown> = {},
    headers: Record<string, string> = {},
    token?: string,
  ) =>
    rpc(
      method,
      {
        ...params,
        _meta: {
          'io.modelcontextprotocol/protocolVersion': CURRENT,
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
      {
        'mcp-protocol-version': CURRENT,
        'mcp-method': method,
        ...(params.name ? { 'mcp-name': String(params.name) } : {}),
        ...headers,
      },
      token,
    );

  it('speaks the current protocol without a session', async () => {
    const found = await modern('server/discover');
    expect(found.body.result).toMatchObject({
      resultType: 'complete',
      supportedVersions: expect.arrayContaining([CURRENT]),
      cacheScope: 'public',
    });
    const { tools } = (await modern('tools/list')).body.result;
    expect(tools.map((tool: Json) => tool.name).sort()).toEqual([
      'check_receipt',
      'get_invoice_to_pay',
      'get_rates',
      'preview_conversion',
    ]);
    const rates = await modern('tools/call', { name: 'get_rates', arguments: {} });
    expect(rates.body.result.isError).toBe(false);
    expect((await modern('tools/list', {}, { 'mcp-method': 'tools/call' })).body.error.code).toBe(-32020);
    expect((await modern('made/up')).status).toBe(404);
    const future = await rpc(
      'tools/list',
      { _meta: { 'io.modelcontextprotocol/protocolVersion': '2030-01-01' } },
      { 'mcp-protocol-version': '2030-01-01' },
    );
    expect(future.status).toBe(400);
    expect(future.body.error).toMatchObject({ code: -32022, data: { requested: '2030-01-01' } });
  });

  it('still answers clients that start with initialize', async () => {
    const hello = await rpc('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '1' },
    });
    expect(hello.body.result).toMatchObject({
      protocolVersion: '2025-06-18',
      serverInfo: { name: 'payvoy' },
    });
    expect(
      (await rpc('tools/list', {}, { 'mcp-protocol-version': '2025-06-18' })).body.result.tools,
    ).toHaveLength(4);
    expect((await net.call('GET', '/mcp')).status).toBe(405);
  });

  it('gives each key the tools of its scopes; a prepared payment still waits for people', async () => {
    const { key } = await net.as('buyer', 'POST', '/v1/api-keys', {
      name: 'Assistant',
      scopes: ['records:read', 'payments:draft'],
    });
    const { tools } = (await modern('tools/list', {}, {}, key)).body.result;
    const names = tools.map((tool: Json) => tool.name);
    expect(names).toContain('prepare_payment');
    expect(names).not.toContain('pay_within_mandate');
    expect(names).not.toContain('issue_invoice');
    const call = async (name: string, args: object) =>
      (await modern('tools/call', { name, arguments: args }, {}, key)).body;
    const payees = (await call('list_payees', {})).result.structuredContent.result;
    const payeeId = payees.find((payee: Json) => payee.name === 'Bann Couriers').id;
    const prepared = (await call('prepare_payment', { payeeId, amount: 5 * M, currency: 'USD' })).result
      .structuredContent.result;
    expect(prepared).toMatchObject({ status: 'awaiting_approval' });
    const repeated = { payeeId, amount: 6 * M, currency: 'USD', requestId: 'turn-12' };
    const [one, two] = [await call('prepare_payment', repeated), await call('prepare_payment', repeated)];
    expect(two.result.structuredContent).toEqual(one.result.structuredContent);
    expect(one.result.structuredContent.result.id).not.toBe(prepared.id);
    const changed = await call('prepare_payment', { ...repeated, amount: 7 * M });
    expect(changed.result).toMatchObject({ isError: true });
    expect((await call('pay_within_mandate', { payeeId, amount: M, currency: 'USD' })).error.message).toMatch(
      /Unknown tool/,
    );
    const wrong = await call('prepare_payment', { payeeId, amount: -5, currency: 'USD' });
    expect(wrong.result.isError).toBe(true);
    expect((await modern('tools/list', {}, {}, 'pvk_not_a_key')).status).toBe(401);
    expect((await modern('tools/list', {}, { origin: 'https://evil.example' })).status).toBe(403);
  });
});

describe('conversion rules', () => {
  it('turn what arrives into another currency by themselves, and keep what they should', async () => {
    const rule = await net.as('supplier', 'PUT', '/v1/conversion-rules/USD', {
      into: 'MXN',
      keep: 10 * M,
      maxSpreadBps: 100,
    });
    await net.approve(rule, 'supplier');
    await net.as('supplier', 'POST', '/v1/balances/demo-money', { currency: 'USD', amount: 1_000 });
    const before = await net.balance('supplier', 'MXN');
    const run = await net.services.keeper.runOnce();
    expect(run.errors).toEqual({});
    expect(await net.balance('supplier', 'USD')).toBe(10 * M);
    expect(await net.balance('supplier', 'MXN')).toBeGreaterThan(before + 17_000 * M);
    const [trade] = await net.as('supplier', 'GET', '/v1/conversions');
    expect(trade.reason).toBe('rule');
    await net.booksMatch('supplier');
    // Dollars into pesos and pesos into dollars would go round in circles.
    const circle = await net
      .as('supplier', 'PUT', '/v1/conversion-rules/MXN', { into: 'USD', keep: 0, maxSpreadBps: 100 })
      .catch(() => null);
    if (circle) {
      const answer = await net.call('POST', `/v1/orders/${circle.id}/approve`, {
        token: net.tokens.supplier,
        body: { method: 'hosted' },
      });
      expect(answer.body.status).not.toBe('done');
    }
    await net.approve(
      await net.as('supplier', 'PUT', '/v1/conversion-rules/USD', { into: null }),
      'supplier',
    );
    expect((await net.as('supplier', 'GET', '/v1/balances')).rules).toEqual([]);
  });

  it('wait when the provider asks for more than the rule allows', async () => {
    await net.as('maker', 'PATCH', '/v1/desk', { spreadBps: 95 });
    await net.approve(
      await net.as('supplier', 'PUT', '/v1/conversion-rules/USD', { into: 'MXN', keep: 0, maxSpreadBps: 50 }),
      'supplier',
    );
    await net.as('supplier', 'POST', '/v1/balances/demo-money', { currency: 'USD', amount: 100 });
    const before = await net.balance('supplier', 'USD');
    await net.services.keeper.runOnce();
    expect(await net.balance('supplier', 'USD')).toBe(before);
    await net.as('maker', 'PATCH', '/v1/desk', { spreadBps: 25 });
    await net.services.keeper.runOnce();
    expect(await net.balance('supplier', 'USD')).toBe(0);
  });
});

describe('the record', () => {
  it('is chained, anchored, and names neither people nor payees', async () => {
    await net.services.history.anchorAll();
    expect((await net.call('GET', '/v1/record/verify')).body).toMatchObject({ ok: true });
    const entries: Json[] = (await net.call('GET', '/v1/record?limit=200')).body;
    const { body: proof } = await net.call('GET', `/v1/record/${entries.at(-1).id}/proof`);
    expect(JSON.stringify(proof)).toMatch(/0x[0-9a-f]{64}/);
    const text = JSON.stringify(entries);
    expect(text).not.toContain('Ana Moura');
    expect(text).not.toContain('Bann Couriers');
    expect(text).not.toContain('The approver');
  });

  it('keeps a Travel Rule record of larger payments, readable for the two sides only', async () => {
    const payeeId = (await net.as('buyer', 'GET', '/v1/payees')).find((payee: Json) =>
      payee.name.startsWith('Ocotillo'),
    ).id;
    const order = await net.as('member', 'POST', '/v1/payments', {
      payeeId,
      amount: 2_000 * M,
      currency: 'EUR',
    });
    await net.approve(order, 'buyer', 'approver');
    const [record] = await net.as('buyer', 'GET', '/v1/travel-rule');
    expect(record).toMatchObject({
      sender: 'Blackwater Tools Ltd',
      recipient: 'Ocotillo Metalworks SA de CV',
      status: 'delivered',
    });
    expect(JSON.stringify(await net.as('supplier', 'GET', `/v1/travel-rule/${record.id}`))).toContain(
      'Blackwater Tools Ltd',
    );
    expect((await net.refused('outsider', 'GET', `/v1/travel-rule/${record.id}`)).status).toBe(404);
    const typed = await net.as('member', 'POST', '/v1/payments', {
      to: { address: `0x${'b9'.repeat(20)}`, name: 'Newly Typed Ltd' },
      amount: 1_500 * M,
      currency: 'EUR',
    });
    await net.approve(typed, 'buyer', 'approver');
    expect((await net.as('buyer', 'GET', '/v1/travel-rule'))[0]).toMatchObject({
      recipient: 'Newly Typed Ltd',
      status: 'self_hosted',
    });
  });
});

describe('large amounts', () => {
  it('are paid, valued and added up without losing a digit', async () => {
    await net.as('buyer', 'POST', '/v1/balances/demo-money', { currency: 'EUR', amount: 250_000 });
    const payeeId = (await net.as('buyer', 'GET', '/v1/payees')).find((payee: Json) =>
      payee.name.startsWith('Ocotillo'),
    ).id;
    const before = (await net.as('operator', 'GET', '/v1/home')).totals.usd;
    const order = await net.as('member', 'POST', '/v1/payments', {
      payeeId,
      amount: 200_000 * M + 1,
      currency: 'EUR',
    });
    await net.approve(order, 'buyer', 'approver');
    const { totals, corridors } = await net.as('operator', 'GET', '/v1/home');
    expect(totals.usd - before).toBeGreaterThan(230_000 * M);
    expect(corridors[0]).toMatchObject({ from: 'IE', to: 'MX' });
    const { cashflow } = await net.as('buyer', 'GET', '/v1/home');
    expect(cashflow.months.at(-1).outgoing).toBeGreaterThan(200_000 * M);
    await net.booksMatch('buyer');
  });
});

describe('who sees what', () => {
  it('keeps every company to itself', async () => {
    const order = (await net.as('buyer', 'GET', '/v1/orders'))[0];
    const bill = await net.as('buyer', 'POST', '/v1/bills', {
      supplierName: 'Bann Couriers',
      number: 'S-1',
      currency: 'USD',
      amount: M,
      issuedOn: net.today(),
      dueOn: net.today(3),
    });
    const payee = (await net.as('buyer', 'GET', '/v1/payees'))[0];
    for (const url of [`/v1/orders/${order.id}`, `/v1/bills/${bill.id}`, `/v1/payees/${payee.id}`]) {
      expect((await net.refused('outsider', 'GET', url)).status, url).toBe(404);
    }
    expect((await net.refused('outsider', 'POST', `/v1/orders/${order.id}/cancel`)).status).toBe(404);
    expect((await net.refused('outsider', 'POST', '/v1/payments', { billId: bill.id })).status).toBe(404);
  });

  it('gives the platform pages to the operator only, and shows them no customer balances to change', async () => {
    for (const who of ['buyer', 'maker', 'arbiter', 'person'] as const) {
      expect((await net.refused(who, 'GET', '/v1/platform/organisations')).status, who).toBe(403);
      expect((await net.refused(who, 'POST', '/v1/platform/keeper')).status, who).toBe(403);
    }
    const home = await net.as('operator', 'GET', '/v1/home');
    expect(home.kind).toBe('operator');
    expect(home.totals.payments).toBeGreaterThan(3);
    expect(
      (
        await net.refused('operator', 'POST', '/v1/payments', {
          to: { address: courier, name: 'Bann' },
          amount: M,
          currency: 'USD',
        })
      ).status,
    ).toBeGreaterThanOrEqual(400);
    for (const who of ['buyer', 'maker', 'arbiter', 'person'] as const) await net.as(who, 'GET', '/v1/home');
    expect((await net.call('GET', '/v1/home')).status).toBe(401);
  });

  it('admits a provider whose first password only serves to choose another one', async () => {
    const email = 'desk@harbour.example';
    const admitted = await net.as('operator', 'POST', '/v1/platform/organisations', {
      organisation: { name: 'Harbour Markets', kind: 'maker', country: 'NL' },
      person: { name: 'Test Trader', email, password: 'given-out-by-phone' },
    });
    expect(admitted).toMatchObject({ kind: 'maker', status: 'active' });
    const { token, user } = await net.login(email, 'given-out-by-phone');
    expect(user.mustChoosePassword).toBe(true);
    const early = await net.call('GET', '/v1/home', { token });
    expect([early.status, early.body.error.code]).toEqual([403, 'OWN_PASSWORD_REQUIRED']);
    const chosen = await net.call('POST', '/v1/auth/password', {
      token,
      body: { current: 'given-out-by-phone', password: 'known-to-the-trader-only' },
    });
    expect(chosen.status, JSON.stringify(chosen.body)).toBeLessThan(300);
    const { token: own } = await net.login(email, 'known-to-the-trader-only');
    expect((await net.call('GET', '/v1/home', { token: own })).status).toBe(200);
    expect(
      (
        await net.refused('operator', 'POST', '/v1/platform/organisations', {
          organisation: { name: 'Some Company', kind: 'company', country: 'NL' },
          person: { name: 'Test Trader', email: 'other@harbour.example', password: 'given-out-by-phone' },
        })
      ).status,
    ).toBe(400);
  });

  it('lets another wallet administer the contracts, and says what that wallet has to do', async () => {
    const { chain } = net;
    const admin = chain.newWallet();
    const adminRole = `0x${'00'.repeat(32)}`;
    await chain.send('fx', 'grantRole', [adminRole, admin.address]);
    await chain.send('fx', 'renounceRole', [adminRole, chain.info.operator]);
    try {
      const refused = await net.refused('operator', 'POST', '/v1/platform/organisations', {
        organisation: { name: 'Tidewater Exchange', kind: 'maker', country: 'NL' },
        person: { name: 'Test Trader', email: 'desk@tidewater.example', password: 'given-out-by-phone' },
      });
      const rows = await net.as('operator', 'GET', '/v1/platform/organisations?kind=maker');
      const waiting = rows.find((row: Json) => row.name === 'Tidewater Exchange');
      expect(waiting.status).toBe('review');
      expect(refused.status).toBe(409);
      expect(refused.message).toContain(`MAKER_ROLE on ${chain.info.contracts.fx} to ${waiting.account}`);

      await chain.send('fx', 'grantRole', [roleId('MAKER_ROLE'), waiting.account], admin.privateKey);
      const url = `/v1/platform/organisations/${waiting.id}/status`;
      expect((await net.as('operator', 'POST', url, { status: 'active' })).status).toBe('active');
    } finally {
      await chain.send('fx', 'grantRole', [adminRole, chain.info.operator], admin.privateKey);
    }
  });

  it('stops a suspended organisation from preparing anything', async () => {
    const status = (value: string) =>
      net.as('operator', 'POST', `/v1/platform/organisations/${net.ids.outsider}/status`, { status: value });
    await status('suspended');
    expect(
      (
        await net.refused('outsider', 'POST', '/v1/payments', {
          to: { address: courier, name: 'Bann' },
          amount: M,
          currency: 'USD',
        })
      ).status,
    ).toBeGreaterThanOrEqual(401);
    await status('active');
    await net.as('outsider', 'GET', '/v1/balances');
  });
});

describe('reading the chain', () => {
  it('a second time from the first block books nothing twice', async () => {
    const snapshot = async () => {
      const [entries, receipts] = await Promise.all([
        net.db.query(
          'SELECT org_id, currency, amount, kind, counterparty, tx_hash, log_index FROM ledger_entries ORDER BY block_number, log_index, amount, org_id',
        ),
        net.db.query(
          'SELECT receipt_id, amount, fee, payer, payee, block_number FROM receipts ORDER BY number',
        ),
      ]);
      return { entries: entries.rows, receipts: receipts.rows };
    };
    const before = await snapshot();
    expect(before.receipts.length).toBeGreaterThan(3);
    const position = await net.services.indexer.position();
    await net.db.query(`UPDATE settings SET value = '0' WHERE key = 'indexer:31337'`);
    await net.services.indexer.sync();
    expect(await net.services.indexer.position()).toBeGreaterThanOrEqual(position);
    expect(await snapshot()).toEqual(before);
  });

  it('stops when a block it has read is no longer there, and says why', async () => {
    const { keeper, indexer } = net.services;
    const write = (value: string) =>
      net.db.query(`UPDATE settings SET value = $1 WHERE key = 'indexer:31337'`, [value]);
    await indexer.sync();
    const { value } = (
      await net.db.query<{ value: string }>(`SELECT value FROM settings WHERE key = 'indexer:31337'`)
    ).rows[0]!;
    expect(value).toMatch(/^\d+:0x[0-9a-f]{64}$/);

    await write(`${value.split(':')[0]}:0x${'1'.repeat(64)}`);
    expect((await keeper.runOnce()).errors).toEqual({
      'read the chain': expect.stringContaining('docker compose down --volumes'),
    });
    expect(await net.call('GET', '/v1/stats')).toMatchObject({
      status: 503,
      body: { error: { code: 'CHAIN_CHANGED' } },
    });
    expect((await net.call('GET', '/health')).body).toMatchObject({
      status: 'degraded',
      problem: expect.stringContaining('lost its last blocks'),
    });
    await expect(net.chain.mint('USD', net.accounts.buyer!, 1)).rejects.toThrow(/lost its last blocks/);

    await write(value);
    await indexer.sync();
    expect((await net.call('GET', '/v1/stats')).status).toBe(200);
  });
});

describe('the demo payment on the home page', () => {
  it('runs invoice, approval, exchange, payment and receipt for real', async () => {
    const { status, body } = await net.call('POST', '/v1/demo/payment');
    expect(status, JSON.stringify(body)).toBe(200);
    expect(body).toMatchObject({
      from: { country: 'IE' },
      to: { country: 'MX' },
      receipt: { check: { issued: true } },
    });
    expect(body.payment.received).toBe(body.invoice.amount);
    expect(body.payment.spreadBps).toBeLessThan(100);
    const again = await net.call('POST', '/v1/demo/payment');
    expect(again.body.invoice.number).not.toBe(body.invoice.number);
  });
});

describe('an installation', () => {
  it('describes itself, and is healthy', async () => {
    const health = await net.call('GET', '/health');
    expect(health).toMatchObject({ status: 200, body: { status: 'ok' } });
    const { body: meta } = await net.call('GET', '/v1/meta');
    expect(meta.coins).toHaveLength(6);
    expect(meta.network.demo).toBe(true);
    const stats = await net.call('GET', '/v1/stats');
    expect(stats.body.payments).toBeGreaterThan(3);
    const docs = await net.call('GET', '/docs/json');
    expect(Object.keys(docs.body.paths).length).toBeGreaterThan(80);
    const { rows } = await net.db.query<{ TimeZone: string }>('SHOW TIME ZONE');
    expect(Object.values(rows[0]!)[0]).toBe('UTC');
  });

  it('keeps payment links and searches out of its log', () => {
    expect(loggable('/v1/pay/kT3-secret_Token/e-invoice?as=ubl')).toBe('/v1/pay/...');
    expect(loggable('/v1/x402/invoices/kT3-secret_Token')).toBe('/v1/x402/invoices/...');
    expect(loggable('/v1/directory?query=Some%20Name')).toBe('/v1/directory');
    expect(loggable('/v1/payments/preview')).toBe('/v1/payments/preview');
  });
});
