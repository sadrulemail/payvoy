import { DEMO_WATCH_LIST, receiptIdOf, type Hex } from '@payvoy/core';
import { createTestClient, http } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prepareWithdrawal, sendWithdrawal } from '../src/scripts/leave.js';
import { createTestNetwork, DAY, M, type Json, type TestNetwork } from './helpers.js';

let net: TestNetwork;
beforeAll(async () => {
  net = await createTestNetwork();
});
afterAll(() => net.close());

const stranger = '0x4b5ea1a4d6c1c3a2f6a9d1f0e2b7c8d9e0f1a2b3' as Hex;

describe('paying a new address', () => {
  let order: Json;

  it('says what it costs, who has to approve, and that the address is new', async () => {
    const preview = await net.as('member', 'POST', '/v1/payments/preview', {
      to: { address: stranger, name: 'Harbour Freight Agents' },
      amount: 500 * M,
      currency: 'USD',
    });
    expect(preview).toMatchObject({ fee: 0.5 * M, cost: 500.5 * M, enough: true, conversion: null });
    // 500 dollars take one approval, a new address one more.
    expect(preview.approvals.needed).toBe(2);
    const onChain = await net.chain.read<bigint>({ account: net.accounts.buyer }, 'approvalsFor', [
      net.chain.coin('USD').address,
      BigInt(500 * M),
      stranger,
    ]);
    expect(Number(onChain)).toBe(preview.approvals.needed);
  });

  it('does nothing until enough people approved', async () => {
    order = await net.as('member', 'POST', '/v1/payments', {
      to: { address: stranger, name: 'Harbour Freight Agents' },
      amount: 500 * M,
      currency: 'USD',
      remittance: 'Booking 7741',
    });
    expect(order).toMatchObject({ status: 'awaiting_approval', approvals: { given: 0, needed: 2 } });
    expect(
      (await net.refused('member', 'POST', `/v1/orders/${order.id}/approve`, { method: 'hosted' })).status,
    ).toBe(403);
    const once = await net.approve(order, 'buyer');
    expect(once).toMatchObject({ status: 'awaiting_approval', approvals: { given: 1, needed: 2 } });
    expect(
      (await net.refused('buyer', 'POST', `/v1/orders/${order.id}/approve`, { method: 'hosted' })).status,
    ).toBe(409);
    expect(await net.chain.balance('USD', stranger)).toBe(0);
  });

  it('pays with the last approval, and issues a receipt anyone can check', async () => {
    const before = await net.balance('buyer', 'USD');
    const done = await net.approve(order, 'approver');
    expect(done.status).toBe('done');
    expect(await net.chain.balance('USD', stranger)).toBe(500 * M);
    expect(before - (await net.balance('buyer', 'USD'))).toBe(500.5 * M);

    const [receipt] = await net.as('buyer', 'GET', '/v1/receipts?direction=out');
    expect(receipt).toMatchObject({ amount: 500 * M, fee: 0.5 * M, counterparty: 'Harbour Freight Agents' });
    expect(done.receipt).toMatchObject({ receiptId: receipt.receiptId, amount: 500 * M, currency: 'USD' });
    const open = await net.call('GET', `/v1/receipts/${receipt.receiptId}`);
    expect(open.body.check).toMatchObject({
      issued: true,
      matchesId: true,
      blockNumber: receipt.blockNumber,
    });
    expect(JSON.stringify(open.body)).not.toContain('Harbour Freight');

    const data = { ...receipt, paidAt: Date.parse(receipt.paidAt) / 1000 };
    expect(receiptIdOf(net.chain.info.chainId, net.chain.info.contracts.settlement, data)).toBe(
      receipt.receiptId,
    );
    const forged = await net.call('POST', '/v1/receipts/check', {
      body: {
        payer: data.payer,
        payee: data.payee,
        token: data.token,
        amount: data.amount + 1,
        fee: data.fee,
        invoiceId: data.invoiceId,
        memo: data.memo,
        paidAt: data.paidAt,
        number: data.number,
        receiptId: data.receiptId,
      },
    });
    expect(forged.body).toMatchObject({
      issued: false,
      matchesId: false,
      blockNumber: null,
      currency: 'USD',
    });
    const { payer, payee, amount, fee, invoiceId, memo, paidAt, number } = data;
    const madeUp = await net.call('POST', '/v1/receipts/check', {
      body: { payer, payee, amount, fee, invoiceId, memo, paidAt, number, token: payee },
    });
    expect(madeUp.body).toMatchObject({ issued: false, currency: null });
  });

  it('keeps books that add up to the balance on the chain', async () => {
    await net.booksMatch('buyer');
    const entries = await net.as('buyer', 'GET', '/v1/entries?currency=USD');
    expect(entries.map((entry: Json) => [entry.kind, entry.amount])).toEqual([
      ['payment', -500 * M],
      ['fee', -0.5 * M],
      ['deposit', 100_000 * M],
    ]);
    expect(entries[0]).toMatchObject({ details: 'Booking 7741', orderId: order.id });
  });
});

