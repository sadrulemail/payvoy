import type { EscrowService } from './escrow.js';
import type { FxService } from './fx.js';
import type { IndexerService } from './indexer.js';
import type { InvoiceService } from './invoices.js';
import type { LedgerService } from './ledger.js';
import type { OrderService } from './orders.js';
import type { RunService } from './runs.js';
import type { Context } from './util.js';

interface Parts {
  indexer: IndexerService;
  fx: FxService;
  orders: OrderService;
  runs: RunService;
  invoices: InvoiceService;
  escrow: EscrowService;
  ledger: LedgerService;
}

export interface KeeperRun {
  at: string;
  millis: number;
  /** How many things each step moved. */
  done: Record<string, number>;
  /** Steps that failed, with the reason. The others ran all the same. */
  errors: Record<string, string>;
}

/**
 * The keeper does what is due without anyone asking: sends planned payments, goes on with interrupted pay runs, passes
 * on money at invoice addresses, applies escrow deadlines and carries out conversion rules. It has no rights of its
 * own. Every one of these steps is open to anyone on the contracts, so nothing is stuck if the keeper stops.
 */
export class KeeperService {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<KeeperRun> | null = null;
  private last: KeeperRun | null = null;
  private readonly steps: [name: string, run: () => Promise<number | void>][];

  constructor(
    private readonly ctx: Context,
    { indexer, fx, orders, runs, invoices, escrow, ledger }: Parts,
  ) {
    this.steps = [
      ['read the chain', () => indexer.sync()],
      ['exchange rates', () => fx.updateRates()],
      ['approvals', () => orders.recount()],
      ['planned orders', () => orders.runDue()],
      ['pay runs', () => runs.processAll()],
      ['invoice addresses', () => invoices.collectDue()],
      ['escrow deadlines', () => escrow.runDeadlines()],
      ['held payouts', () => escrow.claimHeld()],
      ['conversion rules', () => ledger.runRules()],
      ['expired orders', () => orders.expire()],
    ];
  }

  runOnce(): Promise<KeeperRun> {
    this.running ??= this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async run(): Promise<KeeperRun> {
    const started = Date.now();
    const result: KeeperRun = { at: new Date(started).toISOString(), millis: 0, done: {}, errors: {} };
    for (const [name, step] of this.steps) {
      try {
        const count = await step();
        if (count) result.done[name] = count;
      } catch (error) {
        // One step that fails must not hold up the others: a payment provider without liquidity is no reason to let an
        // escrow deadline pass.
        result.errors[name] = error instanceof Error ? error.message : String(error);
        // The one exception. Nothing may go out while the books and the chain do not agree.
        if (this.ctx.chain.halted) break;
        this.ctx.log.error({ err: error, step: name }, 'A keeper step failed');
      }
    }
    result.millis = Date.now() - started;
    this.last = result;
    return result;
  }

  status() {
    return {
      intervalSeconds: this.ctx.config.keeper.intervalSeconds,
      running: this.running !== null,
      last: this.last,
    };
  }

  start(): void {
    const seconds = this.ctx.config.keeper.intervalSeconds;
    if (seconds <= 0 || this.timer) return;
    this.timer = setInterval(() => void this.runOnce(), seconds * 1000);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running?.catch(() => undefined);
  }
}
