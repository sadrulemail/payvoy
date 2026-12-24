import { describe, expect, it } from 'vitest';
import {
  nameSimilarity,
  approvalsForAmount,
  buildMerkleTree,
  bytes32ToText,
  checkDisclosure,
  checkHistory,
  checksumAddress,
  disclose,
  discountedAmount,
  documentHash,
  fairAmount,
  findLookalikes,
  formatMoney,
  getMerkleProof,
  giveWithTolerance,
  hasValidChecksum,
  historyHash,
  invoiceFields,
  invoiceTotals,
  looksAlike,
  makePayslip,
  newReference,
  newSeed,
  offerForBuy,
  offerForSell,
  policyProblem,
  readAmount,
  readCsv,
  readPain001,
  readUbl,
  readXml,
  screenName,
  spreadOf,
  textToBytes32,
  toMicro,
  toPrice,
  travelRuleMessage,
  travelRuleThreshold,
  usdMicros,
  verifyMerkleProof,
  writeCamt053,
  writeUbl,
  ZERO_HASH,
  type ApprovalPolicy,
  type HistoryEvent,
  type InvoiceDocument,
} from '../src/index.js';

const lines = [
  { description: 'Sensor modules, 40 mm', quantity: 120, unitPrice: toMicro(310.5), taxRate: 0 },
  {
    description: 'Calibration & "acceptance" test <on site>',
    quantity: 1,
    unitPrice: toMicro(2400),
    taxRate: 0,
  },
];
const party = (name: string, country: string) => ({
  name,
  country,
  address: '1 Harbour Way',
  taxId: null,
  email: 'accounts@example.com',
});
const invoice: InvoiceDocument = {
  number: 'KP-2026-0041',
  issuedOn: '2026-12-01',
  dueOn: '2027-01-15',
  currency: 'EUR',
  seller: party('Kaito Precision Pte Ltd', 'SG'),
  buyer: party('Northwind Instruments Ltd', 'IE'),
  lines,
  taxTreatment: 'export',
  reference: 'PO-7781',
  notes: null,
  discount: { percent: 2, until: '2026-12-15' },
  totals: invoiceTotals(lines),
};

describe('invoices', () => {
  it('add up, with tax per rate on the sum', () => {
    const totals = invoiceTotals([
      { description: 'a', quantity: 3, unitPrice: toMicro(33.33), taxRate: 20 },
      { description: 'b', quantity: 1, unitPrice: toMicro(0.02), taxRate: 20 },
      { description: 'c', quantity: 2, unitPrice: toMicro(10), taxRate: 5 },
    ]);
    expect(totals).toEqual({
      net: toMicro(120.01),
      tax: toMicro(21),
      total: toMicro(141.01),
      taxes: [
        { rate: 20, net: toMicro(100.01), tax: toMicro(20) },
        { rate: 5, net: toMicro(20), tax: toMicro(1) },
      ],
    });
  });

  it('take the discount as the contract does', () => {
    expect(discountedAmount(100_000_001, 200)).toBe(98_000_001);
  });

  it('survive the way through UBL and back', () => {
    const xml = writeUbl(invoice, {
      account: 'eip155:31337:0x00000000000000000000000000000000000000A1',
      coin: 'dEUR',
    });
    expect(xml).toContain('VATEX-EU-G');
    expect(xml).toContain('&lt;on site&gt;');
    const { document, payTo, payable, warnings } = readUbl(xml);
    expect(payTo).toBe('0x00000000000000000000000000000000000000A1');
    expect(payable).toBe(invoice.totals.total);
    expect(warnings).toEqual([]);
    expect(document).toMatchObject({
      number: invoice.number,
      dueOn: invoice.dueOn,
      currency: 'EUR',
      lines,
      taxTreatment: 'export',
      reference: 'PO-7781',
      totals: invoice.totals,
    });
    expect(document.seller).toMatchObject({ name: 'Kaito Precision Pte Ltd', country: 'SG' });
  });

  it('can be sealed and shown field by field', () => {
    const seed = newSeed();
    const hash = documentHash(invoiceFields(invoice), seed);
    const shown = disclose(invoiceFields(invoice), seed, ['totals', 'dueOn']);
    expect(shown.revealed.map((field) => field.path)).toEqual(['dueOn', 'totals']);
    expect(JSON.stringify(shown)).not.toContain('Kaito');
    expect(checkDisclosure(shown, hash)).toBe(true);
    const changed = structuredClone(shown);
    changed.revealed[0]!.value = '2027-06-30';
    expect(checkDisclosure(changed, hash)).toBe(false);
    const { seller: _gone, ...rest } = shown.hidden;
    expect(checkDisclosure({ ...shown, hidden: rest }, hash)).toBe(false);
    expect(documentHash(invoiceFields(invoice), newSeed())).not.toBe(hash);
  });
});

