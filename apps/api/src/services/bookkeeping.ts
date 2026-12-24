import {
  formatMoney,
  memoText,
  milestoneRef,
  ZERO_ADDRESS,
  ZERO_HASH,
  type Currency,
  type Hex,
  type LedgerKind,
  type ReceiptData,
} from '@payvoy/core';
import type { ChainEvent } from '../chain/index.js';
import type { Group, Party } from './indexer.js';
import { lower, one, same, type Context } from './util.js';

export interface IssuedReceipt extends ReceiptData {
  receiptId: Hex;
  logIndex: number;
}

export function readReceipt(event: ChainEvent): IssuedReceipt {
  const { receiptId, receipt } = event.args as {
    receiptId: Hex;
    receipt: Record<keyof ReceiptData, string | bigint>;
  };
  return {
    receiptId,
    logIndex: event.logIndex,
    payer: lower(receipt.payer),
    payee: lower(receipt.payee),
    token: lower(receipt.token),
    amount: Number(receipt.amount),
    fee: Number(receipt.fee),
    invoiceId: receipt.invoiceId as Hex,
    memo: receipt.memo as Hex,
    paidAt: Number(receipt.paidAt),
    number: Number(receipt.number),
  };
}

interface Line {
  kind: LedgerKind;
  /** Replaces the name the address is known by. */
  name?: string | null;
  reference?: string | null;
  details?: string | null;
  receiptId?: Hex;
}

/** Turns transfers into statement lines in words a bookkeeper understands: who, what for, under which reference. */
export class Bookkeeper {
  constructor(private readonly ctx: Context) {}

  /** Writes one line of an account's statement. */
  async enter(
    group: Group,
    event: ChainEvent,
    party: Party,
    currency: Currency,
    amount: number,
    other: Hex,
  ): Promise<void> {
    const line = await this.explain(group, event, party, currency, amount, other);
    const known = await one<{ name: string }>(
      group.tx,
      'SELECT name FROM payees WHERE org_id = $1 AND address = $2',
      [party.id, other],
    );
    await group.tx.query(
      `INSERT INTO ledger_entries (org_id, currency, amount, kind, counterparty, counterparty_name, reference, details,
         order_id, receipt_id, tx_hash, block_number, log_index, at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) ON CONFLICT DO NOTHING`,
      [
        party.id,
        currency,
        amount,
        line.kind,
        other,
        line.name ??
          known?.name ??
          group.parties.get(other)?.name ??
          (await this.typedName(group, party.id, other)),
        line.reference ?? null,
        line.details ?? null,
        group.order?.org_id === party.id ? group.order.id : null,
        line.receiptId ?? null,
        group.txHash,
        group.blockNumber,
        event.logIndex,
        group.at,
      ],
    );
  }

  /** The name somebody typed when they prepared the payment, for an address that is in no address book. */
  async typedName(group: Group, orgId: string, address: Hex): Promise<string | null> {
    const { order } = group;
    if (order?.org_id !== orgId) return null;
    if (order.kind !== 'pay_run') {
      return order.counterparty && same(order.counterparty, address) ? order.counterparty_name : null;
    }
    const line = await one<{ name: string }>(
      group.tx,
      `SELECT l.name FROM pay_lines l JOIN pay_runs r ON r.id = l.run_id
       WHERE r.order_id = $1 AND l.address = $2 LIMIT 1`,
      [order.id, address],
    );
    return line?.name ?? null;
  }

