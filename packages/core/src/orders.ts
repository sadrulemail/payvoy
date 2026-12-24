import { shortAddress, ZERO_ADDRESS } from './addresses.js';
import { formatMoney } from './currencies.js';
import { bytes32ToText, type Hex } from './encoding.js';
import { ZERO_HASH } from './hash.js';
import { durationText } from './time.js';
import { typedDigest, type TypedDomain, type TypedMessage, type TypeMap } from './typed-data.js';

const field = (list: string) =>
  list.split(',').map((entry) => {
    const [type, name] = entry.trim().split(' ');
    return { type: type!, name: name! };
  });

/** Every order a company account understands, exactly as in `contracts/src/lib/Orders.sol`. */
export const ORDER_TYPES: TypeMap = {
  Payment: field(
    'address payee,address token,uint256 amount,address fundingToken,uint256 maxSpend,bytes32 invoiceId,bytes32 memo,uint64 notBefore,uint64 validUntil,uint256 salt',
  ),
  Budget: field('address token,uint256 maxSpend'),
  Purchase: field('address token,uint256 maxAmount'),
  PayRun: field(
    'bytes32 linesRoot,uint32 lineCount,Budget[] budgets,Purchase[] purchases,bool newPayees,bytes32 memo,uint64 notBefore,uint64 validUntil,uint256 salt',
  ),
  Conversion: field(
    'address sellToken,address buyToken,uint256 sellAmount,uint256 minBuyAmount,uint64 notBefore,uint64 validUntil,uint256 salt',
  ),
  Withdrawal: field('address to,address token,uint256 amount,uint64 validUntil,uint256 salt'),
  FundEscrow: field(
    'bytes32 dealId,uint32 firstMilestone,uint32 milestoneCount,address token,uint256 maxSpend,uint64 notBefore,uint64 validUntil,uint256 salt',
  ),
  EscrowDecision: field(
    'bytes32 dealId,uint32 milestone,uint8 decision,uint16 sellerBps,uint64 dueAt,bytes32 documentHash,uint64 validUntil,uint256 salt',
  ),
  Invoice: field(
    'address payer,address token,uint256 amount,uint64 dueAt,uint64 discountUntil,uint16 discountBps,bytes32 documentHash,uint64 validUntil,uint256 salt',
  ),
  InvoiceCancellation: field('bytes32 invoiceId,uint64 validUntil,uint256 salt'),
  SetSigner: field('uint8 kind,bytes32 x,bytes32 y,uint8 roles,uint64 validUntil,uint256 salt'),
  Tier: field('uint128 upTo,uint8 approvals'),
  SetPolicy: field(
    'uint8 adminApprovals,uint8 newPayeeApprovals,uint32 payeeDelay,Tier[] tiers,uint64 validUntil,uint256 salt',
  ),
  SetPayees: field('address[] payees,bool known,uint64 validUntil,uint256 salt'),
  SetMandate: field(
    'address agent,address token,uint256 perPayment,uint256 perPeriod,uint32 period,uint64 expiresAt,uint64 validUntil,uint256 salt',
  ),
  SetAutoConvert: field(
    'address token,address into,uint256 keep,uint16 maxSpreadBps,uint64 validUntil,uint256 salt',
  ),
  SetGuardian: field('address guardian,uint32 delay,uint64 validUntil,uint256 salt'),
  SetFrozen: field('bool frozen,uint64 validUntil,uint256 salt'),
  StopOrder: field('bytes32 orderHash,uint64 validUntil,uint256 salt'),
  CancelRecovery: field('bytes32 signerId,uint64 validUntil,uint256 salt'),
};

interface Expiring {
  validUntil: number;
  /** A random 256-bit number, as decimal text. */
  salt: string;
}
interface Plannable extends Expiring {
  /** Seconds since 1970; 0 means at once. */
  notBefore: number;
}

