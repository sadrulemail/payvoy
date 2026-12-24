import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';

/** A 0x-prefixed, lowercase hexadecimal string, the same shape as an EVM `bytes`/`bytes32` value. */
export type Hex = `0x${string}`;

export function toHex(bytes: Uint8Array): Hex {
  return `0x${bytesToHex(bytes)}`;
}

export function fromHex(hex: string): Uint8Array {
  const clean = hex.startsWith('0x') || hex.startsWith('0X') ? hex.slice(2) : hex;
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) {
    throw new TypeError('Invalid hex string');
  }
  return hexToBytes(clean.toLowerCase());
}

/** True for a 0x-prefixed lowercase 32-byte hex value (a SHA-256 or keccak-256 digest). */
export function isHash32(value: unknown): value is Hex {
  return typeof value === 'string' && /^0x[0-9a-f]{64}$/.test(value);
}

const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64URL_LOOKUP = new Map([...B64URL].map((char, index) => [char, index]));

/** RFC 4648 §5 base64url without padding, as WebAuthn uses it. */
export function toBase64Url(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!;
    const b1 = bytes[i + 1];
    const b2 = bytes[i + 2];
    const triple = (b0 << 16) | ((b1 ?? 0) << 8) | (b2 ?? 0);
    out += B64URL[(triple >> 18) & 63]! + B64URL[(triple >> 12) & 63]!;
    if (b1 !== undefined) out += B64URL[(triple >> 6) & 63]!;
    if (b2 !== undefined) out += B64URL[triple & 63]!;
  }
  return out;
}

export function fromBase64Url(text: string): Uint8Array {
  if (text.length % 4 === 1) throw new TypeError('Invalid base64url string');
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const char of text) {
    const value = B64URL_LOOKUP.get(char);
    if (value === undefined) throw new TypeError('Invalid base64url string');
    buffer = ((buffer << 6) | value) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 0xff);
    }
  }
  return Uint8Array.from(out);
}

/** Standard base64 of UTF-8 text, for HTTP headers (x402). Works in browsers and in Node. */
export function textToBase64(text: string): string {
  let binary = '';
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function base64ToText(value: string): string {
  return new TextDecoder().decode(Uint8Array.from(atob(value), (char) => char.charCodeAt(0)));
}

const REFERENCE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Random digits and letters without look-alikes (0/O, 1/I/L, U/V), for codes people read out loud. */
export function randomCode(length: number): string {
  let out = '';
  while (out.length < length) {
    for (const byte of crypto.getRandomValues(new Uint8Array(length * 2))) {
      // Bytes at the top end would favour the first letters, so they are thrown away.
      if (byte < 240 && out.length < length) out += REFERENCE_ALPHABET[byte % 30];
    }
  }
  return out;
}

/**
 * The payment reference that goes on the public chain, "PV-7K3Q9M2D". It says nothing about who pays whom for what;
 * the meaning stays in the two parties' own records.
 */
export const newReference = (prefix = 'PV'): string => `${prefix}-${randomCode(8)}`;

/** Short text as `bytes32`, padded with zeros at the end, so block explorers show it as text. */
export function textToBytes32(text: string): Hex {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > 32) throw new RangeError('Text longer than 32 bytes');
  const padded = new Uint8Array(32);
  padded.set(bytes);
  return toHex(padded);
}

export function bytes32ToText(value: string): string {
  const bytes = fromHex(value);
  const end = bytes.indexOf(0);
  return new TextDecoder().decode(end < 0 ? bytes : bytes.subarray(0, end));
}

/** The reference in a receipt's memo, or null where the contracts put the hash of an invoice or milestone there. */
export function memoText(memo: string): string | null {
  const bytes = fromHex(memo);
  const text = bytes32ToText(memo);
  const isText = /^[\x20-\x7e]+$/.test(text) && bytes.subarray(text.length).every((byte) => byte === 0);
  return isText ? text : null;
}
