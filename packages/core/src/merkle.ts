import { keccak_256 } from '@noble/hashes/sha3.js';
import { concatBytes } from '@noble/hashes/utils.js';
import { fromHex, isHash32, toHex, type Hex } from './encoding.js';

/**
 * Merkle trees compatible with OpenZeppelin's `MerkleProof` library:
 *
 * - leaf      = keccak256(eventHash)            (eventHash is the 32-byte SHA-256 history event digest)
 * - node      = keccak256(min(a, b) ‖ max(a, b)) (commutative, so proofs carry no left/right flags)
 * - odd nodes are promoted unchanged to the next level
 *
 * Hashing the event hash into the leaf separates leaves from inner nodes (a 32-byte input can
 * never be mistaken for a 64-byte one), which rules out second-preimage tricks. The same
 * proof can be checked here, in the browser, or on-chain with `AuditAnchor.verifyHistoryEvent`.
 * Pay runs use the same tree over their lines (see `paylines.ts`), checked by `CompanyAccount.payLines`.
 */

export interface MerkleTree {
  root: Hex;
  /** layers[0] are the leaves, the last layer holds the root. */
  layers: Hex[][];
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < a.length; i++) {
    const diff = a[i]! - b[i]!;
    if (diff !== 0) return diff;
  }
  return 0;
}

function hashPair(a: Hex, b: Hex): Hex {
  const left = fromHex(a);
  const right = fromHex(b);
  return toHex(
    keccak_256(compareBytes(left, right) <= 0 ? concatBytes(left, right) : concatBytes(right, left)),
  );
}

export function merkleLeaf(eventHash: Hex): Hex {
  if (!isHash32(eventHash)) throw new TypeError('An event hash must be a 0x-prefixed 32-byte hex value');
  return toHex(keccak_256(fromHex(eventHash)));
}

export const buildMerkleTree = (eventHashes: readonly Hex[]): MerkleTree =>
  treeFromLeaves(eventHashes.map(merkleLeaf));

/** The same tree over leaves that are already hashed. */
export function treeFromLeaves(leaves: readonly Hex[]): MerkleTree {
  if (leaves.length === 0) throw new RangeError('A Merkle tree needs at least one leaf');
  const layers: Hex[][] = [[...leaves]];
  while (layers[layers.length - 1]!.length > 1) {
    const level = layers[layers.length - 1]!;
    const next: Hex[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const right = level[i + 1];
      next.push(right === undefined ? level[i]! : hashPair(level[i]!, right));
    }
    layers.push(next);
  }
  return { root: layers[layers.length - 1]![0]!, layers };
}

export function getMerkleProof(tree: MerkleTree, leafIndex: number): Hex[] {
  const leafCount = tree.layers[0]!.length;
  if (!Number.isInteger(leafIndex) || leafIndex < 0 || leafIndex >= leafCount) {
    throw new RangeError(`Leaf index ${leafIndex} is outside the tree (0..${leafCount - 1})`);
  }
  const proof: Hex[] = [];
  let index = leafIndex;
  for (const level of tree.layers.slice(0, -1)) {
    const sibling = level[index ^ 1];
    if (sibling !== undefined) proof.push(sibling);
    index >>= 1;
  }
  return proof;
}

/** Checks that `eventHash` is part of the tree whose root is `root`. */
export function verifyMerkleProof(eventHash: Hex, proof: readonly Hex[], root: Hex): boolean {
  try {
    return verifyLeaf(merkleLeaf(eventHash), proof, root);
  } catch {
    return false;
  }
}

export function verifyLeaf(leaf: Hex, proof: readonly Hex[], root: Hex): boolean {
  try {
    let computed = leaf;
    for (const sibling of proof) computed = hashPair(computed, sibling);
    return computed === root.toLowerCase();
  } catch {
    return false;
  }
}
