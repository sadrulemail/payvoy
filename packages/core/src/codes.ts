/** Every code list the platform uses, with the labels people see. */

export const ORG_KINDS = {
  company: {
    label: 'Company',
    detail: 'Pays suppliers and staff, sends invoices and signs escrow deals from an account it controls.',
  },
  person: { label: 'Person', detail: 'A freelancer or employee who gets paid into an account of their own.' },
  maker: {
    label: 'Liquidity provider',
    detail: 'Quotes exchange rates and swaps currencies from its own holdings.',
  },
  arbiter: { label: 'Arbiter', detail: 'Decides disputes about escrow milestones.' },
  operator: {
    label: 'Payvoy',
    detail: 'Runs the platform: checks new customers, reviews screening matches and relays signed orders.',
  },
} as const;
export type OrgKind = keyof typeof ORG_KINDS;
export const ORG_KIND_CODES = Object.keys(ORG_KINDS) as OrgKind[];

export const ROLES = {
  admin: 'Administrator',
  approver: 'Approver',
  member: 'Preparer',
  viewer: 'Read only',
  system: 'System',
} as const;
export type Role = keyof typeof ROLES;
export type HumanRole = Exclude<Role, 'system'>;
export const ROLE_DETAILS: Record<HumanRole, string> = {
  admin: 'Approves payments and changes settings',
  approver: 'Approves payments',
  member: 'Prepares payments, invoices and pay runs for others to approve',
  viewer: 'Sees everything, changes nothing',
};

type Tone = 'plain' | 'brand' | 'ok' | 'warn' | 'stop';
const states = <T extends Record<string, { label: string; tone: Tone }>>(value: T) => value;

export const ORDER_STATUSES = states({
  awaiting_approval: { label: 'Waiting for approval', tone: 'warn' },
  scheduled: { label: 'Approved, scheduled', tone: 'brand' },
  executing: { label: 'Being sent', tone: 'brand' },
  done: { label: 'Done', tone: 'ok' },
  failed: { label: 'Not sent', tone: 'stop' },
  rejected: { label: 'Turned down', tone: 'stop' },
  cancelled: { label: 'Taken back', tone: 'plain' },
  expired: { label: 'Expired', tone: 'plain' },
});
export type OrderStatus = keyof typeof ORDER_STATUSES;

export const INVOICE_STATUSES = states({
  draft: { label: 'Draft', tone: 'plain' },
  open: { label: 'Open', tone: 'brand' },
  overdue: { label: 'Overdue', tone: 'warn' },
  part_paid: { label: 'Partly paid', tone: 'brand' },
  paid: { label: 'Paid', tone: 'ok' },
  cancelled: { label: 'Cancelled', tone: 'plain' },
});
export type InvoiceStatus = keyof typeof INVOICE_STATUSES;

export const BILL_STATUSES = states({
  open: { label: 'To pay', tone: 'warn' },
  in_approval: { label: 'In approval', tone: 'brand' },
  scheduled: { label: 'Scheduled', tone: 'brand' },
  paid: { label: 'Paid', tone: 'ok' },
  dismissed: { label: 'Put aside', tone: 'plain' },
});
export type BillStatus = keyof typeof BILL_STATUSES;

export const RUN_STATUSES = states({
  draft: { label: 'Draft', tone: 'plain' },
  awaiting_approval: { label: 'Waiting for approval', tone: 'warn' },
  scheduled: { label: 'Approved, scheduled', tone: 'brand' },
  paying: { label: 'Paying', tone: 'brand' },
  paid: { label: 'Paid', tone: 'ok' },
  incomplete: { label: 'Some not paid', tone: 'stop' },
  stopped: { label: 'Stopped before the end', tone: 'plain' },
  cancelled: { label: 'Cancelled', tone: 'plain' },
});
export type RunStatus = keyof typeof RUN_STATUSES;

export const DEAL_STATUSES = states({
  proposed: { label: 'Waiting for agreement', tone: 'warn' },
  active: { label: 'Under way', tone: 'brand' },
  completed: { label: 'Completed', tone: 'ok' },
  closed: { label: 'Closed', tone: 'plain' },
});
export type DealStatus = keyof typeof DEAL_STATUSES;

/** In the order of the contract's `Status` enum. */
export const MILESTONE_STATUSES = states({
  none: { label: 'Unknown', tone: 'plain' },
  planned: { label: 'Not funded yet', tone: 'plain' },
  funded: { label: 'Money in escrow', tone: 'brand' },
  submitted: { label: 'In review', tone: 'warn' },
  disputed: { label: 'In dispute', tone: 'stop' },
  settled: { label: 'Settled', tone: 'ok' },
});
export type MilestoneStatus = keyof typeof MILESTONE_STATUSES;
export const MILESTONE_STATUS_BY_CHAIN = Object.keys(MILESTONE_STATUSES) as MilestoneStatus[];