describe('XML', () => {
  it('refuses files that try something', () => {
    const attack = '<?xml version="1.0"?><!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><a>&x;</a>';
    expect(() => readXml(attack)).toThrow('declares its own');
    for (const broken of ['<a><b></a></b>', '<a>', 'text', '<a/><b/>', '<a b="1></a>', '']) {
      expect(() => readXml(broken), broken).toThrow('not well formed');
    }
    expect(() => readXml('<a>'.repeat(100) + '</a>'.repeat(100))).toThrow('too deeply');
  });
  it('reads text, attributes, prefixes and escapes', () => {
    const node = readXml(
      '<x:a xmlns:x="u" n=\'1 &amp; 2\'><!-- c --><x:b>5 &lt; 6 &#x20AC;</x:b><c><![CDATA[<raw>]]></c></x:a>',
    );
    expect(node.name).toBe('a');
    expect(node.attributes.n).toBe('1 & 2');
    expect(node.children.map((child) => child.text)).toEqual(['5 < 6 €', '<raw>']);
  });
});

describe('bank files', () => {
  it('write a statement', () => {
    const xml = writeCamt053({
      id: 'NW-EUR-2026-12',
      createdAt: '2026-12-31T23:59:59.000Z',
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-31T23:59:59.000Z',
      owner: 'Northwind & Co',
      address: '0x00000000000000000000000000000000000000A1',
      currency: 'EUR',
      opening: toMicro(100),
      closing: toMicro(87.51945),
      entries: [
        {
          id: '1',
          at: '2026-12-03T10:00:00.000Z',
          amount: toMicro(-12.48055),
          counterparty: 'Kaito',
          reference: 'PV-7K3Q9M2D',
          details: 'Invoice KP-1',
          kind: 'invoice',
          txHash: '0xabc',
          blockNumber: 7,
        },
      ],
    });
    const statement = readXml(xml).children[0]!.children[1]!;
    const entry = statement.children.find((child) => child.name === 'Ntry')!;
    expect(entry.children.find((child) => child.name === 'Amt')!.text).toBe('12.48055');
    expect(entry.children.find((child) => child.name === 'CdtDbtInd')!.text).toBe('DBIT');
    expect(xml).toContain('<Amt Ccy="EUR">100.00</Amt>');
    for (const id of xml.matchAll(/<Id>([^<]+)<\/Id>/g)) {
      if (!id[1]!.startsWith('0x')) expect(id[1]!.length).toBeLessThanOrEqual(35);
    }
  });

  it('read a payment file', () => {
    const xml = `<?xml version="1.0"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.09"><CstmrCdtTrfInitn>
      <GrpHdr><MsgId>1</MsgId></GrpHdr><PmtInf><ReqdExctnDt><Dt>2027-01-04</Dt></ReqdExctnDt>
      <CdtTrfTxInf><PmtId><EndToEndId>E-1</EndToEndId></PmtId><Amt><InstdAmt Ccy="EUR">1250.40</InstdAmt></Amt>
      <Cdtr><Nm>Lumen Studio</Nm><PstlAdr><Ctry>PT</Ctry></PstlAdr></Cdtr>
      <CdtrAcct><Prxy><Id>0x5fbdb2315678afecb367f032d93f642f64180aa3</Id></Prxy></CdtrAcct>
      <RmtInf><Ustrd>Design work</Ustrd></RmtInf></CdtTrfTxInf></PmtInf></CstmrCdtTrfInitn></Document>`;
    expect(readPain001(xml)).toEqual([
      {
        endToEndId: 'E-1',
        amount: toMicro(1250.4),
        currency: 'EUR',
        name: 'Lumen Studio',
        country: 'PT',
        address: '0x5fbdb2315678afecb367f032d93f642f64180aa3',
        details: 'Design work',
        executeOn: '2027-01-04',
      },
    ]);
    expect(() => readPain001('<a/>')).toThrow('pain.001');
  });

  it('read spreadsheets from different countries', () => {
    expect(readCsv('\uFEFFName;Net amount\r\n"Ana ""A"" Lima";1.250,40\r\n\r\n')).toEqual([
      { name: 'Ana "A" Lima', net_amount: '1.250,40' },
    ]);
    const cases: [string, number | null][] = [
      ['1,234.50', 1234.5],
      ['1.234,50', 1234.5],
      ["1'234.50", 1234.5],
      ['1 234,5', 1234.5],
      ['1,234', 1234],
      ['1.234.567', 1_234_567],
      ['0.125', 0.125],
      ['12.5', 12.5],
      ['1200', 1200],
      ['-5', null],
      ['=1+1', null],
      ['', null],
    ];
    for (const [text, value] of cases) expect(readAmount(text), text).toBe(value);
  });
});