describe('approval rules', () => {
  it('cannot be dodged by cutting a payment into pieces', async () => {
    const payeeId = await net.knownPayee({ name: 'Slieve Packaging', address: `0x${'ab'.repeat(20)}` });
    const needs = async (amount: number) =>
      (await net.as('member', 'POST', '/v1/payments/preview', { payeeId, amount, currency: 'USD' })).approvals
        .needed;
    expect(await needs(900 * M)).toBe(1);
    const first = await net.as('member', 'POST', '/v1/payments', {
      payeeId,
      amount: 900 * M,
      currency: 'USD',
    });
    expect((await net.approve(first, 'approver')).status).toBe('done');
    // 900 are gone today, so another 200 pass the limit of 1,000 a day.
    expect(await needs(99 * M)).toBe(1);
    expect(await needs(200 * M)).toBe(2);
    await net.travel(DAY);
    expect(await needs(200 * M)).toBe(1);
  });

  it('asks for the most approvals when there is no fresh price', async () => {
    const payeeId = await net.knownPayee({ name: 'Dollymount Print', address: `0x${'ac'.repeat(20)}` });
    await net.travel(2 * DAY, { staleRates: true });
    const { approvals } = await net.as('member', 'POST', '/v1/payments/preview', {
      payeeId,
      amount: 10 * M,
      currency: 'USD',
    });
    expect(approvals.needed).toBe(2);
    await net.services.fx.updateRates({ force: true });
    await net.services.indexer.sync();
  });

  it('are enforced by the contract, whatever the server says', async () => {
    const payeeId = await net.knownPayee({ name: 'Fastnet Cable', address: `0x${'ad'.repeat(20)}` });
    const order = await net.as('member', 'POST', '/v1/payments', {
      payeeId,
      amount: 5_000 * M,
      currency: 'USD',
    });
    expect(order.approvals.needed).toBe(2);
    // A tampered database that claims one approval is enough.
    await net.db.query('UPDATE orders SET approvals_needed = 1 WHERE id = $1', [order.id]);
    const answer = await net.call('POST', `/v1/orders/${order.id}/approve`, {
      token: net.tokens.buyer,
      body: { method: 'hosted' },
    });
    expect(answer.body.status ?? answer.body.error.code).not.toBe('done');
    expect(await net.chain.balance('USD', `0x${'ad'.repeat(20)}`)).toBe(0);
  });
});

describe('paying in another currency', () => {
  it('converts, pays and issues the receipt in one transaction', async () => {
    const payeeId = await net.knownPayee({ name: 'Ocotillo Metalworks SA de CV', orgId: net.ids.supplier });
    const preview = await net.as('member', 'POST', '/v1/payments/preview', {
      payeeId,
      amount: 40_000 * M,
      currency: 'MXN',
      funding: 'EUR',
    });
    expect(preview.conversion).toMatchObject({ provider: 'Test Liquidity' });
    expect(preview.maxSpend).toBeGreaterThan(preview.cost);
    const eur = await net.balance('buyer', 'EUR');
    const order = await net.as('member', 'POST', '/v1/payments', {
      payeeId,
      amount: 40_000 * M,
      currency: 'MXN',
      funding: 'EUR',
    });
    const done = await net.approve(order, 'buyer', 'approver');
    expect(done.status).toBe('done');
    expect(await net.balance('supplier', 'MXN')).toBe(40_000 * M);
    expect(await net.balance('buyer', 'MXN')).toBe(0);
    const spent = eur - (await net.balance('buyer', 'EUR'));
    expect(spent).toBeLessThanOrEqual(preview.maxSpend);
    const [trade] = await net.as('buyer', 'GET', '/v1/conversions');
    expect(trade).toMatchObject({ reason: 'payment', sell: { currency: 'EUR', amount: spent } });
    await net.booksMatch('buyer');
    await net.booksMatch('supplier');
  });

  it('converts a balance on request', async () => {
    const order = await net.as('member', 'POST', '/v1/conversions', {
      sell: 'EUR',
      buy: 'USD',
      sellAmount: 500 * M,
    });
    expect(order.warnings).toEqual([]);
    const again = await net.as('member', 'POST', '/v1/conversions', {
      sell: 'EUR',
      buy: 'USD',
      sellAmount: 501 * M,
    });
    expect(again.warnings).toEqual([
      expect.stringContaining(`${order.reference} exchanges EUR into USD too`),
    ]);
    await net.as('member', 'POST', `/v1/orders/${again.id}/cancel`);
    const usd = await net.balance('buyer', 'USD');
    await net.approve(order, 'buyer');
    expect((await net.balance('buyer', 'USD')) - usd).toBeGreaterThan(500 * M);
    await net.booksMatch('buyer');
  });

  it('gives as much as it takes for a certain amount to arrive', async () => {
    const wanted = { sell: 'EUR', buy: 'BRL', buyAmount: 1_000 * M };
    const { body: preview } = await net.call('POST', '/v1/fx/preview', { body: wanted });
    expect(preview.offers[0].buyAmount).toBe(1_000 * M);
    expect(preview.minBuyAmount).toBe(1_000 * M);
    expect(preview.sellAmount).toBeGreaterThan(preview.offers[0].sellAmount);

    const order = await net.as('member', 'POST', '/v1/conversions', wanted);
    expect(order.message).toMatchObject({ sellAmount: preview.sellAmount, minBuyAmount: 1_000 * M });
    const [eur, brl] = [await net.balance('buyer', 'EUR'), await net.balance('buyer', 'BRL')];
    await net.approve(order, 'buyer');
    expect(eur - (await net.balance('buyer', 'EUR'))).toBe(preview.sellAmount);
    expect((await net.balance('buyer', 'BRL')) - brl).toBeGreaterThanOrEqual(1_000 * M);

    const both = await net.refused('member', 'POST', '/v1/conversions', { ...wanted, sellAmount: 5 * M });
    expect(both.status).toBe(400);
    const tooMuch = await net.refused('member', 'POST', '/v1/conversions', {
      ...wanted,
      buyAmount: 900_000 * M,
    });
    expect(tooMuch.message).toMatch(/This takes .* EUR, and the account holds|No liquidity provider/);
  });
});

