import { sha256 } from '@noble/hashes/sha2.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { canonicalize } from './canonical.js';
import { toHex, type Hex } from './encoding.js';

export const ZERO_HASH: Hex = `0x${'0'.repeat(64)}`;

function toBytes(data: string | Uint8Array): Uint8Array {
  return typeof data === 'string' ? utf8ToBytes(data) : data;
}

export function sha256Bytes(data: string | Uint8Array): Uint8Array {
  return sha256(toBytes(data));
}

export function sha256Hex(data: string | Uint8Array): Hex {
  return toHex(sha256(toBytes(data)));
}

export function keccak256Hex(data: string | Uint8Array): Hex {
  return toHex(keccak_256(toBytes(data)));
}

/** SHA-256 over the RFC 8785 canonical form of a JSON value: the same value hashes the same everywhere. */
export function hashJson(value: unknown): Hex {
  return sha256Hex(canonicalize(value));
}
