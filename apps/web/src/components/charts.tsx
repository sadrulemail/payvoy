import { useId, useState, type ReactNode } from 'react';
import { count } from '../lib/format';
import { cn } from './ui';

/**
 * Charts in plain HTML and SVG. Colours come from two tokens that pass the contrast and colour-blindness checks in both
 * themes. Whatever a tooltip shows is also in the table below the chart.
 */

const COLORS = { in: 'var(--series-in)', out: 'var(--series-out)' } as const;
type Color = keyof typeof COLORS;

/** 0, 5K, 10K …: steps people count in, four of them at most. */
function ticksFor(max: number): number[] {
  if (max <= 0) return [0];
  const rough = max / 4;
  const size = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((factor) => factor * size).find((value) => value >= rough)!;
  return Array.from({ length: Math.ceil(max / step - 1e-9) + 1 }, (_, index) => index * step);
}
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const tickText = (value: number, max: number) => (max < 10_000 ? count(value, 2) : compact.format(value));

const Legend = ({ series }: { series: { name: string; color: Color }[] }) => (
  <ul className="mb-4 flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted">
    {series.map(({ name, color }) => (
      <li key={name} className="flex items-center gap-2">
        <span className="size-2.5 rounded-[2px]" style={{ background: COLORS[color] }} aria-hidden />
        {name}
      </li>
    ))}
  </ul>
);

const Tooltip = ({
  title,
  rows,
  style,
  className,
}: {
  title: string;
  rows: { name: string; value: string; color: Color }[];
  style?: React.CSSProperties;
  className?: string;
}) => (
  <div
    role="status"
    style={style}
    className={cn(
      'pointer-events-none absolute z-10 w-max rounded-md bg-ink px-3 py-2 text-xs text-paper shadow-lg',
      className,
    )}
  >
    <p className="mb-1 opacity-75">{title}</p>
    {rows.map(({ name, value, color }) => (
      <p key={name} className="flex items-center gap-2">
        <span
          className="h-0.5 w-3 shrink-0 rounded-full ring-1 ring-paper/40"
          style={{ background: COLORS[color] }}
          aria-hidden
        />
        <b className="figures">{value}</b>
        <span className="opacity-75">{name}</span>
      </p>
    ))}
  </div>
);

