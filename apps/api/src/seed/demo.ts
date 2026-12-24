import { addDays, dateOf, DEMO_WATCH_LIST, toMicro, type Currency, type Hex } from '@payvoy/core';
import type { Database } from '../db/client.js';
import { createSettingsStore } from '../lib/settings.js';
import type { Services } from '../services/index.js';
import type { Logger } from '../services/util.js';
import { ALDERMOOR, ANA, KESTREL, LAGOA, MIRASOL, PLATFORM, PRIYA, THORNBURY, WALLETS } from './cast.js';
import { paper } from './papers.js';
import { World, type CastOrg } from './world.js';

/** The story begins this many days ago, or a weekend earlier. `scripts/chain.mjs` starts a new local chain before that. */
export const STORY_DAYS = 172;
const DAY = 86_400_000;
const STATE = 'demo_data';

export async function isDatabaseEmpty(db: Database): Promise<boolean> {
  const { rows } = await db.query('SELECT 1 FROM organizations LIMIT 1');
  return rows.length === 0;
}

/** Half a story would look like a broken product, so a start after an interrupted load says what to do instead. */
export async function assertDemoComplete(db: Database): Promise<void> {
  if ((await createSettingsStore(db).get(STATE)) === 'loading') {
    throw new Error(
      'Loading the demo data was interrupted. Start again with an empty database and a new chain: ' +
        '"docker compose down --volumes" and "docker compose up", or delete apps/api/data and .chain in development.',
    );
  }
}

// ------------------------------------------------------------------ the calendar

/** Days before today, at a time of day in UTC. Business happens on working days. */
function moment(daysAgo: number, time: string): number {
  const at = new Date(Math.floor(Date.now() / DAY) * DAY - daysAgo * DAY);
  while (at.getUTCDay() === 0 || at.getUTCDay() === 6) at.setTime(at.getTime() - DAY);
  const [hours, minutes] = time.split(':').map(Number);
  return at.getTime() + (hours! * 60 + minutes!) * 60_000;
}
/** A date relative to the real today, for due dates. */
const inDays = (days: number): string => addDays(dateOf(new Date()), days);

type Step = () => Promise<unknown>;

class Story {
  private readonly steps: { at: number; run: Step }[] = [];

  constructor(readonly world: World) {}

  /** Things that follow from each other: each comes at least ten minutes after the one before. */
  thread() {
    let last = 0;
    const thread = {
      at: (daysAgo: number, time: string, run: Step) => {
        last = Math.max(moment(daysAgo, time), last + 600_000);
        this.steps.push({ at: last, run });
        return thread;
      },
    };
    return thread;
  }

  async tell(log: Logger): Promise<void> {
    const steps = this.steps.sort((a, b) => a.at - b.at);
    const latest = Date.now() - 60_000;
    let month = '';
    for (const { at, run } of steps) {
      const when = new Date(Math.min(at, latest));
      if (when.toISOString().slice(0, 7) !== month) {
        month = when.toISOString().slice(0, 7);
        log.info(`Demo network: ${month}`);
      }
      await this.world.go(when);
      await run();
    }
  }
}

// ------------------------------------------------------------------ opening

function opening({ thread, world }: Tools): void {
  const open = (org: CastOrg) => () => world.open(org);
  const days = thread();
  PLATFORM.forEach((org) => days.at(171, '08:00', open(org)));
  days
    .at(171, '15:00', () =>
      world.services.fx.updateDesk(world.actor('oskar'), {
        spreadBps: 18,
        extraBps: { MXN: 32, BRL: 38 },
        maxUsd: toMicro(750_000),
      }),
    )
    .at(171, '15:10', () =>
      world.services.fx.updateDesk(world.actor('hana'), {
        spreadBps: 24,
        extraBps: { SGD: 9, MXN: 45, BRL: 55 },
        maxUsd: toMicro(400_000),
      }),
    )
    .at(170, '09:00', open(ALDERMOOR))
    .at(169, '08:10', open(KESTREL))
    .at(169, '15:30', open(MIRASOL))
    .at(168, '09:20', open(THORNBURY))
    .at(168, '12:40', open(LAGOA))
    .at(168, '16:05', open(ANA))
    .at(167, '07:10', open(PRIYA));

  thread().at(110, '10:20', () => world.deposit('maeve', { EUR: 120_000 }));
  thread()
    .at(150, '14:40', async () => {
      const contact = await world.services.team.proposeGuardian(world.actor('maeve'), WALLETS.guardian, 14);
      return world.approve(contact, 'maeve');
    })
    .at(120, '09:15', () =>
      world.services.apiKeys.create(world.actor('maeve'), {
        name: 'Bookkeeping export',
        scopes: ['records:read'],
      }),
    )
    .at(60, '11:05', () =>
      world.services.apiKeys.create(world.actor('maeve'), {
        name: 'Finance assistant',
        scopes: ['records:read', 'payments:draft'],
      }),
    );
}

