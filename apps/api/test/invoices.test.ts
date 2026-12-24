import {
  checkDisclosure,
  decodeHeader,
  encodeHeader,
  invoiceIdOf,
  TRANSFER_TYPES,
  X402_HEADERS,
  type Hex,
  type PaymentPayload,
  type PaymentRequired,
  type SettlementResponse,
} from '@payvoy/core';
import { randomBytes } from 'node:crypto';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestNetwork, DAY, M, type Json, type TestNetwork } from './helpers.js';

let net: TestNetwork;
beforeAll(async () => {
  net = await createTestNetwork();
});
afterAll(() => net.close());

const walkIn = { name: 'Walk-in Customer GmbH', country: 'DE' };
const invoice = (change: object = {}) => ({
  customer: walkIn,
  currency: 'USD',
  dueOn: net.today(30),
  lines: [{ description: 'Calibration', quantity: 2, unitPrice: 600 * M, taxRate: 0 }],
  taxTreatment: 'export',
  ...change,
});
const issue = (change: object = {}): Promise<Json> =>
  net.as('supplier', 'POST', '/v1/invoices', invoice(change));
const page = async (token: string): Promise<Json> => (await net.call('GET', `/v1/pay/${token}`)).body;

/** Somebody without a Payvoy account, with money in an ordinary wallet. */
async function outsideWallet(amount: number, currency: 'USD' | 'EUR' = 'USD') {
  const key = generatePrivateKey();
  const { address } = privateKeyToAccount(key);
  await net.node.rpc('anvil_setBalance', [address, '0xde0b6b3a7640000']);
  await net.chain.mint(currency, address.toLowerCase() as Hex, amount);
  return {
    address: address.toLowerCase() as Hex,
    key,
    send: (to: Hex, micro: number) =>
      net.chain.send({ coin: currency }, 'transfer', [to, BigInt(micro)], key),
  };
}

describe('issuing an invoice', () => {
  it('numbers invoices without gaps and puts only a fingerprint on the chain', async () => {
    const first = await issue();
    const second = await issue();
    expect([first.number, second.number]).toEqual(['INV-2027-0001', 'INV-2027-0002']);
    expect(first).toMatchObject({ status: 'open', amount: 1_200 * M, dueNow: 1_200 * M });
    const onChain = await net.chain.read<Json>('settlement', 'getInvoice', [first.invoiceId]);
    expect(String(onChain.documentHash ?? onChain.terms?.documentHash)).toBe(first.documentHash);
    const events = await net.services.db.query('SELECT args FROM chain_events');
    expect(JSON.stringify(events.rows)).not.toMatch(/Walk-in|Calibration/);
    expect(
      (await net.refused('supplier', 'POST', '/v1/invoices', invoice({ number: 'INV-2027-0001' }))).status,
    ).toBe(409);
  });

  it('refuses what would not be a valid invoice', async () => {
    const wrong: [string, object][] = [
      ['tax on a tax-free sale', { lines: [{ description: 'x', quantity: 1, unitPrice: M, taxRate: 21 }] }],
      ['due before today', { dueOn: net.today(-1) }],
      ['nothing to pay', { lines: [{ description: 'x', quantity: 1, unitPrice: 0, taxRate: 0 }] }],
      ['a discount after the due date', { discount: { percent: 2, until: net.today(40) } }],
      ['its own account as customer', { customer: undefined, customerOrgId: net.ids.supplier }],
      ['no customer', { customer: undefined }],
    ];
    for (const [what, change] of wrong) {
      expect((await net.refused('supplier', 'POST', '/v1/invoices', invoice(change))).status, what).toBe(400);
    }
    expect((await net.refused('viewer', 'POST', '/v1/invoices', invoice())).status).toBe(403);
    expect((await issue()).number).toBe('INV-2027-0003');
  });

  it('works out tax per rate, to the cent', async () => {
    const { document } = await net.as('supplier', 'POST', '/v1/invoices/preview', {
      ...invoice({ taxTreatment: 'standard' }),
      lines: [
        { description: 'A', quantity: 3, unitPrice: 33.33 * M, taxRate: 23 },
        { description: 'B', quantity: 1, unitPrice: 10 * M, taxRate: 9 },
      ],
    });
    expect(document.totals).toMatchObject({ net: 109_990_000, tax: 23_900_000, total: 133_890_000 });
  });

  it('shows some fields and proves them, without giving the rest away', async () => {
    const { id, documentHash } = await issue({ notes: 'Do not tell the bank' });
    const extract = await net.as('supplier', 'POST', `/v1/invoices/${id}/extract`, {
      fields: ['buyer', 'totals', 'dueOn'],
    });
    expect(checkDisclosure(extract, documentHash)).toBe(true);
    expect(JSON.stringify(extract)).toContain('Walk-in');
    expect(JSON.stringify(extract)).not.toMatch(/Do not tell|Calibration/);
    const forged = structuredClone(extract);
    forged.revealed.find((field: Json) => field.path === 'totals').value.total = 9;
    expect(checkDisclosure(forged, documentHash)).toBe(false);

    // The other side has only the extract. The contract tells it, without an account, that the invoice is real.
    const { chainId, settlement, issuer, terms, invoiceId } = extract;
    expect(invoiceIdOf(chainId, settlement, issuer, terms)).toBe(invoiceId);
    const { status, body } = await net.call('GET', `/v1/registered-invoices/${invoiceId}`);
    expect(status).toBe(200);
    expect(body).toMatchObject({ status: 'open', documentHash, amount: terms.amount, paid: 0, issuer });
    expect(body.issuedBlock).toBeGreaterThan(0);
    const unknown = await net.call('GET', `/v1/registered-invoices/0x${'ab'.repeat(32)}`);
    expect(unknown.status).toBe(404);
  });
});

