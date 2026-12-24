import { randomBytes } from 'node:crypto';
import { addDays, dateOf, formatMoney, SIGNER_ROLES, toMicro, type Currency, type Hex } from '@payvoy/core';
import type { Actor } from '../domain.js';
import { AppError, badRequest, conflict } from '../lib/errors.js';
import { createSettingsStore } from '../lib/settings.js';
import { SYSTEM_ACTOR } from './history.js';
import type { InvoiceService } from './invoices.js';
import type { LedgerService } from './ledger.js';
import type { OrderRow, OrderService } from './orders.js';
import { chainRoles, type OrganizationService } from './organizations.js';
import type { PaymentService } from './payments.js';
import type { SignerRow, SignerService } from './signers.js';
import type { UserService } from './users.js';
import { one, requireAccount, type Context } from './util.js';

const MAX_TOP_UP = 250_000;
/** Visitors who may wait in line for the one before them. */
const MAX_WAITING = 5;

/** The two sides of the payment on the start page. Invented companies, like everything in the demo. */
const PARTNERS = {
  buyer: { name: 'Harbour Lane Interiors Ltd', country: 'IE', person: 'Nora Whelan' },
  supplier: { name: 'Taller Ocotillo S.A. de C.V.', country: 'MX', person: 'Ramiro Salas' },
} as const;
type Side = keyof typeof PARTNERS;

const ITEMS = [
  { description: 'Hand-thrown floor tiles, terracotta, m²', quantity: 40, unitPrice: 545 },
  { description: 'Oak display shelf, 180 cm', quantity: 12, unitPrice: 1_850 },
  { description: 'Woven pendant lamp, natural', quantity: 25, unitPrice: 890 },
  { description: 'Glazed wall tiles, sea green, m²', quantity: 30, unitPrice: 720 },
];

/** What only a demo network may do: hand out play money, and let visitors watch a payment without an account. */
export class DemoService {
  private queue: Promise<unknown> = Promise.resolve();
  private waiting = 0;

  constructor(
    private readonly ctx: Context,
    private readonly parts: {
      organizations: OrganizationService;
      users: UserService;
      signers: SignerService;
      orders: OrderService;
      payments: PaymentService;
      invoices: InvoiceService;
      ledger: LedgerService;
    },
  ) {}

  private requireDemo(): void {
    if (!this.ctx.config.demoMode || !this.ctx.chain.info.demoCoins) {
      throw badRequest('This works on the demo network only.');
    }
  }

  /** Play money for a customer's account, as if a payment service had delivered it. */
  async topUp(actor: Actor, currency: Currency, amount: number) {
    this.requireDemo();
    requireAccount(actor);
    if (amount <= 0 || amount > MAX_TOP_UP)
      throw badRequest(`Add between 1 and ${MAX_TOP_UP.toLocaleString('en-US')}.`);
    const { account } = await this.parts.organizations.withAccount(actor.orgId);
    await this.ctx.chain.mint(currency, account, toMicro(amount));
    await this.parts.orders.sync();
    return this.parts.ledger.balances(actor);
  }

  // ------------------------------------------------------------------ watching a payment

  /** Finds one side of the demo payment, or opens its account on first use. */
  private async partner(side: Side): Promise<Actor> {
    const { db } = this.ctx;
    const { organizations, users, signers, orders } = this.parts;
    const settings = createSettingsStore(db);
    const key = `demo:${side}`;
    const { name, country, person } = PARTNERS[side];
    let orgId = await settings.get(key);
    if (!orgId) {
      orgId = await db.transaction(async (tx) => {
        const id = await organizations.create(tx, { name, country, kind: 'company' }, SYSTEM_ACTOR);
        const userId = await users.create(
          id,
          {
            name: person,
            email: `${side}-${randomBytes(4).toString('hex')}@demo.payvoy.example`,
            password: randomBytes(24).toString('base64url'),
            role: 'admin',
          },
          tx,
        );
        // Its key never belongs to a person who could sign in, so it is made even where hosted keys are switched off.
        const wallet = signers.newOffice();
        await signers.insert(
          tx,
          { orgId: id, userId, roles: chainRoles('admin') },
          { ...wallet, type: 'hosted', label: 'Demo key' },
        );
        await signers.insert(
          tx,
          { orgId: id, userId: null, roles: SIGNER_ROLES.office },
          signers.newOffice(),
        );
        return id;
      });
      await organizations.activate(orgId, SYSTEM_ACTOR);
      await settings.set(key, orgId);
    }
    const org = await organizations.row(orgId);
    if (!org.opened_tx) {
      await organizations.openAccount(orgId);
      await orders.sync();
    }
    const user = await one<{ id: string }>(db, 'SELECT id FROM users WHERE org_id = $1 LIMIT 1', [orgId]);
    return {
      userId: user!.id,
      name: person,
      role: 'admin',
      orgId,
      orgName: name,
      orgKind: 'company',
      country,
    };
  }