/** Who is in whose address book, and who is on the payroll. */
function addressBooks({ thread, world }: Tools): void {
  const { payees, runs } = world.services;
  const orgId = (key: string) => world.actor(key).orgId;
  const add =
    (preparer: string, approver: string, list: () => Parameters<typeof payees.addMany>[1]) => async () => {
      const { orderId } = await payees.addMany(world.actor(preparer), list());
      return world.approve({ id: orderId!, status: 'awaiting_approval' }, approver);
    };
  thread()
    .at(
      167,
      '10:15',
      add('tobias', 'maeve', () => [
        { name: KESTREL.name, orgId: orgId('wei') },
        { name: MIRASOL.name, orgId: orgId('rodrigo') },
        { name: LAGOA.name, orgId: orgId('caio') },
        { name: 'Nordwind Freight GmbH', address: WALLETS.nordwind, country: 'DE', currency: 'EUR' },
        { name: 'Baltic Crate Works OÜ', address: WALLETS.crates, country: 'EE', currency: 'EUR' },
      ]),
    )
    .at(166, '11:30', async () => {
      const startedOn = addDays(world.today(), -200);
      const { orderId } = await runs.addPeople(world.actor('maeve'), [
        {
          name: ANA.name,
          isPerson: true,
          orgId: orgId('ana'),
          currency: 'BRL',
          contract: 'contractor',
          title: 'Embedded software',
          basePay: toMicro(11_400),
          startedOn,
        },
        {
          name: PRIYA.name,
          isPerson: true,
          orgId: orgId('priya'),
          currency: 'USD',
          contract: 'contractor',
          title: 'Test automation',
          basePay: toMicro(5_200),
          startedOn,
        },
        {
          name: 'Daniel Osei',
          isPerson: true,
          address: WALLETS.daniel,
          country: 'GH',
          currency: 'USD',
          contract: 'employee',
          title: 'Field service',
          basePay: toMicro(4_100),
          deductions: [{ label: 'Health plan', percent: null, amount: toMicro(85) }],
          startedOn,
        },
        {
          name: 'Tomasz Zielinski',
          isPerson: true,
          address: WALLETS.tomasz,
          country: 'PL',
          currency: 'EUR',
          contract: 'employee',
          title: 'Mechanical design',
          basePay: toMicro(5_600),
          deductions: [
            { label: 'Income tax', percent: 17, amount: null },
            { label: 'Pension', percent: 5, amount: null },
          ],
          startedOn,
        },
        {
          name: 'Lucía Herrera',
          isPerson: true,
          address: WALLETS.lucia,
          country: 'MX',
          currency: 'MXN',
          contract: 'employee',
          title: 'Purchasing',
          basePay: toMicro(68_000),
          deductions: [{ label: 'Savings fund', percent: 4, amount: null }],
          startedOn,
        },
      ]);
      return world.approve({ id: orderId!, status: 'awaiting_approval' }, 'maeve');
    });
  thread().at(
    166,
    '03:20',
    add('wei', 'wei', () => [
      { name: 'Jurong Alloy Supply Pte Ltd', address: WALLETS.jurong, country: 'SG', currency: 'SGD' },
      { name: MIRASOL.name, orgId: orgId('rodrigo') },
    ]),
  );
  thread().at(
    166,
    '14:50',
    add('harriet', 'harriet', () => [
      { name: ALDERMOOR.name, orgId: orgId('maeve') },
      { name: LAGOA.name, orgId: orgId('caio') },
    ]),
  );
  thread().at(
    165,
    '13:10',
    add('caio', 'caio', () => [
      { name: 'Papelaria Duas Luas', address: WALLETS.papelaria, country: 'BR', currency: 'BRL' },
    ]),
  );
  thread().at(
    165,
    '18:30',
    add('ana', 'ana', () => [
      { name: 'Imobiliária Vila Nova', address: WALLETS.landlord, country: 'BR', currency: 'BRL' },
    ]),
  );
}

// ------------------------------------------------------------------ buying