describe('orders that do not go straight through', () => {
  it('waits for a planned day', async () => {
    const payeeId = await net.knownPayee({ name: 'Rathlin Audio', address: `0x${'ae'.repeat(20)}` });
    const order = await net.as('member', 'POST', '/v1/payments', {
      payeeId,
      amount: 100 * M,
      currency: 'USD',
      funding: 'EUR',
      executeOn: net.today(3),
    });
    const approved = await net.approve(order, 'approver');
    expect(approved.status).toBe('scheduled');
    // Spoken for is the euro balance it is paid from, not the dollars that arrive.
    const { accounts } = await net.as('buyer', 'GET', '/v1/balances');
    const planned = (currency: string) => accounts.find((entry: Json) => entry.currency === currency).planned;
    expect(planned('EUR')).toBe(approved.message.maxSpend);
    expect(planned('USD')).toBe(0);
    await net.services.keeper.runOnce();
    expect(await net.chain.balance('USD', `0x${'ae'.repeat(20)}`)).toBe(0);
    await net.travel(3 * DAY);
    const run = await net.services.keeper.runOnce();
    expect(run.errors).toEqual({});
    expect(await net.chain.balance('USD', `0x${'ae'.repeat(20)}`)).toBe(100 * M);
    expect((await net.as('buyer', 'GET', `/v1/orders/${order.id}`)).status).toBe('done');
  });

  it('can be turned down, and says why', async () => {
    const order = await net.as('member', 'POST', '/v1/payments', {
      to: { address: `0x${'af'.repeat(20)}`, name: 'Wrong Company' },
      amount: 100 * M,
      currency: 'USD',
    });
    const rejected = await net.as('approver', 'POST', `/v1/orders/${order.id}/reject`, {
      reason: 'Never heard of them',
    });
    expect(rejected).toMatchObject({ status: 'rejected', error: 'Never heard of them' });
    expect(
      (await net.refused('buyer', 'POST', `/v1/orders/${order.id}/approve`, { method: 'hosted' })).status,
    ).toBe(409);
  });

  it('needs a stop on the chain once signatures exist', async () => {
    const payeeId = await net.knownPayee({ name: 'Mizen Boats', address: `0x${'ba'.repeat(20)}` });
    const order = await net.as('member', 'POST', '/v1/payments', {
      payeeId,
      amount: 100 * M,
      currency: 'USD',
      executeOn: net.today(4),
    });
    await net.approve(order, 'buyer');
    const { stop } = await net.as('buyer', 'POST', `/v1/orders/${order.id}/cancel`);
    await net.approve(stop, 'approver');
    expect((await net.as('buyer', 'GET', `/v1/orders/${order.id}`)).status).toBe('cancelled');
    const hash = (await net.as('buyer', 'GET', `/v1/orders/${order.id}`)).hash;
    expect(await net.chain.read<boolean>({ account: net.accounts.buyer }, 'isOrderUsed', [hash])).toBe(true);
    await net.travel(5 * DAY);
    await net.services.keeper.runOnce();
    expect(await net.chain.balance('USD', `0x${'ba'.repeat(20)}`)).toBe(0);
  });

  it('refuses fields it does not know, so that a typing mistake cannot change what an order does', async () => {
    const payment = { to: { address: stranger, name: 'Harbour Freight Agents' }, amount: M, currency: 'USD' };
    // "payOn" is the name pay runs use. Ignoring it would send the money at once.
    const answer = await net.call('POST', '/v1/payments', {
      token: net.tokens.member,
      body: { ...payment, payOn: net.today(5) },
    });
    expect(answer.status).toBe(400);
    expect(JSON.stringify(answer.body.error.details)).toContain('payOn');
  });

  it('gives a clear answer when the money is not there', async () => {
    const answer = await net.refused('member', 'POST', '/v1/payments', {
      to: { address: stranger, name: 'Harbour Freight Agents' },
      amount: 5_000_000 * M,
      currency: 'USD',
    });
    expect(answer.status).toBe(409);
    expect(answer.message).toMatch(/holds/);
  });

  it('stops all money when one approver freezes the account, and loses no order over it', async () => {
    const pay = (executeOn?: string) =>
      net.as('member', 'POST', '/v1/payments', {
        to: { address: stranger, name: 'Harbour Freight Agents' },
        amount: 10 * M,
        currency: 'USD',
        ...(executeOn ? { executeOn } : {}),
      });
    const status = async (order: Json) => (await net.as('member', 'GET', `/v1/orders/${order.id}`)).status;
    const planned = await pay(net.today(2));
    await net.approve(planned, 'buyer', 'approver');
    expect(await status(planned)).toBe('scheduled');
    const open = await pay();
    await net.approve(open, 'buyer');

    const freeze = await net.as('approver', 'POST', '/v1/account/freeze', { frozen: true });
    expect((await net.approve(freeze, 'approver')).status).toBe('done');
    const refusal = await net.refused('approver', 'POST', `/v1/orders/${open.id}/approve`, {
      method: 'hosted',
    });
    expect(refusal.message).toMatch(/frozen/);
    expect(await status(open)).toBe('awaiting_approval');
    await net.travel(3 * DAY);
    await net.services.keeper.runOnce();
    expect(await status(planned)).toBe('scheduled');

    const thaw = await net.as('buyer', 'POST', '/v1/account/freeze', { frozen: false });
    expect((await net.approve(thaw, 'buyer')).status).toBe('done');
    await net.services.keeper.runOnce();
    expect(await status(planned)).toBe('done');
    expect((await net.approve(open, 'approver')).status).toBe('done');
  });

  it('keeps an order whose last approval and the emergency stop came at the same moment', async () => {
    const order = await net.as('member', 'POST', '/v1/payments', {
      to: { address: stranger, name: 'Harbour Freight Agents' },
      amount: 10 * M,
      currency: 'USD',
    });
    const freeze = await net.as('approver', 'POST', '/v1/account/freeze', { frozen: true });
    await net.approve(freeze, 'approver');
    // Payvoy has not read the freeze yet when the approval arrives; the contract knows it already.
    await net.db.query('UPDATE organizations SET frozen = false WHERE id = $1', [net.ids.buyer]);
    const needed = order.approvals.needed > 1 ? (['buyer', 'approver'] as const) : (['buyer'] as const);
    expect((await net.approve(order, ...needed)).status).toBe('scheduled');
    await net.db.query('UPDATE organizations SET frozen = true WHERE id = $1', [net.ids.buyer]);
    const thaw = await net.as('buyer', 'POST', '/v1/account/freeze', { frozen: false });
    await net.approve(thaw, 'buyer');
    await net.services.keeper.runOnce();
    expect((await net.as('member', 'GET', `/v1/orders/${order.id}`)).status).toBe('done');
  });
});

