import { fromHex, type Hex } from './encoding.js';
import { keccak256Hex } from './hash.js';
import { getMerkleProof, treeFromLeaves, verifyLeaf, type MerkleTree } from './merkle.js';
import { words } from './typed-data.js';

/** One payment inside a pay run, as the contract checks it. */
export interface PayLineData {
  index: number;
  payee: Hex;
  token: Hex;
  amount: number;
  invoiceId: Hex;
  memo: Hex;
}

/** Hashed twice, so a leaf can never pass for an inner node of the tree. */
export const payLineLeaf = (line: PayLineData): Hex =>
  keccak256Hex(
    fromHex(keccak256Hex(words(line.index, line.payee, line.token, line.amount, line.invoiceId, line.memo))),
  );

export const payLineTree = (lines: readonly PayLineData[]): MerkleTree =>
  treeFromLeaves(lines.map(payLineLeaf));
export const payLineProof = getMerkleProof;
/** Lets someone who was paid in a run check their own line without seeing anyone else's. */
export const checkPayLine = (line: PayLineData, proof: readonly Hex[], root: Hex): boolean =>
  verifyLeaf(payLineLeaf(line), proof, root);
