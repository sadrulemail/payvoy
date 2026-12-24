import { canonicalize, type JsonObject, type JsonValue } from './canonical.js';
import type { Hex } from './encoding.js';
import { sha256Hex } from './hash.js';

/**
 * Documents stay private; the chain only gets one hash. Each top-level field is hashed with a salt of its own, and the
 * document hash covers those hashes. That does two jobs:
 *
 * - nobody can guess a small document from its public hash, because the salts are random
 * - a field can be shown to a third party ("the total is 48,000 EUR, due 31 January") and checked against the chain
 *   while the others stay hidden
 */
export interface SealedField {
  path: string;
  value: JsonValue;
  salt: string;
}

export interface Disclosure {
  revealed: SealedField[];
  /** Hashes of the fields that stay private, by name. */
  hidden: Record<string, Hex>;
}

const fieldHash = ({ salt, path, value }: SealedField): Hex => sha256Hex(canonicalize([salt, path, value]));
const combine = (hashes: Record<string, Hex>): Hex => sha256Hex(canonicalize({ v: 1, fields: hashes }));

/** A random secret from which the salts of one document follow. Kept with the document, never published. */
export const newSeed = (): Hex => {
  let out = '0x';
  for (const byte of crypto.getRandomValues(new Uint8Array(32))) out += byte.toString(16).padStart(2, '0');
  return out as Hex;
};

export function sealFields(document: JsonObject, seed: Hex): SealedField[] {
  return Object.entries(document).map(([path, value]) => ({
    path,
    value,
    // Knowing one salt says nothing about the seed or the other salts.
    salt: sha256Hex(`${seed}|${path}`).slice(2, 34),
  }));
}

export const documentHash = (document: JsonObject, seed: Hex): Hex =>
  combine(Object.fromEntries(sealFields(document, seed).map((field) => [field.path, fieldHash(field)])));

export function disclose(document: JsonObject, seed: Hex, paths: readonly string[]): Disclosure {
  const revealed: SealedField[] = [];
  const hidden: Record<string, Hex> = {};
  for (const field of sealFields(document, seed)) {
    if (paths.includes(field.path)) revealed.push(field);
    else hidden[field.path] = fieldHash(field);
  }
  return { revealed, hidden };
}

/** True if the shown fields belong to the document with this hash. */
export function checkDisclosure(disclosure: Disclosure, hash: Hex): boolean {
  try {
    const all: Record<string, Hex> = { ...disclosure.hidden };
    for (const field of disclosure.revealed) {
      if (Object.hasOwn(all, field.path)) return false;
      all[field.path] = fieldHash(field);
    }
    return combine(all) === hash.toLowerCase();
  } catch {
    return false;
  }
}
