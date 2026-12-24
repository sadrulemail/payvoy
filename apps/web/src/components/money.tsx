import {
  checksumAddress,
  formatAmount,
  keccak256Hex,
  shortAddress,
  type Currency,
  type Hex,
} from '@payvoy/core';
import { Check, Copy } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { Link } from 'react-router';
import { encode } from 'uqr';
import { count, formatDateTime, shortHash } from '../lib/format';
import { cn, FOLDS, useCopy } from './ui';

/** "12,480.00 EUR", with digits that line up in a column. */
export function Money({
  micro,
  currency,
  sign,
  full,
  className,
}: {
  micro: number | null | undefined;
  currency: string | null | undefined;
  /** Shows what came in with a plus. */
  sign?: boolean;
  /** All decimals, for amounts that get signed. */
  full?: boolean;
  className?: string;
}) {
  if (micro === null || micro === undefined || !currency) return <span className="text-muted">–</span>;
  return (
    <span className={cn('figures', className)}>
      {sign && micro > 0 ? '+' : ''}
      {formatAmount(micro, full).replace('-', '\u2212')}
      <span className="ml-1 text-[0.85em] font-medium text-muted">{currency}</span>
    </span>
  );
}

/** The one large figure of a panel. A long amount gets smaller, so that it never sticks out of a narrow column. */
export function BigMoney({ micro, currency }: Pick<Parameters<typeof Money>[0], 'micro' | 'currency'>) {
  const text = formatAmount(micro ?? 0);
  const digits = text.replace(/\D/g, '').length;
  // How wide it is, in units of its own size: digits, the narrow separators, and the currency behind them.
  const width = 0.62 * digits + 0.32 * (text.length - digits) + 1.85;
  return (
    <div className="@container">
      <p className="head" style={{ fontSize: `min(2.25rem, ${(100 / width).toFixed(2)}cqw)` }}>
        <Money micro={micro} currency={currency} />
      </p>
    </div>
  );
}

export const MoneyCell = ({
  folds,
  children,
  ...props
}: Parameters<typeof Money>[0] & { folds?: boolean; children?: ReactNode }) => (
  <td className={cn('text-right font-medium', folds && FOLDS)}>
    <Money {...props} />
    {children}
  </td>
);

/** Several currencies next to each other: they are never added up. */
export const MoneyList = ({
  amounts,
  empty = 'nothing',
}: {
  amounts: { currency: Currency; amount: number }[];
  empty?: string;
}) =>
  amounts.length ? (
    <span className="flex flex-wrap gap-x-4">
      {amounts.map(({ currency, amount }) => (
        <Money key={currency} micro={amount} currency={currency} />
      ))}
    </span>
  ) : (
    <span className="text-muted">{empty}</span>
  );

// ------------------------------------------------------------------ addresses

const FLAG = ['#1f1a2e', '#ffce1f', '#7a45c4', '#1c8a56', '#d8324a', '#2c7fd6', '#ef7d1a', '#f3f1f8'];

/**
 * A small flag worked out from the whole address. Fraudsters make addresses that begin and end like a real one; the
 * flags of two such addresses differ, because every character counts.
 */
export function Flag({ address, className }: { address: string; className?: string }) {
  const hash = keccak256Hex(address.toLowerCase());
  const stripes = [2, 4, 6, 8].map((at) => FLAG[parseInt(hash.slice(at, at + 2), 16) % FLAG.length]!);
  return (
    <svg
      viewBox="0 0 16 12"
      className={cn('inline-block h-3 w-4 shrink-0 rounded-[2px] ring-1 ring-ink/20', className)}
      aria-hidden
    >
      {stripes.map((color, index) => (
        <rect key={index} x={index * 4} width={4.1} height={12} fill={color} />
      ))}
    </svg>
  );
}

/** The whole address in blocks of four, in the mixed case that catches typing errors. */
const blocks = (address: string) => checksumAddress(address).slice(2).match(/.{4}/g)!;

