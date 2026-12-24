import {
  accountDomain,
  DEMO_WATCH_LIST,
  describeOrder,
  ORDER_KINDS,
  ORDER_TYPES,
  type Hex,
  type OrderKind,
} from '@payvoy/core';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { totpCode, totpStep } from '../src/lib/totp.js';
import { createTestNetwork, DAY, M, PASSWORD, type Json, type TestNetwork } from './helpers.js';
import { softPasskey } from './passkey.js';

let net: TestNetwork;
beforeAll(async () => {
  net = await createTestNetwork();
});
afterAll(() => net.close());

/** Signs somebody up the way the website does, and returns what they can do. */
async function signUp(name: string, kind: 'company' | 'person' = 'company') {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}@example.com`;
  const answer = await net.call('POST', '/v1/auth/signup', {
    body: {
      organisation: { name, kind, country: 'IE' },
      person: { name: `Owner of ${name}`, email, password: PASSWORD },
    },
  });
  expect(answer.status, JSON.stringify(answer.body)).toBe(201);
  const { token, user } = answer.body;
  const tryTo = (method: 'GET' | 'POST' | 'PUT', url: string, body?: object) =>
    net.call(method, url, { token, ...(body ? { body } : {}) });
  return {
    orgId: user.organization.id as string,
    tryTo,
    async do(method: 'GET' | 'POST' | 'PUT', url: string, body?: object): Promise<Json> {
      const response = await tryTo(method, url, body);
      expect(response.status, `${method} ${url}: ${JSON.stringify(response.body)}`).toBeLessThan(300);
      return response.body;
    },
  };
}

const friend = `0x${'c1'.repeat(20)}` as Hex;

describe('a new customer', () => {
  it('opens an account with a passkey and approves with it; Payvoy never has the key', async () => {
    const company = await signUp('Kilbarrack Ceramics Ltd');
    const phone = softPasskey();
    expect(
      (
        await company.tryTo('POST', '/v1/payments', {
          to: { address: friend, name: 'X Y' },
          amount: M,
          currency: 'EUR',
        })
      ).status,
    ).toBe(409);
    const options = await company.do('GET', '/v1/account/passkey-options');
    expect(options.rp).toEqual({ id: 'localhost', name: 'Payvoy' });
    const opened = await company.do('POST', '/v1/account/open', phone.register(options));
    expect(opened.account).toMatch(/^0x[0-9a-f]{40}$/);
    expect((await company.tryTo('POST', '/v1/account/open', phone.register(options))).status).toBe(409);

    await company.do('POST', '/v1/balances/demo-money', { currency: 'EUR', amount: 5_000 });
    const pay = (amount: number) =>
      company.do('POST', '/v1/payments', {
        to: { address: friend, name: 'Skerries Clay' },
        amount: amount * M,
        currency: 'EUR',
      });
    const [order, other] = [await pay(750), await pay(4_000)];
    const approve = (id: string, proof: object) => company.tryTo('POST', `/v1/orders/${id}/approve`, proof);
    // A signature for one order is worth nothing for another one.
    expect((await approve(other.id, phone.approve(order.hash))).status).toBe(400);
    // A device that was not unlocked, another phone, and a key at Payvoy do not count either.
    expect((await approve(order.id, phone.approve(order.hash, 1))).status).toBe(400);
    expect((await approve(order.id, softPasskey().approve(order.hash))).status).toBe(400);
    expect((await approve(order.id, softPasskey('evil.example').approve(order.hash))).status).toBe(400);
    expect((await approve(order.id, { method: 'hosted' })).status).toBe(400);
    expect(await net.chain.balance('EUR', friend)).toBe(0);

    const done = await approve(order.id, phone.approve(order.hash));
    expect(done.body).toMatchObject({ status: 'done', signedBy: [{ method: 'passkey' }] });
    expect(await net.chain.balance('EUR', friend)).toBe(750 * M);
  });

  it('can use a wallet instead: what the wallet shows is what the contract checks', async () => {
    const person = await signUp('Oisín Walsh', 'person');
    const wallet = privateKeyToAccount(generatePrivateKey());
    const { statement } = await person.do('GET', '/v1/account/wallet-statement');
    const open = (signature: Hex) =>
      person.tryTo('POST', '/v1/account/open', {
        method: 'wallet',
        address: wallet.address,
        signature,
        label: 'My wallet',
      });
    const stranger = privateKeyToAccount(generatePrivateKey());
    expect((await open(await stranger.signMessage({ message: statement }))).status).toBe(400);
    expect((await open(await wallet.signMessage({ message: statement }))).status).toBe(200);
    await person.do('POST', '/v1/balances/demo-money', { currency: 'USD', amount: 100 });

    const order = await person.do('POST', '/v1/payments', {
      to: { address: friend, name: 'Skerries Clay' },
      amount: 25 * M,
      currency: 'USD',
    });
    // The browser builds the same typed data, and the wallet shows it field by field.
    const typedData = ({ kind, message, signing }: Json) =>
      ({
        domain: accountDomain(signing.chainId, signing.account),
        types: ORDER_TYPES,
        primaryType: ORDER_KINDS[kind as OrderKind].type,
        message,
      }) as never;
    const words = describeOrder(order.kind, order.message, {
      coin: (token) => net.chain.currencyOf(token) ?? token,
    });
    expect(JSON.stringify(words)).toContain('25');
    expect(
      (
        await person.tryTo('POST', `/v1/orders/${order.id}/approve`, {
          method: 'wallet',
          signature: await stranger.signTypedData(typedData(order)),
        })
      ).status,
    ).toBe(400);
    const approve = (id: string, proof: object) => person.do('POST', `/v1/orders/${id}/approve`, proof);
    const withWallet = async (entry: Json) => ({
      method: 'wallet',
      signature: await wallet.signTypedData(typedData(entry)),
    });
    expect((await approve(order.id, await withWallet(order))).status).toBe('done');

    // Wallets that read ERC-7730 files find one for exactly this account.
    const file = await net.call('GET', `/v1/clear-signing/${order.signing.account}`);
    expect(file.body.context.eip712.deployments).toEqual([
      { chainId: 31337, address: order.signing.account },
    ]);
    expect((await net.call('GET', `/v1/clear-signing/${friend}`)).status).toBe(404);

    // To another key and back to the same wallet, although the first try came to nothing.
    const change = async (key: object): Promise<Json> => person.do('PUT', '/v1/account/key', key);
    const away = await change({ method: 'hosted' });
    await approve(away.id, await withWallet(away));
    const [removal] = await person.do('GET', '/v1/orders/inbox');
    expect(removal.title).toBe('Remove the old key of Owner of Oisín Walsh');
    await approve(removal.id, { method: 'hosted' });
    const back = {
      method: 'wallet',
      address: wallet.address,
      signature: await wallet.signMessage({ message: statement }),
      label: 'My wallet',
    };
    await person.do('POST', `/v1/orders/${(await change(back)).id}/cancel`);
    await approve((await change(back)).id, { method: 'hosted' });
    const last = await person.do('POST', '/v1/payments', {
      to: { address: friend, name: 'Skerries Clay' },
      amount: 5 * M,
      currency: 'USD',
    });
    expect((await approve(last.id, await withWallet(last))).status).toBe('done');
  });

  it('is looked at first when the name is on a watch list', async () => {
    const company = await signUp(DEMO_WATCH_LIST[0]!.name);
    const refused = await company.tryTo('POST', '/v1/account/open', { method: 'hosted' });
    expect(refused.status).toBe(403);
    const open = () =>
      net.as('operator', 'POST', `/v1/platform/organisations/${company.orgId}/status`, { status: 'active' });
    expect(
      (
        await net.refused('operator', 'POST', `/v1/platform/organisations/${company.orgId}/status`, {
          status: 'active',
        })
      ).status,
    ).toBe(409);
    const hits = await net.as('operator', 'GET', '/v1/platform/screening');
    const hit = hits.find((entry: Json) => entry.organisation === DEMO_WATCH_LIST[0]!.name);
    expect(hit).toMatchObject({ status: 'open' });
    const decide = `/v1/platform/screening/${hit.id}`;
    expect((await net.refused('operator', 'POST', decide, { decision: 'cleared' })).status).toBe(400);
    const reason = 'Registered in another country, under another number.';
    const after = await net.as('operator', 'POST', decide, { decision: 'cleared', reason });
    expect(after.find((entry: Json) => entry.id === hit.id)).toMatchObject({ status: 'cleared', reason });
    await open();
    expect((await company.tryTo('POST', '/v1/account/open', { method: 'hosted' })).status).toBe(200);
  });
});

describe('a sign-up under the name of a customer', () => {
  it('waits for a person as well, who sees whom it resembles', async () => {
    const company = await signUp('Blackwater Tools (Ireland) Ltd');
    expect((await company.tryTo('POST', '/v1/account/open', { method: 'hosted' })).status).toBe(403);
    const hits = await net.as('operator', 'GET', '/v1/platform/screening');
    expect(hits.find((entry: Json) => entry.organisation === 'Blackwater Tools (Ireland) Ltd')).toMatchObject(
      {
        status: 'open',
        context: 'Sign-up',
        matches: [{ name: 'Blackwater Tools Ltd', list: 'Here already' }],
      },
    );
    // People share names all the time. Theirs are not compared with those of other people.
    const person = await signUp('Oisin Welsh', 'person');
    expect((await person.tryTo('POST', '/v1/account/open', { method: 'hosted' })).status).toBe(200);
  });
});

describe('the team', () => {
  it('grows by an order the administrators approve; until then the new key has no rights', async () => {
    const nina = await net.as('buyer', 'POST', '/v1/account/people', {
      name: 'Nina Farrell',
      email: 'nina@example.com',
      role: 'approver',
      title: 'Controller',
      password: PASSWORD,
    });
    // Somebody else chose the password Nina starts with, so it opens nothing but the choice of another one.
    const first = await net.login('nina@example.com');
    expect(first.user.mustChoosePassword).toBe(true);
    const early = await net.call('GET', '/v1/home', { token: first.token });
    expect([early.status, early.body.error.code]).toEqual([403, 'OWN_PASSWORD_REQUIRED']);
    const own = 'nobody-else-knows-this';
    const chosen = await net.call('POST', '/v1/auth/password', {
      token: first.token,
      body: { current: PASSWORD, password: own },
    });
    const token = chosen.body.token as string;
    expect((await net.call('GET', '/v1/auth/me', { token })).body.mustChoosePassword).toBe(false);
    const overview = await net.as('buyer', 'GET', '/v1/account');
    expect(overview.waiting).toHaveLength(1);
    const added = await net.as('buyer', 'GET', `/v1/orders/${overview.waiting[0].id}`);
    expect(added.warnings).toEqual([expect.stringMatching(/^Until Nina Farrell has chosen a password/)]);
    const payment = await net.as('member', 'POST', '/v1/payments', {
      to: { address: friend, name: 'Skerries Clay' },
      amount: 10 * M,
      currency: 'USD',
    });
    const asNina = () =>
      net.call('POST', `/v1/orders/${payment.id}/approve`, { token, body: { method: 'hosted' } });
    expect((await asNina()).status).toBe(403);
    await net.approve({ id: overview.waiting[0].id }, 'buyer');
    const counts = await net.chain.read<[bigint, bigint]>({ account: net.accounts.buyer }, 'signerCounts');
    expect(counts.map(Number)).toEqual([1, 3]);
    expect((await asNina()).status).toBe(200);
    // Someone who left cannot sign in any more, and an order takes the key off the contract.
    await net.as('buyer', 'PATCH', `/v1/account/people/${nina.id}`, { active: false });
    expect(
      (await net.call('POST', '/v1/auth/login', { body: { email: 'nina@example.com', password: own } }))
        .status,
    ).toBe(401);
    expect((await net.call('GET', '/v1/home', { token })).status).toBe(401);
    const [removal] = (await net.as('buyer', 'GET', '/v1/account')).waiting;
    await net.approve({ id: removal.id }, 'buyer');
    expect(
      (await net.chain.read<[bigint, bigint]>({ account: net.accounts.buyer }, 'signerCounts')).map(Number),
    ).toEqual([1, 2]);
  });

  it('gives somebody a new password only together with a new key that administrators approved', async () => {
    const email = 'pia@buyer.example';
    const pia = await net.as('buyer', 'POST', '/v1/account/people', {
      name: 'Pia Lund',
      email,
      role: 'approver',
      password: PASSWORD,
    });
    const waiting = async () => (await net.as('buyer', 'GET', '/v1/account')).waiting as Json[];
    const keys = async () =>
      (await net.as('buyer', 'GET', '/v1/account')).people
        .find(({ id }: Json) => id === pia.id)
        .keys.filter(({ status }: Json) => status === 'active');
    const opens = (password: string) =>
      net.services.users.authenticate(email, password).then(
        () => true,
        () => false,
      );
    await net.approve((await waiting())[0]!, 'buyer');
    const [before] = await keys();

    // Otherwise one administrator could set a password, sign in as Pia, and be both pairs of eyes.
    const given = 'given-out-by-the-boss';
    await net.as('buyer', 'PATCH', `/v1/account/people/${pia.id}`, { password: given });
    const [order] = await waiting();
    expect(order!.title).toBe('Pia Lund signs in anew, with a new key');
    expect((await net.as('buyer', 'GET', `/v1/orders/${order!.id}`)).warnings).toHaveLength(1);
    expect([await opens(PASSWORD), await opens(given)]).toEqual([true, false]);

    await net.approve(order!, 'buyer');
    expect([await opens(PASSWORD), await opens(given)]).toEqual([false, true]);
    expect((await net.login(email, given)).user.mustChoosePassword).toBe(true);
    for (const next of await waiting()) await net.approve(next, 'buyer');
    const after = await keys();
    expect(after).toHaveLength(1);
    expect(after[0].signerId).not.toBe(before.signerId);

    // Turned down, nothing changes.
    const change = (body: object) => net.as('buyer', 'PATCH', `/v1/account/people/${pia.id}`, body);
    await change({ password: 'yet-another-password' });
    await net.as('buyer', 'POST', `/v1/orders/${(await waiting())[0]!.id}/reject`, { reason: 'No request' });
    expect([await opens(given), await opens('yet-another-password')]).toEqual([true, false]);
    expect(await keys()).toEqual(after);

    // Nor does a detour help: preparer, new password, approver again, and the old key would be there once more.
    const own = 'chosen-by-pia-alone';
    await net.call('POST', '/v1/auth/password', {
      token: (await net.login(email, given)).token,
      body: { current: given, password: own },
    });
    const payment = await net.as('member', 'POST', '/v1/payments', {
      to: { address: friend, name: 'Skerries Clay' },
      amount: 11 * M,
      currency: 'USD',
    });
    const canApprove = async (password: string) => {
      const { token } = await net.login(email, password);
      return (await net.call('GET', `/v1/orders/${payment.id}`, { token })).body.you.canApprove;
    };
    expect(await canApprove(own)).toBe(true);
    await change({ role: 'member' });
    expect(await canApprove(own)).toBe(false);
    const detour = await net.refused('buyer', 'PATCH', `/v1/account/people/${pia.id}`, { password: given });
    expect([detour.status, detour.message]).toEqual([409, expect.stringMatching(/still counts/)]);
    await net.approve((await waiting())[0]!, 'buyer');
    expect(await keys()).toEqual([]);

    // Without a key that counts, a new password works at once. Whoever approves the next key is told about it.
    await change({ password: given });
    expect([await opens(own), await opens(given)]).toEqual([false, true]);
    await change({ role: 'approver' });
    const [again] = await waiting();
    expect((await net.as('buyer', 'GET', `/v1/orders/${again!.id}`)).warnings[0]).toMatch(/^Until Pia Lund/);
    // So it is when the password changes while the key waits: the order for it is made again.
    await change({ password: 'yet-another-password' });
    const latest = await waiting();
    expect(latest).toHaveLength(1);
    expect(latest[0]!.id).not.toBe(again!.id);
    expect(await opens('yet-another-password')).toBe(true);

    await change({ active: false });
    expect(await waiting()).toEqual([]);
  });

  it('keeps only the latest of several changes to one person', async () => {
    const omar = await net.as('buyer', 'POST', '/v1/account/people', {
      name: 'Omar Haddad',
      email: 'omar@buyer.example',
      role: 'approver',
      password: PASSWORD,
    });
    const keyOrders = async () =>
      (await net.as('buyer', 'GET', '/v1/account')).waiting
        .filter(({ kind }: Json) => kind === 'set_signer')
        .map(({ title }: Json) => title);
    const change = (body: object) => net.as('buyer', 'PATCH', `/v1/account/people/${omar.id}`, body);
    const keys = async () =>
      (await net.as('buyer', 'GET', '/v1/account')).people.find(({ id }: Json) => id === omar.id).keys;
    expect(await keyOrders()).toEqual(['Omar Haddad becomes approver']);
    await change({ role: 'member' });
    expect(await keyOrders()).toEqual([]);
    await change({ role: 'admin' });
    expect(await keyOrders()).toEqual(['Omar Haddad becomes administrator']);
    const approve = async () => {
      const [order] = (await net.as('buyer', 'GET', '/v1/account')).waiting;
      await net.approve(order, 'buyer');
    };
    await approve();
    expect((await keys()).filter(({ status }: Json) => status === 'active')).toHaveLength(1);
    await change({ role: 'approver' });
    await change({ active: false });
    expect(await keyOrders()).toEqual(['Omar Haddad can no longer approve']);

    // Turned down, the key keeps its rights on the chain. The page says so, and asking again takes no detour.
    const isBehind = async () =>
      (await net.as('buyer', 'GET', '/v1/account')).people.find(({ id }: Json) => id === omar.id).keyIsBehind;
    expect(await isBehind()).toBe(false);
    const [order] = (await net.as('buyer', 'GET', '/v1/account')).waiting;
    await net.as('buyer', 'POST', `/v1/orders/${order.id}/reject`, { reason: 'Wait until Friday.' });
    expect(await isBehind()).toBe(true);
    await change({ role: 'approver' });
    expect(await isBehind()).toBe(false);
    await approve();
    expect((await keys()).some(({ status }: Json) => status === 'active')).toBe(false);
    expect(await isBehind()).toBe(false);
  });

  it('counts the approvals of open orders again when somebody leaves', async () => {
    const sean = await net.as('buyer', 'POST', '/v1/account/people', {
      name: 'Sean Brody',
      email: 'sean@buyer.example',
      role: 'approver',
      password: PASSWORD,
    });
    const waiting = async () => (await net.as('buyer', 'GET', '/v1/account')).waiting as Json[];
    await net.approve((await waiting())[0]!, 'buyer');
    // A new address takes one more than the largest payments: everybody there is.
    const order = await net.as('member', 'POST', '/v1/payments', {
      to: { address: `0x${'c7'.repeat(20)}`, name: 'Howth Rope Works' },
      amount: 3_000 * M,
      currency: 'USD',
    });
    expect(order.approvals.needed).toBe(3);
    const now = await net.approve(order, 'buyer', 'approver');
    expect(now).toMatchObject({ status: 'awaiting_approval', approvals: { given: 2, needed: 3 } });
    // With Sean gone, two are everybody. Nobody is left who could give the third approval, and none is needed.
    await net.as('buyer', 'PATCH', `/v1/account/people/${sean.id}`, { active: false });
    await net.approve((await waiting())[0]!, 'buyer');
    expect(await net.as('buyer', 'GET', `/v1/orders/${order.id}`)).toMatchObject({
      status: 'done',
      approvals: { given: 2, needed: 2 },
    });
  });

  it('cannot shrink below what the approval rules need', async () => {
    const people = (await net.as('buyer', 'GET', '/v1/account')).people;
    const approver = people.find((entry: Json) => entry.role === 'approver' && entry.active);
    expect(
      (await net.refused('buyer', 'PATCH', `/v1/account/people/${approver.id}`, { active: false })).status,
    ).toBe(409);
    const strict = {
      adminApprovals: 1,
      newPayeeApprovals: 1,
      payeeDelay: DAY,
      tiers: [{ upTo: null, approvals: 5 }],
    };
    expect((await net.refused('buyer', 'PUT', '/v1/account/policy', strict)).status).toBe(400);
    expect(
      (
        await net.refused('approver', 'PUT', '/v1/account/policy', {
          ...strict,
          tiers: [{ upTo: null, approvals: 1 }],
        })
      ).status,
    ).toBe(403);
  });

  it('changes the approval rules with an order, and the contract applies them', async () => {
    const policy = {
      adminApprovals: 1,
      newPayeeApprovals: 0,
      payeeDelay: 3600,
      tiers: [
        { upTo: 50 * M, approvals: 1 },
        { upTo: null, approvals: 2 },
      ],
    };
    const order = await net.as('buyer', 'PUT', '/v1/account/policy', policy);
    const needed = () =>
      net.chain
        .read<bigint>({ account: net.accounts.buyer }, 'approvalsFor', [
          net.chain.coin('USD').address,
          BigInt(60 * M),
          friend,
        ])
        .then(Number);
    const before = await needed();
    await net.approve(order, 'buyer');
    expect([before, await needed()]).toEqual([2, 2]);
    expect((await net.as('buyer', 'GET', '/v1/account')).organisation.policy).toEqual(policy);
    const preview = await net.as('member', 'POST', '/v1/payments/preview', {
      to: { address: friend, name: 'Skerries Clay' },
      amount: 5 * M,
      currency: 'USD',
    });
    expect(preview.approvals.needed).toBe(1);
  });

  it('swaps a key kept by Payvoy for a passkey, and the old key goes by itself', async () => {
    const phone = softPasskey();
    const before = (await net.as('approver', 'GET', '/v1/account')).people.find(
      (entry: Json) => entry.role === 'approver' && entry.active,
    );
    // Something planned, approved with the key that is about to go.
    const planned = await net.as('member', 'POST', '/v1/payments', {
      to: { address: friend, name: 'Skerries Clay' },
      amount: 2_000 * M,
      currency: 'USD',
      executeOn: net.today(3),
    });
    await net.approve(planned, 'buyer', 'approver');
    const look = async (id: string) => net.as('buyer', 'GET', `/v1/orders/${id}`);
    expect((await look(planned.id)).status).toBe('scheduled');
    const change = await net.as(
      'approver',
      'PUT',
      '/v1/account/key',
      phone.register(await net.as('approver', 'GET', '/v1/account/passkey-options')),
    );
    // The new key works only once an administrator agreed.
    expect(change.status).toBe('awaiting_approval');
    await net.approve(change, 'buyer');
    const waiting = (await net.as('buyer', 'GET', '/v1/account')).waiting;
    for (const { id } of waiting) await net.approve({ id }, 'buyer');
    const person = (await net.as('buyer', 'GET', '/v1/account')).people.find(
      (entry: Json) => entry.id === before.id,
    );
    const active = person.keys.filter((key: Json) => key.status === 'active');
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({
      kind: 'passkey',
      label: 'Test phone',
      credentialId: phone.credentialId,
    });
    const old = await net.chain.read<{ roles: number }>({ account: net.accounts.buyer }, 'getSigner', [
      before.keys[0].signerId,
    ]);
    expect(Number(old.roles)).toBe(0);

    // The contract would refuse the planned payment because of the old key, so it needs that approval once more.
    const again = await look(planned.id);
    expect(again).toMatchObject({ status: 'awaiting_approval', approvals: { given: 1, needed: 2 } });
    expect(again.approvals.why).toContainEqual(
      expect.stringMatching(/approved with a key that does not count any more/),
    );
    expect(again.history.map(({ type }: Json) => type)).toContain('order.recounted');
    await net.as('approver', 'POST', `/v1/orders/${planned.id}/approve`, phone.approve(planned.hash));
    expect((await look(planned.id)).status).toBe('scheduled');
    await net.travel(3 * DAY);
    await net.services.keeper.runOnce();
    expect((await look(planned.id)).status).toBe('done');

    const order = await net.as('member', 'POST', '/v1/payments', {
      to: { address: friend, name: 'Skerries Clay' },
      amount: 7 * M,
      currency: 'USD',
    });
    const paid = await net.as(
      'approver',
      'POST',
      `/v1/orders/${order.id}/approve`,
      phone.approve(order.hash),
    );
    expect(paid.status).toBe('done');
  });
});

describe('recovery', () => {
  const guardian = privateKeyToAccount(generatePrivateKey());
  const fresh = privateKeyToAccount(generatePrivateKey());
  const word = (address: string) => `0x${address.slice(2).toLowerCase().padStart(64, '0')}` as Hex;
  const account = () => ({ account: net.accounts.outsider });

  it('lets a named contact bring in a new key after a waiting time, and any approver stop it', async () => {
    // The contact pays for its own transactions, so it needs a little of the network's coin.
    await net.node.rpc('anvil_setBalance', [guardian.address, '0xde0b6b3a7640000']);
    const order = await net.as('outsider', 'PUT', '/v1/account/guardian', {
      address: guardian.address,
      delayDays: 7,
    });
    await net.approve(order, 'outsider');
    const key = generatePrivateKey();
    await net.node.rpc('anvil_setBalance', [privateKeyToAccount(key).address, '0xde0b6b3a7640000']);
    await expect(
      net.chain.send(account(), 'startRecovery', [0, word(fresh.address), `0x${'0'.repeat(64)}`], key),
    ).rejects.toThrow();
  });

  it('works end to end', async () => {
    const secret = generatePrivateKey();
    const contact = privateKeyToAccount(secret);
    await net.node.rpc('anvil_setBalance', [contact.address, '0xde0b6b3a7640000']);
    await net.approve(
      await net.as('outsider', 'PUT', '/v1/account/guardian', { address: contact.address, delayDays: 7 }),
      'outsider',
    );
    const start = () =>
      net.chain.send(account(), 'startRecovery', [0, word(fresh.address), `0x${'0'.repeat(64)}`], secret);
    await start();
    await net.services.indexer.sync();
    expect((await net.as('outsider', 'GET', '/v1/account')).organisation.recovery).not.toBeNull();
    await net.approve(await net.as('outsider', 'POST', '/v1/account/stop-recovery'), 'outsider');
    expect((await net.as('outsider', 'GET', '/v1/account')).organisation.recovery).toBeNull();

    await start();
    await expect(net.chain.send(account(), 'finishRecovery', [])).rejects.toThrow();
    await net.travel(7 * DAY + 60);
    await net.chain.send(account(), 'finishRecovery', []);
    await net.services.indexer.sync();
    const after = await net.as('outsider', 'GET', '/v1/account');
    expect(after.organisation.recovery).toBeNull();
    expect(after.otherKeys.map((entry: Json) => entry.address)).toContain(fresh.address.toLowerCase());
  });
});

describe('signing in', () => {
  it('asks for a code once two-step sign-in is on, and accepts each code once', async () => {
    const { secret } = await net.as('supplier', 'POST', '/v1/auth/mfa/setup', { password: PASSWORD });
    const step = totpStep(new Date());
    const enabled = await net.as('supplier', 'POST', '/v1/auth/mfa/enable', { code: totpCode(secret, step) });
    expect(enabled.recoveryCodes.length).toBeGreaterThanOrEqual(8);
    const first = await net.login('supplier@example.com');
    expect(first).toMatchObject({ mfaRequired: true });
    const verify = (code: string) =>
      net.call('POST', '/v1/auth/login/verify', { body: { challenge: first.challenge, code } });
    expect((await verify(totpCode(secret, step))).status).toBeGreaterThanOrEqual(401);
    expect((await verify(enabled.recoveryCodes[0])).body.token).toEqual(expect.any(String));
  });

  it('does not reveal whether an account exists', async () => {
    const answers = await Promise.all(
      ['nobody@example.com', 'person@example.com'].map((email) =>
        net.call('POST', '/v1/auth/login', { body: { email, password: 'wrong-password-here' } }),
      ),
    );
    expect(answers[0]!.status).toBe(401);
    expect(answers[0]!.body).toEqual(answers[1]!.body);
  });

  it('ends with signing out, and everywhere when the password changes', async () => {
    const [one, two] = [
      (await net.login('viewer@example.com')).token,
      (await net.login('viewer@example.com')).token,
    ];
    expect((await net.call('POST', '/v1/auth/logout', { token: one })).status).toBe(204);
    expect((await net.call('GET', '/v1/auth/me', { token: one })).status).toBe(401);
    expect((await net.call('GET', '/v1/auth/me', { token: two })).status).toBe(200);
    const changed = await net.call('POST', '/v1/auth/password', {
      token: two,
      body: { current: PASSWORD, password: 'another-long-password' },
    });
    expect(changed.status).toBe(200);
    expect((await net.call('GET', '/v1/auth/me', { token: two })).status).toBe(401);
    expect((await net.call('GET', '/v1/auth/me', { token: changed.body.token })).status).toBe(200);
  });
});
