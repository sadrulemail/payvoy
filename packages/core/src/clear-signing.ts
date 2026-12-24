import type { Hex } from './encoding.js';
import { DECISION_CODES, DECISIONS, ORDER_KINDS, ORDER_TYPES, type OrderKind } from './orders.js';
import { encodeType } from './typed-data.js';

interface Field {
  path: string;
  label?: string;
  format?: string;
  params?: Record<string, unknown>;
  visible?: 'never' | 'optional' | 'always';
}
interface Format {
  intent: string;
  fields: Field[];
}

const money = (path: string, label: string, token: string): Field => ({
  path,
  label,
  format: 'tokenAmount',
  params: { tokenPath: token },
});
const address = (path: string, label: string): Field => ({
  path,
  label,
  format: 'addressName',
  params: { types: ['wallet', 'eoa', 'contract'] },
});
const moment = (path: string, label: string): Field => ({
  path,
  label,
  format: 'date',
  params: { encoding: 'timestamp' },
});
const raw = (path: string, label: string): Field => ({ path, label, format: 'raw' });
const duration = (path: string, label: string): Field => ({ path, label, format: 'duration' });
/** Hundredths of a per cent, shown as a percentage. */
const percent = (path: string, label: string): Field => ({
  path,
  label,
  format: 'unit',
  params: { base: '%', decimals: 2 },
});
const named = (path: string, label: string, list: string): Field => ({
  path,
  label,
  format: 'enum',
  params: { $ref: `$.metadata.enums.${list}` },
});
/** In every order; the random number says nothing to a reader. */
const ending: Field[] = [moment('validUntil', 'Valid until'), { path: 'salt', visible: 'never' }];
const planned: Field[] = [moment('notBefore', 'Not before'), ...ending];