describe('getting paid', () => {
  it('takes a plain transfer to the invoice’s own address, in parts and beyond what is due', async () => {
    const { linkToken, payAddress, invoiceId } = await issue();
    const customer = await outsideWallet(2_000 * M);
    const before = await net.balance('supplier', 'USD');
    await customer.send(payAddress, 500 * M);
    await net.services.keeper.runOnce();
    expect(await page(linkToken)).toMatchObject({ status: 'part_paid', paid: 500 * M, dueNow: 700 * M });
    expect(
      (
        await net.refused(
          'supplier',
          'POST',
          `/v1/invoices/${(await net.as('supplier', 'GET', '/v1/invoices')).find((row: Json) => row.invoiceId === invoiceId).id}/cancel`,
        )
      ).status,
    ).toBe(409);
    await customer.send(payAddress, 750 * M);
    await net.services.keeper.runOnce();
    const paid = await page(linkToken);
    expect(paid).toMatchObject({ status: 'paid', paid: 1_200 * M, dueNow: 0, walletLink: null });
    // 50 too much: it goes to the supplier as well, with a receipt of its own that names the invoice.
    expect(paid.payments.map((entry: Json) => [entry.amount / M, entry.beyond])).toEqual([
      [500, false],
      [700, false],
      [50, true],
    ]);
    // Receiving costs nothing.
    expect((await net.balance('supplier', 'USD')) - before).toBe(1_250 * M);
    await net.booksMatch('supplier');
  });

  it('gives the early payment discount until its last day, and not after', async () => {
    const terms = { discount: { percent: 2, until: net.today(5) } };
    const [early, late] = [await issue(terms), await issue(terms)];
    expect(await page(early.linkToken)).toMatchObject({ dueNow: 1_176 * M, discountApplies: true });
    const customer = await outsideWallet(5_000 * M);
    await customer.send(early.payAddress, 1_176 * M);
    await net.services.keeper.runOnce();
    expect(await page(early.linkToken)).toMatchObject({ status: 'paid', paid: 1_176 * M });
    await net.travel(6 * DAY);
    expect(await page(late.linkToken)).toMatchObject({ dueNow: 1_200 * M, discountApplies: false });
    await net.travel(26 * DAY);
    expect((await page(late.linkToken)).status).toBe('overdue');
    expect(
      (await net.as('supplier', 'GET', '/v1/invoices?status=overdue')).map((row: Json) => row.id),
    ).toContain(late.id);
  });

  it('passes on money that arrives after a cancellation, or in another coin', async () => {
    const cancelled = await issue();
    expect(await net.as('supplier', 'POST', `/v1/invoices/${cancelled.id}/cancel`)).toMatchObject({
      status: 'cancelled',
    });
    const [dollars, euros] = [await outsideWallet(100 * M), await outsideWallet(40 * M, 'EUR')];
    await dollars.send(cancelled.payAddress, 100 * M);
    const eur = await net.balance('supplier', 'EUR');
    await euros.send(cancelled.payAddress, 40 * M);
    await net.services.keeper.runOnce();
    expect(await net.chain.balance('USD', cancelled.payAddress)).toBe(0);
    expect((await net.balance('supplier', 'EUR')) - eur).toBe(40 * M);
    expect((await page(cancelled.linkToken)).status).toBe('cancelled');
    await net.booksMatch('supplier');
  });

  it('becomes a bill of whoever takes it over from the link, and is paid through the invoice', async () => {
    const terms = { percent: 2, until: net.today(10) };
    const issued = await issue({ discount: terms });
    const take = { token: issued.linkToken };
    const check = await net.as('buyer', 'POST', '/v1/payees/check', { address: issued.payAddress });
    expect(check.facts).toEqual([expect.stringContaining('Made for one invoice of Ocotillo Metalworks')]);

    const bill = await net.as('buyer', 'POST', '/v1/bills/from-link', take);
    expect(bill).toMatchObject({
      source: 'payvoy',
      status: 'open',
      number: issued.number,
      dueNow: 1_176 * M,
    });
    expect(bill.warnings).toEqual([expect.stringContaining('issued to Walk-in Customer GmbH')]);
    expect((await net.as('buyer', 'POST', '/v1/bills/from-link', take)).id).toBe(bill.id);
    await net.as('buyer', 'PATCH', `/v1/bills/${bill.id}`, { dismissed: true });
    const again = await net.as('buyer', 'POST', '/v1/bills/from-link', take);
    expect(again).toMatchObject({ id: bill.id, status: 'open' });
    expect((await net.refused('supplier', 'POST', '/v1/bills/from-link', take)).message).toMatch(/your own/);

    const order = await net.as('member', 'POST', '/v1/payments', { billId: bill.id });
    expect(order.warnings).toEqual(expect.arrayContaining(bill.warnings));
    await net.approve(order, 'buyer', 'approver');
    expect(await page(issued.linkToken)).toMatchObject({ status: 'paid', dueNow: 0 });
    expect(await net.as('buyer', 'GET', `/v1/bills/${bill.id}`)).toMatchObject({
      status: 'paid',
      paid: 1_176 * M,
      dueNow: 0,
    });
    expect((await net.refused('outsider', 'POST', '/v1/bills/from-link', take)).message).toMatch(/is paid/);

    const started = await issue({ dueOn: net.today(3) });
    const wallet = await outsideWallet(200 * M);
    await wallet.send(started.payAddress, 200 * M);
    await net.services.keeper.runOnce();
    const rest = await net.as('buyer', 'POST', '/v1/bills/from-link', { token: started.linkToken });
    expect(rest).toMatchObject({ amount: 1_200 * M, paid: 200 * M, dueNow: 1_000 * M });

    // The first page counts and adds up only what is due within a week, and only what is left of it.
    const later = await issue({ dueOn: net.today(30) });
    await net.as('buyer', 'POST', '/v1/bills/from-link', { token: later.linkToken });
    const open: Json[] = await net.as('buyer', 'GET', '/v1/bills?status=open');
    const soon = open.filter((row) => row.dueOn <= net.today(7));
    expect(soon).toContainEqual(expect.objectContaining({ id: rest.id, dueNow: 1_000 * M }));
    expect(soon.length).toBeLessThan(open.length);
    const { bills } = (await net.as('buyer', 'GET', '/v1/home')).todo;
    expect(bills.overdue + bills.soon).toBe(soon.length);
    expect(bills.totals).toEqual([
      expect.objectContaining({ currency: 'USD', amount: soon.reduce((sum, row) => sum + row.dueNow, 0) }),
    ]);

    const known = await issue({ customer: undefined, customerOrgId: net.ids.buyer });
    const own = await net.as('buyer', 'POST', '/v1/bills/from-link', { token: known.linkToken });
    expect(own).toMatchObject({ number: known.number, warnings: [] });
    expect(
      (await net.refused('outsider', 'POST', '/v1/bills/from-link', { token: known.linkToken })).message,
    ).toMatch(/another Payvoy customer/);
  });

  it('keeps invoices behind links nobody can guess', async () => {
    expect((await net.call('GET', '/v1/pay/not-a-real-link-at-all')).status).toBe(404);
    const { id } = await issue();
    expect((await net.refused('buyer', 'GET', `/v1/invoices/${id}`)).status).toBe(404);
  });
});