describe('approval rules', () => {
  const policy: ApprovalPolicy = {
    adminApprovals: 2,
    newPayeeApprovals: 1,
    payeeDelay: 86_400,
    tiers: [
      { upTo: toMicro(1000), approvals: 1 },
      { upTo: toMicro(50_000), approvals: 2 },
      { upTo: null, approvals: 3 },
    ],
  };
  const needed = (usd: number | null, options = {}) =>
    approvalsForAmount(policy, usd === null ? null : toMicro(usd), { approvers: 3, ...options });
  it('rise with the amount', () => {
    expect([needed(1000), needed(1000.01), needed(50_000), needed(50_001), needed(null)]).toEqual([
      1, 2, 2, 3, 3,
    ]);
  });
  it('count what was released today', () => {
    const releasedToday = (level: number) => (level === 1 ? toMicro(900) : 0);
    expect([needed(100, { releasedToday }), needed(101, { releasedToday })]).toEqual([1, 2]);
  });
  it('ask for one more person when the payee is new, up to everyone', () => {
    expect([needed(10, { newPayee: true }), needed(60_000, { newPayee: true })]).toEqual([2, 3]);
  });
  it('are checked before they are proposed', () => {
    const signers = { admins: 2, approvers: 3 };
    expect(policyProblem(policy, signers)).toBeNull();
    expect(policyProblem(policy, { admins: 1, approvers: 3 })).toContain('administrators');
    expect(policyProblem(policy, { admins: 2, approvers: 2 })).toContain('3 approvals');
    expect(policyProblem({ ...policy, tiers: [{ upTo: 5, approvals: 1 }] }, signers)).toContain('open-ended');
    const falling = [
      { upTo: 5, approvals: 2 },
      { upTo: null, approvals: 1 },
    ];
    expect(policyProblem({ ...policy, tiers: falling }, signers)).toContain('fewer');
  });
});

describe('exchange', () => {
  const eur = toPrice(1.17);
  const usd = toPrice(1);
  it('quotes around the reference rate, in whole cents and never above it', () => {
    const sell = offerForSell(toMicro(10_000), usd, eur, 25);
    expect(sell).toEqual({ sellAmount: toMicro(10_000), buyAmount: toMicro(8525.64) });
    expect(sell.buyAmount).toBeLessThan(fairAmount(sell.sellAmount, usd, eur));
    expect(spreadOf(sell, usd, eur)).toBeCloseTo(25, 0);
    const buy = offerForBuy(toMicro(5000), usd, eur, 25);
    expect(buy.sellAmount).toBe(toMicro(5864.67));
    // 5,893.99335 rounded up to the cent: the amount has to arrive even if the rate moves.
    expect(giveWithTolerance(buy.sellAmount, 50)).toBe(toMicro(5894));
    expect(usdMicros(toMicro(100), eur)).toBe(toMicro(117));
  });
});

describe('people and money', () => {
  it('works out payslips', () => {
    const slip = makePayslip(
      toMicro(5000),
      [{ label: 'Bonus', amount: toMicro(500) }],
      [
        { label: 'Income tax', percent: 21.5, amount: null },
        { label: 'Pension', percent: null, amount: toMicro(120) },
      ],
    );
    expect(slip.gross).toBe(toMicro(5500));
    expect(slip.net).toBe(toMicro(5500 - 1182.5 - 120));
  });
  it('writes money with its currency code', () => {
    expect(formatMoney(toMicro(12_480), 'EUR')).toBe('12,480.00 EUR');
    expect(formatMoney(toMicro(0.123456), 'EUR', true)).toBe('0.123456 EUR');
  });
  it('makes references that fit the chain', () => {
    const reference = newReference();
    expect(reference).toMatch(/^PV-[2-9A-HJ-KM-NP-TV-Z]{8}$/);
    expect(bytes32ToText(textToBytes32(reference))).toBe(reference);
  });
});

describe('addresses', () => {
  const real = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';
  it('are checked for typing mistakes', () => {
    expect(checksumAddress(real.toLowerCase())).toBe(real);
    expect(hasValidChecksum(real)).toBe(true);
    expect(hasValidChecksum(real.replace('BF', 'bF'))).toBe(false);
    expect(hasValidChecksum(real.toLowerCase())).toBe(true);
  });
  it('that only look like a known one are found', () => {
    const twin = '0xd8d1111111111111111111111111111111116045';
    expect(looksAlike(real, twin)).toBe(true);
    expect(looksAlike(real, real.toLowerCase())).toBe(false);
    expect(findLookalikes(twin, [{ address: real, name: 'Vendor' }])).toHaveLength(1);
  });
});

