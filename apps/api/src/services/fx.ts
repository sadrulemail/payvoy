import {
  allXml,
  CURRENCIES,
  DAY,
  fairAmount,
  findXml,
  formatAmount,
  formatMoney,
  FX_TOLERANCE_BPS,
  FX_TOLERANCE_PLANNED_BPS,
  giveWithTolerance,
  lessTolerance,
  newSalt,
  offerForBuy,
  offerForSell,
  PRICE_SCALE,
  QUOTE_SECONDS,
  readXml,
  sha256Bytes,
  spreadOf,
  toMicro,
  toPrice,
  usdMicros,
  withTolerance,
  ZERO_ADDRESS,
  type Currency,
  type Hex,
} from '@payvoy/core';
import type { QuoteMessage } from '../chain/index.js';
import type { Actor } from '../domain.js';
import { badRequest, conflict, unprocessable } from '../lib/errors.js';
import { eventActor, type HistoryService } from './history.js';
import type { OrganizationService } from './organizations.js';
import { iso, many, one, rateAt, requireAdmin, requireKind, type Context } from './util.js';

export interface FxRequest {
  sell: Currency;
  buy: Currency;
  /** Exactly one of the two. */
  sellAmount?: number;
  buyAmount?: number;
}

export interface MakerOffer {
  makerId: string;
  makerName: string;
  maker: Hex;
  sellAmount: number;
  buyAmount: number;
  /** Below the reference rate, in hundredths of a per cent. */
  spreadBps: number;
}

export interface SignedQuote {
  quote: QuoteMessage;
  signature: Hex;
  offer: MakerOffer;
}

interface DeskRow {
  org_id: string;
  name: string;
  account: Hex;
  wallet_key_enc: string;
  spread_bps: number;
  extra_bps: Partial<Record<Currency, number>>;
  max_usd: number;
  active: boolean;
}

/** Prices older than this are treated as missing, like the exchange contract does. */
const MAX_AGE_SECONDS = 26 * 3600;
/** How often the reference rates move while the platform runs. */
const RATE_INTERVAL_SECONDS = 3600;
const ECB_URL = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';
const MAX_TOP_UP = 5_000_000;