describe('x402: a program pays over HTTP', () => {
  const pay = (token: string, payload?: unknown) =>
    net.call('GET', `/v1/x402/invoices/${token}`, {
      ...(payload ? { headers: { [X402_HEADERS.signature]: encodeHeader(payload) } } : {}),
    });

  async function payment(
    required: PaymentRequired,
    key: Hex,
    change: { value?: string; to?: Hex; validBefore?: number } = {},
  ) {
    const account = privateKeyToAccount(key);
    const accepted = required.accepts[0]!;
    const now = await net.chain.now();
    const authorization = {
      from: account.address,
      to: change.to ?? accepted.payTo,
      value: change.value ?? accepted.amount,
      validAfter: '0',
      validBefore: String(change.validBefore ?? now + 300),
      nonce: `0x${randomBytes(32).toString('hex')}` as Hex,
    };
    const signature = await account.signTypedData({
      domain: {
        name: String(accepted.extra!.name),
        version: String(accepted.extra!.version),
        chainId: 31337,
        verifyingContract: accepted.asset,
      },
      types: TRANSFER_TYPES,
      primaryType: 'TransferWithAuthorization',
      message: {
        ...authorization,
        value: BigInt(authorization.value),
        validAfter: 0n,
        validBefore: BigInt(authorization.validBefore),
      },
    });
    return { x402Version: 2, accepted, payload: { signature, authorization } } as unknown as PaymentPayload;
  }

  it('answers with the price, takes a signature, and hands over the receipt', async () => {
    const { linkToken, payAddress } = await issue();
    const asked = await pay(linkToken);
    expect(asked.status).toBe(402);
    const required = decodeHeader<PaymentRequired>(String(asked.headers[X402_HEADERS.required]));
    expect(required).toEqual(asked.body);
    expect(required).toMatchObject({
      x402Version: 2,
      resource: { url: `http://localhost:5873/v1/x402/invoices/${linkToken}` },
      accepts: [{ scheme: 'exact', network: 'eip155:31337', amount: String(1_200 * M), payTo: payAddress }],
    });
    const robot = await outsideWallet(3_000 * M);
    const good = await payment(required, robot.key);
    const paid = await pay(linkToken, good);
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    expect(paid.body).toMatchObject({ status: 'paid', receipts: [{ amount: 1_200 * M }] });
    const settled = decodeHeader<SettlementResponse>(String(paid.headers[X402_HEADERS.response]));
    expect(settled).toMatchObject({ success: true, network: 'eip155:31337' });
    // Asking again shows the paid invoice; the signature is used up and takes nothing more.
    expect((await pay(linkToken, good)).status).toBe(200);
    expect(await net.chain.balance('USD', robot.address)).toBe(1_800 * M);
  });

  it('refuses a payment that is short, for someone else, too late, or not signed by the payer', async () => {
    const { linkToken } = await issue();
    const required = (await pay(linkToken)).body as PaymentRequired;
    const robot = await outsideWallet(3_000 * M);
    const now = await net.chain.now();
    const poor = await outsideWallet(10 * M);
    const wrong: [string, PaymentPayload][] = [
      ['short', await payment(required, robot.key, { value: String(1_199 * M) })],
      ['someone else', await payment(required, robot.key, { to: `0x${'12'.repeat(20)}` })],
      ['late', await payment(required, robot.key, { validBefore: now - 10 })],
      ['no money', await payment(required, poor.key)],
    ];
    const altered = await payment(required, robot.key);
    (altered.payload as Json).authorization.from = poor.address;
    wrong.push(['not the signer', altered]);
    for (const [what, payload] of wrong) {
      const answer = await pay(linkToken, payload);
      expect(answer.status, what).toBe(402);
      expect(answer.body.error, what).toEqual(expect.any(String));
    }
    expect(await net.chain.balance('USD', robot.address)).toBe(3_000 * M);
    const broken = await net.call('GET', `/v1/x402/invoices/${linkToken}`, {
      headers: { [X402_HEADERS.signature]: '%%%' },
    });
    expect(broken.status).toBe(400);
  });

  it('has a robot customer for the demo', async () => {
    const { linkToken } = await issue({ currency: 'EUR' });
    const answer = await net.call('POST', `/v1/pay/${linkToken}/demo-wallet`);
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect((await page(linkToken)).status).toBe('paid');
  });
});