export interface PaymentMessage extends Plannable {
  payee: Hex;
  token: Hex;
  amount: number;
  fundingToken: Hex;
  maxSpend: number;
  invoiceId: Hex;
  memo: Hex;
}
export interface PayRunMessage extends Plannable {
  linesRoot: Hex;
  lineCount: number;
  /** What the run may spend, per coin, sorted by address. */
  budgets: { token: Hex; maxSpend: number }[];
  /** What it may buy with that for payees who get another coin, sorted by address. */
  purchases: { token: Hex; maxAmount: number }[];
  newPayees: boolean;
  memo: Hex;
}
export interface ConversionMessage extends Plannable {
  sellToken: Hex;
  buyToken: Hex;
  sellAmount: number;
  minBuyAmount: number;
}
export interface WithdrawalMessage extends Expiring {
  to: Hex;
  token: Hex;
  amount: number;
}
export interface FundEscrowMessage extends Plannable {
  dealId: Hex;
  firstMilestone: number;
  milestoneCount: number;
  token: Hex;
  maxSpend: number;
}
export interface EscrowDecisionMessage extends Expiring {
  dealId: Hex;
  milestone: number;
  decision: number;
  sellerBps: number;
  dueAt: number;
  documentHash: Hex;
}
export interface InvoiceMessage extends Expiring {
  payer: Hex;
  token: Hex;
  amount: number;
  dueAt: number;
  discountUntil: number;
  discountBps: number;
  documentHash: Hex;
}
export interface InvoiceCancellationMessage extends Expiring {
  invoiceId: Hex;
}
export interface SetSignerMessage extends Expiring {
  kind: number;
  x: Hex;
  y: Hex;
  roles: number;
}
export interface TierMessage {
  /** Millionths of a US dollar per day; the last tier holds the largest uint128, as decimal text. */
  upTo: number | string;
  approvals: number;
}
export interface SetPolicyMessage extends Expiring {
  adminApprovals: number;
  newPayeeApprovals: number;
  payeeDelay: number;
  tiers: TierMessage[];
}
export interface SetPayeesMessage extends Expiring {
  payees: Hex[];
  known: boolean;
}
export interface SetMandateMessage extends Expiring {
  agent: Hex;
  token: Hex;
  perPayment: number;
  perPeriod: number;
  period: number;
  expiresAt: number;
}
export interface SetAutoConvertMessage extends Expiring {
  token: Hex;
  into: Hex;
  keep: number;
  maxSpreadBps: number;
}
export interface SetGuardianMessage extends Expiring {
  guardian: Hex;
  delay: number;
}
export interface SetFrozenMessage extends Expiring {
  frozen: boolean;
}
export interface StopOrderMessage extends Expiring {
  orderHash: Hex;
}
export interface CancelRecoveryMessage extends Expiring {
  signerId: Hex;
}

export interface OrderMessages {
  payment: PaymentMessage;
  pay_run: PayRunMessage;
  conversion: ConversionMessage;
  withdrawal: WithdrawalMessage;
  fund_escrow: FundEscrowMessage;
  escrow_decision: EscrowDecisionMessage;
  invoice: InvoiceMessage;
  invoice_cancellation: InvoiceCancellationMessage;
  set_signer: SetSignerMessage;
  set_policy: SetPolicyMessage;
  set_payees: SetPayeesMessage;
  set_mandate: SetMandateMessage;
  set_auto_convert: SetAutoConvertMessage;
  set_guardian: SetGuardianMessage;
  set_frozen: SetFrozenMessage;
  stop_order: StopOrderMessage;
  cancel_recovery: CancelRecoveryMessage;
}
export type OrderKind = keyof OrderMessages;

/** `group` says how an order counts for approvals: money by its amount, settings by the administrators' rule. */
export const ORDER_KINDS = {
  payment: { type: 'Payment', call: 'pay', label: 'Payment', group: 'money' },
  pay_run: { type: 'PayRun', call: 'startPayRun', label: 'Pay run', group: 'money' },
  conversion: { type: 'Conversion', call: 'convert', label: 'Currency conversion', group: 'money' },
  withdrawal: { type: 'Withdrawal', call: 'withdraw', label: 'Withdrawal', group: 'money' },
  fund_escrow: { type: 'FundEscrow', call: 'fundEscrow', label: 'Escrow deposit', group: 'money' },
  escrow_decision: {
    type: 'EscrowDecision',
    call: 'decideEscrow',
    label: 'Escrow decision',
    group: 'escrow',
  },
  invoice: { type: 'Invoice', call: 'issueInvoice', label: 'Invoice', group: 'paperwork' },
  invoice_cancellation: {
    type: 'InvoiceCancellation',
    call: 'cancelInvoice',
    label: 'Invoice cancellation',
    group: 'paperwork',
  },
  set_signer: { type: 'SetSigner', call: 'setSigner', label: 'Change of signers', group: 'settings' },
  set_policy: { type: 'SetPolicy', call: 'setPolicy', label: 'Approval rules', group: 'settings' },
  set_payees: { type: 'SetPayees', call: 'setPayees', label: 'Address book', group: 'settings' },
  set_mandate: { type: 'SetMandate', call: 'setMandate', label: 'Agent mandate', group: 'settings' },
  set_auto_convert: {
    type: 'SetAutoConvert',
    call: 'setAutoConvert',
    label: 'Conversion rule',
    group: 'settings',
  },
  set_guardian: { type: 'SetGuardian', call: 'setGuardian', label: 'Recovery contact', group: 'settings' },
  set_frozen: { type: 'SetFrozen', call: 'setFrozen', label: 'Account freeze', group: 'settings' },
  stop_order: { type: 'StopOrder', call: 'stopOrder', label: 'Stop an order', group: 'settings' },
  cancel_recovery: {
    type: 'CancelRecovery',
    call: 'cancelRecovery',
    label: 'Stop a recovery',
    group: 'settings',
  },
} as const satisfies Record<
  OrderKind,
  { type: string; call: string; label: string; group: 'money' | 'escrow' | 'paperwork' | 'settings' }