function purchases({ thread, world }: Tools): void {
  const { invoices, payments } = world.services;
  const customer = () => ({ customerOrgId: world.actor('maeve').orgId, taxTreatment: 'export' as const });
  const pay = (supplier: string, note?: string, executeOn?: string) => async (): Promise<unknown> => {
    const order = await payments.create(world.actor('tobias'), {
      billId: await world.bill('tobias', supplier),
      funding: 'EUR',
      note: note ?? null,
      executeOn: executeOn ?? null,
    });
    return world.approve(order, 'ines', 'maeve');
  };

  // Linear stages from Singapore: an invoice about every month, with a discount for paying early.
  const stages = [
    { day: 160, quantity: 10, price: 1_850, paid: 152 },
    { day: 130, quantity: 12, price: 1_850, paid: 122 },
    { day: 100, quantity: 9, price: 1_850, paid: 92 },
    { day: 70, quantity: 14, price: 1_890, paid: 45 },
    { day: 41, quantity: 11, price: 1_890, paid: 33 },
    { day: 12, quantity: 13, price: 1_890, paid: null },
  ];
  for (const { day, quantity, price, paid } of stages) {
    const cycle = thread().at(day, '03:40', () =>
      invoices.create(world.actor('wei'), {
        ...customer(),
        currency: 'SGD',
        dueOn: addDays(world.today(), 30),
        lines: [
          { description: 'Linear stage K2, 100 mm travel', quantity, unitPrice: toMicro(price), taxRate: 0 },
          {
            description: 'Air freight Singapore to Shannon',
            quantity: 1,
            unitPrice: toMicro(640),
            taxRate: 0,
          },
        ],
        reference: `PO ${4180 + quantity * 3}`,
        discount: { percent: 2, until: addDays(world.today(), 14) },
      }),
    );
    if (paid !== null) {
      cycle.at(
        paid,
        '10:30',
        pay(KESTREL.name, paid > day - 14 ? 'Paid early for the 2% discount.' : undefined),
      );
    } else {
      // Waits for the second approval today.
      cycle.at(2, '15:20', async () => {
        const order = await payments.create(world.actor('tobias'), {
          billId: await world.bill('tobias', KESTREL.name),
          funding: 'EUR',
          note: 'The 2% discount ends in two days.',
        });
        return world.services.orders.approve(world.actor('ines'), order.id, { method: 'hosted' });
      });
    }
  }

  // Machined housings from Mexico.
  const housings = [
    { day: 155, quantity: 400, price: 612, paid: 129 },
    { day: 118, quantity: 520, price: 612, paid: 95 },
    { day: 84, quantity: 380, price: 628, paid: 57 },
    { day: 50, quantity: 600, price: 628, paid: 27 },
    { day: 20, quantity: 450, price: 628, paid: null },
  ];
  for (const { day, quantity, price, paid } of housings) {
    const cycle = thread().at(day, '16:10', () =>
      invoices.create(world.actor('rodrigo'), {
        ...customer(),
        currency: 'MXN',
        dueOn: addDays(world.today(), 30),
        lines: [
          {
            description: 'Housing M4, machined and anodised',
            quantity,
            unitPrice: toMicro(price),
            taxRate: 0,
          },
        ],
      }),
    );
    if (paid !== null) cycle.at(paid, '09:50', pay(MIRASOL.name));
    // Approved already; the keeper sends it on its day.
    else cycle.at(3, '11:40', pay(MIRASOL.name, 'Planned for the due date.', inDays(6)));
  }

  // Design work from Brazil. The last invoice is paid together with two small bills.
  const design = [
    { day: 140, what: 'Brand refresh, first phase', price: 18_500, paid: 121 },
    { day: 95, what: 'Catalogue layout, 48 pages', price: 24_000, paid: 79 },
    { day: 30, what: 'Trade fair graphics', price: 14_800, paid: null },
  ];
  for (const { day, what, price, paid } of design) {
    const cycle = thread().at(day, '13:25', () =>
      invoices.create(world.actor('caio'), {
        ...customer(),
        currency: 'BRL',
        dueOn: addDays(world.today(), 30),
        lines: [{ description: what, quantity: 1, unitPrice: toMicro(price), taxRate: 0 }],
      }),
    );
    if (paid !== null) cycle.at(paid, '14:35', pay(LAGOA.name));
  }

  // Suppliers without Payvoy: their bills are typed in.
  const typed = (supplier: string, address: Hex, number: string, amount: number) => () =>
    payments.addBill(world.actor('tobias'), {
      supplierName: supplier,
      supplierCountry: supplier.startsWith('Nordwind') ? 'DE' : 'EE',
      address,
      number,
      currency: 'EUR',
      amount: toMicro(amount),
      issuedOn: world.today(),
      dueOn: addDays(world.today(), 30),
    });
  const freight = (number: string, amount: number) =>
    typed('Nordwind Freight GmbH', WALLETS.nordwind, number, amount);
  const crates = (number: string) => typed('Baltic Crate Works OÜ', WALLETS.crates, number, 2_150);
  thread().at(158, '10:05', freight('NW-20817', 486.2)).at(156, '09:30', pay('Nordwind Freight GmbH'));
  thread().at(137, '10:05', freight('NW-21140', 1_240)).at(133, '09:30', pay('Nordwind Freight GmbH'));
  thread().at(111, '10:05', freight('NW-21962', 874.5)).at(108, '09:30', pay('Nordwind Freight GmbH'));
  [150, 120, 90, 60].forEach((day, i) => {
    thread()
      .at(day, '12:15', crates(`BC-${318 + i * 7}`))
      .at(day - 21, '12:40', pay('Baltic Crate Works OÜ'));
  });
  thread()
    .at(31, '12:15', crates('BC-346'))
    .at(29, '10:05', freight('NW-23310', 1_612.8))
    .at(13, '11:20', async () => {
      const open = await payments.bills(world.actor('tobias'), { status: 'open' });
      const billIds = open
        .filter((bill) => ['BC-346', 'NW-23310'].includes(bill.number) || bill.supplier.name === LAGOA.name)
        .map((bill) => bill.id);
      const run = await payments.payBills(world.actor('tobias'), { billIds, funding: 'EUR' });
      if (!('order' in run)) throw new Error('Several bills should become one pay run');
      return world.approve(run.order!, 'ines', 'maeve');
    })
    .at(6, '12:15', typed('Baltic Crate Works OÜ', WALLETS.crates, 'BC-353', 2_390))
    .at(1, '08:50', async () => {
      // A known fraud: a letter with new payment details. The address looks like the real one at both ends.
      const real = world.account('rodrigo');
      const lookalike = `${real.slice(0, 6)}${WALLETS.stolen.slice(6, 38)}${real.slice(-4)}` as Hex;
      return payments.addBill(world.actor('tobias'), {
        supplierName: MIRASOL.name,
        supplierCountry: 'MX',
        address: lookalike,
        number: 'INV-2026-0005-R',
        currency: 'MXN',
        amount: toMicro(282_600),
        issuedOn: world.today(),
        dueOn: addDays(world.today(), 5),
      });
    });
}

// ------------------------------------------------------------------ payroll

/** The last working day up to the 27th. */
function payday(year: number, month: number): number {
  const at = new Date(Date.UTC(year, month, 27));
  while (at.getUTCDay() === 0 || at.getUTCDay() === 6) at.setTime(at.getTime() - DAY);
  return Math.round((Math.floor(Date.now() / DAY) * DAY - at.getTime()) / DAY);
}

