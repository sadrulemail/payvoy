import type { Extract, MyPay, RecordProof, ReceiptCheck, Run } from '@payvoy/api/contract';
import {
  checkDisclosure,
  checkPayLine,
  historyHash,
  invoiceIdOf,
  payLineTree,
  receiptIdOf,
  textToBytes32,
  toSeconds,
  verifyMerkleProof,
  type Currency,
  type Hex,
} from '@payvoy/core';

/**
 * Checks that run in the reader's own browser, from the data alone. What only the contract can say (that it issued a
 * receipt, that an invoice is registered) comes from the API, or from any block explorer.
 */

/** Works the number of a receipt out of what it says. A changed amount or date gives another number. */
export const receiptMatches = (receipt: ReceiptCheck): boolean =>
  receiptIdOf(receipt.chain.chainId, receipt.chain.settlement, {
    payer: receipt.payer,
    payee: receipt.payee,
    token: receipt.token,
    amount: receipt.amount,
    fee: receipt.fee,
    invoiceId: receipt.invoiceId,
    memo: receipt.memo,
    paidAt: toSeconds(receipt.paidAt),
    number: receipt.number,
  }) === receipt.receiptId;

export type ExtractFile = Extract;
export const extractFieldsMatch = (file: ExtractFile): boolean =>
  checkDisclosure({ revealed: file.revealed, hidden: file.hidden }, file.terms.documentHash);
export const extractIdMatches = (file: ExtractFile): boolean =>
  invoiceIdOf(file.chainId, file.settlement, file.issuer, file.terms) === file.invoiceId;

export type PayslipFile = Pick<
  MyPay[number],
  'employer' | 'title' | 'period' | 'currency' | 'amount' | 'payslip' | 'reference' | 'paidAt' | 'proof'
> & { kind: 'payvoy.payslip'; version: 1; name: string; receiptId: string };

export const payslipFile = (entry: MyPay[number], name: string): PayslipFile => ({
  kind: 'payvoy.payslip',
  version: 1,
  name,
  employer: entry.employer,
  title: entry.title,
  period: entry.period,
  currency: entry.currency,
  amount: entry.amount,
  payslip: entry.payslip,
  reference: entry.reference,
  paidAt: entry.paidAt,
  receiptId: entry.receiptId!,
  proof: entry.proof,
});
export const payslipInList = ({ proof }: PayslipFile): boolean =>
  !!proof.proof && checkPayLine(proof.line, proof.proof, proof.linesRoot);

/** Reads a file somebody was given. Says what is wrong with it instead of guessing. */
export async function readProof(file: File): Promise<ExtractFile | PayslipFile> {
  if (file.size > 2_000_000) throw new Error('This file is too large to be an extract or a payslip.');
  let content: { kind?: string; version?: number } | null;
  try {
    content = JSON.parse(await file.text()) as typeof content;
  } catch {
    throw new Error('This is not a file made by Payvoy: it cannot be read as JSON.');
  }
  if (content?.version !== 1 || !['payvoy.invoice-extract', 'payvoy.payslip'].includes(content.kind ?? ''))
    throw new Error('This is neither an extract of an invoice nor a payslip from Payvoy.');
  return content as ExtractFile | PayslipFile;
}

/** An entry of the public record: its own hash, and the path from there to the fingerprint on the chain. */
export function recordEntryMatches(proof: RecordProof): { hash: boolean; anchored: boolean | null } {
  return {
    hash: historyHash(proof.event) === proof.hash,
    anchored: proof.root && proof.proof ? verifyMerkleProof(proof.hash, proof.proof, proof.root) : null,
  };
}

/** Works out the fingerprint of a pay run's list from its lines, as they are on screen. */
export function runListMatches(
  lines: Run['lines'],
  root: Hex,
  tokenOf: (currency: Currency) => Hex,
): boolean {
  return (
    payLineTree(
      lines.map(({ index, address, currency, amount, invoiceId, reference }) => ({
        index,
        payee: address,
        token: tokenOf(currency),
        amount,
        invoiceId,
        memo: textToBytes32(reference),
      })),
    ).root === root
  );
}
