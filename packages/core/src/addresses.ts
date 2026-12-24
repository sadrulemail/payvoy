import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import type { Hex } from './encoding.js';

export const ZERO_ADDRESS: Hex = '0x0000000000000000000000000000000000000000';

export const isAddress = (value: unknown): value is Hex =>
  typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value);

/** EIP-55: the pattern of capital letters is a checksum that catches typing mistakes. */
export function checksumAddress(address: string): Hex {
  const plain = address.toLowerCase().replace(/^0x/, '');
  const hash = bytesToHex(keccak_256(utf8ToBytes(plain)));
  let out = '0x';
  for (let i = 0; i < plain.length; i++)
    out += parseInt(hash[i]!, 16) >= 8 ? plain[i]!.toUpperCase() : plain[i];
  return out as Hex;
}

/** False when an address mixes capitals in a way that fails its checksum. */
export function hasValidChecksum(address: string): boolean {
  const body = address.slice(2);
  if (body === body.toLowerCase() || body === body.toUpperCase()) return true;
  return checksumAddress(address) === address;
}

export const shortAddress = (address: string): string => {
  const full = checksumAddress(address);
  return `${full.slice(0, 6)}…${full.slice(-4)}`;
};

/** How many characters two addresses share at the start and at the end. */
export function sharedEnds(a: string, b: string): { start: number; end: number } {
  const x = a.toLowerCase().slice(2);
  const y = b.toLowerCase().slice(2);
  let start = 0;
  while (start < 40 && x[start] === y[start]) start++;
  let end = 0;
  while (end < 40 && x[39 - end] === y[39 - end]) end++;
  return { start, end };
}

/**
 * True for a different address that looks the same in the short form people compare. "Address poisoning" sends dust from
 * such a twin and hopes someone copies it from their history; single thefts reached tens of millions of dollars.
 */
export function looksAlike(a: string, b: string): boolean {
  if (a.toLowerCase() === b.toLowerCase()) return false;
  const { start, end } = sharedEnds(a, b);
  return start >= 3 && end >= 3;
}

/** Known addresses that a new one could be mistaken for. */
export const findLookalikes = <T extends { address: string }>(address: string, known: readonly T[]): T[] =>
  known.filter((entry) => looksAlike(address, entry.address));