export function Address({
  value,
  name,
  full,
}: {
  value: string | null | undefined;
  name?: ReactNode;
  /** Every character, for comparing with what somebody else reads out. */
  full?: boolean;
}) {
  const [copied, copy] = useCopy();
  if (!value) return <span className="text-muted">–</span>;
  const Icon = copied ? Check : Copy;
  return (
    <span className="inline-flex min-w-0 items-start gap-2">
      <Flag address={value} className="mt-[0.3em]" />
      <span className={cn('min-w-0', full && 'text-balance')}>
        {name && <span className="block font-medium">{name}</span>}
        <span
          className={cn('serial', name ? 'text-muted' : null, !full && 'whitespace-nowrap')}
          title={checksumAddress(value)}
        >
          {full ? (
            <>
              0x
              {blocks(value).map((block, index) => (
                <span key={index} className="ml-[0.4em] inline-block">
                  {block}
                </span>
              ))}
            </>
          ) : (
            shortAddress(value)
          )}
        </span>
        <button
          type="button"
          onClick={() => copy(checksumAddress(value))}
          className="ml-1.5 rounded p-0.5 align-[-0.15em] text-muted hover:text-ink"
          aria-label={copied ? 'Copied' : 'Copy the address'}
        >
          <Icon className="size-3.5" />
        </button>
      </span>
    </span>
  );
}

/** A fingerprint or transaction: short on screen, whole in the tooltip, a link when there is an explorer. */
export function Hash({
  value,
  href,
}: {
  value: string | null | undefined;
  href?: string | null | undefined;
}) {
  if (!value) return <span className="text-muted">–</span>;
  const text = (
    <span className="serial whitespace-nowrap" title={value}>
      {shortHash(value)}
    </span>
  );
  return href ? (
    <a href={href} target="_blank" rel="noreferrer" className="prose-link">
      {text}
    </a>
  ) : (
    text
  );
}

// ------------------------------------------------------------------ the postmark

const two = (value: number) => String(value).padStart(2, '0');
const MONTHS = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ');

/** What a settled payment gets: when it was written to the chain, and in which block. */
export function Postmark({
  at,
  block,
  word = 'SETTLED',
  animate,
  className,
}: {
  at: string;
  block: number;
  word?: string;
  animate?: boolean;
  className?: string;
}) {
  const id = useId();
  const date = new Date(at);
  const time = `${two(date.getUTCHours())}:${two(date.getUTCMinutes())}`;
  return (
    <svg
      viewBox="0 0 236 132"
      role="img"
      aria-label={`Stamped ${word.toLowerCase()}: ${formatDateTime(at)}, block ${count(block)}`}
      className={cn('pointer-events-none -rotate-6 text-stamp select-none', animate && 'stamp-in', className)}
    >
      <defs>
        <path id={`${id}t`} d="M17 66A49 49 0 0 1 115 66" />
        <path id={`${id}b`} d="M11.5 66A54.5 54.5 0 0 0 120.5 66" />
      </defs>
      <g fill="none" stroke="currentColor">
        <circle cx="66" cy="66" r="62" strokeWidth="2.8" />
        <circle cx="66" cy="66" r="42.5" strokeWidth="1.5" />
        {[30, 48, 66, 84, 102].map((y) => (
          <path
            key={y}
            strokeWidth="2.6"
            strokeLinecap="round"
            d={`M${70 + Math.sqrt(62 ** 2 - (y - 66) ** 2)} ${y}q8 -7.5 16 0${'t16 0'.repeat(5)}`}
          />
        ))}
      </g>
      <g fill="currentColor" textAnchor="middle" fontWeight="720">
        <text fontSize="11.5" letterSpacing="2.2">
          <textPath href={`#${id}t`} startOffset="50%">
            PAYVOY {word}
          </textPath>
        </text>
        <text fontSize="10.5" letterSpacing="1.4">
          <textPath href={`#${id}b`} startOffset="50%">
            BLOCK {block}
          </textPath>
        </text>
        <text x="66" y="55" fontSize="13" letterSpacing="0.6">
          {time} UTC
        </text>
        <text x="66" y="77" fontSize="21" letterSpacing="0.2">
          {date.getUTCDate()} {MONTHS[date.getUTCMonth()]}
        </text>
        <text x="66" y="94" fontSize="13" letterSpacing="0.8">
          {date.getUTCFullYear()}
        </text>
      </g>
    </svg>
  );
}