/** The same figures as text, for reading, copying and screen readers. */
export const AsTable = ({ head, rows }: { head: string[]; rows: ReactNode[][] }) => (
  <details className="no-print mt-4 text-sm">
    <summary className="w-fit text-muted hover:text-ink">Show as a table</summary>
    <div className="mt-3 max-h-72 overflow-auto">
      <table className="w-full">
        <thead>
          <tr className="border-b border-line text-left text-muted">
            {head.map((cell, index) => (
              <th key={cell} scope="col" className={cn('py-1.5 pr-4 font-medium', index > 0 && 'text-right')}>
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((row, index) => (
            <tr key={index}>
              {row.map((cell, at) => (
                <td key={at} className={cn('py-1.5 pr-4', at > 0 && 'figures text-right')}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  </details>
);

/** Columns over time, one or two next to each other. Values are plain numbers in one unit. */
export function Columns({
  label,
  series,
  rows,
  unit,
  labelEvery = 1,
}: {
  /** What is shown, for people who do not see it. */
  label: string;
  series: { name: string; color: Color }[];
  rows: { key: string; title: string; short: string; values: number[] }[];
  unit: string;
  labelEvery?: number;
}) {
  const [active, setActive] = useState<string | null>(null);
  const ticks = ticksFor(Math.max(0, ...rows.flatMap((row) => row.values)));
  const top = ticks[ticks.length - 1] || 1;
  const text = (value: number) => `${count(value, value < 1000 ? 2 : 0)} ${unit}`;
  return (
    <figure aria-label={label}>
      {series.length > 1 && <Legend series={series} />}
      <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3">
        <div className="relative h-44 w-9 text-right text-xs text-muted" aria-hidden>
          {ticks.map((tick) => (
            <span
              key={tick}
              className="figures absolute right-0 -translate-y-1/2"
              style={{ top: `${100 - (tick / top) * 100}%` }}
            >
              {tickText(tick, top)}
            </span>
          ))}
        </div>
        <div className="relative h-44">
          {ticks.map((tick) => (
            <span
              key={tick}
              className={cn('absolute inset-x-0 h-px', tick ? 'bg-line/70' : 'bg-muted')}
              style={{ top: `${100 - (tick / top) * 100}%` }}
              aria-hidden
            />
          ))}
          <div className="absolute inset-0 flex">
            {rows.map((row, index) => {
              const open = active === row.key;
              const right = index >= rows.length / 2;
              return (
                <button
                  key={row.key}
                  type="button"
                  className="group relative flex h-full min-w-0 flex-1 cursor-default items-end justify-center gap-0.5 rounded-sm focus-visible:outline-2"
                  aria-label={`${row.title}: ${row.values.map((value, at) => `${series[at]!.name} ${text(value)}`).join(', ')}`}
                  onPointerEnter={() => setActive(row.key)}
                  onPointerLeave={() => setActive(null)}
                  onFocus={() => setActive(row.key)}
                  onBlur={() => setActive(null)}
                >
                  {row.values.map((value, at) => (
                    <span
                      key={at}
                      className={cn('w-full max-w-5 rounded-t-[4px]', open && 'brightness-115')}
                      style={{
                        height: `${(value / top) * 100}%`,
                        minHeight: value > 0 ? 2 : 0,
                        background: COLORS[series[at]!.color],
                        flex: '0 1 1.25rem',
                      }}
                    />
                  ))}
                  {open && (
                    <Tooltip
                      title={row.title}
                      className={cn('bottom-full mb-1 text-left', right ? 'right-1/2' : 'left-1/2')}
                      rows={row.values.map((value, at) => ({ ...series[at]!, value: text(value) }))}
                    />
                  )}
                </button>
              );
            })}
          </div>
        </div>
        <span />
        <div className="mt-1.5 flex text-xs text-muted" aria-hidden>
          {rows.map((row, index) => (
            <span key={row.key} className="min-w-0 flex-1 text-center whitespace-nowrap">
              {index % labelEvery === 0 ? row.short : ''}
            </span>
          ))}
        </div>
      </div>
      <AsTable
        head={['', ...series.map(({ name }) => `${name}, ${unit}`)]}
        rows={rows.map((row) => [row.title, ...row.values.map((value) => count(value, 2))])}
      />
    </figure>
  );
}

/** One line over time, with a crosshair that finds the nearest day. Arrow keys move it too. */
export function Line({
  label,
  points,
  format,
  name,
}: {
  label: string;
  points: { key: string; title: string; value: number }[];
  format: (value: number) => string;
  name: string;
}) {
  const [at, setAt] = useState<number | null>(null);
  const clip = useId();
  if (points.length < 2) return null;
  const values = points.map((point) => point.value);
  const [low, high] = [Math.min(...values), Math.max(...values)];
  // Rates do not start at zero, so the axis says which part of the scale it shows.
  const pad = (high - low || high * 0.01) * 0.12;
  const [bottom, top] = [low - pad, high + pad];
  const x = (index: number) => (index / (points.length - 1)) * 100;
  const y = (value: number) => 100 - ((value - bottom) / (top - bottom)) * 100;
  const path = points.map((point, index) => `${index ? 'L' : 'M'}${x(index)} ${y(point.value)}`).join('');
  const shown = at === null ? null : points[at]!;
  const last = points.length - 1;
  const move = (step: number) => setAt((now) => Math.min(last, Math.max(0, (now ?? last) + step)));
  return (
    <figure aria-label={label}>
      <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3">
        <div className="relative h-40 text-right text-xs text-muted" aria-hidden>
          {/* Keeps the column as wide as its widest label. */}
          <span className="figures invisible">{format(high)}</span>
          {[high, low].map((value, index) => (
            <span
              key={index}
              className="figures absolute right-0 -translate-y-1/2"
              style={{ top: `${y(value)}%` }}
            >
              {format(value)}
            </span>
          ))}
        </div>
        <div
          className="relative h-40 rounded-sm focus-visible:outline-2"
          role="slider"
          tabIndex={0}
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={last}
          aria-valuenow={at ?? last}
          aria-valuetext={`${points[at ?? last]!.title}: ${format(points[at ?? last]!.value)}`}
          onPointerMove={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            setAt(Math.min(last, Math.max(0, Math.round(((event.clientX - box.left) / box.width) * last))));
          }}
          onPointerLeave={() => setAt(null)}
          onBlur={() => setAt(null)}
          onKeyDown={(event) => {
            const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
            if (!step) return;
            event.preventDefault();
            move(step);
          }}
        >
          {[high, low].map((value, index) => (
            <span
              key={index}
              className="absolute inset-x-0 h-px bg-line/70"
              style={{ top: `${y(value)}%` }}
              aria-hidden
            />
          ))}
          <svg
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            className="absolute inset-0 size-full"
            aria-hidden
          >
            <defs>
              <clipPath id={clip}>
                <rect width="100" height="100" />
              </clipPath>
            </defs>
            <path d={`${path}L100 100L0 100Z`} fill={COLORS.in} opacity="0.1" clipPath={`url(#${clip})`} />
            <path
              d={path}
              fill="none"
              stroke={COLORS.in}
              strokeWidth="2"
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          {shown && at !== null && (
            <span className="absolute inset-y-0 w-px bg-muted" style={{ left: `${x(at)}%` }} aria-hidden />
          )}
          <span
            className="absolute size-2.5 -translate-1/2 rounded-full ring-2 ring-surface"
            style={{
              left: `${x(at ?? last)}%`,
              top: `${y(points[at ?? last]!.value)}%`,
              background: COLORS.in,
            }}
            aria-hidden
          />
          {shown && at !== null && (
            <Tooltip
              title={shown.title}
              rows={[{ name, value: format(shown.value), color: 'in' }]}
              className="top-1"
              style={
                at > last / 2 ? { right: `calc(${100 - x(at)}% + 10px)` } : { left: `calc(${x(at)}% + 10px)` }
              }
            />
          )}
        </div>
        <span />
        <div className="mt-1.5 flex justify-between text-xs text-muted" aria-hidden>
          <span>{points[0]!.title}</span>
          <span>{points[last]!.title}</span>
        </div>
      </div>
      <AsTable head={['', name]} rows={points.map((point) => [point.title, format(point.value)])} />
    </figure>
  );
}

/** Ranked bars with their values written out: for a handful of names. */
export function BarList({
  label,
  rows,
}: {
  label: string;
  rows: { key: string; name: ReactNode; value: number; text: ReactNode; note?: ReactNode }[];
}) {
  const max = Math.max(1, ...rows.map((row) => row.value));
  return (
    <ul aria-label={label} className="space-y-3.5">
      {rows.map((row) => (
        <li key={row.key} className="text-sm">
          <div className="flex items-baseline justify-between gap-4">
            <span className="min-w-0 font-medium">
              {row.name}
              {row.note && <span className="ml-2 font-normal text-muted">{row.note}</span>}
            </span>
            <span className="figures whitespace-nowrap">{row.text}</span>
          </div>
          <div
            className="mt-1.5 h-2 rounded-r-[4px]"
            style={{ width: `${Math.max(0.5, (row.value / max) * 100)}%`, background: COLORS.in }}
            aria-hidden
          />
        </li>
      ))}
    </ul>
  );
}
