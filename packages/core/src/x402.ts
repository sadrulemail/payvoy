import type { Hex } from './encoding.js';
import { base64ToText, textToBase64 } from './encoding.js';

/**
 * x402 version 2: HTTP's old "402 Payment Required", used for real. A program asks for a resource, gets the price in a
 * header, signs a transfer authorisation (ERC-3009) and asks again. Here the resource is an invoice and the payment goes
 * to that invoice's own pay address, so an AI agent can settle a bill with two HTTP requests and no account.
 */
export const X402_VERSION = 2;
export const X402_HEADERS = {
  required: 'payment-required',
  signature: 'payment-signature',
  response: 'payment-response',
} as const;

export interface PaymentRequirements {
  scheme: 'exact';
  /** CAIP-2, for example `eip155:8453`. */
  network: string;
  /** Smallest units, as text. */
  amount: string;
  asset: Hex;
  payTo: Hex;
  maxTimeoutSeconds: number;
  extra: { name: string; version: string };
}

export interface PaymentRequired {
  x402Version: number;
  error?: string;
  resource: { url: string; description: string; mimeType: string; serviceName: string };
  accepts: PaymentRequirements[];
}

export interface Authorization {
  from: Hex;
  to: Hex;
  value: string;
  validAfter: string;
  validBefore: string;
  nonce: Hex;
}

export interface PaymentPayload {
  x402Version: number;
  accepted: PaymentRequirements;
  payload: { signature: Hex; authorization: Authorization };
}

export interface SettlementResponse {
  success: boolean;
  errorReason?: string;
  payer?: Hex;
  transaction: string;
  network: string;
  amount?: string;
}

export const encodeHeader = (value: unknown): string => textToBase64(JSON.stringify(value));
export const decodeHeader = <T>(value: string): T => JSON.parse(base64ToText(value)) as T;

/** EIP-712 types of the transfer a payer signs (ERC-3009). */
export const TRANSFER_TYPES = {
  TransferWithAuthorization: [
    { name: 'from', type: 'address' },
    { name: 'to', type: 'address' },
    { name: 'value', type: 'uint256' },
    { name: 'validAfter', type: 'uint256' },
    { name: 'validBefore', type: 'uint256' },
    { name: 'nonce', type: 'bytes32' },
  ],
} as const;
