import type { ChainGateway } from '../chain/index.js';
import type { Config } from '../config.js';
import type { Database } from '../db/client.js';
import { KeyVault } from '../lib/crypto.js';
import { AgentService } from './agents.js';
import { ApiKeyService } from './api-keys.js';
import { ComplianceService } from './compliance.js';
import { DemoService } from './demo.js';
import { EscrowService } from './escrow.js';
import { FxService } from './fx.js';
import { HistoryService } from './history.js';
import { HomeService } from './home.js';
import { IdempotencyService } from './idempotency.js';
import { IndexerService } from './indexer.js';
import { InvoiceService } from './invoices.js';
import { KeeperService } from './keeper.js';
import { LedgerService } from './ledger.js';
import { describeInstallation } from './meta.js';
import { MfaService } from './mfa.js';
import { OrderService } from './orders.js';
import { OrganizationService } from './organizations.js';
import { PayeeService } from './payees.js';
import { PaymentService } from './payments.js';
import { RunService } from './runs.js';
import { SignerService } from './signers.js';
import { SignupService } from './signup.js';
import { TeamService } from './team.js';
import { UserService } from './users.js';
import { Clock, type Context, type Logger } from './util.js';
import { WebhookService } from './webhooks.js';
import { X402Service } from './x402.js';

export interface ServiceOptions {
  config: Config;
  db: Database;
  chain: ChainGateway;
  log: Logger;
}

export function createServices({ config, db, chain, log }: ServiceOptions) {
  const vault = new KeyVault(config.keyEncryptionKey);
  const clock = new Clock();
  const ctx: Context = { config, db, chain, vault, clock, log };

  // Records and people.
  const history = new HistoryService(ctx);
  const webhooks = new WebhookService(ctx, history);
  const compliance = new ComplianceService(ctx, history);
  const organizations = new OrganizationService(ctx, history);
  const signers = new SignerService(ctx);
  const users = new UserService(ctx, history);
  const apiKeys = new ApiKeyService(ctx, history);
  const idempotency = new IdempotencyService(ctx);

  // Orders, and reading back what the contracts made of them.
  const fx = new FxService(ctx, organizations, history);
  const orders = new OrderService(ctx, organizations, signers, fx, history, webhooks);
  const indexer = new IndexerService(ctx, history, webhooks, compliance);
  orders.sync = () => indexer.sync();
  const team = new TeamService(ctx, users, signers, organizations, orders);

  // What customers do.
  const payees = new PayeeService(ctx, organizations, orders, history);
  const runs = new RunService(ctx, organizations, payees, orders, fx, history);
  const payments = new PaymentService(ctx, organizations, payees, orders, fx, runs);
  const invoices = new InvoiceService(ctx, organizations, orders, history);
  const x402 = new X402Service(ctx, invoices, orders);
  const escrow = new EscrowService(ctx, organizations, orders, history);
  const agents = new AgentService(ctx, organizations, orders, payments, apiKeys);
  const ledger = new LedgerService(ctx, organizations, orders, fx);

  const keeper = new KeeperService(ctx, { indexer, fx, orders, runs, invoices, escrow, ledger });
  return {
    config,
    db,
    chain,
    clock,
    vault,
    history,
    webhooks,
    compliance,
    organizations,
    signers,
    users,
    apiKeys,
    idempotency,
    fx,
    orders,
    indexer,
    team,
    payees,
    runs,
    payments,
    invoices,
    x402,
    escrow,
    agents,
    ledger,
    keeper,
    meta: () => describeInstallation(ctx),
    mfa: new MfaService(db, vault, history),
    signup: new SignupService(ctx, organizations, users),
    demo: new DemoService(ctx, { organizations, users, signers, orders, payments, invoices, ledger }),
    home: new HomeService(ctx, {
      organizations,
      signers,
      orders,
      ledger,
      escrow,
      fx,
      history,
      indexer,
      keeper,
    }),
  };
}

export type Services = ReturnType<typeof createServices>;
