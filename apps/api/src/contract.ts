// What the API answers, as types only. The web app imports this file, so the two cannot drift apart: a field that is
// renamed in a service stops the web app from compiling. Nothing here exists at run time.
import type { Services } from './services/index.js';

type Method = (...args: never[]) => unknown;
type Reply<M extends Method> = Awaited<ReturnType<M>>;
type Item<T> = T extends readonly (infer I)[] ? I : never;
type Of<Name extends keyof Services, M extends keyof Services[Name]> = Services[Name][M] extends Method
  ? Reply<Services[Name][M]>
  : never;

// ------------------------------------------------------------------ everyone
export type Meta = Reply<Services['meta']>;
export type PublicStats = Of<'home', 'publicStats'>;
export type Rates = Of<'fx', 'rates'>;
export type ConversionPreview = Of<'fx', 'preview'>;
export type ReceiptCheck = Of<'ledger', 'receipt'>;
export type HostedInvoice = Of<'invoices', 'hosted'>;
export type RegisteredInvoice = Of<'invoices', 'registered'>;
export type DemoPayment = Of<'demo', 'watch'>;
export type ProgramPayment = Of<'x402', 'payWithDemoWallet'>;
export type PublicRecord = Of<'history', 'recentPublic'>;
export type RecordEntry = Item<PublicRecord>;
export type Anchors = Of<'history', 'anchors'>;
export type RecordCheck = Of<'history', 'verifyAll'>;
export type RecordProof = Of<'history', 'proof'>;

// ------------------------------------------------------------------ people and their account
export type User = Of<'users', 'get'>;
export type MfaStatus = Of<'mfa', 'status'>;
export type MfaSetup = Of<'mfa', 'setup'>;
export type Home = Of<'home', 'get'>;
export type Account = Of<'team', 'overview'>;
export type PasskeyOptions = Of<'signers', 'passkeyOptions'>;
export type Directory = Of<'organizations', 'search'>;
export type Arbiters = Of<'organizations', 'arbiters'>;
export type Activity = Of<'history', 'forOrganization'>;

// ------------------------------------------------------------------ orders, money and its record
export type Order = Of<'orders', 'get'>;
export type OrderList = Of<'orders', 'list'>;
export type OrderSummary = Item<OrderList>;
export type Inbox = Of<'orders', 'inbox'>;
export type ApprovedMany = Of<'orders', 'approveMany'>;
export type Balances = Of<'ledger', 'balances'>;
export type Entries = Of<'ledger', 'entries'>;
export type Statement = Of<'ledger', 'statement'>;
export type Receipts = Of<'ledger', 'receipts'>;
export type ConversionRules = Of<'ledger', 'rules'>;
export type Trades = Of<'fx', 'trades'>;

// ------------------------------------------------------------------ paying
export type Payees = Of<'payees', 'list'>;
export type Payee = Item<Payees>;
export type PayeeDetail = Of<'payees', 'get'>;
export type PayeeCheck = Of<'payees', 'check'>;
export type AddedPayees = Of<'payees', 'addMany'>;
export type PaymentPreview = Of<'payments', 'preview'>;
export type Bills = Of<'payments', 'bills'>;
export type Bill = Item<Bills>;
export type BillDetail = Of<'payments', 'bill'>;
export type BillFile = Of<'payments', 'readFile'>;
export type ImportedBills = Of<'payments', 'importFile'>;
export type PaidBills = Of<'payments', 'payBills'>;
export type People = Of<'runs', 'people'>;
export type Person = Item<People>;
export type Runs = Of<'runs', 'list'>;
export type RunSummary = Item<Runs>;
export type Run = Of<'runs', 'get'>;
export type StartedPayroll = Of<'runs', 'createPayroll'>;
export type RunFile = Of<'runs', 'readBatch'>;
export type MyPay = Of<'runs', 'myPay'>;

// ------------------------------------------------------------------ getting paid, and escrow
export type Invoices = Of<'invoices', 'list'>;
export type InvoiceSummary = Item<Invoices>;
export type Invoice = Of<'invoices', 'get'>;
export type InvoicePreview = Of<'invoices', 'preview'>;
export type Extract = Of<'invoices', 'disclose'>;
export type Deals = Of<'escrow', 'list'>;
export type DealSummary = Item<Deals>;
export type Deal = Of<'escrow', 'get'>;
export type DealDecision = Of<'escrow', 'decide'>;
export type ProposedDeal = Of<'escrow', 'propose'>;

// ------------------------------------------------------------------ integrations and the operator
export type Agents = Of<'agents', 'list'>;
export type Agent = Item<Agents>;
export type AgentDetail = Of<'agents', 'get'>;
export type NewAgent = Of<'agents', 'create'>;
export type ApiKeys = Of<'apiKeys', 'list'>;
export type NewApiKey = Of<'apiKeys', 'create'>;
export type Webhooks = Of<'webhooks', 'list'>;
export type NewWebhook = Of<'webhooks', 'create'>;
export type TravelRecords = Of<'compliance', 'travelMessages'>;
export type ScreeningCases = Of<'compliance', 'hits'>;
export type Organisations = Of<'organizations', 'list'>;
export type Desk = Of<'fx', 'desk'>;
