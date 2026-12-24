import { formatAmount, type Currency } from '@payvoy/core';

const dayMonthYear = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const dayMonth = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
const monthYear = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' });
const dateTime = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
const names = new Intl.ListFormat('en-GB');
const countryNames = new Intl.DisplayNames(['en'], { type: 'region' });

/** A calendar date stays the same day in every time zone; a moment is shown in the reader's own. */
const toDate = (value: string) => new Date(value.length === 10 ? `${value}T12:00:00` : value);
const using = (format: Intl.DateTimeFormat) => (value: string | null | undefined) =>
  value ? format.format(toDate(value)) : '–';

/** "23 Dec 2026" */
export const formatDate = using(dayMonthYear);
/** "23 Dec" */
export const formatDay = using(dayMonth);
/** "23 Dec 2026, 14:05" */
export const formatDateTime = using(dateTime);
const DAY_END = 'T23:59:59.000Z';
/** The day of a deadline. Terms run until the day ends in UTC, so this is the agreed day in every time zone. */
export const deadlineDay = (iso: string): string =>
  formatDate(iso.endsWith(DAY_END) ? iso.slice(0, 10) : iso);
/** The same deadline inside a sentence, to the minute. */
export const formatDeadline = (iso: string): string =>
  iso.endsWith(DAY_END) ? `the end of ${formatDate(iso.slice(0, 10))} (UTC)` : formatDateTime(iso);

/** "Ana, Daniel and Priya"; long lists end with how many more there are. */
export const listed = (entries: string[], most = 3): string =>
  names.format(
    entries.length > most + 1 ? [...entries.slice(0, most), `${entries.length - most} others`] : entries,
  );

/** "December 2026", from "2026-12". */
export const formatMonth = (month: string | null): string =>
  month ? monthYear.format(new Date(`${month.slice(0, 7)}-15T12:00:00`)) : '–';

/** Today in the reader's calendar, as "2026-12-23". */
export const today = (plusDays = 0): string => {
  const now = new Date();
  now.setDate(now.getDate() + plusDays);
  const two = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
};

const UNITS = [
  ['minute', 60],
  ['hour', 3600],
  ['day', 86_400],
] as const;
const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

/** "3 hours ago", "tomorrow", "in 5 days"; the date itself once it is more than a month away. */
export function fromNow(value: string, now = Date.now()): string {
  if (value.length === 10) {
    const days = Math.round((toDate(value).getTime() - toDate(today()).getTime()) / 86_400_000);
    return Math.abs(days) > 31 ? formatDate(value) : relative.format(days, 'day');
  }
  const seconds = (new Date(value).getTime() - now) / 1000;
  const size = Math.abs(seconds);
  if (size < 45) return seconds > 0 ? 'in a moment' : 'just now';
  if (size > 31 * 86_400) return formatDate(value);
  const [unit, length] = size < 3000 ? UNITS[0] : size < 79_200 ? UNITS[1] : UNITS[2];
  return relative.format(Math.round(seconds / length), unit);
}

export const count = (value: number, digits = 0): string =>
  value.toLocaleString('en-US', { maximumFractionDigits: digits });
export const plural = (value: number, one: string, many = `${one}s`): string =>
  `${count(value)} ${value === 1 ? one : many}`;
/** "0.35%", from hundredths of a per cent. */
export const percent = (bps: number): string => `${count(bps / 100, 2)}%`;

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
/** "1.4M" for headlines, "940.00" when it is small. */
export const shortAmount = (micro: number): string =>
  Math.abs(micro) < 1e10 ? formatAmount(micro) : compact.format(micro / 1e6);

/** An amount without its currency, where the currency stands in the heading. */
export const amountText = (micro: number): string => formatAmount(micro);

/** An exchange rate with as many digits as it needs: 1 EUR = 20.9112 MXN. */
export const formatRate = (rate: number): string =>
  rate.toLocaleString('en-US', { minimumFractionDigits: 2, maximumSignificantDigits: 6 });

export const shortHash = (hash: string): string => `${hash.slice(0, 8)}…${hash.slice(-6)}`;

export const fileSize = (bytes: number): string =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1_048_576
      ? `${count(bytes / 1024)} KB`
      : `${count(bytes / 1_048_576, 1)} MB`;

export function countryName(code: string | null | undefined): string {
  if (!code) return '–';
  try {
    return countryNames.of(code) ?? code;
  } catch {
    return code;
  }
}

const COUNTRY_CODES =
  'AD AE AF AG AL AM AO AR AT AU AZ BA BB BD BE BF BG BH BI BJ BN BO BR BS BT BW BY BZ CA CD CF CG CH CI CL CM CN CO CR CU CV CY CZ DE DJ DK DM DO DZ EC EE EG ER ES ET FI FJ FM FR GA GB GD GE GH GM GN GQ GR GT GW GY HK HN HR HT HU ID IE IL IN IQ IR IS IT JM JO JP KE KG KH KI KM KN KP KR KW KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MG MH MK ML MM MN MO MR MT MU MV MW MX MY MZ NA NE NG NI NL NO NP NR NZ OM PA PE PG PH PK PL PS PT PW PY QA RO RS RU RW SA SB SC SD SE SG SI SK SL SM SN SO SR SS ST SV SY SZ TD TG TH TJ TL TM TN TO TR TT TV TW TZ UA UG US UY UZ VA VC VE VN VU WS YE ZA ZM ZW';
export const COUNTRIES = COUNTRY_CODES.split(' ')
  .map((code) => ({ code, name: countryName(code) }))
  .sort((a, b) => a.name.localeCompare(b.name));

/** One total per currency, in the order the currencies first appear. */
export function sumByCurrency(
  rows: { currency: Currency; amount: number }[],
): { currency: Currency; amount: number }[] {
  const totals = new Map<Currency, number>();
  for (const { currency, amount } of rows) totals.set(currency, (totals.get(currency) ?? 0) + amount);
  return [...totals].map(([currency, amount]) => ({ currency, amount }));
}
