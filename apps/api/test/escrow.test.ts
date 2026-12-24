import { documentHash, type Hex } from '@payvoy/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestNetwork, DAY, M, type Json, type Person, type TestNetwork } from './helpers.js';

let net: TestNetwork;
beforeAll(async () => {
  net = await createTestNetwork();
});
afterAll(() => net.close());

const deal = (change: object = {}) => ({
  role: 'buyer',
  partnerOrgId: net.ids.supplier,
  arbiterOrgId: net.ids.arbiter,
  title: 'Test bench',
  scope: 'Design and build one test bench as described in drawing 114.',
  currency: 'USD',
  arbiterFeeBps: 200,
  fallbackSellerBps: 5_000,
  reviewDays: 5,
  arbiterDays: 14,
  milestones: [
    { title: 'Design', amount: 800 * M, dueOn: net.today(20) },
    { title: 'Delivery', amount: 3_000 * M, dueOn: net.today(60) },
  ],
  ...change,
});
const look = (who: Person, id: string): Promise<Json> => net.as(who, 'GET', `/v1/escrow/deals/${id}`);
const decide = (who: Person, id: string, body: object): Promise<Json> =>
  net.as(who, 'POST', `/v1/escrow/deals/${id}/decide`, body);

/** Deposits the money, with a second approval once earlier tests have used up the day's first limit. */
async function fund(id: string, count: number): Promise<void> {
  const order = await net.as('member', 'POST', `/v1/escrow/deals/${id}/fund`, { first: 0, count });
  await net.approve(
    order,
    ...(order.approvals.needed > 1 ? (['buyer', 'approver'] as const) : (['approver'] as const)),
  );
}

/** A deal both sides agreed to, with the money for all milestones deposited. */
async function funded(change: object = {}): Promise<Json> {
  const proposed = await net.as('member', 'POST', '/v1/escrow/deals', deal(change));
  await net.approve(proposed.order, 'approver');
  const agreed = await decide('supplier', proposed.deal.id, { decision: 'agree' });
  await net.approve(agreed.order, 'supplier');
  await fund(proposed.deal.id, proposed.deal.milestones.length);
  return look('buyer', proposed.deal.id);
}
const file = (text: string) => ({
  name: 'drawing 114.pdf',
  type: 'application/pdf',
  content: Buffer.from(text).toString('base64'),
});

it('says what the next deposit takes, and what the account holds', async () => {
  const { deal: made, order } = await net.as('member', 'POST', '/v1/escrow/deals', deal());
  await net.approve(order, 'approver');
  expect((await look('buyer', made.id)).deposit).toBeNull();
  const agreed = await decide('supplier', made.id, { decision: 'agree' });
  await net.approve(agreed.order, 'supplier');
  expect((await look('buyer', made.id)).deposit).toEqual({
    first: 0,
    count: 2,
    cost: 800.8 * M,
    costOfAll: 3_803.8 * M,
    held: await net.balance('buyer', 'USD'),
  });
  expect((await look('supplier', made.id)).deposit).toBeNull();
});