/** In the order of the contract's `Outcome` enum. */
export const OUTCOMES = {
  none: 'Open',
  approved: 'Approved by the buyer',
  review_expired: 'Paid because the review time ran out',
  agreed: 'Split by agreement',
  arbiter_decided: 'Decided by the arbiter',
  arbiter_silent: 'Split as agreed for the case that the arbiter stays silent',
  seller_refunded: 'Returned by the seller',
  date_missed: 'Returned because nothing was delivered in time',
} as const;
export type Outcome = keyof typeof OUTCOMES;
export const OUTCOME_BY_CHAIN = Object.keys(OUTCOMES) as Outcome[];

export const LEDGER_KINDS = {
  payment: 'Payment',
  invoice: 'Invoice payment',
  payroll: 'Pay run',
  escrow: 'Escrow',
  conversion: 'Conversion',
  fee: 'Fee',
  withdrawal: 'Withdrawal',
  deposit: 'Deposit',
} as const;
export type LedgerKind = keyof typeof LEDGER_KINDS;

/** What the hash-chained history records. `public` events appear on the public record; they name no customer. */
export const HISTORY_EVENTS = {
  'org.created': { label: 'Customer joined', public: false },
  'org.changed': { label: 'Customer changed', public: false },
  'admin.changed': { label: 'Settings changed', public: false },
  'account.created': { label: 'Company account opened', public: true },
  'account.changed': { label: 'Account rules changed', public: true },
  'account.frozen': { label: 'Account frozen or unfrozen', public: true },
  'payee.changed': { label: 'Address book changed', public: false },
  'agent.changed': { label: 'Agent changed', public: false },
  'order.created': { label: 'Order prepared', public: false },
  'order.approved': { label: 'Order approved', public: false },
  'order.recounted': { label: 'Approvals counted again', public: false },
  'order.rejected': { label: 'Order turned down', public: false },
  'order.cancelled': { label: 'Order taken back', public: false },
  'order.executed': { label: 'Order carried out', public: false },
  'order.failed': { label: 'Order refused by the contract', public: false },
  'invoice.issued': { label: 'Invoice issued', public: true },
  'invoice.paid': { label: 'Invoice paid', public: true },
  'invoice.cancelled': { label: 'Invoice cancelled', public: true },
  'run.started': { label: 'Pay run started', public: false },
  'run.finished': { label: 'Pay run finished', public: false },
  'run.stopped': { label: 'Pay run stopped', public: false },
  'deal.proposed': { label: 'Escrow deal proposed', public: true },
  'deal.agreed': { label: 'Escrow deal agreed', public: true },
  'deal.closed': { label: 'Escrow deal closed', public: true },
  'milestone.funded': { label: 'Milestone funded', public: true },
  'milestone.submitted': { label: 'Work handed in', public: true },
  'milestone.returned': { label: 'Changes asked for', public: true },
  'milestone.extended': { label: 'More time given', public: true },
  'milestone.offered': { label: 'Split offered', public: true },
  'milestone.stated': { label: 'Statement for the arbiter', public: true },
  'milestone.disputed': { label: 'Dispute opened', public: true },
  'milestone.settled': { label: 'Milestone settled', public: true },
  'conversion.settled': { label: 'Currencies converted', public: true },
  'screening.hit': { label: 'Screening match', public: false },
  'travel_rule.sent': { label: 'Travel Rule data sent', public: false },
  'platform.changed': { label: 'Platform settings changed', public: true },
} as const;
export type HistoryEventType = keyof typeof HISTORY_EVENTS;
export const HISTORY_EVENT_CODES = Object.keys(HISTORY_EVENTS) as HistoryEventType[];

/** What an organisation's API key may do. None of them moves money without a person's or a mandate's signature. */
export const API_SCOPES = {
  'records:read': 'Read payments, invoices, receipts, balances and statements',
  'invoices:write': 'Create and cancel invoices',
  'payments:draft': 'Prepare payments and pay runs, which people then approve',
  'agent:pay': 'Send payments signed by an agent, inside the mandate the account gave it',
} as const;
export type ApiScope = keyof typeof API_SCOPES;
export const API_SCOPE_CODES = Object.keys(API_SCOPES) as ApiScope[];

export const WEBHOOK_EVENTS = {
  'order.awaiting_approval': 'An order waits for approval',
  'order.done': 'An order was carried out',
  'order.failed': 'An order was refused or expired',
  'invoice.paid': 'An invoice you sent was paid in full',
  'payment.received': 'Money arrived in your account',
  'run.finished': 'A pay run was completed',
  'milestone.changed': 'An escrow milestone moved on',
} as const;
export type WebhookEvent = keyof typeof WEBHOOK_EVENTS;
export const WEBHOOK_EVENT_CODES = Object.keys(WEBHOOK_EVENTS) as WebhookEvent[];
