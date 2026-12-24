import { toMicro } from '@payvoy/core';
import { Bot, Check, Fingerprint, Lock } from 'lucide-react';
import type { ReactNode } from 'react';
import { formatRate } from '../lib/format';
import { Address, Money } from './money';
import { Badge, cn } from './ui';

/** Small examples for the start page, made of the same parts as the workspace. The names are made up. */

const Card = ({ children, label, className }: { children: ReactNode; label: string; className?: string }) => (
  <figure
    aria-label={`Example: ${label}`}
    className={cn('rounded-lg border border-line bg-surface p-5 text-sm', className)}
  >
    {children}
  </figure>
);

const Signed = ({ name, note }: { name: string; note: string }) => (
  <li className="flex items-center gap-3 py-2">
    <span className="grid size-7 shrink-0 place-items-center rounded-full bg-ok-soft text-ok">
      <Fingerprint className="size-4" aria-hidden />
    </span>
    <span className="font-medium">{name}</span>
    <span className="ml-auto text-muted">{note}</span>
  </li>
);

export const Approval = () => (
  <Card label="a payment with two approvals">
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
      <p className="font-semibold">Machine parts, October delivery</p>
      <Money micro={toMicro(48500)} currency="USD" className="text-lg font-bold" />
    </div>
    <p className="text-muted">to Kestrel Bay Precision, Singapore</p>
    <ul className="mt-3 divide-y divide-line border-y border-line">
      <Signed name="Inés Duarte" note="passkey, 09:14" />
      <Signed name="Maeve Corrigan" note="passkey, 09:31" />
    </ul>
    <p className="mt-3 text-muted">Two approvals, because more than 10,000 USD leave the account today.</p>
  </Card>
);

export const Lookalike = () => (
  <Card label="an address that imitates another one">
    <dl className="grid grid-cols-[auto_1fr] items-center gap-x-5 gap-y-3">
      <dt className="text-muted">You know</dt>
      <dd>
        <Address value="0x8a7e329e1ec26006202db274dfa48f775bd383b0" />
      </dd>
      <dt className="text-muted">On the bill</dt>
      <dd>
        <Address value="0x8a7e5c01b7d94ce2f0a3168e4d2277b19ec583b0" />
      </dd>
    </dl>
    <p className="mt-4 rounded-md bg-stop-soft px-3 py-2.5 font-medium text-stop">
      It begins and ends like the address of Kestrel Bay Precision, but it is a different one.
    </p>
    <p className="mt-3 text-muted">
      The small flags are drawn from the whole address. That is why these two do not match.
    </p>
  </Card>
);

const MILESTONES = [
  { title: 'Design signed off', amount: 12_000, badge: <Badge tone="stamp">Released</Badge> },
  {
    title: 'Machine built and tested',
    amount: 40_000,
    badge: <Badge tone="warn">In review, 6 days left</Badge>,
  },
  { title: 'Installed on site', amount: 28_000, badge: <Badge>Not funded yet</Badge> },
];

export const Milestones = () => (
  <Card label="an escrow deal with three milestones">
    <ol>
      {MILESTONES.map(({ title, amount, badge }, index) => (
        <li key={title} className="relative flex gap-4 pb-5 last:pb-0">
          {index < MILESTONES.length - 1 && (
            <span className="absolute top-6 bottom-0 left-[0.6875rem] w-0.5 bg-line" aria-hidden />
          )}
          <span
            className={cn(
              'relative grid size-6 shrink-0 place-items-center rounded-full text-xs font-bold',
              index === 0 ? 'bg-stamp text-surface' : index === 1 ? 'bg-brand text-on-brand' : 'bg-sunken',
            )}
          >
            {index === 0 ? <Check className="size-3.5" aria-hidden /> : index + 1}
          </span>
          <div className="flex min-w-0 flex-1 flex-wrap items-start justify-between gap-x-3 gap-y-1">
            <div>
              <p className="font-medium">{title}</p>
              <div className="mt-1">{badge}</div>
            </div>
            <Money micro={toMicro(amount)} currency="EUR" className="font-semibold" />
          </div>
        </li>
      ))}
    </ol>
  </Card>
);

const PEOPLE = [
  ['Ana Beatriz Moura', 'Brazil', 23_400, 'BRL'],
  ['Declan Fogarty', 'Ireland', 3_860.5, 'EUR'],
  ['Lim Jia Hui', 'Singapore', 6_120, 'SGD'],
  ['Rosa Itzel Paredes', 'Mexico', 41_750, 'MXN'],
] as const;