/** A number from a normal distribution that depends only on the text, so a demo looks the same every time. */
function shock(text: string): number {
  const bytes = sha256Bytes(text);
  const share = (at: number) =>
    (((bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!) >>> 0) / 2 ** 32;
  return Math.sqrt(-2 * Math.log(1 - share(0) * 0.999999)) * Math.cos(2 * Math.PI * share(4));
}

/**
 * Currency conversion. Liquidity providers quote against a public reference rate, the best offer wins, and the exchange
 * contract swaps both sides in one step or not at all. The contract also refuses a rate too far from the reference, so
 * a dishonest provider, or a dishonest Payvoy, cannot slip a bad one in.
 */
export class FxService {
  constructor(
    private readonly ctx: Context,
    private readonly organizations: OrganizationService,
    private readonly history: HistoryService,
  ) {}

  // ------------------------------------------------------------------ reference rates

  /** The latest reference prices in US dollars, eight decimals. */
  async prices(): Promise<Map<Currency, { price: number; at: Date }>> {
    const rows = await many<{ currency: Currency; price: number; at: Date }>(
      this.ctx.db,
      'SELECT DISTINCT ON (currency) currency, price, at FROM fx_rates ORDER BY currency, at DESC',
    );
    return new Map(rows.map((row) => [row.currency, { price: row.price, at: row.at }]));
  }

  async price(currency: Currency): Promise<number> {
    const found = (await this.prices()).get(currency);
    if (!found) throw conflict(`There is no reference rate for ${currency} yet.`);
    return found.price;
  }

  /** Value in millionths of a US dollar, or null without a fresh rate. The account contract counts it the same way. */
  async usd(amount: number, currency: Currency, now: number): Promise<number | null> {
    const found = (await this.prices()).get(currency);
    if (!found || now - found.at.getTime() / 1000 > MAX_AGE_SECONDS) return null;
    return usdMicros(amount, found.price);
  }

  async rates(days: number) {
    const prices = await this.prices();
    const since = new Date(this.ctx.clock.now().getTime() - days * 86_400_000);
    const history = await many<{ currency: Currency; day: string; price: number }>(
      this.ctx.db,
      `SELECT DISTINCT ON (currency, at::date) currency, to_char(at, 'YYYY-MM-DD') AS day, price FROM fx_rates
       WHERE at >= $1 ORDER BY currency, at::date, at DESC`,
      [since],
    );
    return {
      source: this.ctx.config.fx.liveRates
        ? 'European Central Bank reference rates'
        : 'Simulated rates for the demo network',
      maxSpreadBps: this.ctx.config.fx.maxSpreadBps,
      currencies: this.ctx.chain.info.coins.map(({ currency }) => {
        const latest = prices.get(currency);
        return {
          currency,
          name: CURRENCIES[currency].name,
          usd: latest ? latest.price / PRICE_SCALE : null,
          updatedAt: iso(latest?.at),
          history: history
            .filter((row) => row.currency === currency)
            .map((row) => ({ date: row.day, usd: row.price / PRICE_SCALE })),
        };
      }),
    };
  }

  /**
   * Writes new reference prices to the feeds. Only for demo coins: real coins come with price feeds that an oracle
   * network keeps up to date.
   */
  async updateRates(options: { force?: boolean; stepDays?: number } = {}): Promise<number> {
    const { chain, config, log } = this.ctx;
    if (!chain.info.demoCoins) return 0;
    const now = await chain.now();
    const prices = await this.prices();
    const due = chain.info.coins.filter(({ currency }) => {
      const latest = prices.get(currency);
      return options.force || !latest || now - latest.at.getTime() / 1000 >= RATE_INTERVAL_SECONDS;
    });
    if (!due.length) return 0;
    // Today's rates say nothing about the days a demo chain is still catching up on.
    const isToday = Math.abs(now - Date.now() / 1000) < DAY;
    const live =
      config.fx.liveRates && isToday
        ? await this.liveRates().catch((error: unknown) => {
            log.warn({ err: error }, 'The ECB rates could not be read; the last ones stay in use');
            return null;
          })
        : null;
    const stepDays = options.stepDays ?? 1 / 24;
    for (const { currency } of due) {
      const { demoRate, demoVolatility } = CURRENCIES[currency];
      const last = prices.get(currency)?.price ?? toPrice(demoRate);
      const moved = last * Math.exp(demoVolatility * Math.sqrt(stepDays) * shock(`${currency}|${now}`));
      const next = live?.[currency] ?? moved + (toPrice(demoRate) - moved) * Math.min(0.04 * stepDays, 1);
      await chain.send({ feed: currency }, 'update', [BigInt(Math.round(next))]);
    }
    return due.length;
  }

  /** The European Central Bank publishes euro rates every working day; everything here is quoted in dollars. */
  private async liveRates(): Promise<Partial<Record<Currency, number>>> {
    const response = await fetch(ECB_URL, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`The ECB answered ${response.status}`);
    const cube = findXml(readXml(await response.text()), 'Cube/Cube');
    const perEuro = new Map(
      allXml(cube, 'Cube').map((node) => [node.attributes.currency, Number(node.attributes.rate)]),
    );
    const dollars = perEuro.get('USD');
    if (!dollars) throw new Error('The ECB file has no dollar rate');
    const out: Partial<Record<Currency, number>> = { USD: toPrice(1), EUR: toPrice(dollars) };
    for (const { currency } of this.ctx.chain.info.coins) {
      const rate = perEuro.get(currency);
      if (rate && currency !== 'USD') out[currency] = toPrice(dollars / rate);
    }
    return out;
  }

  // ------------------------------------------------------------------ quotes

  private desks(): Promise<DeskRow[]> {
    return many<DeskRow>(
      this.ctx.db,
      `SELECT d.*, o.name, o.account, o.wallet_key_enc FROM fx_desks d JOIN organizations o ON o.id = d.org_id
       WHERE d.active AND o.status = 'active' ORDER BY o.name`,
    );
  }

  /** What every liquidity provider offers right now, best first. */
  async offers(request: FxRequest): Promise<MakerOffer[]> {
    const { sell, buy, sellAmount, buyAmount } = request;
    if (sell === buy) throw badRequest('Choose two different currencies.');
    const [sellPrice, buyPrice] = [await this.price(sell), await this.price(buy)];
    const offers: MakerOffer[] = [];
    for (const desk of await this.desks()) {
      const spread = desk.spread_bps + (desk.extra_bps[sell] ?? 0) + (desk.extra_bps[buy] ?? 0);
      const offer =
        buyAmount === undefined
          ? offerForSell(sellAmount ?? 0, sellPrice, buyPrice, spread)
          : offerForBuy(buyAmount, sellPrice, buyPrice, spread);
      if (offer.sellAmount <= 0 || offer.buyAmount <= 0) continue;
      if (usdMicros(offer.sellAmount, sellPrice) > desk.max_usd) continue;
      if ((await this.ctx.chain.balance(buy, desk.account)) < offer.buyAmount) continue;
      offers.push({
        ...offer,
        makerId: desk.org_id,
        makerName: desk.name,
        maker: desk.account,
        spreadBps: spreadOf(offer, sellPrice, buyPrice),
      });
    }
    return offers.sort((a, b) => a.sellAmount - b.sellAmount || b.buyAmount - a.buyAmount);
  }

  /** The best offer, signed by its provider for this one account. */
  async quote(taker: Hex, request: FxRequest): Promise<SignedQuote> {
    const [offer] = await this.offers(request);
    if (!offer) {
      throw unprocessable(
        `No liquidity provider can exchange ${request.sell} into ${request.buy} for this amount at the moment.`,
      );
    }
    const { chain } = this.ctx;
    const quote: QuoteMessage = {
      maker: offer.maker,
      taker,
      sellToken: chain.coin(request.sell).address,
      buyToken: chain.coin(request.buy).address,
      sellAmount: offer.sellAmount,
      buyAmount: offer.buyAmount,
      validUntil: (await chain.now()) + QUOTE_SECONDS,
      quoteId: newSalt(),
    };
    const key = await this.organizations.walletKey(offer.makerId);
    return { quote, offer, signature: await chain.signQuote(key, quote) };
  }

  /** What a payment in another currency costs today, and the most it may cost until it is sent. */
  async costOf(buyAmount: number, buy: Currency, sell: Currency, planned: boolean) {
    const [offer] = await this.offers({ sell, buy, buyAmount });
    if (!offer) {
      throw unprocessable(
        `No liquidity provider can turn ${sell} into ${formatMoney(buyAmount, buy)} at the moment.`,
      );
    }
    const tolerance = planned ? FX_TOLERANCE_PLANNED_BPS : FX_TOLERANCE_BPS;
    return { offer, tolerance, maxSpend: withTolerance(offer.sellAmount, tolerance) };
  }

  /**
   * The offers for an exchange, and the two amounts an order for it would name. Whoever asks for an amount to receive
   * gives a little more than the offer costs: the amount then arrives even if the rate moves before it is settled.
   */
  async preview(request: FxRequest) {
    const [sellPrice, buyPrice] = [await this.price(request.sell), await this.price(request.buy)];
    const offers = await this.offers(request);
    const best = offers[0];
    const { buyAmount } = request;
    return {
      reference: sellPrice / buyPrice,
      offers: offers.map((offer) => ({
        provider: offer.makerName,
        sellAmount: offer.sellAmount,
        buyAmount: offer.buyAmount,
        rate: offer.buyAmount / offer.sellAmount,
        spreadBps: offer.spreadBps,
      })),
      // What the reference rate alone would have given.
      fairAmount: best ? fairAmount(best.sellAmount, sellPrice, buyPrice) : null,
      sellAmount: !best
        ? null
        : buyAmount === undefined
          ? best.sellAmount
          : giveWithTolerance(best.sellAmount, FX_TOLERANCE_BPS),
      minBuyAmount: best ? (buyAmount ?? lessTolerance(best.buyAmount, FX_TOLERANCE_BPS)) : null,
    };
  }

  // ------------------------------------------------------------------ the provider's desk

  async desk(actor: Actor) {
    requireKind(actor, 'maker');
    const { db, chain } = this.ctx;
    const row = await one<DeskRow>(
      db,
      `SELECT d.*, o.name, o.account, o.wallet_key_enc FROM fx_desks d JOIN organizations o ON o.id = d.org_id
       WHERE d.org_id = $1`,
      [actor.orgId],
    );
    if (!row) throw conflict('Your desk opens when your sign-up is approved.');
    const prices = await this.prices();
    const holdings = await Promise.all(
      chain.info.coins.map(async ({ currency }) => {
        const amount = await chain.balance(currency, row.account);
        return { currency, amount, usd: usdMicros(amount, prices.get(currency)?.price ?? 0) };
      }),
    );
    const [totals] = await many<{ trades: number; volume: number; earned: number }>(
      db,
      `SELECT count(*)::int AS trades, COALESCE(sum(c.sell_amount * r.price / 100000000), 0)::bigint AS volume,
         COALESCE(sum((c.fair_amount - c.buy_amount) * b.price / 100000000), 0)::bigint AS earned
       FROM conversions c
       ${rateAt('r', 'c.sell_currency', 'c.at')}
       ${rateAt('b', 'c.buy_currency', 'c.at')}
       WHERE c.maker_org_id = $1`,
      [actor.orgId],
    );
    return {
      account: row.account,
      active: row.active,
      spreadBps: row.spread_bps,
      extraBps: row.extra_bps,
      maxUsd: row.max_usd,
      maxSpreadBps: this.ctx.config.fx.maxSpreadBps,
      holdings,
      totals: { trades: totals?.trades ?? 0, volumeUsd: totals?.volume ?? 0, earnedUsd: totals?.earned ?? 0 },
      trades: await this.trades({ makerOrgId: actor.orgId }, 50),
    };
  }

  async updateDesk(
    actor: Actor,
    change: {
      spreadBps?: number | undefined;
      extraBps?: Partial<Record<Currency, number>> | undefined;
      maxUsd?: number | undefined;
      active?: boolean | undefined;
    },
  ) {
    requireKind(actor, 'maker');
    requireAdmin(actor);
    const limit = this.ctx.config.fx.maxSpreadBps;
    const extras = Object.values(change.extraBps ?? {});
    if (Math.max(change.spreadBps ?? 0, ...extras) > limit) {
      throw badRequest(`The contract refuses rates more than ${limit / 100}% away from the reference.`);
    }
    await this.ctx.db.transaction(async (tx) => {
      await tx.query(
        `UPDATE fx_desks SET spread_bps = COALESCE($2, spread_bps), extra_bps = COALESCE($3, extra_bps),
           max_usd = COALESCE($4, max_usd), active = COALESCE($5, active) WHERE org_id = $1`,
        [
          actor.orgId,
          change.spreadBps ?? null,
          change.extraBps ? JSON.stringify(change.extraBps) : null,
          change.maxUsd ?? null,
          change.active ?? null,
        ],
      );
      await this.history.append(tx, {
        type: 'admin.changed',
        actor: eventActor(actor),
        subject: { type: 'organization', id: actor.orgId },
        data: { change: 'Exchange desk', fields: Object.keys(change).sort() },
      });
    });
    return this.desk(actor);
  }

  /** Demo network only: play money for a desk. */
  async topUpDesk(actor: Actor, currency: Currency, amount: number) {
    requireKind(actor, 'maker');
    if (!this.ctx.config.demoMode) throw badRequest('Send the coins to your wallet address.');
    if (amount <= 0 || amount > MAX_TOP_UP) {
      throw badRequest(`Add between 1 and ${formatAmount(toMicro(MAX_TOP_UP))}.`);
    }
    const { account } = await this.organizations.row(actor.orgId);
    await this.ctx.chain.mint(currency, account!, toMicro(amount));
  }

  async trades(filter: { orgId?: string; makerOrgId?: string }, limit: number) {
    const rows = await many<{
      id: string;
      reason: string;
      sell_currency: Currency;
      sell_amount: number;
      buy_currency: Currency;
      buy_amount: number;
      fair_amount: number;
      maker: string | null;
      tx_hash: string;
      at: Date;
    }>(
      this.ctx.db,
      `SELECT c.*, m.name AS maker FROM conversions c LEFT JOIN organizations m ON m.id = c.maker_org_id
       WHERE ($1::uuid IS NULL OR c.org_id = $1) AND ($2::uuid IS NULL OR c.maker_org_id = $2)
       ORDER BY c.block_number DESC, c.log_index DESC LIMIT $3`,
      [filter.orgId ?? null, filter.makerOrgId ?? null, limit],
    );
    return rows.map((row) => ({
      id: row.id,
      reason: row.reason,
      sell: { currency: row.sell_currency, amount: row.sell_amount },
      buy: { currency: row.buy_currency, amount: row.buy_amount },
      spreadBps:
        row.fair_amount > 0
          ? Math.round(((row.fair_amount - row.buy_amount) / row.fair_amount) * 100_000) / 10
          : 0,
      provider: row.maker,
      txHash: row.tx_hash,
      at: iso(row.at),
    }));
  }

  /** The currency a rule converts into, or null when a rule ends. */
  tokenOf(currency: Currency | null): Hex {
    return currency ? this.ctx.chain.coin(currency).address : ZERO_ADDRESS;
  }
}