describe('looking at an address before paying it', () => {
  it('catches typing errors, copies of a known address, and contracts that cannot pay out', async () => {
    const check = (address: string, name = 'Somebody') =>
      net.as('member', 'POST', '/v1/payees/check', { address, name });
    const typo = await check('0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD'.replace('5aAe', '5aae'));
    expect(typo.problems.join()).toMatch(/character is wrong/);
    // Same first and last characters as a payee already in use: the usual poisoning trick.
    const known = `0x${'ab'.repeat(20)}`;
    const copy = `${known.slice(0, 8)}${'0'.repeat(28)}${known.slice(-6)}`;
    const lookalike = await check(copy);
    expect([...lookalike.problems, ...lookalike.warnings].join()).toMatch(/Slieve Packaging/);
    const coin = await check(net.chain.coin('USD').address);
    expect(coin.problems.length).toBeGreaterThan(0);
    const member = await check(net.accounts.supplier, 'Ocotillo Metalworks');
    expect(member.customer).toMatchObject({ name: 'Ocotillo Metalworks SA de CV' });
    const wrongName = await check(net.accounts.supplier, 'Completely Different Company');
    expect(wrongName.warnings.join()).toMatch(/belongs to Ocotillo Metalworks SA de CV, not to Completely/);
  });

  it('refuses a blocked address, and the contract refuses it too', async () => {
    const bad = `0x${'bd'.repeat(20)}` as Hex;
    await net.as('operator', 'POST', '/v1/platform/blocked-addresses', {
      address: bad,
      blocked: true,
      reason: 'Test list',
    });
    const check = await net.as('member', 'POST', '/v1/payees/check', { address: bad, name: 'Blocked' });
    expect(check.problems.join()).toMatch(/blocked/i);
    expect(
      (
        await net.refused('member', 'POST', '/v1/payments', {
          to: { address: bad, name: 'Blocked' },
          amount: M,
          currency: 'USD',
        })
      ).status,
    ).toBeGreaterThanOrEqual(400);
    expect(
      (
        await net.refused('outsider', 'POST', '/v1/platform/blocked-addresses', {
          address: bad,
          blocked: false,
          reason: 'Because I say so',
        })
      ).status,
    ).toBe(403);
  });
});