  /** Lets one payment run for a visitor: invoice, approval, exchange, payment and receipt, all of it real. */
  watch() {
    this.requireDemo();
    if (this.waiting >= MAX_WAITING) {
      throw new AppError(503, 'BUSY', 'Several people are watching right now. Try again in a few seconds.');
    }
    this.waiting++;
    const work = this.queue.then(() => this.run());
    this.queue = work.catch(() => undefined).then(() => void this.waiting--);
    return work;
  }

  private async run() {
    const { organizations, orders, payments, invoices, ledger } = this.parts;
    const { db, chain, clock } = this.ctx;
    const buyer = await this.partner('buyer');
    const supplier = await this.partner('supplier');
    const buyerOrg = await organizations.withAccount(buyer.orgId);
    if ((await chain.balance('EUR', buyerOrg.account)) < toMicro(10_000)) {
      await chain.mint('EUR', buyerOrg.account, toMicro(50_000));
      await orders.sync();
    }
    const item = ITEMS[Math.floor(Math.random() * ITEMS.length)]!;
    const started = performance.now();
    const since = () => Math.round(performance.now() - started);

    const invoice = await invoices.create(supplier, {
      customerOrgId: buyer.orgId,
      currency: 'MXN',
      dueOn: addDays(dateOf(clock.now()), 14),
      lines: [{ ...item, unitPrice: toMicro(item.unitPrice), taxRate: 0 }],
      taxTreatment: 'export',
    });
    const invoiced = since();

    const bill = await one<{ id: string }>(db, 'SELECT id FROM bills WHERE org_id = $1 AND invoice_id = $2', [
      buyer.orgId,
      invoice.id,
    ]);
    const preview = await payments.preview(buyer, { billId: bill!.id, funding: 'EUR' });
    const order = await payments.create(buyer, { billId: bill!.id, funding: 'EUR' });
    const prepared = since();
    const key = await one<SignerRow>(
      db,
      `SELECT * FROM signers WHERE org_id = $1 AND kind = 'hosted' AND status = 'active' LIMIT 1`,
      [buyer.orgId],
    );
    const row = await one<OrderRow>(db, 'SELECT * FROM orders WHERE id = $1', [order.id]);
    await orders.signAndRun(row!, key!, 'hosted');
    const paid = since();

    const receipt = await one<{ receipt_id: Hex; tx_hash: string; block_number: number; fee: number }>(
      db,
      'SELECT receipt_id, tx_hash, block_number, fee FROM receipts WHERE invoice_hash = $1',
      [invoice.invoiceId],
    );
    const swap = await one<{
      sell_amount: number;
      buy_amount: number;
      fair_amount: number;
      maker: string | null;
    }>(
      db,
      `SELECT c.sell_amount, c.buy_amount, c.fair_amount, m.name AS maker FROM conversions c
       LEFT JOIN organizations m ON m.id = c.maker_org_id WHERE c.tx_hash = $1`,
      [receipt?.tx_hash ?? ''],
    );
    if (!receipt || !swap) throw conflict('The payment did not go through. Try again.');
    return {
      from: { name: buyer.orgName, country: buyer.country, currency: 'EUR' as const },
      to: { name: supplier.orgName, country: supplier.country, currency: 'MXN' as const },
      goods: `${item.quantity} × ${item.description}`,
      invoice: {
        number: invoice.number,
        amount: invoice.amount,
        currency: invoice.currency,
        invoiceId: invoice.invoiceId,
        payAddress: invoice.payAddress,
        txHash: invoice.issuedTx,
        blockNumber: invoice.issuedBlock,
        linkToken: invoice.linkToken,
      },
      approval: {
        reference: order.reference,
        orderHash: order.hash,
        needed: preview.approvals.needed,
        maxSpend: preview.maxSpend,
      },
      payment: {
        sent: swap.sell_amount,
        received: invoice.amount,
        fee: receipt.fee,
        rate: swap.buy_amount / swap.sell_amount,
        spreadBps: Math.round(((swap.fair_amount - swap.buy_amount) / swap.fair_amount) * 100_000) / 10,
        provider: swap.maker,
        txHash: receipt.tx_hash,
        blockNumber: receipt.block_number,
      },
      receipt: await ledger.receipt(receipt.receipt_id),
      millis: { invoice: invoiced, prepare: prepared - invoiced, pay: paid - prepared, total: paid },
      summary: `${formatMoney(swap.sell_amount, 'EUR')} left Dublin, ${formatMoney(invoice.amount, 'MXN')} arrived in Oaxaca.`,
    };
  }
}
