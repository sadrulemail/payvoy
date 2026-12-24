export interface Migration {
  id: string;
  sql: string;
}

/**
 * Amounts are BIGINT millionths of a coin. Whatever the chain decides (paid, settled, signer active) is written only by
 * the indexer, from events, so these tables can always be rebuilt from the chain; names, documents and notes live only here.
 */
export const MIGRATIONS: Migration[] = [
  {
    id: '001_initial',
    sql: `
CREATE TABLE settings (
  key text PRIMARY KEY,
  value text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('company', 'person', 'maker', 'arbiter', 'operator')),
  country text NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
  city text,
  address_line text,
  website text,
  email text,
  registration_no text,
  tax_id text,
  currency text NOT NULL,
  status text NOT NULL DEFAULT 'review' CHECK (status IN ('review', 'active', 'suspended')),
  -- The smart account of companies and people, or the wallet of a liquidity provider or arbiter.
  account text UNIQUE,
  wallet_key_enc text,
  -- Read from the account's own events.
  policy jsonb,
  frozen boolean NOT NULL DEFAULT false,
  guardian text,
  guardian_delay int,
  recovery jsonb,
  -- The first goes up with every change of keys or rules. Until the second has caught up, open orders are counted again.
  rules_version int NOT NULL DEFAULT 0,
  counted_version int NOT NULL DEFAULT 0,
  opened_tx text,
  opened_block int,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  email text NOT NULL UNIQUE,
  name text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin', 'approver', 'member', 'viewer')),
  title text,
  password_hash text NOT NULL,
  -- Set while the password is one that an administrator gave out.
  must_choose_password boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  session_version int NOT NULL DEFAULT 1,
  mfa_secret_enc text,
  mfa_enabled_at timestamptz,
  mfa_last_step bigint,
  mfa_recovery_hashes text[] NOT NULL DEFAULT '{}',
  mfa_failed_count int NOT NULL DEFAULT 0,
  mfa_locked_until timestamptz,
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX users_org ON users (org_id);

CREATE TABLE revoked_tokens (
  jti uuid PRIMARY KEY,
  expires_at timestamptz NOT NULL
);

-- Keys that may sign for an account. Several rows per person over time, but only one active key each.
CREATE TABLE signers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  user_id uuid REFERENCES users(id),
  signer_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('hosted', 'passkey', 'wallet', 'office')),
  label text NOT NULL,
  x text NOT NULL,
  y text NOT NULL,
  credential_id text,
  key_enc text,
  roles int NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'removed')),
  -- A new way to sign in that starts to work together with this key.
  new_password_hash text,
  resets_two_step boolean NOT NULL DEFAULT false,
  last_used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, signer_id)
);
CREATE INDEX signers_user ON signers (user_id);

CREATE TABLE agents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  name text NOT NULL,
  purpose text NOT NULL,
  address text NOT NULL UNIQUE,
  key_enc text,
  currency text NOT NULL,
  per_payment bigint NOT NULL,
  per_period bigint NOT NULL,
  period_seconds int NOT NULL,
  expires_at timestamptz NOT NULL,
  spent bigint NOT NULL DEFAULT 0,
  period_start timestamptz,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'ended')),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  created_by uuid NOT NULL REFERENCES users(id),
  -- A key for an agent can only ever spend inside that agent's mandate.
  agent_id uuid REFERENCES agents(id),
  name text NOT NULL,
  prefix text NOT NULL,
  key_hash text NOT NULL UNIQUE,
  scopes text[] NOT NULL,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX api_keys_org ON api_keys (org_id);

CREATE TABLE anchors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merkle_root text NOT NULL UNIQUE,
  first_seq bigint NOT NULL,
  last_seq bigint NOT NULL,
  tx_hash text NOT NULL,
  block_number int NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE history_events (
  id uuid PRIMARY KEY,
  seq bigint NOT NULL UNIQUE,
  type text NOT NULL,
  at timestamptz NOT NULL,
  org_id uuid REFERENCES organizations(id),
  subject_type text NOT NULL,
  subject_id text NOT NULL,
  is_public boolean NOT NULL,
  payload jsonb NOT NULL,
  hash text NOT NULL UNIQUE,
  anchor_id uuid REFERENCES anchors(id),
  merkle_index int,
  merkle_proof jsonb
);
CREATE INDEX history_events_subject ON history_events (subject_type, subject_id, seq DESC);
CREATE INDEX history_events_org ON history_events (org_id, seq DESC);
CREATE INDEX history_events_unanchored ON history_events (seq) WHERE anchor_id IS NULL;
CREATE INDEX history_events_public ON history_events (seq DESC) WHERE is_public;

-- Everything the contracts reported, once per log. Processing an event and storing it happen in one transaction.
CREATE TABLE chain_events (
  block_number int NOT NULL,
  log_index int NOT NULL,
  tx_hash text NOT NULL,
  address text NOT NULL,
  name text NOT NULL,
  args jsonb NOT NULL,
  at timestamptz NOT NULL,
  PRIMARY KEY (block_number, log_index)
);
CREATE INDEX chain_events_tx ON chain_events (tx_hash);

CREATE TABLE orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference text NOT NULL UNIQUE,
  org_id uuid NOT NULL REFERENCES organizations(id),
  kind text NOT NULL,
  message jsonb NOT NULL,
  hash text NOT NULL UNIQUE,
  status text NOT NULL CHECK (status IN
    ('awaiting_approval', 'scheduled', 'executing', 'done', 'failed', 'rejected', 'cancelled', 'expired')),
  title text NOT NULL,
  note text,
  amount bigint,
  currency text,
  value_usd bigint,
  approvals_needed int NOT NULL,
  approvals_why jsonb NOT NULL DEFAULT '[]',
  counterparty text,
  counterparty_name text,
  -- What the order is about: bills, a pay run, a deal, a signer.
  links jsonb NOT NULL DEFAULT '{}',
  -- What the checks found, for the people who approve.
  warnings jsonb NOT NULL DEFAULT '[]',
  not_before timestamptz,
  valid_until timestamptz NOT NULL,
  created_by uuid REFERENCES users(id),
  api_key_id uuid REFERENCES api_keys(id),
  agent_id uuid REFERENCES agents(id),
  error text,
  tx_hash text,
  block_number int,
  executed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX orders_org ON orders (org_id, created_at DESC);
CREATE INDEX orders_open ON orders (status) WHERE status IN ('awaiting_approval', 'scheduled', 'executing');

CREATE TABLE order_approvals (
  order_id uuid NOT NULL REFERENCES orders(id),
  signer_id text NOT NULL,
  user_id uuid REFERENCES users(id),
  method text NOT NULL,
  signature text NOT NULL,
  approved_at timestamptz NOT NULL,
  -- False once the key has lost its rights: the contract would refuse the whole order because of it.
  counts boolean NOT NULL DEFAULT true,
  PRIMARY KEY (order_id, signer_id)
);
CREATE UNIQUE INDEX order_approvals_person ON order_approvals (order_id, user_id) WHERE user_id IS NOT NULL AND counts;

CREATE TABLE payees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  name text NOT NULL,
  -- The name administrators know the address by. Another one is their decision, and approvers hear about it.
  checked_name text NOT NULL,
  former_name text,
  renamed_at timestamptz,
  is_person boolean NOT NULL DEFAULT false,
  country text NOT NULL,
  email text,
  address text NOT NULL,
  currency text NOT NULL,
  linked_org_id uuid REFERENCES organizations(id),
  -- The time from which the account counts the address as known; empty while an approval is missing.
  known_from timestamptz,
  checks jsonb NOT NULL DEFAULT '{}',
  archived_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, address)
);

CREATE TABLE invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  customer_org_id uuid REFERENCES organizations(id),
  number text NOT NULL,
  currency text NOT NULL,
  amount bigint NOT NULL,
  issued_on date NOT NULL,
  due_on date NOT NULL,
  document jsonb NOT NULL,
  seed_enc text NOT NULL,
  document_hash text NOT NULL,
  -- The id on the settlement contract, and the invoice's own address.
  chain_id_hash text NOT NULL UNIQUE,
  pay_address text NOT NULL UNIQUE,
  terms jsonb NOT NULL,
  link_token text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'open', 'part_paid', 'paid', 'cancelled')),
  paid bigint NOT NULL DEFAULT 0,
  -- Currencies that arrived at the pay address and wait to be passed on.
  to_collect text[] NOT NULL DEFAULT '{}',
  order_id uuid REFERENCES orders(id),
  issued_tx text,
  issued_block int,
  issued_at timestamptz,
  paid_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, number)
);
CREATE INDEX invoices_org ON invoices (org_id, created_at DESC);
CREATE INDEX invoices_collect ON invoices (id) WHERE to_collect <> '{}';

CREATE TABLE bills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  supplier_name text NOT NULL,
  supplier_country text,
  -- Where the supplier wants the money. Empty when the file did not say.
  address text,
  payee_id uuid REFERENCES payees(id),
  invoice_id uuid REFERENCES invoices(id),
  number text NOT NULL,
  currency text NOT NULL,
  amount bigint NOT NULL,
  issued_on date NOT NULL,
  due_on date NOT NULL,
  source text NOT NULL CHECK (source IN ('payvoy', 'ubl', 'pain001', 'manual', 'api')),
  document jsonb,
  warnings jsonb NOT NULL DEFAULT '[]',
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_approval', 'scheduled', 'paid', 'dismissed')),
  order_id uuid REFERENCES orders(id),
  receipt_id text,
  paid_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX bills_org ON bills (org_id, due_on);
CREATE UNIQUE INDEX bills_invoice ON bills (org_id, invoice_id) WHERE invoice_id IS NOT NULL;

CREATE TABLE receipts (
  receipt_id text PRIMARY KEY,
  number bigint NOT NULL UNIQUE,
  payer text NOT NULL,
  payee text NOT NULL,
  currency text NOT NULL,
  token text NOT NULL,
  amount bigint NOT NULL,
  fee bigint NOT NULL,
  invoice_hash text NOT NULL,
  memo text NOT NULL,
  paid_at timestamptz NOT NULL,
  tx_hash text NOT NULL,
  block_number int NOT NULL,
  payer_org_id uuid REFERENCES organizations(id),
  payee_org_id uuid REFERENCES organizations(id)
);
CREATE INDEX receipts_payer ON receipts (payer_org_id, number DESC);
CREATE INDEX receipts_payee ON receipts (payee_org_id, number DESC);
CREATE INDEX receipts_tx ON receipts (tx_hash);

-- One line per movement and account: what statements and balances are made of.
CREATE TABLE ledger_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  currency text NOT NULL,
  amount bigint NOT NULL,
  kind text NOT NULL,
  counterparty text NOT NULL,
  counterparty_name text,
  reference text,
  details text,
  order_id uuid REFERENCES orders(id),
  receipt_id text,
  tx_hash text NOT NULL,
  block_number int NOT NULL,
  log_index int NOT NULL,
  at timestamptz NOT NULL,
  UNIQUE (org_id, block_number, log_index, amount)
);
CREATE INDEX ledger_entries_org ON ledger_entries (org_id, block_number DESC, log_index DESC);

CREATE TABLE people (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  payee_id uuid NOT NULL REFERENCES payees(id),
  contract text NOT NULL CHECK (contract IN ('employee', 'contractor')),
  title text NOT NULL,
  base_pay bigint NOT NULL,
  deductions jsonb NOT NULL DEFAULT '[]',
  started_on date NOT NULL,
  ended_on date,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, payee_id)
);

CREATE TABLE pay_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference text NOT NULL UNIQUE,
  org_id uuid NOT NULL REFERENCES organizations(id),
  kind text NOT NULL CHECK (kind IN ('payroll', 'batch')),
  title text NOT NULL,
  period text,
  funding text NOT NULL,
  use_balances boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN
    ('draft', 'awaiting_approval', 'scheduled', 'paying', 'paid', 'incomplete', 'stopped', 'cancelled')),
  lines_root text,
  budgets jsonb NOT NULL DEFAULT '[]',
  order_id uuid REFERENCES orders(id),
  pay_on date,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX pay_runs_org ON pay_runs (org_id, created_at DESC);

CREATE TABLE pay_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES pay_runs(id) ON DELETE CASCADE,
  idx int NOT NULL,
  payee_id uuid REFERENCES payees(id),
  person_id uuid REFERENCES people(id),
  bill_id uuid REFERENCES bills(id),
  name text NOT NULL,
  address text NOT NULL,
  currency text NOT NULL,
  amount bigint NOT NULL,
  reference text NOT NULL,
  remittance text,
  invoice_hash text NOT NULL,
  payslip jsonb,
  proof jsonb,
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'paid', 'failed')),
  error text,
  attempts int NOT NULL DEFAULT 0,
  receipt_id text,
  tx_hash text,
  paid_at timestamptz,
  -- The line of an earlier run that this one makes up for.
  repeats uuid REFERENCES pay_lines(id) ON DELETE SET NULL,
  UNIQUE (run_id, idx)
);
CREATE INDEX pay_lines_repeats ON pay_lines (repeats) WHERE repeats IS NOT NULL;
CREATE INDEX pay_lines_person ON pay_lines (person_id) WHERE person_id IS NOT NULL;

CREATE TABLE deals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference text NOT NULL UNIQUE,
  title text NOT NULL,
  buyer_org_id uuid NOT NULL REFERENCES organizations(id),
  seller_org_id uuid NOT NULL REFERENCES organizations(id),
  arbiter_org_id uuid NOT NULL REFERENCES organizations(id),
  inspector_org_id uuid REFERENCES organizations(id),
  proposed_by_org_id uuid NOT NULL REFERENCES organizations(id),
  currency text NOT NULL,
  amount bigint NOT NULL,
  terms jsonb NOT NULL,
  document jsonb NOT NULL,
  seed_enc text NOT NULL,
  document_hash text NOT NULL,
  deal_hash text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'active', 'completed', 'closed')),
  buyer_agreed boolean NOT NULL DEFAULT false,
  seller_agreed boolean NOT NULL DEFAULT false,
  accept_by timestamptz NOT NULL,
  opened_tx text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX deals_buyer ON deals (buyer_org_id);
CREATE INDEX deals_seller ON deals (seller_org_id);

CREATE TABLE deal_milestones (
  deal_id uuid NOT NULL REFERENCES deals(id),
  idx int NOT NULL,
  title text NOT NULL,
  amount bigint NOT NULL,
  due_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'planned',
  outcome text NOT NULL DEFAULT 'none',
  -- End of the review, or of the arbiter's time.
  deadline timestamptz,
  proposer_org_id uuid REFERENCES organizations(id),
  proposed_bps int,
  delivered boolean NOT NULL DEFAULT false,
  to_seller bigint,
  to_buyer bigint,
  to_arbiter bigint,
  funded_tx text,
  settled_tx text,
  settled_at timestamptz,
  PRIMARY KEY (deal_id, idx)
);

-- Shares of a milestone that could not be delivered and wait in the escrow contract.
CREATE TABLE held_payouts (
  party text NOT NULL,
  currency text NOT NULL,
  amount bigint NOT NULL,
  since timestamptz NOT NULL,
  PRIMARY KEY (party, currency)
);

-- Evidence, reasons and decisions. Only the salted hash goes on the chain.
CREATE TABLE deal_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deal_id uuid NOT NULL REFERENCES deals(id),
  idx int NOT NULL,
  kind text NOT NULL CHECK (kind IN ('evidence', 'changes', 'dispute', 'statement', 'decision')),
  org_id uuid NOT NULL REFERENCES organizations(id),
  user_id uuid REFERENCES users(id),
  text text NOT NULL,
  files jsonb NOT NULL DEFAULT '[]',
  seed_enc text NOT NULL,
  hash text NOT NULL,
  tx_hash text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX deal_documents_deal ON deal_documents (deal_id, idx);

CREATE TABLE deal_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES deal_documents(id),
  name text NOT NULL,
  type text NOT NULL,
  size int NOT NULL,
  sha256 text NOT NULL,
  content_enc bytea NOT NULL
);

CREATE TABLE fx_rates (
  currency text NOT NULL,
  at timestamptz NOT NULL,
  -- US dollars per unit, eight decimals.
  price bigint NOT NULL,
  PRIMARY KEY (currency, at)
);

CREATE TABLE fx_desks (
  org_id uuid PRIMARY KEY REFERENCES organizations(id),
  spread_bps int NOT NULL,
  -- Extra spread for some currencies, in hundredths of a per cent.
  extra_bps jsonb NOT NULL DEFAULT '{}',
  max_usd bigint NOT NULL,
  active boolean NOT NULL DEFAULT true
);

CREATE TABLE conversions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid REFERENCES organizations(id),
  maker_org_id uuid REFERENCES organizations(id),
  order_id uuid REFERENCES orders(id),
  reason text NOT NULL CHECK (reason IN ('conversion', 'payment', 'payroll', 'rule')),
  sell_currency text NOT NULL,
  sell_amount bigint NOT NULL,
  buy_currency text NOT NULL,
  buy_amount bigint NOT NULL,
  -- What the reference rate would have given.
  fair_amount bigint NOT NULL,
  tx_hash text NOT NULL,
  block_number int NOT NULL,
  log_index int NOT NULL,
  at timestamptz NOT NULL,
  UNIQUE (block_number, log_index)
);
CREATE INDEX conversions_org ON conversions (org_id, at DESC);
CREATE INDEX conversions_maker ON conversions (maker_org_id, at DESC);

CREATE TABLE convert_rules (
  org_id uuid NOT NULL REFERENCES organizations(id),
  currency text NOT NULL,
  into_currency text NOT NULL,
  keep bigint NOT NULL,
  max_spread_bps int NOT NULL,
  since timestamptz NOT NULL,
  PRIMARY KEY (org_id, currency)
);

CREATE TABLE screening_hits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid REFERENCES organizations(id),
  name text NOT NULL,
  context text NOT NULL,
  matches jsonb NOT NULL,
  payee_id uuid REFERENCES payees(id),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'cleared', 'confirmed')),
  reviewed_by uuid REFERENCES users(id),
  reviewed_at timestamptz,
  -- Why it was decided that way. Auditors ask for it.
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Travel Rule messages hold personal data, so they are encrypted at rest.
CREATE TABLE travel_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_id text NOT NULL UNIQUE,
  org_id uuid NOT NULL REFERENCES organizations(id),
  counterparty_org_id uuid REFERENCES organizations(id),
  counterparty_name text NOT NULL,
  amount bigint NOT NULL,
  currency text NOT NULL,
  value_usd bigint NOT NULL,
  threshold_usd int NOT NULL,
  status text NOT NULL CHECK (status IN ('delivered', 'self_hosted')),
  message_enc text NOT NULL,
  created_at timestamptz NOT NULL
);

CREATE TABLE webhooks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  url text NOT NULL,
  events text[] NOT NULL,
  secret_enc text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE webhook_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  webhook_id uuid NOT NULL REFERENCES webhooks(id),
  event text NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed')),
  attempts int NOT NULL DEFAULT 0,
  response_code int,
  last_error text,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz
);
CREATE INDEX webhook_deliveries_due ON webhook_deliveries (next_attempt_at) WHERE status = 'pending';

-- Answers kept for a day, so that a program can repeat a request without doing the thing twice.
CREATE TABLE idempotency_keys (
  caller uuid NOT NULL,
  key text NOT NULL,
  fingerprint text NOT NULL,
  status int,
  body text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (caller, key)
);
CREATE INDEX idempotency_keys_age ON idempotency_keys (created_at);
`,
  },
];
