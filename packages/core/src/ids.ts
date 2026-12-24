import { concatBytes } from '@noble/hashes/utils.js';
import type { Hex } from './encoding.js';
import { keccak256Hex } from './hash.js';
import { SIGNER_KINDS, type SignerKind } from './orders.js';
import { keccakWords, words } from './typed-data.js';

/**
 * The ids the contracts give invoices, receipts, deals and signers. Each is a hash of everything the thing consists of,
 * so anyone holding the data can work the id out and look it up without asking Payvoy.
 */
export interface InvoiceTerms {
  payee: Hex;
  payer: Hex;
  token: Hex;
  amount: number;
  dueAt: number;
  discountUntil: number;
  discountBps: number;
  documentHash: Hex;
}

export const invoiceIdOf = (chainId: number, settlement: Hex, issuer: Hex, terms: InvoiceTerms): Hex =>
  keccakWords(
    chainId,
    settlement,
    issuer,
    terms.payee,
    terms.payer,
    terms.token,
    terms.amount,
    terms.dueAt,
    terms.discountUntil,
    terms.discountBps,
    terms.documentHash,
  );

export interface ReceiptData {
  payer: Hex;
  payee: Hex;
  token: Hex;
  amount: number;
  fee: number;
  invoiceId: Hex;
  memo: Hex;
  paidAt: number;
  number: number;
}

export const receiptIdOf = (chainId: number, settlement: Hex, receipt: ReceiptData): Hex =>
  keccakWords(
    chainId,
    settlement,
    receipt.payer,
    receipt.payee,
    receipt.token,
    receipt.amount,
    receipt.fee,
    receipt.invoiceId,
    receipt.memo,
    receipt.paidAt,
    receipt.number,
  );

export interface DealTerms {
  buyer: Hex;
  seller: Hex;
  arbiter: Hex;
  inspector: Hex;
  token: Hex;
  arbiterFeeBps: number;
  fallbackSellerBps: number;
  reviewPeriod: number;
  arbiterPeriod: number;
  acceptBy: number;
  documentHash: Hex;
  salt: string;
  milestones: { amount: number; dueAt: number }[];
}

export function dealIdOf(chainId: number, escrow: Hex, terms: DealTerms): Hex {
  // `abi.encode(chainId, escrow, terms)`: the terms hold a list, so they sit behind an offset, and so does the list.
  return keccak256Hex(
    concatBytes(
      words(chainId, escrow, 0x60),
      words(
        terms.buyer,
        terms.seller,
        terms.arbiter,
        terms.inspector,
        terms.token,
        terms.arbiterFeeBps,
        terms.fallbackSellerBps,
        terms.reviewPeriod,
        terms.arbiterPeriod,
        terms.acceptBy,
        terms.documentHash,
        terms.salt,
        13 * 32,
        terms.milestones.length,
      ),
      ...terms.milestones.map((milestone) => words(milestone.amount, milestone.dueAt)),
    ),
  );
}

export const milestoneRef = (dealId: Hex, index: number): Hex => keccakWords(dealId, index);

export interface SignerKey {
  kind: number;
  x: Hex;
  y: Hex;
}
/** A wallet's key: its address, padded to 32 bytes. */
export const walletKey = (address: Hex): SignerKey => ({
  kind: SIGNER_KINDS.wallet,
  x: `0x${address.toLowerCase().slice(2).padStart(64, '0')}`,
  y: `0x${'0'.repeat(64)}`,
});
export const passkeyKey = (x: Hex, y: Hex): SignerKey => ({ kind: SIGNER_KINDS.passkey, x, y });
export const signerIdOf = (key: SignerKey): Hex => keccakWords(key.kind, key.x, key.y);
export const signerKindOf = (kind: number): SignerKind =>
  kind === SIGNER_KINDS.passkey ? 'passkey' : 'wallet';