function payroll({ thread, world }: Tools): void {
  const { runs } = world.services;
  const extras = new Map([
    [1, { name: 'Daniel Osei', label: 'Travel days in Lagos', amount: 240 }],
    [3, { name: ANA.name, label: 'Firmware release bonus', amount: 1_500 }],
    [4, { name: 'Daniel Osei', label: 'Weekend duty', amount: 180 }],
  ]);
  const today = new Date();
  for (let back = 6; back >= -1; back--) {
    const first = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - back, 1));
    const daysAgo = payday(first.getUTCFullYear(), first.getUTCMonth());
    if (daysAgo > 160) continue;
    const period = first.toISOString().slice(0, 7);
    const payOn = inDays(-daysAgo);
    const prepare = async () => {
      const draft = await runs.createPayroll(world.actor('tobias'), { period, payOn, funding: 'EUR' });
      let run: Pick<typeof draft, 'id' | 'lines'> = draft;
      const extra = extras.get(back);
      const line = extra && run.lines.find((entry) => entry.name === extra.name);
      if (extra && line) {
        run = await runs.setExtras(world.actor('tobias'), run.id, line.id, [
          { label: extra.label, amount: toMicro(extra.amount) },
        ]);
      }
      return runs.submit(world.actor('tobias'), run.id);
    };
    if (daysAgo >= 1) {
      thread().at(daysAgo + 3, '13:30', async () => {
        const run = await prepare();
        return world.approve(run.order!, 'ines', 'maeve');
      });
    } else {
      // The next one waits for its approvals.
      thread().at(1, '13:30', prepare);
      break;
    }
  }
}

// ------------------------------------------------------------------ selling

/** A customer without a Payvoy account. */
const outside = (name: string, country: string, taxId: string | null = null) => ({
  name,
  country,
  taxId,
  address: null,
  email: null,
});

function sales({ thread, world }: Tools): void {
  const { invoices, payments, ledger, x402 } = world.services;
  const maeve = () => world.actor('maeve');
  const gauges = [
    { day: 150, quantity: 80, price: 120, paid: 128 },
    { day: 112, quantity: 114, price: 125, paid: 90 },
    { day: 62, quantity: 92, price: 128.25, paid: 40 },
    { day: 18, quantity: 128, price: 128.25, paid: null },
  ];
  for (const { day, quantity, price, paid } of gauges) {
    const cycle = thread().at(day, '09:10', () =>
      invoices.create(world.actor('tobias'), {
        customerOrgId: world.actor('harriet').orgId,
        currency: 'GBP',
        dueOn: addDays(world.today(), 30),
        lines: [{ description: 'Torque gauge TG-4', quantity, unitPrice: toMicro(price), taxRate: 0 }],
        taxTreatment: 'export',
      }),
    );
    if (paid !== null) {
      cycle.at(paid, '15:15', async () => {
        const billId = await world.bill('harriet', ALDERMOOR.name);
        return world.approve(await payments.create(world.actor('harriet'), { billId }), 'harriet');
      });
    }
  }

  // Customers without Payvoy pay to the address printed on the invoice.
  let marine: { payAddress: Hex };
  thread()
    .at(146, '10:45', async () => {
      marine = await invoices.create(world.actor('tobias'), {
        customer: outside('Hallgrímur Marine ehf.', 'IS'),
        currency: 'USD',
        dueOn: addDays(world.today(), 30),
        lines: [
          {
            description: 'Pressure logger PL-9, 3,000 m',
            quantity: 10,
            unitPrice: toMicro(2_290),
            taxRate: 0,
          },
        ],
        taxTreatment: 'export',
      });
    })
    .at(131, '12:20', () => world.payFromOutside('USD', marine.payAddress, 10_000))
    .at(118, '08:35', () => world.payFromOutside('USD', marine.payAddress, 12_900));
  const lab = {
    customer: outside('Delacroix Laboratoires SAS', 'FR', 'FR-DEMO-3308'),
    currency: 'EUR' as Currency,
    taxTreatment: 'reverse_charge' as const,
  };
  let bench: { payAddress: Hex };
  thread()
    .at(104, '14:05', async () => {
      bench = await invoices.create(world.actor('tobias'), {
        ...lab,
        dueOn: addDays(world.today(), 30),
        lines: [
          { description: 'Test bench rental, 4 weeks', quantity: 4, unitPrice: toMicro(2_105), taxRate: 0 },
        ],
      });
    })
    .at(80, '09:40', () => world.payFromOutside('EUR', bench.payAddress, 8_420));
  // Partly paid, and the rest is late.
  let late: { payAddress: Hex };
  thread()
    .at(44, '14:05', async () => {
      late = await invoices.create(world.actor('tobias'), {
        ...lab,
        dueOn: addDays(world.today(), 30),
        lines: [
          { description: 'Humidity chamber HC-2', quantity: 1, unitPrice: toMicro(12_300), taxRate: 0 },
        ],
      });
    })
    .at(16, '16:20', () => world.payFromOutside('EUR', late.payAddress, 5_000));
  // Paid by a customer's program over HTTP, within a day.
  let robot: { linkToken: string };
  thread()
    .at(26, '11:50', async () => {
      robot = await invoices.create(world.actor('tobias'), {
        customer: outside('Vestra Automation AB', 'SE', 'SE-DEMO-9021'),
        currency: 'EUR',
        dueOn: addDays(world.today(), 14),
        lines: [
          {
            description: 'Calibration data, yearly licence',
            quantity: 3,
            unitPrice: toMicro(1_060),
            taxRate: 0,
          },
        ],
        taxTreatment: 'reverse_charge',
      });
    })
    .at(25, '03:12', () => x402.payWithDemoWallet(robot.linkToken));
  thread().at(9, '10:30', () =>
    invoices.create(world.actor('tobias'), {
      customer: outside('Hallgrímur Marine ehf.', 'IS'),
      currency: 'USD',
      dueOn: inDays(21),
      lines: [
        { description: 'Pressure logger PL-9, 3,000 m', quantity: 12, unitPrice: toMicro(2_290), taxRate: 0 },
        { description: 'Mounting kit, titanium', quantity: 12, unitPrice: toMicro(145), taxRate: 0 },
      ],
      taxTreatment: 'export',
      discount: { percent: 2, until: inDays(5) },
    }),
  );

  // Sterling that comes in becomes euros by itself; dollars for salaries are bought ahead.
  thread().at(148, '09:35', async () => {
    const rule = { currency: 'GBP', into: 'EUR', keep: toMicro(1_000), maxSpreadBps: 60 } as const;
    return world.approve(await ledger.setRule(maeve(), rule), 'maeve');
  });
  thread().at(99, '02:50', async () => {
    const rule = { currency: 'USD', into: 'SGD', keep: 0, maxSpreadBps: 60 } as const;
    return world.approve(await ledger.setRule(world.actor('wei'), rule), 'wei');
  });
  for (const [day, amount] of [
    [125, 40_000],
    [58, 30_000],
  ] as const) {
    thread().at(day, '14:50', async () => {
      const order = await ledger.convert(world.actor('tobias'), {
        sell: 'EUR',
        buy: 'USD',
        sellAmount: toMicro(amount),
        note: 'Dollars for salaries and the test bench.',
      });
      return world.approve(order, 'ines', 'maeve');
    });
  }
}