describe('a deal that goes well', () => {
  let id: string;

  it('starts when both sides agreed, and holds the money of each milestone', async () => {
    const before = await net.balance('buyer', 'USD');
    const active = await funded();
    id = active.id;
    expect(active).toMatchObject({ status: 'active', inEscrow: 3_800 * M });
    expect(active.milestones.map((entry: Json) => entry.status)).toEqual(['funded', 'funded']);
    expect(before - (await net.balance('buyer', 'USD'))).toBe(3_803.8 * M);
    expect(await net.chain.balance('USD', net.chain.info.contracts.escrow)).toBe(3_800 * M);
    await net.booksMatch('buyer');
  });

  it('lets only the two sides see it', async () => {
    expect((await net.refused('outsider', 'GET', `/v1/escrow/deals/${id}`)).status).toBe(404);
    expect(
      (await net.refused('outsider', 'POST', `/v1/escrow/deals/${id}/decide`, { decision: 'approve' }))
        .status,
    ).toBe(404);
    expect((await net.refused('supplier', 'POST', `/v1/escrow/deals/${id}/fund`, { first: 0 })).status).toBe(
      403,
    );
    expect(
      (
        await net.refused('supplier', 'POST', `/v1/escrow/deals/${id}/decide`, {
          decision: 'approve',
          milestone: 0,
        })
      ).status,
    ).toBe(409);
  });

  it('takes work with files, sends it back for changes, and pays when it is approved', async () => {
    const handed = await decide('supplier', id, {
      decision: 'submit',
      milestone: 0,
      text: 'Drawings, first version',
      files: [file('%PDF version one')],
    });
    expect(handed.order.status).toBe('done');
    const back = await decide('approver', id, {
      decision: 'request_changes',
      milestone: 0,
      text: 'The base plate is too thin',
    });
    await net.approve(back.order, 'approver');
    expect((await look('supplier', id)).milestones[0].status).toBe('funded');
    await decide('supplier', id, {
      decision: 'submit',
      milestone: 0,
      text: 'Second version',
      files: [file('%PDF version two')],
    });
    const { milestones } = await look('buyer', id);
    expect(milestones[0].documents.map((entry: Json) => [entry.kind, entry.onChain])).toEqual([
      ['evidence', true],
      ['changes', true],
      ['evidence', true],
    ]);
    const paper = milestones[0].documents[2];
    const download = await net.call('GET', `/v1/escrow/deals/${id}/files/${paper.files[0].id}`, {
      token: net.tokens.buyer,
    });
    expect(download.body).toBe('%PDF version two');
    expect(download.headers['content-type']).toBe('application/octet-stream');
    // The arbiter has no business in it as long as nobody disagrees.
    expect((await look('arbiter', id)).milestones[0].documents).toEqual([]);
    expect(
      (
        await net.call('GET', `/v1/escrow/deals/${id}/files/${paper.files[0].id}`, {
          token: net.tokens.arbiter,
        })
      ).status,
    ).toBe(404);

    const before = await net.balance('supplier', 'USD');
    const approval = await decide('member', id, { decision: 'approve', milestone: 0 });
    expect(approval.order.approvals.needed).toBe(1);
    await net.approve(approval.order, 'approver');
    expect((await net.balance('supplier', 'USD')) - before).toBe(800 * M);
    expect((await look('buyer', id)).milestones[0]).toMatchObject({
      status: 'settled',
      paidOut: { seller: 800 * M, buyer: 0, arbiter: 0 },
    });
    const [receipt] = await net.as('supplier', 'GET', '/v1/receipts?direction=in');
    expect(receipt).toMatchObject({ amount: 800 * M, payer: net.accounts.buyer });
    await net.booksMatch('supplier');
  });

  it('treats silence as acceptance', async () => {
    await decide('supplier', id, { decision: 'submit', milestone: 1, text: 'Delivered this morning' });
    await net.services.keeper.runOnce();
    expect((await look('buyer', id)).milestones[1].status).toBe('submitted');
    await net.travel(5 * DAY + 60);
    const before = await net.balance('supplier', 'USD');
    await net.services.keeper.runOnce();
    const after = await look('buyer', id);
    expect(after.milestones[1]).toMatchObject({ status: 'settled', outcome: 'review_expired' });
    expect((await net.balance('supplier', 'USD')) - before).toBe(3_000 * M);
    expect(after.status).toBe('completed');
    expect(await net.chain.balance('USD', net.chain.info.contracts.escrow)).toBe(0);
  });
});

