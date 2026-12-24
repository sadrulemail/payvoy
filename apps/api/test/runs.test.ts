import { checkPayLine, type Hex } from '@payvoy/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestNetwork, DAY, M, type Json, type TestNetwork } from './helpers.js';

let net: TestNetwork;
beforeAll(async () => {
  net = await createTestNetwork();
});
afterAll(() => net.close());

const daniel = `0x${'d1'.repeat(20)}` as Hex;
const tomasz = `0x${'d2'.repeat(20)}` as Hex;
const block = (address: Hex, blocked: boolean) =>
  net.as('operator', 'POST', '/v1/platform/blocked-addresses', { address, blocked, reason: 'Testing' });

describe('payroll', () => {
  let run: Json;

  it('puts people on the payroll with one approval', async () => {
    const base = { isPerson: true, contract: 'employee', title: 'Engineer', startedOn: '2027-01-01' };
    const { people, orderId } = await net.as('buyer', 'POST', '/v1/people', {
      people: [
        {
          ...base,
          name: 'Ana Moura',
          orgId: net.ids.person,
          currency: 'BRL',
          basePay: 9_000 * M,
          deductions: [
            { label: 'Income tax', percent: 20, amount: null },
            { label: 'Pension', percent: null, amount: 100 * M },
          ],
        },
        { ...base, name: 'Daniel Osei', address: daniel, country: 'GH', currency: 'USD', basePay: 2_400 * M },
        {
          ...base,
          name: 'Tomasz Zielinski',
          address: tomasz,
          country: 'PL',
          currency: 'EUR',
          basePay: 3_100 * M,
          contract: 'contractor',
        },
      ],
    });
    expect(people.map((person: Json) => [person.name, person.netPay / M])).toEqual([
      ['Ana Moura', 7_100],
      ['Daniel Osei', 2_400],
      ['Tomasz Zielinski', 3_100],
    ]);
    await net.approve({ id: orderId }, 'buyer');
    await net.travel(DAY + 60);
    expect((await net.as('buyer', 'GET', '/v1/people')).every((person: Json) => person.known)).toBe(true);
  });

  it('plans the month: what comes out of balances, what is converted, what it costs', async () => {
    run = await net.as('member', 'POST', '/v1/runs/payroll', { period: '2027-01', funding: 'EUR' });
    expect(run).toMatchObject({ status: 'draft', title: 'Payroll January 2027', funding: 'EUR' });
    const source = Object.fromEntries(run.plan.needs.map((need: Json) => [need.currency, need.source]));
    expect(source).toEqual({ BRL: 'conversion', USD: 'balance', EUR: 'balance' });
    const line = run.lines.find((entry: Json) => entry.name === 'Daniel Osei');
    run = await net.as('member', 'PUT', `/v1/runs/${run.id}/lines/${line.id}/extras`, {
      extras: [{ label: 'Night shifts', amount: 150 * M }],
    });
    expect(run.lines.find((entry: Json) => entry.id === line.id)).toMatchObject({
      amount: 2_550 * M,
      payslip: { base: 2_400 * M, gross: 2_550 * M, net: 2_550 * M },
    });
  });

  it('pays everybody in their own currency after one order is approved', async () => {
    run = await net.as('member', 'POST', `/v1/runs/${run.id}/submit`);
    expect(run.status).toBe('awaiting_approval');
    expect(run.order.approvals.needed).toBe(2);
    // Whoever approves sees every balance the run draws on, not only the first.
    expect(run.order.amounts).toEqual(
      run.budgets.map((budget: Json) => ({ currency: budget.currency, amount: budget.maxSpend })),
    );
    expect(run.order.amounts.length).toBeGreaterThan(1);
    expect(run.order.warnings).toEqual([
      'Daniel Osei: 150.00 USD extra, for Night shifts.',
      'Ana Moura, Daniel Osei, Tomasz Zielinski: On the payroll for the first time.',
    ]);
    // They also sign which coins the run may buy, so nobody can sell it more than it needs.
    const { message } = await net.as('buyer', 'GET', `/v1/orders/${run.order.id}`);
    expect(message.purchases).toEqual([
      { token: net.chain.coin('BRL').address, maxAmount: 7_100 * M + 7.1 * M },
    ]);
    expect(
      (await net.refused('member', 'PATCH', `/v1/runs/${run.id}`, { title: 'Something else' })).status,
    ).toBe(409);
    await net.approve(run.order, 'buyer', 'approver');
    run = await net.as('buyer', 'GET', `/v1/runs/${run.id}`);
    expect(run.lines.map((line: Json) => [line.name, line.status, line.error])).toEqual([
      ['Ana Moura', 'paid', null],
      ['Daniel Osei', 'paid', null],
      ['Tomasz Zielinski', 'paid', null],
    ]);
    expect(run.status).toBe('paid');
    expect(await net.balance('person', 'BRL')).toBe(7_100 * M);
    expect(await net.chain.balance('USD', daniel)).toBe(2_550 * M);
    expect(await net.chain.balance('EUR', tomasz)).toBe(3_100 * M);
    await net.booksMatch('buyer', ['EUR', 'USD', 'BRL']);
    const entries = await net.as('buyer', 'GET', '/v1/entries?kind=payroll');
    expect(entries.map((entry: Json) => entry.counterparty.name).sort()).toEqual([
      'Ana Moura',
      'Daniel Osei',
      'Tomasz Zielinski',
    ]);
  });

  it('shows a payslip to the person paid, with a proof that needs no trust in Payvoy', async () => {
    const [slip] = await net.as('person', 'GET', '/v1/my-pay');
    expect(slip).toMatchObject({ employer: 'Blackwater Tools Ltd', amount: 7_100 * M, currency: 'BRL' });
    expect(slip.payslip.deductions).toHaveLength(2);
    const { line, proof, linesRoot, runId } = slip.proof;
    expect(checkPayLine(line, proof, linesRoot)).toBe(true);
    expect(checkPayLine({ ...line, amount: line.amount + 1 }, proof, linesRoot)).toBe(false);
    const onChain = await net.chain.read<{ linesRoot: Hex }>({ account: net.accounts.buyer }, 'getRun', [
      runId,
    ]);
    expect(onChain.linesRoot).toBe(linesRoot);
    expect(await net.as('outsider', 'GET', '/v1/my-pay')).toEqual([]);
  });

  it('goes on when one payment fails, tries it again later, and never pays anyone twice', async () => {
    await block(tomasz, true);
    let next = await net.as('member', 'POST', '/v1/runs/payroll', { period: '2027-02', funding: 'EUR' });
    // The check before sending finds the block; here it comes up only after the run was approved.
    await block(tomasz, false);
    next = await net.as('member', 'POST', `/v1/runs/${next.id}/submit`);
    expect(next.order.warnings).toEqual([]);
    await block(tomasz, true);
    await net.approve(next.order, 'buyer', 'approver');
    next = await net.as('buyer', 'GET', `/v1/runs/${next.id}`);
    expect(next.status).toBe('incomplete');
    expect(next.lines.map((line: Json) => line.status)).toEqual(['paid', 'paid', 'failed']);
    expect(next.lines[2].error).toMatch(/block/i);
    await block(tomasz, false);
    const [ana, dan, tom] = await Promise.all([
      net.balance('person', 'BRL'),
      net.chain.balance('USD', daniel),
      net.chain.balance('EUR', tomasz),
    ]);
    next = await net.as('buyer', 'POST', `/v1/runs/${next.id}/retry`);
    expect(next.status).toBe('paid');
    expect(await net.balance('person', 'BRL')).toBe(ana);
    expect(await net.chain.balance('USD', daniel)).toBe(dan);
    expect(await net.chain.balance('EUR', tomasz)).toBe(tom + 3_100 * M);
    // The contract refuses a line that was paid, whoever sends it.
    expect((await net.refused('buyer', 'POST', `/v1/runs/${next.id}/retry`)).status).toBe(409);
    await net.booksMatch('buyer', ['EUR', 'USD', 'BRL']);
  });

  it('can be stopped, and what was not paid goes into a new run', async () => {
    let next = await net.as('member', 'POST', '/v1/runs/payroll', { period: '2027-03', funding: 'EUR' });
    next = await net.as('member', 'POST', `/v1/runs/${next.id}/submit`);
    await block(daniel, true);
    await net.approve(next.order, 'buyer', 'approver');
    // As long as the contract accepts this run, a second one could pay the same people again.
    expect((await net.refused('member', 'POST', `/v1/runs/${next.id}/repeat-unpaid`)).status).toBe(409);
    const stop = await net.as('buyer', 'POST', `/v1/runs/${next.id}/stop`);
    await net.approve(stop, 'approver');
    await block(daniel, false);
    expect(await net.as('buyer', 'GET', `/v1/runs/${next.id}`)).toMatchObject({
      status: 'stopped',
      repeatable: 1,
    });
    expect((await net.refused('buyer', 'POST', `/v1/runs/${next.id}/retry`)).status).toBe(409);
    const rest = await net.as('member', 'POST', `/v1/runs/${next.id}/repeat-unpaid`);
    expect(rest.lines.map((line: Json) => line.name)).toEqual(['Daniel Osei']);
    expect(rest.title).toBe('Payroll March 2027, the rest');

    // Whoever tries the same again finds nothing left to pay, until the new draft is thrown away.
    expect((await net.as('buyer', 'GET', `/v1/runs/${next.id}`)).repeatable).toBe(0);
    expect((await net.refused('buyer', 'POST', `/v1/runs/${next.id}/repeat-unpaid`)).status).toBe(409);
    await net.as('member', 'POST', `/v1/runs/${rest.id}/discard`);
    expect((await net.as('buyer', 'GET', `/v1/runs/${next.id}`)).repeatable).toBe(1);
  });

  it('never puts anyone on two runs for the same month', async () => {
    const start = (period: string) =>
      net.as('member', 'POST', '/v1/runs/payroll', { period, funding: 'EUR' });
    // In March everybody but Daniel is paid, so only Daniel is left.
    const march = await start('2027-03');
    expect(march.lines.map((line: Json) => line.name)).toEqual(['Daniel Osei']);
    expect(march.leftOut).toEqual(['Ana Moura', 'Tomasz Zielinski']);
    const again = await net.refused('buyer', 'POST', '/v1/runs/payroll', { period: '2027-03' });
    expect(again.status).toBe(409);
    await net.as('member', 'POST', `/v1/runs/${march.id}/discard`);

    // Two people press the button at the same moment.
    const both = await Promise.allSettled([start('2027-04'), start('2027-04')]);
    expect(both.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    const draft = both.find((entry) => entry.status === 'fulfilled')!;
    await net.as('member', 'POST', `/v1/runs/${draft.value.id}/discard`);
  });

  it('can be sent again after it was turned down or taken back', async () => {
    const run = await net.as('member', 'POST', '/v1/runs/payroll', { period: '2027-06', funding: 'EUR' });
    const submit = () => net.call('POST', `/v1/runs/${run.id}/submit`, { token: net.tokens.member });
    await block(daniel, true);
    const blocked = await submit();
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.message).toMatch(/^The address of Daniel Osei is blocked/);
    await block(daniel, false);
    const first = (await submit()).body;
    expect(first.reference).toBe(run.reference);
    await net.as('buyer', 'POST', `/v1/orders/${first.order.id}/reject`, { reason: 'Daniel is on leave.' });
    expect((await net.as('member', 'GET', `/v1/runs/${run.id}`)).status).toBe('draft');

    // Two people press the button at the same moment.
    const both = await Promise.all([submit(), submit()]);
    expect(both.map(({ status }) => status).sort()).toEqual([200, 409]);
    const second = both.find(({ status }) => status === 200)!.body;
    expect(second.reference).toBe(`${run.reference}-2`);
    expect(second.order.reference).toBe(second.reference);
    await net.as('member', 'POST', `/v1/orders/${second.order.id}/cancel`);
    expect((await submit()).body.reference).toBe(`${run.reference}-3`);

    const { order } = await net.as('member', 'GET', `/v1/runs/${run.id}`);
    await net.as('member', 'POST', `/v1/orders/${order.id}/cancel`);
    await net.as('member', 'POST', `/v1/runs/${run.id}/discard`);
  });

  it('ends a run whose approval ran out, and frees what it did not pay', async () => {
    const people = await net.as('member', 'GET', '/v1/people');
    const { id } = people.find((person: Json) => person.name === 'Tomasz Zielinski');
    await net.as('member', 'PATCH', `/v1/people/${id}`, {
      basePay: 3_300 * M,
      deductions: [{ label: 'Pension', percent: 5, amount: null }],
    });
    let next = await net.as('member', 'POST', '/v1/runs/payroll', { period: '2027-05', funding: 'EUR' });
    next = await net.as('member', 'POST', `/v1/runs/${next.id}/submit`);
    // Whoever approves is told that somebody's pay has changed since the last time.
    expect(next.order.warnings).toEqual([
      'Tomasz Zielinski: Base pay is 3,300.00 EUR. Last time it was 3,100.00 EUR.',
      'Tomasz Zielinski: Something else is withheld than last time.',
    ]);
    await block(daniel, true);
    await net.approve(next.order, 'buyer', 'approver');
    expect((await net.as('buyer', 'GET', `/v1/runs/${next.id}`)).status).toBe('incomplete');
    await block(daniel, false);
    await net.travel(15 * DAY);
    const rest = await net.as('member', 'POST', `/v1/runs/${next.id}/repeat-unpaid`);
    const ended = await net.as('buyer', 'GET', `/v1/runs/${next.id}`);
    expect(ended.status).toBe('stopped');
    expect(ended.history.map((entry: Json) => entry.type)).toContain('run.stopped');
    expect(rest.lines.map((line: Json) => line.name)).toEqual(['Daniel Osei']);
    await net.as('member', 'POST', `/v1/runs/${rest.id}/discard`);
  });
});