// ------------------------------------------------------------------ escrow

function escrowDeals({ thread, world }: Tools): void {
  const { escrow } = world.services;
  type Input = Parameters<typeof escrow.propose>[1];
  type Decision = Parameters<typeof escrow.decide>[2];
  const terms = {
    arbiterFeeBps: 200,
    fallbackSellerBps: 5_000,
    reviewDays: 7,
    arbiterDays: 21,
    acceptDays: 14,
  };
  const orgOf = (key: string) => world.actor(key).orgId;

  /** One deal between two people. Whoever decides approves it too, with the colleagues named here if needed. */
  const deal = (
    input: () => Pick<Input, 'role' | 'partnerOrgId' | 'title' | 'scope' | 'currency' | 'milestones'>,
  ) => {
    let id = '';
    return {
      propose: (by: string, approver: string) => async () => {
        const { deal: created, order } = await escrow.propose(world.actor(by), {
          ...terms,
          arbiterOrgId: orgOf('judith'),
          ...input(),
        });
        ({ id } = created);
        if (order) await world.approve(order, approver);
      },
      decide:
        (by: string, decision: Decision, ...approvers: string[]) =>
        async () => {
          const { order } = await escrow.decide(world.actor(by), id, decision);
          if (order) await world.approve(order, ...(approvers.length ? approvers : [by]));
        },
      fund:
        (by: string, first: number, count: number, ...approvers: string[]) =>
        async () =>
          world.approve(await escrow.fund(world.actor(by), id, first, count), ...approvers),
      say:
        (by: string, milestone: number, text: string, files: Decision['files'] = []) =>
        () =>
          escrow.addStatement(world.actor(by), id, { milestone, text, files }),
    };
  };

  // 1: a machine from Singapore in four steps. The third is delivered and waits for a look today.
  const bench = deal(() => ({
    role: 'buyer',
    partnerOrgId: orgOf('wei'),
    title: 'Vibration test bench VT-6',
    scope:
      'Design, build and commissioning of one vibration test bench as described in specification AM-114, rev. C. ' +
      'Payload 60 kg, 5 to 2,000 Hz, 30 g peak. Spare parts for two years are included.',
    currency: 'USD',
    milestones: [
      {
        title: 'Design and drawings',
        details: 'Drawings released by Aldermoor',
        amount: toMicro(9_600),
        dueOn: inDays(-76),
      },
      {
        title: 'Frame and shaker',
        details: 'Photos and measuring report',
        amount: toMicro(22_400),
        dueOn: inDays(-40),
      },
      { title: 'Control cabinet', details: 'Factory test passed', amount: toMicro(19_200), dueOn: inDays(4) },
      {
        title: 'Commissioning in Galway',
        details: 'Acceptance test signed',
        amount: toMicro(12_800),
        dueOn: inDays(32),
      },
    ],
  }));
  thread()
    .at(98, '10:20', bench.propose('tobias', 'ines'))
    .at(97, '02:35', bench.decide('wei', { decision: 'agree' }))
    .at(96, '09:15', bench.fund('tobias', 0, 2, 'ines', 'maeve'))
    .at(
      80,
      '04:10',
      bench.decide('wei', {
        decision: 'submit',
        milestone: 0,
        text: 'Drawing set for release: 14 sheets, bill of materials, load calculation.',
        files: [
          paper('VT-6 drawings rev A.pdf', [
            'Vibration test bench VT-6: drawing set, rev. A',
            'Sheets 1 to 14, scale 1:5',
            'Load calculation: safety factor 3.2 at 30 g peak',
          ]),
        ],
      }),
    )
    .at(77, '10:05', bench.decide('tobias', { decision: 'approve', milestone: 0 }, 'ines', 'maeve'))
    .at(
      46,
      '05:25',
      bench.decide('wei', {
        decision: 'submit',
        milestone: 1,
        text: 'Frame welded and machined, shaker mounted. Measuring report attached.',
        files: [
          paper('Measuring report frame.pdf', [
            'Measuring report: frame VT-6',
            'Flatness of the table: 0.08 mm (limit 0.05 mm)',
          ]),
        ],
      }),
    )
    .at(
      44,
      '13:45',
      bench.decide('ines', {
        decision: 'request_changes',
        milestone: 1,
        text: 'The table is 0.08 mm out of flat; the specification allows 0.05 mm. Please regrind and measure again.',
      }),
    )
    .at(
      38,
      '06:15',
      bench.decide('wei', {
        decision: 'submit',
        milestone: 1,
        text: 'Table reground: 0.03 mm. New report attached.',
        files: [
          paper('Measuring report frame 2.pdf', [
            'Measuring report: frame VT-6, second measurement',
            'Flatness of the table: 0.03 mm (limit 0.05 mm)',
          ]),
        ],
      }),
    )
    // Nobody objects within a week, so the second milestone pays out by itself.
    .at(29, '10:50', bench.fund('tobias', 2, 2, 'ines', 'maeve'))
    .at(
      2,
      '06:40',
      bench.decide('wei', {
        decision: 'submit',
        milestone: 2,
        text: 'Control cabinet built and tested. The factory test log covers all 42 points of the list.',
        files: [
          paper('Factory test control cabinet.pdf', [
            'Factory test: control cabinet VT-6',
            '42 of 42 points passed',
            'Emergency stop: 38 ms to standstill',
          ]),
        ],
      }),
    );

  // 2: a tool from Mexico that did not fit. The arbiter split the last milestone.
  const tool = deal(() => ({
    role: 'buyer',
    partnerOrgId: orgOf('rodrigo'),
    title: 'Pressing tool for housing M4',
    scope: 'One progressive pressing tool for housing M4, 200,000 strokes, with a sample run of 50 parts.',
    currency: 'USD',
    milestones: [
      { title: 'Tool design', amount: toMicro(6_000), dueOn: inDays(-112) },
      { title: 'Tool and sample run', amount: toMicro(12_000), dueOn: inDays(-88) },
    ],
  }));
  thread()
    .at(132, '11:10', tool.propose('tobias', 'ines'))
    .at(131, '16:30', tool.decide('rodrigo', { decision: 'agree' }))
    .at(130, '09:45', tool.fund('tobias', 0, 2, 'ines', 'maeve'))
    .at(
      119,
      '17:20',
      tool.decide('rodrigo', { decision: 'submit', milestone: 0, text: 'Design as agreed on the call.' }),
    )
    .at(116, '09:30', tool.decide('tobias', { decision: 'approve', milestone: 0 }, 'ines', 'maeve'))
    .at(
      92,
      '18:05',
      tool.decide('rodrigo', {
        decision: 'submit',
        milestone: 1,
        text: 'Tool shipped with 50 sample parts.',
        files: [paper('Sample run.pdf', ['Sample run: 50 parts', '41 parts inside tolerance, 9 outside'])],
      }),
    )
    .at(
      90,
      '12:15',
      tool.decide('ines', {
        decision: 'dispute',
        milestone: 1,
        text: 'Nine of the 50 sample parts are out of tolerance: the guide pillars have too much play.',
      }),
    )
    .at(
      88,
      '17:40',
      tool.say(
        'rodrigo',
        1,
        'The nine parts come from the first strokes, before the pillars were set. The tool is in order after that.',
      ),
    )
    .at(
      84,
      '09:00',
      tool.decide('judith', {
        decision: 'resolve',
        milestone: 1,
        sellerBps: 6_500,
        text:
          'The tool works, but it was handed over before it was set. Setting it takes about two days at the buyer. ' +
          'The seller receives 65 per cent; the rest covers the setting and the second sample run.',
      }),
    );

  // 3: a service sold to England.
  const recalibration = deal(() => ({
    role: 'seller',
    partnerOrgId: orgOf('harriet'),
    title: 'Recalibration of 40 torque gauges',
    scope: 'Collection, recalibration and return of 40 torque gauges with one certificate each.',
    currency: 'GBP',
    milestones: [{ title: 'Gauges returned with certificates', amount: toMicro(12_400), dueOn: inDays(-48) }],
  }));
  thread()
    .at(72, '10:00', recalibration.propose('tobias', 'ines'))
    .at(71, '15:30', recalibration.decide('harriet', { decision: 'agree' }))
    .at(70, '11:10', recalibration.fund('harriet', 0, 1, 'harriet'))
    .at(
      51,
      '14:20',
      recalibration.decide('ines', {
        decision: 'submit',
        milestone: 0,
        text: 'All 40 gauges are back with you; the certificates are attached.',
        files: [
          paper('Certificates 1-40.pdf', [
            'Calibration certificates 1 to 40',
            'All gauges within 0.5 per cent',
          ]),
        ],
      }),
    )
    .at(48, '09:25', recalibration.decide('harriet', { decision: 'approve', milestone: 0 }));

  // 4: castings between Mexico and Singapore, settled by the two sides themselves.
  const castings = deal(() => ({
    role: 'buyer',
    partnerOrgId: orgOf('rodrigo'),
    title: 'Casting samples, aluminium',
    scope: 'Two sets of 30 aluminium castings after drawing KB-77.',
    currency: 'SGD',
    milestones: [{ title: 'Both sets delivered', amount: toMicro(9_000), dueOn: inDays(-49) }],
  }));
  thread()
    .at(66, '03:15', castings.propose('wei', 'wei'))
    .at(65, '16:00', castings.decide('rodrigo', { decision: 'agree' }))
    .at(64, '02:40', castings.fund('wei', 0, 1, 'wei'))
    .at(
      52,
      '17:35',
      castings.decide('rodrigo', { decision: 'submit', milestone: 0, text: 'Both sets are on their way.' }),
    )
    .at(
      51,
      '03:05',
      castings.decide('wei', {
        decision: 'dispute',
        milestone: 0,
        text: 'The second set has only 22 castings.',
      }),
    )
    .at(
      49,
      '16:45',
      castings.decide('rodrigo', { decision: 'propose_split', milestone: 0, sellerBps: 8_700 }),
    )
    .at(48, '02:20', castings.decide('wei', { decision: 'accept_split', milestone: 0 }));

  // 5: open right now, so the arbiter has something to decide.
  const stand = deal(() => ({
    role: 'buyer',
    partnerOrgId: orgOf('caio'),
    title: 'Exhibition stand design',
    scope:
      'Design of a 6 × 4 m exhibition stand: concept, visuals from four sides and print files for all walls.',
    currency: 'GBP',
    milestones: [
      { title: 'Concept', amount: toMicro(1_900), dueOn: inDays(-22) },
      { title: 'Visuals and print files', amount: toMicro(4_900), dueOn: inDays(-7) },
    ],
  }));
  thread()
    .at(36, '15:10', stand.propose('harriet', 'harriet'))
    .at(35, '13:20', stand.decide('caio', { decision: 'agree' }))
    .at(34, '10:30', stand.fund('harriet', 0, 2, 'harriet'))
    .at(
      27,
      '18:15',
      stand.decide('caio', {
        decision: 'submit',
        milestone: 0,
        text: 'Three directions; we recommend the second.',
        files: [
          paper('Concepts.pdf', ['Exhibition stand: three directions', 'Recommended: number 2, "Workbench"']),
        ],
      }),
    )
    .at(24, '11:00', stand.decide('harriet', { decision: 'approve', milestone: 0 }))
    .at(
      9,
      '17:50',
      stand.decide('caio', {
        decision: 'submit',
        milestone: 1,
        text: 'Visuals from four sides and the print files for all walls.',
        files: [paper('Visuals.pdf', ['Exhibition stand: visuals', 'Front, left, right, back'])],
      }),
    )
    .at(
      6,
      '14:25',
      stand.decide('harriet', {
        decision: 'dispute',
        milestone: 1,
        text: 'The print files for the back wall are missing, and the printer needs them two weeks before the fair.',
        files: [
          paper('Message from the printer.pdf', [
            'Received: front wall, left wall, right wall',
            'Missing: back wall',
          ]),
        ],
      }),
    )
    .at(
      5,
      '16:10',
      stand.say(
        'caio',
        1,
        'The back wall was changed on the phone to plain blue, so there is nothing to print. We can send an empty file.',
      ),
    )
    .at(
      4,
      '12:30',
      stand.say(
        'harriet',
        1,
        'We remember the call, but not that the wall was dropped. Nothing was confirmed in writing.',
      ),
    );

  // 6: a proposal that waits for Aldermoor.
  const photos = deal(() => ({
    role: 'seller',
    partnerOrgId: orgOf('maeve'),
    title: 'Product photography, spring catalogue',
    scope:
      '60 products on white and 12 scenes in use, retouched, with rights for print and web for five years.',
    currency: 'BRL',
    milestones: [
      { title: '60 products on white', amount: toMicro(19_000), dueOn: inDays(24) },
      { title: '12 scenes in use', amount: toMicro(13_000), dueOn: inDays(45) },
    ],
  }));
  thread().at(3, '17:15', photos.propose('caio', 'caio'));
}