describe('the name on a payment', () => {
  const address = `0x${'4e'.repeat(20)}` as Hex;
  const amount = 12 * M;
  const pay = (body: object) =>
    net.as('member', 'POST', '/v1/payments/preview', { amount, currency: 'USD', ...body });
  let id: string;

  beforeAll(async () => {
    id = await net.knownPayee({ name: 'Rathlin Print Works', address });
  });

  it('is the one in the address book, and approvers hear about another one', async () => {
    const typed = { to: { address, name: 'Slieve Packaging' }, amount, currency: 'USD' };
    const warning =
      'In your address book this address belongs to Rathlin Print Works, not to Slieve Packaging.';
    const order = await net.as('member', 'POST', '/v1/payments', typed);
    expect(order).toMatchObject({ title: 'Pay Rathlin Print Works', warnings: [warning] });
    await net.as('member', 'POST', `/v1/orders/${order.id}/cancel`);
    // A little different is the same: people do not type legal forms.
    expect((await pay({ to: { address, name: 'Rathlin Print' } })).warnings).toEqual([]);

    const bill = await net.as('member', 'POST', '/v1/bills', {
      supplierName: 'Slieve Packaging',
      address,
      number: 'RP-1',
      currency: 'USD',
      amount,
      issuedOn: net.today(0),
      dueOn: net.today(10),
    });
    expect(bill.warnings.join()).toContain(warning);
    const many = await net.as('member', 'POST', '/v1/runs/batch', {
      title: 'A list',
      funding: 'USD',
      lines: [
        { name: 'Slieve Packaging', address, currency: 'USD', amount: M },
        { name: 'Rathlin Print Works', address, currency: 'USD', amount: 2 * M },
      ],
    });
    const run = await net.as('member', 'POST', `/v1/runs/${many.id}/submit`);
    expect(run.order.warnings).toEqual([`Slieve Packaging: ${warning}`]);
    await net.as('member', 'POST', `/v1/orders/${run.order.id}/cancel`);
  });

  it('is suspicious when it is a known one with a new address', async () => {
    const moved = { name: 'Rathlin Print Works Ltd', address: `0x${'6b'.repeat(20)}` };
    const warning = /^You know Rathlin Print Works by another payment address\./;
    const found = [expect.stringMatching(warning), expect.stringMatching(/^Nobody on Payvoy has paid/)];
    expect((await pay({ to: moved })).warnings).toEqual(found);
    expect((await net.as('member', 'POST', '/v1/payees/check', moved)).warnings).toEqual(found);

    // Whoever was paid at a wallet so far, and signs up now, may be somebody else with the same name.
    const name = 'Outside Trading';
    const wallet = await net.knownPayee({ name, address: `0x${'6c'.repeat(20)}`, country: 'GB' });
    const { payAddress } = await net.as('outsider', 'POST', '/v1/invoices', {
      customer: { name: 'Blackwater Tools Ltd', country: 'IE' },
      currency: 'EUR',
      dueOn: net.today(20),
      lines: [{ description: 'Brackets', quantity: 1, unitPrice: 5 * M, taxRate: 0 }],
    });
    const check = async () =>
      (await net.as('member', 'POST', '/v1/payees/check', { name, address: payAddress })).warnings;
    expect(await check()).toEqual([expect.stringMatching(/^You know Outside Trading by another payment/)]);
    // The customer the address book means may do so: each invoice brings an address of its own.
    await net.approve({ id: (await net.as('member', 'DELETE', `/v1/payees/${wallet}`)).orderId }, 'buyer');
    await net.knownPayee({ name, orgId: net.ids.outsider });
    expect(await check()).toEqual([]);
  });

  it('comes from one place only', async () => {
    const bill = { supplierName: 'Rathlin Print Works', address, number: 'RP-2', currency: 'USD', amount };
    const { id: billId } = await net.as('member', 'POST', '/v1/bills', {
      ...bill,
      issuedOn: net.today(0),
      dueOn: net.today(10),
    });
    const refused = async (body: object) =>
      (await net.refused('member', 'POST', '/v1/payments', body)).message as string;
    const to = { address: stranger, name: 'Harbour Freight Agents' };
    // Otherwise the checks could look at one address while the money goes to another.
    expect(await refused({ billId, to })).toMatch(/^Say once who gets the money/);
    expect(await refused({ payeeId: id, to, amount, currency: 'USD' })).toMatch(/^Say once/);
    expect(await refused({ amount, currency: 'USD' })).toMatch(/^Say once/);
    expect(await refused({ billId, amount: 5 * amount })).toMatch(/^This bill asks for 12.00 USD/);
    expect((await net.as('member', 'POST', '/v1/payments/preview', { billId, amount })).amount).toBe(amount);
    const line = { name: 'Harbour Freight Agents', address: stranger, currency: 'USD', amount: M };
    const list = { title: 'A list', funding: 'USD', lines: [{ ...line, payeeId: id }] };
    expect((await net.refused('member', 'POST', '/v1/runs/batch', list)).message).toMatch(/not the one of/);
    const nobody = crypto.randomUUID();
    const unknown = { ...bill, number: 'RP-3', payeeId: nobody, issuedOn: net.today(0), dueOn: net.today(9) };
    expect((await net.refused('member', 'POST', '/v1/bills', unknown)).status).toBe(404);
  });

  it('can be corrected by anyone, but replaced only by an administrator, and not in secret', async () => {
    const rename = (who: 'member' | 'buyer', name: string) =>
      net.call('PATCH', `/v1/payees/${id}`, { token: net.tokens[who], body: { name } });
    const email = async (body: object) =>
      (await net.as('member', 'PATCH', `/v1/payees/${id}`, body)).email as string | null;
    expect(await email({ email: 'accounts@rathlin.example' })).toBe('accounts@rathlin.example');
    expect(await email({ country: 'GB' })).toBe('accounts@rathlin.example');
    expect(await email({ email: null })).toBe(null);
    expect((await rename('member', 'Rathlin Print Works Ltd')).status).toBe(200);
    expect((await pay({ payeeId: id })).warnings).toEqual([]);
    // Step by step does not work either: the name compared with is the one the administrators confirmed.
    expect((await rename('member', 'Rathlin Print Slieve')).status).toBe(200);
    const secret = await rename('member', 'Slieve Print Packaging');
    expect([secret.status, secret.body.error.message]).toEqual([
      403,
      'This address was confirmed as Rathlin Print Works. Only an administrator can give it another name.',
    ]);

    const renamed = await rename('buyer', 'Causeway Labels');
    expect(renamed.body).toMatchObject({ name: 'Causeway Labels', formerName: 'Rathlin Print Works' });
    const now = await pay({ payeeId: id });
    expect(now.to.name).toBe('Causeway Labels');
    expect(now.warnings.join()).toMatch(/^Until \d+ \w+ this payee was called Rathlin Print Works\.$/);
    const [latest] = await net.as('buyer', 'GET', '/v1/activity');
    expect(latest).toMatchObject({ type: 'payee.changed', data: { change: 'Renamed' } });
    await net.travel(31 * DAY);
    expect((await pay({ payeeId: id })).warnings).toEqual([]);
  });

  it('has to pass the review when it is on a sanctions list, inside and outside the address book', async () => {
    const suspect = { name: DEMO_WATCH_LIST[1]!.name, address: `0x${'5e'.repeat(20)}` as Hex };
    const refused = async (url: string, body: object = {}) => {
      const { status, message } = await net.refused('member', 'POST', url, body);
      return `${status} ${message}`;
    };
    const direct = { to: suspect, amount, currency: 'USD' };
    const first = /^409 .* on a sanctions list\. Add this payee to your address book first/;
    expect(await refused('/v1/payments', direct)).toMatch(first);
    expect(await refused('/v1/withdrawals', { ...suspect, amount, currency: 'USD' })).toMatch(first);
    const { id: list } = await net.as('member', 'POST', '/v1/runs/batch', {
      title: 'A list',
      funding: 'USD',
      lines: [{ ...suspect, currency: 'USD', amount: M }],
    });
    expect(await refused(`/v1/runs/${list}/submit`)).toMatch(first);

    const added = await net.as('member', 'POST', '/v1/payees', { payees: [{ ...suspect, country: 'EE' }] });
    await net.approve({ id: added.orderId }, 'buyer');
    expect(await refused('/v1/payments', direct)).toMatch(/^409 Payvoy is still reviewing/);
    const hits = await net.as('operator', 'GET', '/v1/platform/screening');
    const hit = hits.find((entry: Json) => entry.name === suspect.name && entry.status === 'open');
    await net.as('operator', 'POST', `/v1/platform/screening/${hit.id}`, {
      decision: 'cleared',
      reason: 'Another date of birth.',
    });
    const cleared = await net.as('member', 'POST', '/v1/payments/preview', direct);
    expect(cleared.warnings.join()).not.toMatch(/sanctions/);
    expect(cleared.facts.join()).toMatch(/on a sanctions list \(.*\): not the same\./);
  });
});