describe('the people on the payroll', () => {
  it('come from the address book too, and can come back after they left', async () => {
    const add = (name: string, address: Hex, more: object = {}) => ({
      people: [
        {
          name,
          address,
          title: 'Welder',
          contract: 'contractor',
          country: 'GH',
          basePay: 1_800 * M,
          startedOn: '2027-08-01',
          ...more,
        },
      ],
    });
    const named = (people: Json[], name: string) => people.find((person) => person.name === name);
    const refused = async (body: object) => (await net.refused('member', 'POST', '/v1/people', body)).message;

    expect(await refused(add('Daniel Osei', daniel))).toMatch(/on the payroll already/);
    expect(await refused(add('Rosa Lindqvist', daniel))).toMatch(/belongs to Daniel Osei/);
    const { id } = named(await net.as('member', 'GET', '/v1/people'), 'Daniel Osei')!;
    await net.as('member', 'PATCH', `/v1/people/${id}`, { endedOn: '2027-08-15' });
    expect(await refused(add('Daniel Osei', daniel))).toMatch(/after their last day/);
    await net.as('member', 'PATCH', `/v1/people/${id}`, { endedOn: '2027-06-30' });
    const back = await net.as(
      'member',
      'POST',
      '/v1/people',
      add('Daniel Osei', daniel, { currency: 'EUR' }),
    );
    expect(back.orderId).toBeNull();
    expect(named(back.people, 'Daniel Osei')).toMatchObject({
      id,
      title: 'Welder',
      basePay: 1_800 * M,
      currency: 'EUR',
      endedOn: null,
      known: true,
    });

    // One order for the address nobody knew, none for the one in the address book.
    const [femi, rosa] = [`0x${'d5'.repeat(20)}`, `0x${'d6'.repeat(20)}`] as [Hex, Hex];
    await net.knownPayee({ name: 'Femi Adeyemi', address: femi, country: 'NG', currency: 'USD' });
    const both = await net.as('member', 'POST', '/v1/people', {
      people: [...add('Femi Adeyemi', femi).people, ...add('Rosa Lindqvist', rosa).people],
    });
    expect(named(both.people, 'Femi Adeyemi')).toMatchObject({ known: true, currency: 'USD' });
    expect(named(both.people, 'Rosa Lindqvist')).toMatchObject({ known: false });
    const order = await net.as('buyer', 'GET', `/v1/orders/${both.orderId}`);
    expect(order.message.payees).toEqual([rosa]);
  });
});