describe('a dispute', () => {
  const one = { milestones: [{ title: 'Delivery', amount: 1_000 * M, dueOn: '' }] };
  const single = () => ({ milestones: [{ ...one.milestones[0]!, dueOn: net.today(30) }] });

  async function disputed(): Promise<Json> {
    const { id } = await funded(single());
    await decide('supplier', id, {
      decision: 'submit',
      milestone: 0,
      text: 'It is all there',
      files: [file('%PDF photo')],
    });
    const complaint = await decide('approver', id, {
      decision: 'dispute',
      milestone: 0,
      text: 'Two of five parts are missing',
    });
    await net.approve(complaint.order, 'approver');
    return look('buyer', id);
  }

  it('is decided by the arbiter, who sees both sides’ papers and is paid out of the milestone', async () => {
    const { id, milestones } = await disputed();
    expect(milestones[0].status).toBe('disputed');
    await net.as('supplier', 'POST', `/v1/escrow/deals/${id}/statements`, {
      milestone: 0,
      text: 'The other two came with the second parcel',
      files: [file('waybill')],
    });
    const seen = await look('arbiter', id);
    expect(seen.milestones[0].documents.map((entry: Json) => entry.kind)).toEqual([
      'evidence',
      'dispute',
      'statement',
    ]);
    expect(seen.milestones[0].choices).toEqual(['resolve']);
    const [seller, buyer] = [await net.balance('supplier', 'USD'), await net.balance('buyer', 'USD')];
    await decide('arbiter', id, {
      decision: 'resolve',
      milestone: 0,
      sellerBps: 7_000,
      text: 'Three of five parts were usable at once.',
    });
    const after = await look('buyer', id);
    expect(after.milestones[0]).toMatchObject({ status: 'settled', outcome: 'arbiter_decided' });
    const { paidOut } = after.milestones[0];
    expect(paidOut).toEqual({ arbiter: 20 * M, seller: 686 * M, buyer: 294 * M });
    expect((await net.balance('supplier', 'USD')) - seller).toBe(paidOut.seller);
    expect((await net.balance('buyer', 'USD')) - buyer).toBe(paidOut.buyer);
    await net.booksMatch('buyer');
    await net.booksMatch('supplier');
  });

  it('shows each side what waits for it, from the first agreement to the dispute', async () => {
    const { deal: made, order } = await net.as('member', 'POST', '/v1/escrow/deals', deal(single()));
    const { id } = made;
    const waiting = async () => {
      const all = await Promise.all(
        (['buyer', 'supplier', 'arbiter'] as const).map(async (who) => (await look(who, id)).yourMove),
      );
      return all.map((moves: Json[]) => moves.map(({ kind }) => kind).join());
    };
    const paper = (text: string) => ({ milestone: 0, text });
    await net.approve(order, 'approver');
    expect(await waiting()).toEqual(['', 'agree', '']);
    await net.approve((await decide('supplier', id, { decision: 'agree' })).order, 'supplier');
    expect(await waiting()).toEqual(['deposit', '', '']);
    await fund(id, 1);
    expect(await waiting()).toEqual(['', '', '']);
    await decide('supplier', id, { decision: 'submit', ...paper('First version') });
    expect(await waiting()).toEqual(['review', '', '']);
    const back = await decide('approver', id, { decision: 'request_changes', ...paper('Too thin') });
    await net.approve(back.order, 'approver');
    expect(await waiting()).toEqual(['', 'changes', '']);
    await decide('supplier', id, { decision: 'submit', ...paper('Second version') });
    const complaint = await decide('approver', id, { decision: 'dispute', ...paper('Still too thin') });
    await net.approve(complaint.order, 'approver');
    expect(await waiting()).toEqual(['', 'answer', 'decide']);
    await net.as('supplier', 'POST', `/v1/escrow/deals/${id}/statements`, paper('It is as drawn'));
    expect(await waiting()).toEqual(['', '', 'decide']);
    const offer = await decide('supplier', id, { decision: 'propose_split', milestone: 0, sellerBps: 8_000 });
    await net.approve(offer.order, 'supplier');
    expect(await waiting()).toEqual(['offer', '', 'decide']);
  });

  it('ends with the agreed split when the arbiter stays silent', async () => {
    const { id } = await disputed();
    await net.travel(14 * DAY + 60);
    expect(
      (
        await net.refused('arbiter', 'POST', `/v1/escrow/deals/${id}/decide`, {
          decision: 'resolve',
          milestone: 0,
          sellerBps: 1,
          text: 'Too late',
        })
      ).status,
    ).toBe(409);
    await net.services.keeper.runOnce();
    const [milestone] = (await look('buyer', id)).milestones;
    expect(milestone).toMatchObject({
      status: 'settled',
      paidOut: { seller: 500 * M, buyer: 500 * M, arbiter: 0 },
    });
  });

  it('can be settled by the two sides themselves', async () => {
    const { id } = await disputed();
    const offer = await decide('supplier', id, { decision: 'propose_split', milestone: 0, sellerBps: 6_000 });
    await net.approve(offer.order, 'supplier');
    expect((await look('buyer', id)).milestones[0].offer).toEqual({ sellerBps: 6_000, byYou: false });
    const accepted = await decide('member', id, { decision: 'accept_split', milestone: 0 });
    await net.approve(accepted.order, 'approver');
    expect((await look('buyer', id)).milestones[0].paidOut).toEqual({
      seller: 600 * M,
      buyer: 400 * M,
      arbiter: 0,
    });
  });
});