const FORMATS: Record<OrderKind, Format> = {
  payment: {
    intent: 'Pay',
    fields: [
      address('payee', 'To'),
      money('amount', 'They receive', 'token'),
      money('maxSpend', 'At most from your account', 'fundingToken'),
      raw('invoiceId', 'Invoice'),
      raw('memo', 'Reference'),
      ...planned,
    ],
  },
  pay_run: {
    intent: 'Pay a list of people or companies',
    fields: [
      raw('lineCount', 'Number of payments'),
      money('budgets.[].maxSpend', 'At most from your account', 'budgets.[].token'),
      money('purchases.[].maxAmount', 'Exchanged for payees, at most', 'purchases.[].token'),
      named('newPayees', 'Payees outside the address book', 'allowed'),
      raw('linesRoot', 'Fingerprint of the list'),
      raw('memo', 'Reference'),
      ...planned,
    ],
  },
  conversion: {
    intent: 'Convert money',
    fields: [
      money('sellAmount', 'You give', 'sellToken'),
      money('minBuyAmount', 'You get at least', 'buyToken'),
      ...planned,
    ],
  },
  withdrawal: {
    intent: 'Withdraw money',
    fields: [address('to', 'To'), money('amount', 'Amount', 'token'), ...ending],
  },
  fund_escrow: {
    intent: 'Deposit money in escrow',
    fields: [
      raw('dealId', 'Deal'),
      raw('firstMilestone', 'First milestone, counted from 0'),
      raw('milestoneCount', 'Number of milestones'),
      money('maxSpend', 'At most from your account', 'token'),
      ...planned,
    ],
  },
  escrow_decision: {
    intent: 'Decide about an escrow milestone',
    fields: [
      named('decision', 'Decision', 'decision'),
      raw('dealId', 'Deal'),
      raw('milestone', 'Milestone, counted from 0'),
      percent('sellerBps', 'Share of the seller, for a split'),
      moment('dueAt', 'New due date, when giving more time'),
      raw('documentHash', 'Fingerprint of the document'),
      ...ending,
    ],
  },
  invoice: {
    intent: 'Issue an invoice',
    fields: [
      address('payer', 'Customer'),
      money('amount', 'Amount', 'token'),
      moment('dueAt', 'Due'),
      percent('discountBps', 'Early payment discount'),
      moment('discountUntil', 'Discount until'),
      raw('documentHash', 'Fingerprint of the document'),
      ...ending,
    ],
  },
  invoice_cancellation: { intent: 'Cancel an invoice', fields: [raw('invoiceId', 'Invoice'), ...ending] },
  set_signer: {
    intent: 'Change who can approve payments',
    fields: [
      named('kind', 'Kind of key', 'signerKind'),
      raw('x', 'Key, first part'),
      raw('y', 'Key, second part'),
      named('roles', 'May act as', 'roles'),
      ...ending,
    ],
  },
  set_policy: {
    intent: 'Change the approval rules',
    fields: [
      raw('tiers.[].upTo', 'Up to this much a day, in millionths of a dollar'),
      raw('tiers.[].approvals', 'Approvals needed'),
      raw('newPayeeApprovals', 'Extra approvals for a new payee'),
      duration('payeeDelay', 'A new payee counts as known after'),
      raw('adminApprovals', 'Administrators needed for settings'),
      ...ending,
    ],
  },
  set_payees: {
    intent: 'Change the address book',
    fields: [address('payees.[]', 'Address'), named('known', 'What happens', 'known'), ...ending],
  },
  set_mandate: {
    intent: 'Let an agent pay by itself, within limits',
    fields: [
      address('agent', 'Agent'),
      money('perPayment', 'At most per payment', 'token'),
      money('perPeriod', 'At most per period', 'token'),
      duration('period', 'Length of a period'),
      moment('expiresAt', 'Ends'),
      ...ending,
    ],
  },
  set_auto_convert: {
    intent: 'Convert incoming money automatically',
    fields: [
      address('token', 'Convert this coin'),
      address('into', 'Into this coin'),
      money('keep', 'Always keep', 'token'),
      percent('maxSpreadBps', 'At most below the reference rate'),
      ...ending,
    ],
  },
  set_guardian: {
    intent: 'Name a recovery contact',
    fields: [
      address('guardian', 'Contact'),
      duration('delay', 'Waiting time before a new key works'),
      ...ending,
    ],
  },
  set_frozen: {
    intent: 'Freeze or unfreeze the account',
    fields: [named('frozen', 'The account will be', 'frozen'), ...ending],
  },
  stop_order: { intent: 'Stop an order for good', fields: [raw('orderHash', 'Order'), ...ending] },
  cancel_recovery: { intent: 'Stop a recovery', fields: [raw('signerId', 'New key'), ...ending] },
};

/**
 * The ERC-7730 display file for one account: with it a wallet shows "They receive 1,200 dUSD" where it would otherwise
 * show field names and numbers. Built from the same types the contract hashes, so it cannot describe something else.
 */
export const accountDescriptor = (chainId: number, account: Hex, url: string) => ({
  $schema: 'https://eips.ethereum.org/assets/eip-7730/erc7730-v2.schema.json',
  context: {
    eip712: {
      domain: { name: 'Payvoy Account', version: '1' },
      deployments: [{ chainId, address: account }],
    },
  },
  metadata: {
    owner: 'Payvoy',
    contractName: 'CompanyAccount',
    info: { url },
    enums: {
      decision: Object.fromEntries(
        DECISION_CODES.map((code) => [DECISIONS[code].chain, DECISIONS[code].label]),
      ),
      signerKind: { 0: 'Wallet', 1: 'Passkey' },
      roles: {
        0: 'Nothing: the key is removed',
        1: 'Administrator',
        2: 'Approver',
        3: 'Administrator and approver',
        4: 'Office key, for paperwork only',
      },
      allowed: { false: 'Not allowed', true: 'Allowed' },
      known: { false: 'Removed from the address book', true: 'Added to the address book' },
      frozen: { false: 'Working again', true: 'Frozen' },
    },
  },
  display: {
    formats: Object.fromEntries(
      (Object.keys(FORMATS) as OrderKind[]).map((kind) => [
        encodeType(ORDER_TYPES, ORDER_KINDS[kind].type),
        FORMATS[kind],
      ]),
    ),
  },
});