// ------------------------------------------------------------------ an agent, private people, smaller companies

function everydayPayments({ thread, world }: Tools): void {
  const { agents, apiKeys, payments } = world.services;
  let key = '';
  const agent = thread().at(86, '10:40', async () => {
    const created = await agents.create(world.actor('maeve'), {
      name: 'Freight desk',
      purpose: 'Pays courier bills from Nordwind Freight as soon as the parcel arrived.',
      currency: 'EUR',
      perPayment: toMicro(600),
      perPeriod: toMicro(1_800),
      periodDays: 7,
      expiresOn: inDays(180),
    });
    ({ key } = created);
    return world.approve(created.order, 'maeve');
  });
  const parcels: [number, number][] = [
    [82, 342.1],
    [75, 518.4],
    [67, 287.9],
    [59, 455],
    [52, 561.25],
    [41, 398.7],
    [33, 472.6],
    [24, 329.95],
    [15, 540],
    [8, 312.4],
    [1, 444.8],
  ];
  parcels.forEach(([day, amount], i) =>
    agent.at(
      day,
      `${String(7 + (i % 9)).padStart(2, '0')}:${String(5 + ((i * 17) % 50)).padStart(2, '0')}`,
      async () =>
        agents.pay((await apiKeys.authenticate(key))!, {
          payeeId: await world.payee('maeve', 'Nordwind Freight GmbH'),
          amount: toMicro(amount),
          currency: 'EUR',
          remittance: `Waybill ${77_410 + i * 263}`,
        }),
    ),
  );

  const own = (
    who: string,
    day: number,
    time: string,
    payee: string,
    currency: Currency,
    amount: number,
    text: string,
  ) =>
    thread().at(day, time, async () => {
      const order = await payments.create(world.actor(who), {
        payeeId: await world.payee(who, payee),
        amount: toMicro(amount),
        currency,
        remittance: text,
      });
      return world.approve(order, who);
    });
  for (const day of [122, 91, 61, 32, 4]) {
    own('ana', day, '19:10', 'Imobiliária Vila Nova', 'BRL', 2_900, 'Aluguel');
  }
  for (const [day, amount] of [
    [142, 6_120],
    [107, 8_450],
    [73, 5_930],
    [37, 7_280],
    [10, 6_640],
  ] as const) {
    own('wei', day, '04:45', 'Jurong Alloy Supply Pte Ltd', 'SGD', amount, 'Aluminium plate 6082');
  }
  for (const [day, amount] of [
    [109, 1_260],
    [54, 980],
    [17, 1_415],
  ] as const) {
    own('caio', day, '15:55', 'Papelaria Duas Luas', 'BRL', amount, 'Papel e provas de cor');
  }
}