describe('when things go wrong', () => {
  const single = (days = 10) => ({
    milestones: [{ title: 'Report', amount: 500 * M, dueOn: net.today(days) }],
  });

  it('gives the buyer the money back when nothing was handed in on time', async () => {
    const { id } = await funded(single(2));
    expect(
      (
        await net.refused('member', 'POST', `/v1/escrow/deals/${id}/decide`, {
          decision: 'refund',
          milestone: 0,
        })
      ).status,
    ).toBe(409);
    await net.travel(3 * DAY);
    const before = await net.balance('buyer', 'USD');
    const refund = await decide('member', id, { decision: 'refund', milestone: 0 });
    await net.approve(refund.order, 'approver');
    expect((await net.balance('buyer', 'USD')) - before).toBe(500 * M);
    await net.booksMatch('buyer');
  });

  it('holds a share that cannot be delivered and hands it over later, without blocking the other side', async () => {
    const { id } = await funded(single());
    await decide('supplier', id, { decision: 'submit', milestone: 0, text: 'Report attached' });
    const supplier = net.accounts.supplier;
    const setBlocked = (blocked: boolean) =>
      net.as('operator', 'POST', '/v1/platform/blocked-addresses', {
        address: supplier,
        blocked,
        reason: 'Testing',
      });
    await setBlocked(true);
    await net.travel(5 * DAY + 60);
    await net.services.keeper.runOnce();
    expect((await look('buyer', id)).milestones[0].status).toBe('settled');
    const owed = await net.chain.read<bigint>('escrow', 'owed', [net.chain.coin('USD').address, supplier]);
    expect(Number(owed)).toBe(500 * M);
    await setBlocked(false);
    const before = await net.balance('supplier', 'USD');
    // The keeper waits an hour of real time after a failed attempt; anyone can do it at once.
    await net.chain.send('escrow', 'claimOwed', [net.chain.coin('USD').address, supplier]);
    await net.services.indexer.sync();
    expect((await net.balance('supplier', 'USD')) - before).toBe(500 * M);
    await net.booksMatch('supplier');
  });

  it('extends a date, and closes a deal that never started', async () => {
    const { id } = await funded(single());
    const more = await decide('approver', id, { decision: 'extend', milestone: 0, dueOn: net.today(40) });
    await net.approve(more.order, 'approver');
    expect((await look('buyer', id)).milestones[0].dueAt.slice(0, 10)).toBe(net.today(40));

    const idle = await net.as('member', 'POST', '/v1/escrow/deals', deal(single()));
    const close = await decide('approver', idle.deal.id, { decision: 'close' });
    await net.approve(close.order, 'approver');
    expect((await look('supplier', idle.deal.id)).status).toBe('closed');
  });

  it('refuses a deal with a wrong cast or impossible dates', async () => {
    const wrong: [string, object][] = [
      ['itself', { partnerOrgId: net.ids.buyer }],
      ['no arbiter', { arbiterOrgId: net.ids.outsider }],
      ['the seller as inspector', { inspectorOrgId: net.ids.supplier }],
      ['past date', { milestones: [{ title: 'Yesterday', amount: M, dueOn: net.today(-1) }] }],
      ['a person as arbiter', { arbiterOrgId: net.ids.person }],
    ];
    for (const [what, change] of wrong) {
      expect((await net.refused('member', 'POST', '/v1/escrow/deals', deal(change))).status, what).toBe(400);
    }
    expect((await net.refused('viewer', 'POST', '/v1/escrow/deals', deal())).status).toBe(403);
  });

  it('puts the agreed text on the chain as a fingerprint both sides can check', async () => {
    const { document, documentHash: stored, dealId } = await funded(single());
    const onChain = await net.chain.read<Json>('escrow', 'getDeal', [dealId]);
    expect(
      JSON.stringify(onChain, (_key, value) => (typeof value === 'bigint' ? String(value) : value)),
    ).toContain(stored);
    expect(documentHash(document, `0x${'00'.repeat(32)}` as Hex)).not.toBe(stored);
  });
});
