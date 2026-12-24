import { randomBytes } from 'node:crypto';
import {
  decodeHeader,
  encodeHeader,
  formatMoney,
  isAddress,
  X402_VERSION,
  type Authorization,
  type Hex,
  type PaymentPayload,
  type PaymentRequired,
  type PaymentRequirements,
  type SettlementResponse,
} from '@payvoy/core';
import { ChainRejection } from '../chain/index.js';
import { badRequest } from '../lib/errors.js';
import type { InvoiceRow, InvoiceService } from './invoices.js';
import type { OrderService } from './orders.js';
import type { Context } from './util.js';

/** What the route turns into an HTTP answer. */
export type X402Answer =
  | { status: 200; body: object; settlement: SettlementResponse | null }
  | { status: 402; body: PaymentRequired; settlement: SettlementResponse | null };

/** How long a client may take between asking for the price and paying it. */
const MAX_TIMEOUT_SECONDS = 300;
/** Room for the transaction to be mined before the authorisation runs out. */
const MARGIN_SECONDS = 6;

/**
 * Paying an invoice over plain HTTP, the way software does it (x402 version 2, scheme "exact"). The first request is
 * answered with 402 and the price. The client signs a transfer to the invoice's own address and asks again; Payvoy
 * sends that signature to the coin contract and pays the network fee. Payvoy cannot change the amount or the recipient,
 * because both are inside the signature.
 */
export class X402Service {
  constructor(
    private readonly ctx: Context,
    private readonly invoices: InvoiceService,
    private readonly orders: OrderService,
  ) {}

  private get network(): string {
    return `eip155:${this.ctx.chain.info.chainId}`;
  }

  private requirements(row: InvoiceRow, due: number): PaymentRequirements {
    const coin = this.ctx.chain.coin(row.currency);
    return {
      scheme: 'exact',
      network: this.network,
      amount: String(due),
      asset: coin.address,
      payTo: row.pay_address,
      maxTimeoutSeconds: MAX_TIMEOUT_SECONDS,
      extra: { name: coin.name, version: coin.version },
    };
  }

  private demand(row: InvoiceRow, due: number, error?: string): PaymentRequired {
    return {
      x402Version: X402_VERSION,
      ...(error ? { error } : {}),
      resource: {
        url: `${this.ctx.config.publicUrl}/v1/x402/invoices/${row.link_token}`,
        description: `Invoice ${row.number} from ${row.document.seller.name}: ${formatMoney(due, row.currency)}`,
        mimeType: 'application/json',
        serviceName: 'Payvoy',
      },
      accepts: [this.requirements(row, due)],
    };
  }

  /** The state of the invoice, which is what the client paid to see. */
  private async settledView(token: string): Promise<object> {
    const { number, currency, amount, paid, status, invoiceId, payments } = await this.invoices.hosted(token);
    return { number, currency, amount, paid, status, invoiceId, receipts: payments };
  }

  async handle(token: string, header: string | undefined): Promise<X402Answer> {
    const row = await this.invoices.byLink(token);
    const due = await this.invoices.dueNow(row);
    if (due === 0) return { status: 200, body: await this.settledView(token), settlement: null };
    if (!header) return { status: 402, body: this.demand(row, due), settlement: null };

    const payload = readPayload(header);
    const { signature, authorization } = payload.payload;
    const refuse = (reason: string): X402Answer => ({
      status: 402,
      body: this.demand(row, due, reason),
      settlement: {
        success: false,
        errorReason: reason,
        payer: authorization.from,
        transaction: '',
        network: this.network,
      },
    });
    const wanted = this.requirements(row, due);
    const problem = await this.check(payload, wanted, row);
    if (problem) return refuse(problem);

    const { chain } = this.ctx;
    let txHash: Hex;
    try {
      const sent = await chain.send({ coin: row.currency }, 'transferWithAuthorization', [
        authorization.from,
        authorization.to,
        BigInt(authorization.value),
        BigInt(authorization.validAfter),
        BigInt(authorization.validBefore),
        authorization.nonce,
        signature,
      ]);
      txHash = sent.txHash;
    } catch (error) {
      if (!(error instanceof ChainRejection)) throw error;
      return refuse(REASONS[error.reason] ?? 'invalid_transaction_state');
    }
    // The money is at the invoice's address now. If passing it on fails here, the keeper does it a moment later.
    try {
      await this.invoices.collect(row, row.currency);
    } catch (error) {
      this.ctx.log.warn(
        { err: error, invoice: row.number },
        'Collecting after an x402 payment failed; the keeper tries again',
      );
    }
    await this.orders.sync();
    return {
      status: 200,
      body: await this.settledView(token),
      settlement: {
        success: true,
        payer: authorization.from,
        transaction: txHash,
        network: this.network,
        amount: authorization.value,
      },
    };
  }