describe('paying the same thing twice', () => {
  it('is pointed out to whoever prepares it and to whoever approves it', async () => {
    const payment = {
      to: { address: stranger, name: 'Harbour Freight Agents' },
      amount: 77 * M,
      currency: 'USD',
    };
    const first = await net.as('member', 'POST', '/v1/payments', payment);
    expect(first.warnings).toEqual([]);
    const waiting = await net.as('member', 'POST', '/v1/payments/preview', payment);
    expect(waiting.warnings).toEqual([
      `The same amount for this address is on its way already: ${first.reference}.`,
    ]);
    await net.approve(first, 'buyer', 'approver');
    const second = await net.as('member', 'POST', '/v1/payments', payment);
    expect(second.warnings.join()).toMatch(/^The same amount went to this address on \d+ /);
    expect((await net.as('buyer', 'GET', `/v1/orders/${second.id}`)).warnings).toEqual(second.warnings);
    await net.as('member', 'POST', `/v1/orders/${second.id}/cancel`);
    const other = await net.as('member', 'POST', '/v1/payments/preview', { ...payment, amount: 78 * M });
    expect(other.warnings).toEqual([]);
  });
});

describe('removing a payee', () => {
  const [crates, pallets] = [`0x${'c1'.repeat(20)}`, `0x${'c2'.repeat(20)}`];
  const add = (...payees: Json[]) => net.as('member', 'POST', '/v1/payees', { payees });
  const get = (id: string) => net.as('member', 'GET', `/v1/payees/${id}`);
  const listed = async (id: string) =>
    (await net.as('member', 'GET', '/v1/payees')).some((payee: Json) => payee.id === id);

  it('keeps the entry until the contract has forgotten the address', async () => {
    const { ids, orderId } = await add({ name: 'Crates and More', address: crates, country: 'EE' });
    await net.approve({ id: orderId } as Json, 'buyer');
    expect((await get(ids[0])).standing).not.toBe('unconfirmed');

    const first = await net.as('member', 'DELETE', `/v1/payees/${ids[0]}`);
    expect(await get(ids[0])).toMatchObject({ pendingOrderId: first.orderId, archived: false });
    expect((await net.refused('member', 'DELETE', `/v1/payees/${ids[0]}`)).status).toBe(409);
    await net.as('buyer', 'POST', `/v1/orders/${first.orderId}/reject`, { reason: 'We still need them.' });
    expect(await get(ids[0])).toMatchObject({ pendingOrderId: null, archived: false });
    expect(await listed(ids[0])).toBe(true);

    const second = await net.as('member', 'DELETE', `/v1/payees/${ids[0]}`);
    await net.approve({ id: second.orderId } as Json, 'buyer');
    expect(await get(ids[0])).toMatchObject({ knownFrom: null, archived: true });
    expect(await listed(ids[0])).toBe(false);
  });

  it('can be asked for again after it was turned down', async () => {
    // Very close to the address of the crates above: whoever approves has to see that, each time.
    const added = await add({
      name: 'Lenka Dvořáková',
      address: `${crates!.slice(0, 12)}${'9'.repeat(20)}${crates!.slice(-10)}`,
      country: 'CZ',
    });
    const [id] = added.ids;
    const warnings = async (orderId: string) =>
      (await net.as('buyer', 'GET', `/v1/orders/${orderId}`)).warnings as string[];
    const first = await warnings(added.orderId);
    expect(first).toEqual(expect.arrayContaining([expect.stringMatching(/Looks like the address of/)]));
    const again = () => net.as('member', 'POST', `/v1/payees/${id}/confirm`);
    expect((await net.refused('member', 'POST', `/v1/payees/${id}/confirm`)).status).toBe(409);
    await net.as('buyer', 'POST', `/v1/orders/${added.orderId}/reject`, { reason: 'Call them first.' });
    expect((await get(id)).standing).toBe('unconfirmed');
    const { payee, orderId } = await again();
    expect(payee).toMatchObject({ standing: 'in_approval', pendingOrderId: orderId });
    expect(await warnings(orderId)).toEqual(first);
    await net.approve({ id: orderId }, 'buyer');
    expect((await get(id)).standing).toBe('waiting');
  });

  it('takes back the request to add it, if nobody has approved that yet', async () => {
    const alone = await add({ name: 'Pallets and More', address: pallets, country: 'LV' });
    expect(await net.as('member', 'DELETE', `/v1/payees/${alone.ids[0]}`)).toEqual({ orderId: null });
    const request = await net.as('member', 'GET', `/v1/orders/${alone.orderId}`);
    expect(request).toMatchObject({ status: 'cancelled', error: 'The payee was removed again.' });
    expect(request.history[0]).toMatchObject({ type: 'order.cancelled' });
    expect(await listed(alone.ids[0])).toBe(false);

    const both = await add(
      { name: 'Pallets and More', address: pallets, country: 'LV' },
      { name: 'Straps and More', address: `0x${'c3'.repeat(20)}`, country: 'LV' },
    );
    const refused = await net.refused('member', 'DELETE', `/v1/payees/${both.ids[0]}`);
    expect(refused).toMatchObject({ status: 409 });
    expect(JSON.stringify(refused)).toMatch(/together with others/);
    await net.as('member', 'POST', `/v1/orders/${both.orderId}/cancel`);
  });
});