>;
export const ORDER_KIND_CODES = Object.keys(ORDER_KINDS) as OrderKind[];

export const accountDomain = (chainId: number, account: Hex): TypedDomain => ({
  name: 'Payvoy Account',
  version: '1',
  chainId,
  verifyingContract: account,
});

/** What signers sign, and the id the account remembers the order by. */
export function orderHash<K extends OrderKind>(
  chainId: number,
  account: Hex,
  kind: K,
  message: OrderMessages[K],
): Hex {
  return typedDigest(
    accountDomain(chainId, account),
    ORDER_TYPES,
    ORDER_KINDS[kind].type,
    message as unknown as TypedMessage,
  );
}

/** A random salt, as decimal text. */
export function newSalt(): string {
  let value = 0n;
  for (const byte of crypto.getRandomValues(new Uint8Array(32))) value = (value << 8n) | BigInt(byte);
  return value.toString();
}

export const UNLIMITED = ((1n << 128n) - 1n).toString();

// ------------------------------------------------------------------ signers

export const SIGNER_KINDS = { wallet: 0, passkey: 1 } as const;
export type SignerKind = keyof typeof SIGNER_KINDS;
/** Bits, as in the contract. */
export const SIGNER_ROLES = { admin: 1, approver: 2, office: 4 } as const;
export type SignerRole = keyof typeof SIGNER_ROLES;
export const roleNames = (bits: number): SignerRole[] =>
  (Object.keys(SIGNER_ROLES) as SignerRole[]).filter((role) => bits & SIGNER_ROLES[role]);

// ------------------------------------------------------------------ escrow decisions

export const DECISIONS = {
  agree: { chain: 0, label: 'Agree to the deal' },
  submit: { chain: 1, label: 'Hand in the work' },
  approve: { chain: 2, label: 'Approve the work and pay the seller' },
  request_changes: { chain: 3, label: 'Ask for changes' },
  extend: { chain: 4, label: 'Give more time' },
  dispute: { chain: 5, label: 'Open a dispute' },
  propose_split: { chain: 6, label: 'Offer to split the milestone' },
  accept_split: { chain: 7, label: 'Accept the offered split' },
  refund: { chain: 8, label: 'Return the money to the buyer' },
  resolve: { chain: 9, label: 'Decide the dispute' },
  close: { chain: 10, label: 'Close the deal' },
} as const;
export type Decision = keyof typeof DECISIONS;
export const DECISION_CODES = Object.keys(DECISIONS) as Decision[];
export const decisionByChain = (value: number): Decision => DECISION_CODES[value] ?? 'close';
/** Decisions about who gets money: they need as many approvals as a payment of the same size. */
export const MONEY_DECISIONS: readonly Decision[] = [
  'approve',
  'propose_split',
  'accept_split',
  'refund',
  'resolve',
];

// ------------------------------------------------------------------ in plain words

export interface OrderLine {
  label: string;
  value: string;
}
export interface OrderWords {
  title: string;
  lines: OrderLine[];
}
/** Names for addresses. The words stay correct without them, only less friendly. */
export interface Lookup {
  coin(token: Hex): string;
  name?(address: Hex): string | null;
}

const day = (seconds: number) =>
  new Date(seconds * 1000).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  }) + ' UTC';

/**
 * Says what signing an order does, worked out from the signed fields alone. Shown next to every approval, so what a
 * person reads and what their key signs cannot drift apart.
 */
