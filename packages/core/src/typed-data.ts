import { keccak_256 } from '@noble/hashes/sha3.js';
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { fromHex, toHex, type Hex } from './encoding.js';

/**
 * EIP-712 hashing, small enough to read in one sitting. The browser uses it to work out by itself what a signature
 * stands for, instead of trusting a hash the server sends. The tests compare it with viem and with the contracts.
 */
export interface TypedField {
  name: string;
  type: string;
}
export type TypeMap = Readonly<Record<string, readonly TypedField[]>>;
/** Amounts are plain numbers, 256-bit values such as salts are decimal strings. */
export type TypedValue =
  string | number | boolean | readonly TypedValue[] | { readonly [key: string]: TypedValue };
export type TypedMessage = { readonly [key: string]: TypedValue };

export interface TypedDomain {
  name: string;
  version: string;
  chainId: number;
  verifyingContract: Hex;
}

const keccak = (bytes: Uint8Array) => keccak_256(bytes);

/** A 32-byte ABI word: numbers and addresses padded on the left, `bytes32` as it is. */
export function word(value: string | number | bigint | boolean): Uint8Array {
  if (typeof value === 'boolean') return word(value ? 1 : 0);
  if (typeof value === 'string' && value.startsWith('0x')) {
    const bytes = fromHex(value);
    if (bytes.length > 32) throw new RangeError('Value longer than 32 bytes');
    const out = new Uint8Array(32);
    out.set(bytes, 32 - bytes.length);
    return out;
  }
  let rest = BigInt(value);
  if (rest < 0n) throw new RangeError('Negative numbers are not used in orders');
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0 && rest > 0n; i--) {
    out[i] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  if (rest > 0n) throw new RangeError('Number longer than 256 bits');
  return out;
}

export const words = (...values: (string | number | bigint | boolean)[]): Uint8Array =>
  concatBytes(...values.map(word));
export const keccakWords = (...values: (string | number | bigint | boolean)[]): Hex =>
  toHex(keccak(words(...values)));

const baseType = (type: string) => type.replace(/\[\]$/, '');

/** `Payment(address payee,…)` followed by the types it refers to, in alphabetical order. */
export function encodeType(types: TypeMap, primary: string): string {
  const found = new Set<string>();
  const visit = (name: string) => {
    if (found.has(name) || !types[name]) return;
    found.add(name);
    for (const field of types[name]) visit(baseType(field.type));
  };
  visit(primary);
  found.delete(primary);
  return [primary, ...[...found].sort()]
    .map((name) => `${name}(${types[name]!.map((field) => `${field.type} ${field.name}`).join(',')})`)
    .join('');
}

function encodeValue(types: TypeMap, type: string, value: TypedValue): Uint8Array {
  if (type.endsWith('[]')) {
    const items = value as readonly TypedValue[];
    return keccak(concatBytes(...items.map((item) => encodeValue(types, baseType(type), item))));
  }
  if (types[type]) return fromHex(hashStruct(types, type, value as TypedMessage));
  if (type === 'string') return keccak(utf8ToBytes(value as string));
  if (type === 'bytes') return keccak(fromHex(value as string));
  return word(value as string | number | boolean);
}

export function hashStruct(types: TypeMap, primary: string, message: TypedMessage): Hex {
  const parts: Uint8Array[] = [keccak(utf8ToBytes(encodeType(types, primary)))];
  for (const field of types[primary] ?? []) {
    const value = message[field.name];
    if (value === undefined) throw new TypeError(`${primary}.${field.name} is missing`);
    parts.push(encodeValue(types, field.type, value));
  }
  return toHex(keccak(concatBytes(...parts)));
}

const DOMAIN_TYPE: TypeMap = {
  EIP712Domain: [
    { name: 'name', type: 'string' },
    { name: 'version', type: 'string' },
    { name: 'chainId', type: 'uint256' },
    { name: 'verifyingContract', type: 'address' },
  ],
};

/** The 32 bytes a signer signs. For orders this is also the order hash the contract remembers. */
export function typedDigest(
  domain: TypedDomain,
  types: TypeMap,
  primary: string,
  message: TypedMessage,
): Hex {
  const separator = hashStruct(DOMAIN_TYPE, 'EIP712Domain', { ...domain });
  return toHex(
    keccak(
      concatBytes(
        Uint8Array.of(0x19, 0x01),
        fromHex(separator),
        fromHex(hashStruct(types, primary, message)),
      ),
    ),
  );
}