describe('leaving', () => {
  it('works without this server: a file, two signatures by wallets, and anybody to send them', async () => {
    const { chain, ids, db, services, node } = net;
    const { rows } = await db.query<{ key_enc: string }>(
      `SELECT key_enc FROM signers WHERE org_id = $1 AND kind = 'hosted' AND status = 'active'`,
      [ids.buyer],
    );
    // The keys Payvoy keeps are ordinary wallet keys, so they stand in for the wallets of two people here.
    const wallets = rows.map((row) => privateKeyToAccount(services.vault.decrypt(row.key_enc) as Hex));
    expect(wallets).toHaveLength(2);
    const to = `0x${'ef'.repeat(20)}` as Hex;
    const rpc = node.url;
    const target = { rpc, account: net.accounts.buyer!, to, token: chain.coin('USD').address };
    const { order, amount, approvals } = await prepareWithdrawal({ ...target, amount: '7.25' });
    expect([amount, approvals]).toEqual(['7.25 dUSD', 2]);
    await expect(prepareWithdrawal({ ...target, amount: '999999999' })).rejects.toThrow(/account holds/);

    // What a wallet gets is the file as it is.
    const file = JSON.parse(JSON.stringify(order)) as typeof order;
    const signatures = await Promise.all(wallets.map((wallet) => wallet.signTypedData(file as never)));
    const privateKey = generatePrivateKey();
    const send = (some: Hex[]) => sendWithdrawal({ rpc, order: file, signatures: some, privateKey });
    await expect(send([signatures[0]!])).rejects.toThrow('This needs 2 approvals; 1 was given.');
    const stranger = await privateKeyToAccount(generatePrivateKey()).signTypedData(file as never);
    await expect(send([signatures[0]!, stranger])).rejects.toThrow(/may not approve here/);

    // Without a key of its own the script hands over the finished transaction.
    const ready = await sendWithdrawal({ rpc, order: file, signatures });
    expect(ready).toMatchObject({ to: net.accounts.buyer });
    await createTestClient({ mode: 'anvil', transport: http(rpc) }).setBalance({
      address: privateKeyToAccount(privateKey).address,
      value: 10n ** 18n,
    });
    expect(await send(signatures)).toHaveProperty('hash');
    expect(await chain.balance('USD', to)).toBe(7.25 * M);
    await expect(send(signatures)).rejects.toThrow('This was already carried out or stopped.');
    // Payvoy reads it back like everything else.
    await services.indexer.sync();
    await net.booksMatch('buyer');
  });

  it('takes money out without any Payvoy contract, with every approval the rules know', async () => {
    const exit = `0x${'ce'.repeat(20)}` as Hex;
    const order = await net.as('buyer', 'POST', '/v1/withdrawals', {
      address: exit,
      name: 'Own wallet',
      currency: 'USD',
      amount: 5 * M,
    });
    expect(order.approvals.needed).toBe(2);
    await net.approve(order, 'buyer', 'approver');
    expect(await net.chain.balance('USD', exit)).toBe(5 * M);
    await net.booksMatch('buyer');
  });
});

describe('statements', () => {
  it('come as camt.053 with opening and closing balance', async () => {
    const statement = await net.as(
      'buyer',
      'GET',
      `/v1/statement?currency=USD&from=2027-01-01&to=${net.today()}`,
    );
    expect(statement.closing).toBe(await net.balance('buyer', 'USD'));
    const file = await net.call(
      'GET',
      `/v1/statement.camt053?currency=USD&from=2027-01-01&to=${net.today()}`,
      {
        token: net.tokens.buyer,
      },
    );
    expect(file.headers['content-type']).toContain('xml');
    expect(file.body).toContain('camt.053');
    expect(file.body).toContain('Booking 7741');
    const csv = await net.call('GET', '/v1/entries.csv', { token: net.tokens.buyer });
    expect(csv.body.split('\n')[0]).toContain('counterparty');
  });
});
