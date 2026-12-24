import type { DealSummary, Entries, OrderSummary, RecordEntry, Trades } from '@payvoy/api/contract';
import { DEAL_STATUSES } from '@payvoy/core';
import { ArrowRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { formatDate, formatDateTime, fromNow, percent, plural } from '../lib/format';
import { Hash, Money, MoneyCell, Stamped } from './money';
import { Badge, Button, cn, Empty, Folded, FOLDS, Status, Table } from './ui';

/** "1 of 2 approvals", as marks that fill up. */
export function Approvals({ given, needed }: { given: number; needed: number }) {
  return (
    <span className="inline-flex items-center gap-2 text-sm whitespace-nowrap">
      <span className="flex gap-1" aria-hidden>
        {Array.from({ length: needed }, (_, index) => (
          <span key={index} className={cn('h-3 w-1.5 rounded-[2px]', index < given ? 'bg-ok' : 'bg-line')} />
        ))}
      </span>
      {given} of {plural(needed, 'approval')}
    </span>
  );
}

/** Every amount an order may take, under each other. */
export const OrderAmounts = ({ order }: { order: Pick<OrderSummary, 'amounts'> }) => (
  <>
    {order.amounts.length ? (
      order.amounts.map(({ currency, amount }) => (
        <Money key={currency} micro={amount} currency={currency} className="block whitespace-nowrap" />
      ))
    ) : (
      <span className="text-muted">–</span>
    )}
  </>
);

/** A row that leads somewhere, with what it is about and one thing to do. */
export const Row = ({
  to,
  title,
  note,
  end,
  action,
}: {
  to: string;
  title: ReactNode;
  note?: ReactNode;
  end?: ReactNode;
  action: string;
}) => (
  <li>
    <Link
      to={to}
      className="group flex flex-wrap items-center gap-x-5 gap-y-1 px-5 py-3.5 hover:bg-sunken/50 focus-visible:outline-offset-[-2px]"
    >
      <span className="min-w-0 flex-1 basis-56">
        <span className="block font-medium">{title}</span>
        {note && <span className="block text-sm text-muted">{note}</span>}
      </span>
      {end && <span className="text-right text-[0.9375rem] font-medium">{end}</span>}
      <span className="flex items-center gap-1 text-sm font-semibold whitespace-nowrap">
        {action}
        <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" aria-hidden />
      </span>
    </Link>
  </li>
);

/** Movements of money. */
export const EntriesTable = ({ entries }: { entries: Entries }) =>
  entries.length ? (
    <Table caption="Movements" head={['~Date', 'With', '~What', '>Amount', '']}>
      {entries.map((entry) => (
        <tr key={entry.id}>
          <td className={cn('whitespace-nowrap', FOLDS)}>{formatDate(entry.at)}</td>
          <td className="font-medium">
            {entry.counterparty.name ?? <Hash value={entry.counterparty.address} />}
            <Folded>
              {entry.kindLabel}, {formatDate(entry.at)}
            </Folded>
          </td>
          <td className={FOLDS}>
            {entry.kindLabel}
            {(entry.reference ?? entry.details) && (
              <span className="block text-muted">
                {[entry.reference, entry.details].filter(Boolean).join(' · ')}
              </span>
            )}
          </td>
          <MoneyCell micro={entry.amount} currency={entry.currency} sign />
          <td className="text-right">{entry.receiptId && <Stamped receiptId={entry.receiptId} short />}</td>
        </tr>
      ))}
    </Table>
  ) : (
    <Empty title="No movements yet">What comes in and goes out appears here.</Empty>
  );

const ROLE_WORDS = {
  buyer: 'You pay',
  seller: 'You deliver to',
  arbiter: 'You decide for',
  inspector: 'You inspect for',
} as const;

/** What a deal waits for the reader to do. */
export function moveText({ kind, title, until }: DealSummary['yourMove'][number]): string {
  const by = until ? formatDateTime(until) : '';
  const texts: Record<typeof kind, string> = {
    agree: `Waits for your agreement until ${by}`,
    deposit: `${title}: waits for your deposit`,
    review: `${title}: handed in, have a look until ${by}`,
    changes: `${title}: changes are asked for until ${by}`,
    late: `${title}: not handed in on time`,
    offer: `${title}: you got an offer to split it`,
    answer: `${title}: in dispute, tell the arbiter your side`,
    decide: `${title}: in dispute, decide until ${by}`,
  };
  return texts[kind];
}

export const DealTable = ({ deals }: { deals: DealSummary[] }) => (
  <Table caption="Escrow deals" head={['Deal', '~With', '~Milestones', '~>In escrow', '>Total', 'Status']}>
    {deals.map((deal) => (
      <tr key={deal.id} className="relative hover:bg-sunken/50">
        <td className="sm:min-w-48">
          <Link to={`/app/escrow/${deal.id}`} className="font-medium after:absolute after:inset-0">
            {deal.title}
          </Link>
          <Folded>{deal.partner}</Folded>
          <span className="block text-muted max-sm:hidden">
            <span className="serial">{deal.reference}</span>, {formatDate(deal.createdAt)}
          </span>
        </td>
        <td className={FOLDS}>
          <span className="block text-muted">{ROLE_WORDS[deal.role]}</span>
          {deal.partner}
        </td>
        <td className={cn('whitespace-nowrap', FOLDS)}>
          {deal.milestonesDone} of {deal.milestoneCount} settled
        </td>
        <MoneyCell micro={deal.inEscrow} currency={deal.currency} folds />
        <MoneyCell micro={deal.amount} currency={deal.currency} />
        <td>
          <span className="flex flex-wrap gap-1.5">
            {deal.yourMove.length > 0 ? (
              <Badge tone="warn">Your move</Badge>
            ) : (
              <Status of={DEAL_STATUSES} code={deal.status} />
            )}
            {deal.disputed && <Badge tone="stop">In dispute</Badge>}
          </span>
        </td>
      </tr>
    ))}
  </Table>
);

export const TradesTable = ({ trades, provider = true }: { trades: Trades; provider?: boolean }) =>
  trades.length ? (
    <Table
      caption="Conversions"
      head={[
        '~Date',
        '~For',
        '>Sold',
        '>Bought',
        '~>Off the reference rate',
        ...(provider ? ['~Provider'] : []),
      ]}
    >
      {trades.map((trade) => (
        <tr key={trade.id}>
          <td className={cn('whitespace-nowrap', FOLDS)}>{formatDateTime(trade.at)}</td>
          <td className={cn('first-letter:uppercase', FOLDS)}>{trade.reason}</td>
          <MoneyCell micro={trade.sell.amount} currency={trade.sell.currency}>
            <Folded>{formatDate(trade.at)}</Folded>
          </MoneyCell>
          <MoneyCell micro={trade.buy.amount} currency={trade.buy.currency}>
            <Folded>{percent(trade.spreadBps)} off the rate</Folded>
          </MoneyCell>
          <td className={cn('figures text-right', FOLDS)}>{percent(trade.spreadBps)}</td>
          {provider && <td className={FOLDS}>{trade.provider ?? '–'}</td>}
        </tr>
      ))}
    </Table>
  ) : (
    <Empty title="No conversions yet" />
  );

/** What happened to one thing, newest first, with the block that seals each entry. */
/** Who did it. Entries never name a company, so where it matters they say which side it was. */
const signedBy = ({ person, data }: RecordEntry) =>
  typeof data.side === 'string' ? `the ${data.side}` : person;

export const HistoryList = ({
  entries,
  references = false,
}: {
  entries: RecordEntry[];
  /** Where entries are about many different things, each one names its own. */
  references?: boolean;
}) => (
  <ol className="space-y-3.5 border-l border-line pl-5 text-sm">
    {entries.map((entry) => (
      <li key={entry.id} className="relative">
        <span
          className={cn(
            'absolute top-1.5 -left-[1.5625rem] size-2.5 rounded-full ring-2 ring-surface',
            entry.anchor ? 'bg-stamp' : 'bg-line',
          )}
          aria-hidden
        />
        <p className="font-medium">
          {entry.label}
          {typeof entry.data.milestone === 'number' && `, milestone ${entry.data.milestone}`}
          {signedBy(entry) && <span className="font-normal text-muted"> by {signedBy(entry)}</span>}
          {references && typeof entry.data.reference === 'string' && (
            <span className="serial ml-2 font-normal text-muted">{entry.data.reference}</span>
          )}
        </p>
        {typeof entry.data.reason === 'string' && <p>{entry.data.reason}</p>}
        <p className="text-muted">
          <span title={formatDateTime(entry.at)}>{fromNow(entry.at)}</span>
          {entry.anchor?.blockNumber ? `, sealed in block ${entry.anchor.blockNumber}` : ', not sealed yet'}
        </p>
      </li>
    ))}
  </ol>
);

export const PAGE = 50;

/** Newer and older, for lists that arrive in pages. Hidden while everything fits on one. */
export const Pager = ({
  page,
  onPage,
  rows,
}: {
  page: number;
  onPage: (page: number) => void;
  rows: number;
}) =>
  (page > 0 || rows === PAGE) && (
    <div className="flex items-center justify-between gap-4 border-t border-line px-5 py-3 text-sm">
      <Button size="sm" variant="secondary" disabled={!page} onClick={() => onPage(page - 1)}>
        Newer
      </Button>
      <span className="text-muted">Page {page + 1}</span>
      <Button size="sm" variant="secondary" disabled={rows < PAGE} onClick={() => onPage(page + 1)}>
        Older
      </Button>
    </div>
  );