  private async explain(
    group: Group,
    event: ChainEvent,
    party: Party,
    currency: Currency,
    signed: number,
    other: Hex,
  ): Promise<Line> {
    const { info } = this.ctx.chain;
    const amount = Math.abs(signed);
    const own = group.order?.org_id === party.id ? group.order : null;
    const [from, to] = signed < 0 ? [party.account, other] : [other, party.account];
    const receipts = group.events.filter(({ name }) => name === 'ReceiptIssued').map(readReceipt);

    if (other === info.contracts.escrow) {
      const receipt = receipts.findLast((entry) => entry.logIndex < event.logIndex && entry.payee === to);
      return {
        ...(await this.escrow(group)),
        name: 'Escrow',
        ...(receipt ? { receiptId: receipt.receiptId } : {}),
      };
    }

    const swap = group.events.find(
      ({ name, args }) =>
        name === 'Converted' &&
        ((same(args.taker, from) && same(args.maker, to) && Number(args.sellAmount) === amount) ||
          (same(args.maker, from) && same(args.recipient, to) && Number(args.buyAmount) === amount)),
    );
    if (swap) {
      const { sellToken, sellAmount, buyToken, buyAmount } = swap.args;
      const money = (token: unknown, micro: unknown) =>
        formatMoney(Number(micro), this.ctx.chain.currencyOf(String(token)) ?? '');
      return {
        kind: 'conversion',
        reference: own?.reference ?? null,
        details: `${money(sellToken, sellAmount)} into ${money(buyToken, buyAmount)}`,
      };
    }

    // Fees leave just before the receipt they belong to; escrow fees come with the deposit instead.
    if (to === info.operator) {
      const paid = receipts.find((entry) => entry.logIndex > event.logIndex && entry.payer === from);
      if (paid?.fee === amount) {
        const { reference } = await this.about(group, paid);
        return { ...feeFor(party, from), details: 'Payment fee', reference, receiptId: paid.receiptId };
      }
      if (group.events.some(({ name, args }) => name === 'MilestoneFunded' && Number(args.fee) === amount)) {
        const { reference, details } = await this.escrow(group);
        return { ...feeFor(party, from), reference, details: `Escrow fee: ${details}` };
      }
    }

    // Payments arrive just after their receipt. Money from an invoice's own address can have two: one for the invoice
    // and one for what was paid beyond it.
    const candidates = receipts.filter(
      (entry) =>
        entry.logIndex < event.logIndex &&
        entry.payer === from &&
        entry.payee === to &&
        this.ctx.chain.currencyOf(entry.token) === currency,
    );
    const receipt =
      candidates.findLast((entry) => entry.amount === amount) ??
      candidates.find((entry) => entry.invoiceId !== ZERO_HASH) ??
      candidates[candidates.length - 1];
    if (receipt) return { ...(await this.about(group, receipt)), receiptId: receipt.receiptId };

    if (group.events.some(({ name, args }) => name === 'Withdrawn' && Number(args.amount) === amount)) {
      return { kind: 'withdrawal', reference: own?.reference ?? null, details: own?.note ?? null };
    }
    if (signed < 0) return { kind: 'withdrawal' };
    return same(from, ZERO_ADDRESS)
      ? { kind: 'deposit', name: 'Issuer of the coin', details: 'Newly issued coins' }
      : { kind: 'deposit' };
  }

  /** Which milestone the escrow events of this transaction are about. */
  private async escrow(
    group: Group,
  ): Promise<{ kind: 'escrow'; reference: string | null; details: string | null }> {
    const events = group.events.filter(
      ({ name }) => name === 'MilestoneFunded' || name === 'MilestoneSettled',
    );
    const row = events[0]
      ? await one<{ reference: string; title: string; milestone: string }>(
          group.tx,
          `SELECT d.reference, d.title, m.title AS milestone FROM deals d
           JOIN deal_milestones m ON m.deal_id = d.id AND m.idx = $2 WHERE d.deal_hash = $1`,
          [events[0].args.dealId, Number(events[0].args.index)],
        )
      : null;
    if (!row) return { kind: 'escrow', reference: null, details: null };
    const part = events.length === 1 ? row.milestone : `${events.length} milestones`;
    return { kind: 'escrow', reference: row.reference, details: `${row.title}: ${part}` };
  }

  /** What a receipt was for. The chain holds only hashes; the words come from the parties' own records. */
  async about(group: Group, receipt: IssuedReceipt): Promise<Line> {
    const settled = group.events.find(
      ({ name, args }) =>
        name === 'MilestoneSettled' && milestoneRef(args.dealId as Hex, Number(args.index)) === receipt.memo,
    );
    if (settled) return this.escrow(group);

    const reference = memoText(receipt.memo);
    const beyond = receipt.invoiceId === ZERO_HASH;
    const invoice = await one<{ number: string; buyer: string | null }>(
      group.tx,
      `SELECT number, document->'buyer'->>'name' AS buyer FROM invoices WHERE chain_id_hash = $1`,
      [beyond ? receipt.memo : receipt.invoiceId],
    );
    if (invoice) {
      return {
        kind: 'invoice',
        // Someone without an account paid into the invoice's own address: the invoice says who the customer is.
        ...(group.parties.has(receipt.payer) ? {} : { name: invoice.buyer }),
        reference: reference ?? invoice.number,
        details: beyond ? `Paid beyond invoice ${invoice.number}` : `Invoice ${invoice.number}`,
      };
    }

    const paid = group.events.find(
      ({ name, args }) => name === 'PayLinePaid' && args.receiptId === receipt.receiptId,
    );
    if (paid) {
      const line = await one<{
        title: string;
        kind: string;
        number: string | null;
        remittance: string | null;
      }>(
        group.tx,
        `SELECT r.title, r.kind, b.number, l.remittance FROM pay_lines l JOIN pay_runs r ON r.id = l.run_id
         JOIN orders o ON o.id = r.order_id LEFT JOIN bills b ON b.id = l.bill_id WHERE o.hash = $1 AND l.idx = $2`,
        [paid.args.runId, Number(paid.args.index)],
      );
      return {
        kind: line?.kind === 'payroll' ? 'payroll' : 'payment',
        reference,
        details: line?.number ? `Bill ${line.number}` : (line?.remittance ?? line?.title ?? null),
      };
    }
    return { kind: 'payment', reference, details: group.order?.links.remittance ?? null };
  }
}

/** A fee is a cost for the payer and income for Payvoy. */
const feeFor = (party: Party, payer: Hex) => ({
  kind: 'fee' as const,
  ...(party.account === payer ? { name: 'Payvoy' } : {}),
});