// ------------------------------------------------------------------ the operator, and what waits today

function today({ thread, world }: Tools): void {
  const { compliance, payees, payments, signup } = world.services;
  thread().at(64, '08:25', () =>
    compliance.setBlocked(
      world.actor('farida'),
      WALLETS.stolen,
      true,
      'Named in a theft report, case D-4471',
    ),
  );
  // A name that is close to one on the watch list. Somebody looks, and it is another person.
  thread()
    .at(88, '14:15', async () => {
      const { orderId } = await payees.addMany(world.actor('caio'), [
        {
          name: 'Ilya Marenkova',
          address: '0x4e9d13f7ab62c0587d3e91b04f6c28a5d7e03b16',
          country: 'BR',
          isPerson: true,
        },
      ]);
      return world.approve({ id: orderId!, status: 'awaiting_approval' }, 'caio');
    })
    .at(87, '09:05', async () => {
      const hits = await compliance.hits(world.actor('farida'));
      const hit = hits.find((entry) => entry.status === 'open' && entry.name === 'Ilya Marenkova');
      if (!hit) throw new Error('The name check did not stop at a name close to the watch list');
      return compliance.review(
        world.actor('farida'),
        hit.id,
        'cleared',
        'Another given name and another date of birth than the person on the list.',
      );
    });
  // Two cases the operator has not decided yet.
  thread().at(11, '10:10', () =>
    payees.addMany(world.actor('harriet'), [
      {
        name: DEMO_WATCH_LIST[3]!.name,
        address: '0xd17b52c8e04fa963b18e70d5fc2a4906eb35d7c1',
        country: 'AE',
        currency: 'USD',
      },
    ]),
  );
  thread().at(2, '13:35', () =>
    signup.signUp({
      organisation: { name: 'Nordhaven Shipping & Trading ApS', kind: 'company', country: 'DK' },
      person: {
        name: 'Jens Kofod',
        email: 'jens@nordhaven.example',
        password: `${crypto.randomUUID()}${crypto.randomUUID()}`,
      },
    }),
  );
  // Waiting for Aldermoor's approvals.
  thread()
    .at(1, '09:40', () =>
      payments.create(world.actor('tobias'), {
        to: { address: WALLETS.okonkwo, name: 'Okonkwo Optics Ltd' },
        amount: toMicro(1_980),
        currency: 'USD',
        note: 'Lens samples. First order from this supplier; address confirmed on the phone with Ngozi Okonkwo.',
        remittance: 'Pro forma 2208',
      }),
    )
    .at(1, '10:25', () =>
      payees.addMany(world.actor('tobias'), [
        {
          name: 'Rhône Capteurs SARL',
          address: '0x83c6f0a15be94d72e8051cb7da3f69e420b7d58c',
          country: 'FR',
          currency: 'EUR',
        },
      ]),
    );
}