export const PayRun = () => (
  <Card label="a pay run in four currencies" className="p-0">
    <p className="flex items-baseline justify-between gap-4 border-b border-line px-5 py-3">
      <span className="font-semibold">Payroll, November</span>
      <span className="text-muted">4 of 4 paid</span>
    </p>
    <ul className="divide-y divide-line px-5">
      {PEOPLE.map(([name, country, amount, currency]) => (
        <li key={name} className="flex items-center justify-between gap-4 py-2.5">
          <span>
            <span className="font-medium">{name}</span> <span className="text-muted">{country}</span>
          </span>
          <Money micro={toMicro(amount)} currency={currency} className="font-semibold" />
        </li>
      ))}
    </ul>
    <p className="border-t border-line px-5 py-3 text-muted">
      From one euro balance, approved once as a whole.
    </p>
  </Card>
);

export const Conversion = () => (
  <Card label="a standing conversion rule">
    <p className="text-base leading-7">
      When <b>MXN</b> arrives, keep{' '}
      <span className="figures rounded bg-brand-soft px-1.5 font-semibold text-on-brand-soft">50,000</span>{' '}
      and turn the rest into <b>EUR</b>, at most{' '}
      <span className="figures rounded bg-brand-soft px-1.5 font-semibold text-on-brand-soft">0.6%</span> off
      the reference rate.
    </p>
    <dl className="mt-4 divide-y divide-line border-t border-line">
      {[
        ['Meridian Liquidity', 0.0471],
        ['Blue Strait Markets', 0.0469],
      ].map(([name, rate], index) => (
        <div key={name} className="flex items-baseline justify-between gap-4 py-2.5">
          <dt className={index ? 'text-muted' : 'font-medium'}>
            {name} {index === 0 && <Badge tone="ok">Taken</Badge>}
          </dt>
          <dd className={cn('figures', index ? 'text-muted' : 'font-semibold')}>
            1 MXN = {formatRate(rate as number)} EUR
          </dd>
        </div>
      ))}
    </dl>
  </Card>
);

export const Extract = () => (
  <Card label="an invoice of which only two fields are shown">
    <p className="font-semibold">Extract of an invoice, for your bank</p>
    <dl className="mt-3 divide-y divide-line border-y border-line">
      {[
        ['Total', '48,000.00 EUR'],
        ['Due date', '31 January 2027'],
        ['Customer', null],
        ['Lines', null],
      ].map(([label, value]) => (
        <div key={label} className="flex items-center justify-between gap-4 py-2.5">
          <dt className="text-muted">{label}</dt>
          <dd className="font-medium">
            {value ?? (
              <span className="inline-flex items-center gap-1.5 text-muted">
                <Lock className="size-3.5" aria-hidden /> kept private
              </span>
            )}
          </dd>
        </div>
      ))}
    </dl>
    <p className="mt-3 font-medium text-stamp">Matches the invoice registered in block 1,204.</p>
  </Card>
);

export const Mandate = () => (
  <Card label="the mandate of an agent" className="self-center bg-paper">
    <div className="flex items-start gap-3">
      <span className="grid size-9 shrink-0 place-items-center rounded-full bg-ink text-paper">
        <Bot className="size-5" aria-hidden />
      </span>
      <div>
        <p className="font-semibold">Purchasing agent</p>
        <p className="text-muted">Orders packaging and pays for it</p>
      </div>
      <span className="ml-auto">
        <Badge tone="ok">Active</Badge>
      </span>
    </div>
    <div className="mt-5">
      <div className="flex items-baseline justify-between gap-4">
        <span className="text-muted">Spent this month</span>
        <span className="figures font-semibold">1,340.00 of 2,000.00 EUR</span>
      </div>
      <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-sunken">
        <div className="h-full w-[67%] bg-ink" />
      </div>
    </div>
    <ul className="mt-5 divide-y divide-line border-t border-line">
      {[
        ['For one payment, at most', '500.00 EUR'],
        ['Who it may pay', 'Known payees only'],
        ['Ends', '31 March 2027'],
      ].map(([label, value]) => (
        <li key={label} className="flex justify-between gap-4 py-2.5">
          <span className="text-muted">{label}</span>
          <span className="font-medium">{value}</span>
        </li>
      ))}
    </ul>
  </Card>
);