export function describeOrder<K extends OrderKind>(
  kind: K,
  message: OrderMessages[K],
  lookup: Lookup,
): OrderWords {
  const who = (address: Hex) => {
    const name = lookup.name?.(address);
    return name ? `${name} (${shortAddress(address)})` : address;
  };
  const money = (micro: number, token: Hex) => formatMoney(micro, lookup.coin(token), true);
  const timing = (order: { notBefore?: number; validUntil: number }): OrderLine[] => [
    ...(order.notBefore ? [{ label: 'Not before', value: day(order.notBefore) }] : []),
    { label: 'Valid until', value: day(order.validUntil) },
  ];
  const reference = (memo: Hex): OrderLine[] =>
    memo === ZERO_HASH ? [] : [{ label: 'Reference', value: bytes32ToText(memo) }];
  const any = message as unknown;

  switch (kind as OrderKind) {
    case 'payment': {
      const m = any as PaymentMessage;
      return {
        title: `Pay ${money(m.amount, m.token)} to ${lookup.name?.(m.payee) ?? shortAddress(m.payee)}`,
        lines: [
          { label: 'To', value: who(m.payee) },
          { label: 'They receive', value: money(m.amount, m.token) },
          { label: 'At most from your account', value: money(m.maxSpend, m.fundingToken) },
          ...(m.invoiceId === ZERO_HASH ? [] : [{ label: 'Invoice', value: m.invoiceId }]),
          ...reference(m.memo),
          ...timing(m),
        ],
      };
    }
    case 'pay_run': {
      const m = any as PayRunMessage;
      return {
        title: `Pay ${m.lineCount} ${m.lineCount === 1 ? 'payee' : 'payees'} in one run`,
        lines: [
          ...m.budgets.map((budget) => ({
            label: 'At most from your account',
            value: money(budget.maxSpend, budget.token),
          })),
          ...m.purchases.map((purchase) => ({
            label: 'Exchanged for payees, at most',
            value: money(purchase.maxAmount, purchase.token),
          })),
          { label: 'Payees outside the address book', value: m.newPayees ? 'Allowed' : 'Not allowed' },
          { label: 'Fingerprint of the list', value: m.linesRoot },
          ...reference(m.memo),
          ...timing(m),
        ],
      };
    }
    case 'conversion': {
      const m = any as ConversionMessage;
      return {
        title: `Convert ${money(m.sellAmount, m.sellToken)} to ${lookup.coin(m.buyToken)}`,
        lines: [
          { label: 'You give', value: money(m.sellAmount, m.sellToken) },
          { label: 'You get at least', value: money(m.minBuyAmount, m.buyToken) },
          ...timing(m),
        ],
      };
    }
    case 'withdrawal': {
      const m = any as WithdrawalMessage;
      return {
        title: `Withdraw ${money(m.amount, m.token)}`,
        lines: [
          { label: 'To', value: who(m.to) },
          { label: 'Amount', value: money(m.amount, m.token) },
          ...timing(m),
        ],
      };
    }
    case 'fund_escrow': {
      const m = any as FundEscrowMessage;
      const last = m.firstMilestone + m.milestoneCount;
      const which =
        m.milestoneCount === 1 ? `milestone ${last}` : `milestones ${m.firstMilestone + 1} to ${last}`;
      return {
        title: `Deposit up to ${money(m.maxSpend, m.token)} for ${which}`,
        lines: [
          { label: 'Deal', value: m.dealId },
          { label: 'For', value: which },
          { label: 'At most from your account', value: money(m.maxSpend, m.token) },
          ...timing(m),
        ],
      };
    }
    case 'escrow_decision': {
      const m = any as EscrowDecisionMessage;
      const decision = decisionByChain(m.decision);
      const aboutDeal = decision === 'agree' || decision === 'close';
      return {
        title: DECISIONS[decision].label + (aboutDeal ? '' : ` (milestone ${m.milestone + 1})`),
        lines: [
          { label: 'Deal', value: m.dealId },
          ...(['propose_split', 'accept_split', 'resolve'].includes(decision)
            ? [
                { label: 'Seller gets', value: `${m.sellerBps / 100}%` },
                { label: 'Buyer gets back', value: `${(10_000 - m.sellerBps) / 100}%` },
              ]
            : []),
          ...(decision === 'extend' ? [{ label: 'New due date', value: day(m.dueAt) }] : []),
          ...(m.documentHash === ZERO_HASH
            ? []
            : [{ label: 'Fingerprint of the document', value: m.documentHash }]),
          ...timing(m),
        ],
      };
    }
    case 'invoice': {
      const m = any as InvoiceMessage;
      return {
        title: `Issue an invoice for ${money(m.amount, m.token)}`,
        lines: [
          {
            label: 'Customer',
            value: m.payer === ZERO_ADDRESS ? 'Anyone with the link can pay' : who(m.payer),
          },
          { label: 'Amount', value: money(m.amount, m.token) },
          { label: 'Due', value: day(m.dueAt) },
          ...(m.discountBps
            ? [
                {
                  label: 'Early payment discount',
                  value: `${m.discountBps / 100}% until ${day(m.discountUntil)}`,
                },
              ]
            : []),
          { label: 'Fingerprint of the document', value: m.documentHash },
          ...timing(m),
        ],
      };
    }
    case 'invoice_cancellation': {
      const m = any as InvoiceCancellationMessage;
      return { title: 'Cancel an invoice', lines: [{ label: 'Invoice', value: m.invoiceId }, ...timing(m)] };
    }
    case 'set_signer': {
      const m = any as SetSignerMessage;
      const roles = roleNames(m.roles);
      const key =
        m.kind === SIGNER_KINDS.wallet ? who(`0x${m.x.slice(-40)}`) : `Passkey ${m.x.slice(0, 18)}…`;
      return {
        title: roles.length ? 'Give a key signing rights' : 'Remove a key',
        lines: [
          { label: 'Key', value: key },
          { label: 'May act as', value: roles.length ? roles.join(', ') : 'Nothing any more' },
          ...timing(m),
        ],
      };
    }
    case 'set_policy': {
      const m = any as SetPolicyMessage;
      let from = 0;
      return {
        title: 'Change the approval rules',
        lines: [
          ...m.tiers.map((tier) => {
            const label =
              String(tier.upTo) === UNLIMITED
                ? `Above ${formatMoney(from, 'USD')} a day`
                : `Up to ${formatMoney(Number(tier.upTo), 'USD')} a day`;
            from = Number(tier.upTo);
            return { label, value: `${tier.approvals} ${tier.approvals === 1 ? 'approval' : 'approvals'}` };
          }),
          { label: 'Extra approvals for a new payee', value: String(m.newPayeeApprovals) },
          { label: 'A new payee counts as known after', value: durationText(m.payeeDelay) },
          { label: 'Administrators needed for settings', value: String(m.adminApprovals) },
          ...timing(m),
        ],
      };
    }
    case 'set_payees': {
      const m = any as SetPayeesMessage;
      const count = `${m.payees.length} ${m.payees.length === 1 ? 'payee' : 'payees'}`;
      return {
        title: m.known ? `Add ${count} to the address book` : `Remove ${count} from the address book`,
        lines: [...m.payees.map((payee) => ({ label: 'Address', value: who(payee) })), ...timing(m)],
      };
    }
    case 'set_mandate': {
      const m = any as SetMandateMessage;
      if (m.perPayment === 0) {
        return {
          title: 'End an agent’s mandate',
          lines: [{ label: 'Agent', value: who(m.agent) }, ...timing(m)],
        };
      }
      return {
        title: 'Let an agent pay known payees by itself',
        lines: [
          { label: 'Agent', value: who(m.agent) },
          { label: 'At most per payment', value: money(m.perPayment, m.token) },
          { label: `At most every ${durationText(m.period)}`, value: money(m.perPeriod, m.token) },
          { label: 'Ends', value: day(m.expiresAt) },
          ...timing(m),
        ],
      };
    }
    case 'set_auto_convert': {
      const m = any as SetAutoConvertMessage;
      if (m.into === ZERO_ADDRESS) {
        return { title: `Stop converting ${lookup.coin(m.token)} automatically`, lines: timing(m) };
      }
      return {
        title: `Convert incoming ${lookup.coin(m.token)} to ${lookup.coin(m.into)} automatically`,
        lines: [
          { label: 'Always keep', value: money(m.keep, m.token) },
          { label: 'At most below the reference rate', value: `${m.maxSpreadBps / 100}%` },
          ...timing(m),
        ],
      };
    }
    case 'set_guardian': {
      const m = any as SetGuardianMessage;
      return m.guardian === ZERO_ADDRESS
        ? { title: 'Remove the recovery contact', lines: timing(m) }
        : {
            title: 'Name a recovery contact',
            lines: [
              { label: 'Contact', value: who(m.guardian) },
              { label: 'Waiting time before a new key works', value: durationText(m.delay) },
              ...timing(m),
            ],
          };
    }
    case 'set_frozen': {
      const m = any as SetFrozenMessage;
      return { title: m.frozen ? 'Freeze the account' : 'Unfreeze the account', lines: timing(m) };
    }
    case 'stop_order': {
      const m = any as StopOrderMessage;
      return {
        title: 'Stop an order for good',
        lines: [{ label: 'Order', value: m.orderHash }, ...timing(m)],
      };
    }
    default: {
      const m = any as CancelRecoveryMessage;
      return { title: 'Stop a recovery', lines: [{ label: 'New key', value: m.signerId }, ...timing(m)] };
    }
  }
}