// ------------------------------------------------------------------ all of it

interface Tools {
  world: World;
  thread: Story['thread'];
}

export async function seedDemoData(services: Services, log: Logger): Promise<void> {
  const { db, chain, clock, history, config } = services;
  if (!config.demoMode || !chain.info.demoCoins) {
    throw new Error('The demo data needs DEMO_MODE=true and a local chain with demo coins.');
  }
  const begin = moment(STORY_DAYS - 1, '08:00') / 1000;
  if ((await chain.now()) > begin) {
    throw new Error(
      `The demo tells a story of ${STORY_DAYS} days, so the local chain has to start in the past. ` +
        '"pnpm chain" and "docker compose up" do that when there is no saved chain yet.',
    );
  }
  const settings = createSettingsStore(db);
  await settings.set(STATE, 'loading');
  const started = Date.now();
  const world = new World(services);
  const story = new Story(world);
  const tools: Tools = { world, thread: () => story.thread() };
  for (const part of [
    opening,
    addressBooks,
    purchases,
    payroll,
    sales,
    escrowDeals,
    everydayPayments,
    today,
  ]) {
    part(tools);
  }
  try {
    await story.tell(log);
    await world.go(new Date());
    await world.keep();
    await history.anchorAll();
    await verify(world);
  } finally {
    clock.set(null);
  }
  await settings.set(STATE, 'complete');
  const totals = await services.home.publicStats();
  log.info(
    `Demo network ready after ${Math.round((Date.now() - started) / 1000)} s: ${totals.payments} payments, ` +
      `${totals.invoices} invoices, ${totals.countries} countries`,
  );
}

/** The demo has to be as correct as the real thing: every statement equals the chain, and nothing failed on the way. */
async function verify(world: World): Promise<void> {
  const { ledger, chain, db } = world.services;
  const to = world.today();
  for (const owner of world.owners()) {
    for (const { currency } of chain.info.coins) {
      const { check } = await ledger.statement(owner, { currency, from: addDays(to, -STORY_DAYS), to });
      if (!check.matches) {
        throw new Error(
          `${owner.orgName}: the books say ${check.booked} ${currency}, the chain says ${check.onChain}`,
        );
      }
    }
  }
  const { rows } = await db.query<{ title: string; status: string; error: string | null }>(
    `SELECT title, status, error FROM orders WHERE status IN ('failed', 'expired', 'executing', 'rejected')`,
  );
  if (rows.length) throw new Error(`Orders that did not work in the demo: ${JSON.stringify(rows)}`);
}