  /** The checks the x402 specification asks for before anything is sent, or null when all is well. */
  private async check(
    payload: PaymentPayload,
    wanted: PaymentRequirements,
    row: InvoiceRow,
  ): Promise<string | null> {
    const { accepted, payload: signed } = payload;
    const { authorization } = signed;
    const same = (a: unknown, b: unknown) => String(a).toLowerCase() === String(b).toLowerCase();
    if (payload.x402Version !== X402_VERSION) return 'invalid_x402_version';
    if (accepted.scheme !== wanted.scheme) return 'unsupported_scheme';
    if (accepted.network !== wanted.network) return 'invalid_network';
    if (!same(accepted.asset, wanted.asset) || !same(accepted.payTo, wanted.payTo))
      return 'invalid_payment_requirements';
    if (!same(authorization.to, wanted.payTo)) return 'invalid_exact_evm_payload_recipient_mismatch';
    if (authorization.value !== wanted.amount)
      return 'invalid_exact_evm_payload_authorization_value_mismatch';
    const now = await this.ctx.chain.now();
    if (Number(authorization.validAfter) > now) return 'invalid_exact_evm_payload_authorization_valid_after';
    if (Number(authorization.validBefore) < now + MARGIN_SECONDS) {
      return 'invalid_exact_evm_payload_authorization_valid_before';
    }
    const balance = await this.ctx.chain.balance(row.currency, authorization.from);
    return balance < Number(authorization.value) ? 'insufficient_funds' : null;
  }

  /**
   * Demo network only: plays the client, with a wallet made for the occasion. It speaks to the same code any other
   * client reaches, and shows each step.
   */
  async payWithDemoWallet(token: string) {
    if (!this.ctx.config.demoMode || !this.ctx.chain.info.demoCoins) {
      throw badRequest('This works on the demo network only.');
    }
    const { chain } = this.ctx;
    const row = await this.invoices.byLink(token);
    const first = await this.handle(token, undefined);
    if (first.status !== 402) return { steps: [], settlement: null, invoice: first.body };
    const [offer] = first.body.accepts;
    const wallet = chain.newWallet();
    await chain.mint(row.currency, wallet.address, Number(offer!.amount));
    const now = await chain.now();
    const authorization: Authorization = {
      from: wallet.address,
      to: offer!.payTo,
      value: offer!.amount,
      validAfter: String(now - 60),
      validBefore: String(now + offer!.maxTimeoutSeconds),
      nonce: `0x${randomBytes(32).toString('hex')}`,
    };
    const signature = await chain.signTransfer(wallet.privateKey, row.currency, {
      to: authorization.to,
      value: Number(authorization.value),
      validAfter: Number(authorization.validAfter),
      validBefore: Number(authorization.validBefore),
      nonce: authorization.nonce,
    });
    const payload: PaymentPayload = {
      x402Version: X402_VERSION,
      accepted: offer!,
      payload: { signature, authorization },
    };
    const second = await this.handle(token, encodeHeader(payload));
    return {
      wallet: wallet.address,
      steps: [
        {
          title: 'The program asks for the invoice',
          answer: 402,
          header: 'payment-required',
          content: first.body,
        },
        {
          title: 'It signs a transfer to the invoice’s own address and asks again',
          answer: null,
          header: 'payment-signature',
          content: payload,
        },
        {
          title: 'The payment settles and the receipt comes back',
          answer: second.status,
          header: 'payment-response',
          content: second.settlement,
        },
      ],
      settlement: second.settlement,
      invoice: second.body,
    };
  }
}

/** What the coin contract's refusals are called in x402. */
const REASONS: Record<string, string> = {
  InvalidAuthorization: 'invalid_exact_evm_payload_signature',
  AuthorizationExpired: 'invalid_exact_evm_payload_authorization_valid_before',
  AuthorizationNotYetValid: 'invalid_exact_evm_payload_authorization_valid_after',
  ERC20InsufficientBalance: 'insufficient_funds',
};

const HEX = /^0x[0-9a-fA-F]*$/;
const DIGITS = /^\d{1,78}$/;

/** Reads the payment header and refuses anything that is not shaped like one, before any of it is used. */
export function readPayload(header: string): PaymentPayload {
  let value: unknown;
  try {
    value = decodeHeader(header);
  } catch {
    throw badRequest('invalid_payload: the payment header is not base64-encoded JSON.');
  }
  const payload = value as Partial<PaymentPayload> | null;
  const accepted = payload?.accepted as Partial<PaymentRequirements> | undefined;
  const signed = payload?.payload as Partial<PaymentPayload['payload']> | undefined;
  const auth = signed?.authorization as Partial<Authorization> | undefined;
  const whole = (text: unknown) =>
    typeof text === 'string' && DIGITS.test(text) && Number(text) <= Number.MAX_SAFE_INTEGER;
  const valid =
    typeof payload?.x402Version === 'number' &&
    typeof accepted?.scheme === 'string' &&
    typeof accepted.network === 'string' &&
    isAddress(accepted.asset) &&
    isAddress(accepted.payTo) &&
    typeof signed?.signature === 'string' &&
    HEX.test(signed.signature) &&
    signed.signature.length <= 2_000 &&
    isAddress(auth?.from) &&
    isAddress(auth.to) &&
    whole(auth.value) &&
    whole(auth.validAfter) &&
    whole(auth.validBefore) &&
    typeof auth.nonce === 'string' &&
    /^0x[0-9a-fA-F]{64}$/.test(auth.nonce);
  if (!valid) throw badRequest('invalid_payload: fields are missing or have the wrong form.');
  return payload as PaymentPayload;
}
