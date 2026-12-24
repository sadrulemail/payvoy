import { BPS } from './currencies.js';

/** Reference prices are US dollars per unit with eight decimals, like the price feeds. */
export const PRICE_SCALE = 100_000_000;
export const toPrice = (rate: number): number => Math.round(rate * PRICE_SCALE);

/** `amount * a / b` without losing digits, rounded up or down. */
function mulDiv(amount: number, a: number, b: number, up: boolean): number {
  const product = BigInt(amount) * BigInt(a);
  const divisor = BigInt(b);
  return Number(up ? (product + divisor - 1n) / divisor : product / divisor);
}

/** What `sell` micros are worth in the other coin at the reference prices, rounded up as the contract does. */
export const fairAmount = (sell: number, sellPrice: number, buyPrice: number): number =>
  mulDiv(sell, sellPrice, buyPrice, true);

/** Value in millionths of a US dollar, rounded up as the contract does. */
export const usdMicros = (amount: number, price: number): number => mulDiv(amount, price, PRICE_SCALE, true);

export interface Offer {
  sellAmount: number;
  buyAmount: number;
}

/** Offers come in whole cents, so statements do not fill up with fractions nobody can book. */
const CENT = 10_000;

/** A provider's price for selling a fixed amount: the reference rate less its spread, rounded down. */
export function offerForSell(sell: number, sellPrice: number, buyPrice: number, spreadBps: number): Offer {
  const buy = mulDiv(mulDiv(sell, sellPrice, buyPrice, false), BPS - spreadBps, BPS, false);
  return { sellAmount: sell, buyAmount: Math.floor(buy / CENT) * CENT };
}

/** A provider's price for buying a fixed amount: what has to be sold, spread included, rounded up. */
export function offerForBuy(buy: number, sellPrice: number, buyPrice: number, spreadBps: number): Offer {
  const sell = mulDiv(mulDiv(buy, buyPrice, sellPrice, true), BPS, BPS - spreadBps, true);
  return { sellAmount: Math.ceil(sell / CENT) * CENT, buyAmount: buy };
}

/** How far an offer is below the reference rate, in hundredths of a per cent (one decimal). */
export function spreadOf(offer: Offer, sellPrice: number, buyPrice: number): number {
  const fair = fairAmount(offer.sellAmount, sellPrice, buyPrice);
  return fair === 0 ? 0 : Math.round(((fair - offer.buyAmount) / fair) * BPS * 10) / 10;
}

/** The most an order may spend: today's cost with some room, because the rate moves until enough people approved. */
export const withTolerance = (amount: number, toleranceBps: number): number =>
  mulDiv(amount, BPS + toleranceBps, BPS, true);
/** What to give in an order that has to bring in a fixed amount: the price with its tolerance, in whole cents. */
export const giveWithTolerance = (amount: number, toleranceBps: number): number =>
  Math.ceil(withTolerance(amount, toleranceBps) / CENT) * CENT;
/** The least an order has to bring in, with the same room downwards. */
export const lessTolerance = (amount: number, toleranceBps: number): number =>
  mulDiv(amount, BPS - toleranceBps, BPS, false);

/** Units of `buy` one unit of `sell` gives, for people to read. */
export const rateBetween = (sellPrice: number, buyPrice: number): number => sellPrice / buyPrice;

/** Room between approval and settlement: 0.5% when approvals follow at once, 1.5% for payments planned ahead. */
export const FX_TOLERANCE_BPS = 50;
export const FX_TOLERANCE_PLANNED_BPS = 150;
/** Seconds a provider's quote can be settled. */
export const QUOTE_SECONDS = 90;