describe('a list from a spreadsheet', () => {
  it('is checked line by line, then paid as one', async () => {
    const content = [
      'Name;Address;Amount;Currency;Reference',
      `Signe Aaltonen;0x${'e1'.repeat(20)};1.250,50;EUR;Order 4471 came back`,
      `Kojo Bediako;0x${'e2'.repeat(20)};80;USD;`,
      'No Address;0x123;10;USD;',
      `Odd Coin;0x${'e3'.repeat(20)};10;CHF;`,
    ].join('\n');
    const lines = await net.as('member', 'POST', '/v1/runs/read-file', { content });
    expect(lines.map((line: Json) => [line.name, line.amount / M, line.error === null])).toEqual([
      ['Signe Aaltonen', 1_250.5, true],
      ['Kojo Bediako', 80, true],
      ['No Address', 10, false],
      ['Odd Coin', 10, false],
    ]);
    const good = lines.filter((line: Json) => line.error === null);
    let run = await net.as('member', 'POST', '/v1/runs/batch', {
      title: 'Refunds',
      funding: 'EUR',
      lines: good,
    });
    run = await net.as('member', 'POST', `/v1/runs/${run.id}/submit`);
    expect(run.order.message.newPayees).toBe(true);
    // The approvers see what the checks found, and such an order cannot be approved in passing with others.
    expect(run.order.warnings).toEqual([
      expect.stringMatching(/^Signe Aaltonen, Kojo Bediako: Nobody on Payvoy has paid this address yet/),
    ]);
    const { results } = await net.as('buyer', 'POST', '/v1/orders/approve', { ids: [run.order.id] });
    expect(results).toEqual([
      expect.objectContaining({ status: null, error: expect.stringMatching(/look at first/) }),
    ]);
    await net.approve(run.order, 'buyer', 'approver');
    expect(await net.chain.balance('EUR', `0x${'e1'.repeat(20)}`)).toBe(1_250.5 * M);
    expect(await net.chain.balance('USD', `0x${'e2'.repeat(20)}`)).toBe(80 * M);
    // What the payee should read stands in the books; without a message, the title of the run does.
    const entries = await net.as('buyer', 'GET', '/v1/entries?limit=20');
    const details = (name: string) =>
      entries.find((entry: Json) => entry.counterparty.name === name && entry.kind === 'payment')?.details;
    expect(details('Signe Aaltonen')).toBe('Order 4471 came back');
    expect(details('Kojo Bediako')).toBe('Refunds');

    // The same file a second time, with one line in it twice.
    const repeated = await net.as('member', 'POST', '/v1/runs/read-file', {
      content: `${content}\nKojo Bediako;0x${'e2'.repeat(20)};80;USD;`,
    });
    const warnings = repeated.map((line: Json) => line.warnings.join(' '));
    expect(warnings[0]).toMatch(/same amount went to this address on \d+ /);
    expect(warnings[4]).toMatch(/on the list twice/);
  });

  it('pays 60 people in several transactions', async () => {
    const lines = Array.from({ length: 60 }, (_, i) => ({
      name: `Survey respondent ${i + 1}`,
      address: `0x${(0xf00 + i).toString(16).padStart(40, '7')}`,
      currency: 'USD',
      amount: (1 + i) * 10_000,
    }));
    let run = await net.as('member', 'POST', '/v1/runs/batch', {
      title: 'Survey rewards',
      funding: 'USD',
      lines,
    });
    run = await net.as('member', 'POST', `/v1/runs/${run.id}/submit`);
    await net.approve(run.order, 'buyer', 'approver');
    run = await net.as('buyer', 'GET', `/v1/runs/${run.id}`);
    expect(run.status).toBe('paid');
    expect(new Set(run.lines.map((line: Json) => line.txHash)).size).toBe(3);
    expect(await net.chain.balance('USD', lines[59]!.address as Hex)).toBe(600_000);
    await net.booksMatch('buyer');
  });
});

