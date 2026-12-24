/**
 * Money. Every coin here has six decimals, so amounts are whole numbers of millionths ("micros"). The most the platform
 * accepts in one amount is a billion, far below 2^53 millionths, so plain numbers are exact.
 */
export const MICRO = 1_000_000;
export const COIN_DECIMALS = 6;
export const BPS = 10_000;
/** One billion units: more than that in one payment is a typing mistake. */
export const MAX_MICRO = 1_000_000_000 * MICRO;

/** A part of an amount in hundredths of a percent, rounded down like the contracts do, and exact for any amount. */
export const portion = (amount: number, bps: number): number =>
  Number((BigInt(amount) * BigInt(bps)) / BigInt(BPS));

export const toMicro = (amount: number): number => Math.round(amount * MICRO);
export const fromMicro = (micro: number): number => micro / MICRO;
/** Rounds to whole cents, half away from zero: what people see and what is paid are the same number. */
export const roundCents = (micro: number): number =>
  // To whole micros first: 1.005 is stored as 1.00499…, and half a cent goes up.
  Math.sign(micro) * Math.round(Math.round(Math.abs(micro)) / 10_000) * 10_000;

export interface CurrencyInfo {
  name: string;
  /** The demo coin's symbol, and the real coins it stands for. */
  coin: string;
  standsFor: string;
  /** US dollars per unit the demo starts from. Made up, close to 2026 levels. */
  demoRate: number;
  /** Daily movement of the simulated rate, as a share. */
  demoVolatility: number;
}

/** The dollar first: it is what every rate is quoted against. */
export const CURRENCIES = {
  USD: { name: 'US dollar', coin: 'dUSD', standsFor: 'USDC, USDT, PYUSD', demoRate: 1, demoVolatility: 0 },
  EUR: { name: 'Euro', coin: 'dEUR', standsFor: 'EURC, EURCV', demoRate: 1.17, demoVolatility: 0.0035 },
  GBP: {
    name: 'British pound',
    coin: 'dGBP',
    standsFor: 'tGBP, GBPA',
    demoRate: 1.34,
    demoVolatility: 0.0035,
  },
  SGD: { name: 'Singapore dollar', coin: 'dSGD', standsFor: 'XSGD', demoRate: 0.78, demoVolatility: 0.002 },
  MXN: {
    name: 'Mexican peso',
    coin: 'dMXN',
    standsFor: 'MXNB, MXNe',
    demoRate: 0.056,
    demoVolatility: 0.006,
  },
  BRL: {
    name: 'Brazilian real',
    coin: 'dBRL',
    standsFor: 'BRL1, BRLA',
    demoRate: 0.185,
    demoVolatility: 0.007,
  },
} as const satisfies Record<string, CurrencyInfo>;

export type Currency = keyof typeof CURRENCIES;
export const CURRENCY_CODES = Object.keys(CURRENCIES) as Currency[];
export const isCurrency = (value: unknown): value is Currency =>
  typeof value === 'string' && Object.hasOwn(CURRENCIES, value);

const number = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const exact = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 });

/** "12,480.00". Millionths that do not show in two decimals are only written out with `full`. */
export const formatAmount = (micro: number, full = false): string =>
  (full ? exact : number).format(micro / MICRO);
/** "12,480.00 EUR". The code, not a symbol: "$" means five different currencies here. */
export const formatMoney = (micro: number, currency: string, full = false): string =>
  `${formatAmount(micro, full)} ${currency}`;

/** The usual currency for new payees and people of a country, where one of the coins matches. */
export function currencyOf(country: string): Currency {
  if (country === 'GB') return 'GBP';
  if (country === 'SG') return 'SGD';
  if (country === 'MX') return 'MXN';
  if (country === 'BR') return 'BRL';
  if (EURO_COUNTRIES.has(country)) return 'EUR';
  return 'USD';
}

const EURO_COUNTRIES = new Set('AT BE BG CY DE EE ES FI FR GR HR IE IT LT LU LV MT NL PT SI SK'.split(' '));
/** Members of the European Union, for tax and Travel Rule defaults. */
export const EU_COUNTRIES = new Set([...EURO_COUNTRIES, 'CZ', 'DK', 'HU', 'PL', 'RO', 'SE']);