/** The postmark as a small sign in lists, leading to the receipt. */
export function Stamped({
  receiptId,
  short,
  children = 'Receipt',
}: {
  receiptId: string;
  /** Only the mark on phones, for tables. */
  short?: boolean;
  children?: ReactNode;
}) {
  return (
    <Link
      to={`/verify/${receiptId}`}
      className="inline-flex items-center gap-1 font-semibold whitespace-nowrap text-stamp hover:underline"
    >
      <svg viewBox="0 0 22 14" className="h-3.5 w-[1.375rem]" aria-hidden>
        <g fill="none" stroke="currentColor" strokeLinecap="round">
          <circle cx="7" cy="7" r="5.7" strokeWidth="1.6" />
          <circle cx="7" cy="7" r="1.6" fill="currentColor" stroke="none" />
          <path
            strokeWidth="1.4"
            d="M14 4q1.8 -1.7 3.6 0t3.6 0M14.4 7.2q1.7 -1.7 3.4 0t3.4 0M14 10.4q1.8 -1.7 3.6 0t3.6 0"
          />
        </g>
      </svg>
      {short ? <span className="max-sm:sr-only">{children}</span> : children}
    </Link>
  );
}

// ------------------------------------------------------------------ the payment slip

const SPLIT = {
  normal: [
    '@min-[30rem]:grid-cols-[minmax(0,14.5rem)_11px_minmax(0,1fr)]',
    '@min-[30rem]:hidden',
    '@min-[30rem]:block',
  ],
  wide: [
    '@min-[37rem]:grid-cols-[minmax(0,14.5rem)_11px_minmax(0,1fr)]',
    '@min-[37rem]:hidden',
    '@min-[37rem]:block',
  ],
} as const;

/** A paying-in slip: the receipt to keep on the left, the payment part on the right, holes to tear along between. */
export function Slip({
  stub,
  children,
  className,
  wide,
}: {
  stub: ReactNode;
  children: ReactNode;
  className?: string;
  /** The payment part has columns of its own, so the two parts stand side by side only from a greater width on. */
  wide?: boolean;
}) {
  // What counts is the room for the slip itself, whatever the window is like.
  const [columns, across, down] = wide ? SPLIT.wide : SPLIT.normal;
  return (
    <div className="@container">
      <div
        className={cn(
          'relative grid rounded-[3px] bg-surface shadow-[0_1px_2px_rgb(31_26_46/0.12),0_10px_30px_-12px_rgb(31_26_46/0.25)] dark:shadow-none dark:ring-1 dark:ring-line',
          columns,
          className,
        )}
      >
        <div className="min-w-0 p-5">{stub}</div>
        <div className={cn('perforation perforation-x', across)} aria-hidden />
        <div className={cn('perforation perforation-y hidden', down)} aria-hidden />
        <div className="min-w-0 p-5">{children}</div>
      </div>
    </div>
  );
}

/** A small bold title over its value, as on a paying-in slip. */
export const SlipField = ({
  label,
  children,
  className,
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) => (
  <div className={cn('min-w-0', className)}>
    <p className="text-[0.6875rem] leading-4 font-bold">{label}</p>
    <div className="min-w-0 text-sm break-words">{children}</div>
  </div>
);

export function QrCode({ value, label, className }: { value: string; label: string; className?: string }) {
  const { data, size } = encode(value, { ecc: 'M', border: 2 });
  let path = '';
  data.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (dark) path += `M${x} ${y}h1v1h-1z`;
    }),
  );
  return (
    <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} className={cn('bg-white', className)}>
      <path d={path} fill="#1f1a2e" shapeRendering="crispEdges" />
    </svg>
  );
}

export type { Hex };