describe('bills', () => {
  const invoice = (number?: string) => ({
    customerOrgId: net.ids.buyer,
    ...(number ? { number } : {}),
    currency: 'MXN',
    dueOn: net.today(20),
    lines: [{ description: 'Steel brackets', quantity: 200, unitPrice: 85 * M, taxRate: 0 }],
    taxTreatment: 'export',
  });

  it('arrive by themselves when the supplier uses Payvoy, and settle the invoice', async () => {
    const issued = await net.as('supplier', 'POST', '/v1/invoices', invoice());
    const [bill] = await net.as('buyer', 'GET', '/v1/bills?status=unpaid');
    expect(bill).toMatchObject({
      number: issued.number,
      amount: 17_000 * M,
      source: 'payvoy',
      status: 'open',
    });
    const payeeId = await net.knownPayee({ name: 'Ocotillo Metalworks SA de CV', orgId: net.ids.supplier });
    expect(payeeId).toBeTruthy();
    const order = await net.as('member', 'POST', '/v1/payments', { billId: bill.id, funding: 'EUR' });
    expect(
      (await net.refused('member', 'POST', '/v1/payments', { billId: bill.id, funding: 'EUR' })).status,
    ).toBe(409);
    await net.approve(order, 'buyer');
    expect(await net.as('buyer', 'GET', `/v1/bills/${bill.id}`)).toMatchObject({
      status: 'paid',
      orderId: order.id,
    });
    const paid = await net.as('supplier', 'GET', `/v1/invoices/${issued.id}`);
    expect(paid).toMatchObject({ status: 'paid', paid: 17_000 * M });
    expect(paid.payments).toHaveLength(1);
  });

  it('come out of an e-invoice exactly as they went in', async () => {
    const issued = await net.as('supplier', 'POST', '/v1/invoices', {
      ...invoice(),
      customerOrgId: null,
      customer: { name: 'Blackwater Tools Ltd', country: 'IE' },
      currency: 'EUR',
      lines: [{ description: 'Brackets & "plates"', quantity: 3, unitPrice: 19.99 * M, taxRate: 0 }],
    });
    const file = await net.call('GET', `/v1/invoices/${issued.id}/e-invoice`, { token: net.tokens.supplier });
    const [entry] = await net.as('buyer', 'POST', '/v1/bills/read-file', { content: file.body });
    expect(entry).toMatchObject({
      supplierName: 'Ocotillo Metalworks SA de CV',
      number: issued.number,
      currency: 'EUR',
      amount: 59.97 * M,
      address: issued.payAddress,
      error: null,
    });
    const saved = await net.as('buyer', 'POST', '/v1/bills/import', { content: file.body });
    expect(saved).toMatchObject({ imported: 1, skipped: 0 });
    expect((await net.as('buyer', 'GET', `/v1/bills/${saved.ids[0]}`)).number).toBe(issued.number);
    // The same bill a second time gets a warning.
    const [again] = await net.as('buyer', 'POST', '/v1/bills/read-file', { content: file.body });
    expect(again.warnings.join()).toMatch(/already have bill/);
  });

  it('are read from a bank payment file and from a spreadsheet', async () => {
    const pain = `<?xml version="1.0"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.09"><CstmrCdtTrfInitn><GrpHdr><MsgId>1</MsgId></GrpHdr>
      <PmtInf><ReqdExctnDt><Dt>2027-06-30</Dt></ReqdExctnDt><CdtTrfTxInf><PmtId><EndToEndId>E2E-77</EndToEndId></PmtId>
      <Amt><InstdAmt Ccy="EUR">412.30</InstdAmt></Amt><Cdtr><Nm>Slaney Freight</Nm><PstlAdr><Ctry>IE</Ctry></PstlAdr></Cdtr>
      <CdtrAcct><Id><Othr><Id>0x${'a7'.repeat(20)}</Id></Othr></Id></CdtrAcct><RmtInf><Ustrd>Waybill 5531</Ustrd></RmtInf></CdtTrfTxInf></PmtInf></CstmrCdtTrfInitn></Document>`;
    expect(await net.as('buyer', 'POST', '/v1/bills/read-file', { content: pain })).toMatchObject([
      {
        supplierName: 'Slaney Freight',
        number: 'Waybill 5531',
        amount: 412.3 * M,
        dueOn: '2027-06-30',
        error: null,
      },
    ]);
    const csv = `supplier,number,amount,currency,due,address\nSlaney Freight,W-1,"1,010.00",EUR,2027-07-01,0x${'a7'.repeat(20)}\n`;
    expect(await net.as('buyer', 'POST', '/v1/bills/read-file', { content: csv })).toMatchObject([
      { supplierName: 'Slaney Freight', amount: 1_010 * M, currency: 'EUR', error: null },
    ]);
    const bomb = '<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "aaaa">]><Invoice>&a;</Invoice>';
    expect((await net.refused('buyer', 'POST', '/v1/bills/read-file', { content: bomb })).status).toBe(400);
  });

  it('warn when a known supplier suddenly has another address', async () => {
    const bill = await net.as('buyer', 'POST', '/v1/bills', {
      supplierName: 'Ocotillo Metalworks SA de CV',
      address: `0x${'99'.repeat(20)}`,
      number: 'A-77',
      currency: 'MXN',
      amount: 5_000 * M,
      issuedOn: net.today(),
      dueOn: net.today(10),
    });
    expect(bill.warnings.join()).toMatch(/by another payment address/);
    await net.as('buyer', 'PATCH', `/v1/bills/${bill.id}`, { dismissed: true });
    expect((await net.as('buyer', 'GET', `/v1/bills/${bill.id}`)).status).toBe('dismissed');
  });

  it('are paid together in one approval, each with its own receipt', async () => {
    const issued = [];
    for (let i = 0; i < 3; i++) issued.push(await net.as('supplier', 'POST', '/v1/invoices', invoice()));
    const open = (await net.as('buyer', 'GET', '/v1/bills?status=open')).filter(
      (bill: Json) => bill.source === 'payvoy',
    );
    expect(open).toHaveLength(3);
    const run = await net.as('member', 'POST', '/v1/bills/pay', {
      billIds: open.map((bill: Json) => bill.id),
      funding: 'EUR',
    });
    await net.approve(run.order, 'buyer', 'approver');
    for (const { id } of issued) {
      expect((await net.as('supplier', 'GET', `/v1/invoices/${id}`)).status).toBe('paid');
    }
    const paid = (await net.as('buyer', 'GET', '/v1/bills?status=paid')).slice(0, 3);
    expect(new Set(paid.map((bill: Json) => bill.receiptId)).size).toBe(3);
    await net.booksMatch('buyer', ['EUR', 'USD', 'MXN']);
    await net.booksMatch('supplier');
  });
});