describe('compliance', () => {
  it('finds names on the watch list despite spelling', () => {
    expect(screenName('CORVANE HOLDINGS LTD.')[0]?.reference).toBe('DEMO-0001');
    expect(screenName('Northwind Instruments')).toEqual([]);
  });
  it('looks past legal forms, whatever country they are from', () => {
    for (const [one, other] of [
      ['Talleres Mirasol', 'Talleres Mirasol S.A. de C.V.'],
      ['Kovo Brno', 'KOVO BRNO s.r.o.'],
      ['Zakład Metalowy', 'Zakład Metalowy Sp. z o.o.'],
      ['Kestrel Bay Precision', 'Kestrel Bay Precision (Pte.) Ltd.'],
    ] as const) {
      expect(nameSimilarity(one, other), other).toBe(1);
    }
    // Nothing but such words is still a name.
    expect(nameSimilarity('The Company', 'The Corporation Limited')).toBeLessThan(0.5);
    expect(nameSimilarity('Crates and More', 'Pallets and More')).toBeLessThan(0.5);
  });
  it('finds other spellings, other word orders and moved spaces, but not every similar name', () => {
    const found = (name: string) => screenName(name).map((match) => match.reference);
    for (const name of ['Ilya Marenkova', 'Marenkov, Ilja', 'ÍLYA MARENKÓV'])
      expect(found(name), name).toEqual(['DEMO-0002']);
    for (const name of [
      'Nord Haven Shipping & Trading ApS',
      'Nordhaven Trading',
      'Nordhaven Shiping and Trading',
    ]) {
      expect(found(name), name).toEqual(['DEMO-0003']);
    }
    expect(found('Corvain Holding')).toEqual(['DEMO-0001']);
    for (const name of [
      'Ilya Petrov',
      'Marina Makarova',
      'Ostrava Instruments',
      'Shipping and Trading Ltd',
      'Haven Holdings',
      'Ana Beatriz Moura',
      'Talleres Mirasol S.A. de C.V.',
      'Baltic Crate Works OÜ',
    ]) {
      expect(found(name), name).toEqual([]);
    }
  });
  it('writes Travel Rule messages', () => {
    const message = travelRuleMessage({
      originator: {
        name: 'Northwind',
        isPerson: false,
        country: 'IE',
        address: null,
        registrationNo: '1',
        account: '0xa',
      },
      beneficiary: {
        name: 'Ana Lima',
        isPerson: true,
        country: 'PT',
        address: null,
        registrationNo: null,
        account: '0xb',
      },
      amount: toMicro(1200),
      currency: 'EUR',
      reference: 'PV-1',
      provider: 'Payvoy',
    });
    expect(JSON.stringify(message)).toContain('"primaryIdentifier":"Lima"');
    expect([travelRuleThreshold('DE'), travelRuleThreshold('US'), travelRuleThreshold('KE')]).toEqual([
      0, 3000, 1000,
    ]);
  });
});

describe('history', () => {
  const events = Array.from({ length: 5 }, (_, i) => i).reduce<(HistoryEvent & { hash: `0x${string}` })[]>(
    (list, i) => {
      const event: HistoryEvent = {
        seq: i + 1,
        id: `id-${i}`,
        type: 'order.created',
        at: '2026-12-01T00:00:00.000Z',
        actor: { orgId: null, orgName: 'Payvoy', userId: null },
        subject: { type: 'order', id: String(i) },
        data: { i },
        prevHash: list[i - 1]?.hash ?? ZERO_HASH,
      };
      return [...list, { ...event, hash: historyHash(event) }];
    },
    [],
  );
  it('notices any change', () => {
    expect(checkHistory(events, ZERO_HASH)).toEqual({ ok: true, count: 5 });
    const changed = structuredClone(events);
    changed[2]!.data = { i: 99 };
    expect(checkHistory(changed, ZERO_HASH)).toMatchObject({ ok: false, brokenAt: 3 });
    expect(checkHistory([...events.slice(0, 2), ...events.slice(3)], ZERO_HASH).ok).toBe(false);
  });
  it('proves single entries', () => {
    const tree = buildMerkleTree(events.map((event) => event.hash));
    expect(verifyMerkleProof(events[4]!.hash, getMerkleProof(tree, 4), tree.root)).toBe(true);
    expect(verifyMerkleProof(events[3]!.hash, getMerkleProof(tree, 4), tree.root)).toBe(false);
  });
});
