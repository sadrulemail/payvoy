import type { HostedInvoice } from '@payvoy/api/contract';
import {
  decodeHeader,
  encodeHeader,
  TRANSFER_TYPES,
  X402_HEADERS,
  type Hex,
  type PaymentPayload,
  type PaymentRequired,
} from '@payvoy/core';
import { signTyped, switchChain, walletAccount } from './keys';

/**
 * Pays an invoice with a browser wallet. The wallet signs one transfer to the address of this invoice, and Payvoy sends
 * the signature to the coin's contract: the customer needs no network coin, and nobody can change the amount or the
 * address, because both are part of the signature.
 */
export async function payWithWallet(token: string, invoice: HostedInvoice): Promise<void> {
  const path = `/v1/x402/invoices/${token}`;
  const asked = await fetch(path);
  const header = asked.headers.get(X402_HEADERS.required);
  // 200 means that somebody else has paid in the meantime.
  if (asked.ok) return;
  if (asked.status !== 402 || !header) throw new Error('The invoice cannot be paid at the moment.');
  const accepted = decodeHeader<PaymentRequired>(header).accepts[0]!;

  const from = await walletAccount();
  await switchChain(invoice.network.chainId);
  const now = Math.floor(Date.now() / 1000);
  const nonce = `0x${[...crypto.getRandomValues(new Uint8Array(32))].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
  const authorization = {
    from,
    to: accepted.payTo,
    value: accepted.amount,
    // A little in the past, because the clocks of the chain and of this device may differ.
    validAfter: String(now - 600),
    validBefore: String(now + accepted.maxTimeoutSeconds),
    nonce: nonce as Hex,
  };
  const signature = (await signTyped(
    from,
    {
      name: accepted.extra.name,
      version: accepted.extra.version,
      chainId: invoice.network.chainId,
      verifyingContract: accepted.asset,
    },
    TRANSFER_TYPES,
    'TransferWithAuthorization',
    authorization,
  )) as Hex;
  const payload: PaymentPayload = { x402Version: 2, accepted, payload: { signature, authorization } };
  const paid = await fetch(path, {
    method: 'POST',
    headers: { [X402_HEADERS.signature]: encodeHeader(payload) },
  });
  if (!paid.ok) {
    const answer = paid.headers.get(X402_HEADERS.response);
    const reason = answer ? decodeHeader<{ errorReason?: string }>(answer).errorReason : undefined;
    throw new Error(explain(reason, invoice.coin.symbol));
  }
}

/** The reasons of the x402 specification that a person can do something about, in words. */
function explain(reason: string | undefined, coin: string): string {
  if (reason === 'insufficient_funds') return `This wallet does not hold enough ${coin}.`;
  if (reason?.endsWith('valid_before')) return 'The signature came too late. Try again.';
  if (reason?.endsWith('value_mismatch')) return 'The amount changed in the meantime. Load the page again.';
  return `The payment was refused${reason ? ` (${reason})` : ''}. No money moved.`;
}
