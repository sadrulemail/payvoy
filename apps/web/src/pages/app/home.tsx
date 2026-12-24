import type { Home } from '@payvoy/api/contract';
import { CURRENCIES } from '@payvoy/core';
import { Check, FileOutput, Send } from 'lucide-react';
import { Link } from 'react-router';
import { Columns } from '../../components/charts';
import { LookClosely } from '../../components/checks';
import { Approvals, EntriesTable, moveText, OrderAmounts, Row } from '../../components/lists';
import { BigMoney, Money, MoneyList } from '../../components/money';
import { Receive } from '../../components/receive';
import { cn, Empty, LinkButton, Load, Notice, PageHeader, Panel } from '../../components/ui';
import { useAuth, useUser } from '../../lib/auth';
import { useApi } from '../../lib/data';
import { formatMonth, percent, plural } from '../../lib/format';
import { ArbiterHome } from './home-arbiter';
import { MakerHome } from './home-maker';
import { OpenAccount } from './home-open';
import { OperatorHome } from './home-operator';

type OpenedHome = Extract<Home, { opened: true }>;

export default function HomePage() {
  const home = useApi<Home>('/v1/home', { refetchMs: 30_000 });
  return (
    <Load query={home}>
      {(data) => {
        if (data.kind === 'operator') return <OperatorHome data={data} />;
        if (data.kind === 'maker') return <MakerHome desk={data.desk} />;
        if (data.kind === 'arbiter') return <ArbiterHome deals={data.deals} />;
        return data.opened ? <Dashboard data={data} /> : <OpenAccount organisation={data.organisation} />;
      }}
    </Load>
  );
}

function Dashboard({ data }: { data: OpenedHome }) {
  const user = useUser();
  const { canWrite } = useAuth();
  const { organisation, todo, cashflow, recent, yourKey } = data;
  const person = organisation.kind === 'person';
  const due = todo.bills.overdue + todo.bills.soon;
  const waiting =
    todo.approvals.yours +
    (due ? 1 : 0) +
    todo.deals.length +
    todo.runs.incomplete +
    (todo.invoices.overdue ? 1 : 0);

  return (
    <>
      <PageHeader
        title={
          user.role === 'viewer'
            ? organisation.name
            : waiting
              ? `${plural(waiting, 'thing')} ${waiting === 1 ? 'waits' : 'wait'} for you`
              : 'Nothing waits for you'
        }
        actions={
          canWrite && (
            <>
              <LinkButton to="/app/invoices/new" variant="secondary">
                <FileOutput className="size-4" aria-hidden /> New invoice
              </LinkButton>
              <LinkButton to="/app/pay">
                <Send className="size-4" aria-hidden /> {person ? 'Send money' : 'New payment'}
              </LinkButton>
            </>
          )
        }
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,8fr)_minmax(0,5fr)] lg:items-start">
        <div className="min-w-0 space-y-6">
          <Todo data={data} />
          {cashflow.months.some(({ incoming, outgoing }) => incoming + outgoing > 0) && (
            <Panel
              title="Money in and out"
              description={`Per month, in ${cashflow.currency} at the rate of the day. Exchanges between your own balances are left out.`}
            >
              <Columns
                label="Money in and out per month"
                unit={cashflow.currency}
                series={[
                  { name: 'In', color: 'in' },
                  { name: 'Out', color: 'out' },
                ]}
                rows={cashflow.months.map(({ month, incoming, outgoing }) => ({
                  key: month,
                  title: formatMonth(month),
                  short: formatMonth(month).slice(0, 3),
                  values: [incoming / 1e6, outgoing / 1e6],
                }))}
              />
            </Panel>
          )}
          <Panel
            title="Latest movements"
            flush
            actions={
              <LinkButton to="/app/records" size="sm" variant="ghost">
                All movements
              </LinkButton>
            }
          >
            <EntriesTable entries={recent} />
          </Panel>
        </div>
        <div className="min-w-0 space-y-6">
          <Balances data={data} />
          <Setup data={data} />
          {yourKey?.kind === 'hosted' &&
            data.setup.every(({ step, done }) => done || step === 'passkeys') && (
              <Notice title="Payvoy keeps your key">
                Approving is one click, but it means trusting this server. You can{' '}
                <Link to="/app/settings/team" className="prose-link">
                  make a passkey
                </Link>{' '}
                and hold the key yourself.
              </Notice>
            )}
        </div>
      </div>
    </>
  );
}

function Todo({ data: { todo } }: { data: OpenedHome }) {
  const { approvals, bills, invoices, deals, runs, keysBehind } = todo;
  const due = bills.overdue + bills.soon;
  const nothing =
    !approvals.first.length &&
    !due &&
    !invoices.overdue &&
    !deals.length &&
    !runs.drafts &&
    !runs.incomplete &&
    !keysBehind.length;
  return (
    <Panel
      title="To do"
      flush
      actions={
        approvals.all > approvals.first.length && (
          <LinkButton to="/app/approvals" size="sm" variant="ghost">
            All {approvals.all} open orders
          </LinkButton>
        )
      }
    >
      {nothing ? (
        <Empty title="All done">Bills, approvals and deals that need you appear here.</Empty>
      ) : (
        <ul className="divide-y divide-line border-t border-line">
          {approvals.first.map((order) => (
            <Row
              key={order.id}
              to={`/app/approvals/${order.id}`}
              title={order.title}
              note={
                order.canApprove ? (
                  <>
                    <Approvals given={order.approvals.given} needed={order.approvals.needed} />
                    <LookClosely found={order.warnings} />
                  </>
                ) : (
                  order.obstacle
                )
              }
              end={order.amounts.length > 0 && <OrderAmounts order={order} />}
              action={order.canApprove ? 'Look and approve' : 'Open'}
            />
          ))}
          {keysBehind.length > 0 && (
            <Row
              to="/app/settings/team"
              title={`${keysBehind.join(', ')}: the key still has its old rights`}
              note="Administrators did not approve the last change, so the contract goes by what was before."
              action="Team"
            />
          )}
          {runs.incomplete > 0 && (
            <Row
              to="/app/runs"
              title={`${plural(runs.incomplete, 'pay run')} with payments that did not go out`}
              note="See why, and try them again."
              action="Pay runs"
            />
          )}
          {due > 0 && (
            <Row
              to="/app/bills"
              title={`${plural(due, 'bill')} to pay`}
              note={[
                bills.overdue && `${bills.overdue} overdue`,
                bills.soon && `${bills.soon} due within a week`,
              ]
                .filter(Boolean)
                .join(', ')}
              end={<MoneyList amounts={bills.totals} />}
              action="Bills"
            />
          )}
          {deals.slice(0, 4).map(({ yourMove: [move, ...more], ...deal }) => (
            <Row
              key={deal.id}
              to={`/app/escrow/${deal.id}${move!.milestone === null ? '' : `#milestone-${move!.milestone + 1}`}`}
              title={deal.title}
              note={`${moveText(move!)}${more.length ? `, and ${more.length} more` : ''}. With ${deal.partner}.`}
              end={<Money micro={deal.amount} currency={deal.currency} />}
              action="Open the deal"
            />
          ))}
          {runs.drafts > 0 && (
            <Row
              to="/app/runs"
              title={`${plural(runs.drafts, 'pay run')} not sent for approval yet`}
              action="Pay runs"
            />
          )}
          {invoices.overdue > 0 && (
            <Row
              to="/app/invoices?status=overdue"
              title={`${plural(invoices.overdue, 'invoice')} overdue`}
              note="Your customers have not paid in time."
              end={<MoneyList amounts={invoices.totals} />}
              action="Invoices"
            />
          )}
        </ul>
      )}
    </Panel>
  );
}

function Balances({ data: { balances } }: { data: OpenedHome }) {
  const { accounts, rules, home, totalHome, totalUsd, account } = balances;
  const shown = accounts.filter(
    (entry) => entry.amount || entry.planned || rules.some((rule) => rule.currency === entry.currency),
  );
  return (
    <Panel
      title="Balances"
      actions={
        <>
          <LinkButton to="/app/convert" size="sm" variant="ghost">
            Convert
          </LinkButton>
          {account && <Receive account={account} home={home} />}
        </>
      }
    >
      <BigMoney micro={totalHome ?? totalUsd} currency={totalHome === null ? 'USD' : home} />
      <p className="mt-1 text-sm text-muted">Everything together, at today’s reference rates</p>
      <ul className="mt-5 divide-y divide-line border-t border-line">
        {shown.map((entry) => {
          const rule = rules.find(({ currency }) => currency === entry.currency);
          return (
            <li key={entry.currency} className="py-3 text-sm">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                <span>
                  <b>{entry.currency}</b>
                  <span className="ml-2 text-muted">{CURRENCIES[entry.currency].name}</span>
                </span>
                <Money
                  micro={entry.amount}
                  currency={entry.currency}
                  className="ml-auto text-base font-semibold"
                />
              </div>
              {(entry.planned > 0 || (entry.currency !== home && entry.amount > 0)) && (
                <p className="mt-0.5 flex justify-between gap-4 text-muted">
                  <span>
                    {entry.planned > 0 && (
                      <>
                        <Money micro={entry.planned} currency={entry.currency} /> approved, leaves soon
                      </>
                    )}
                  </span>
                  {entry.currency !== home && entry.inHome !== null && entry.amount > 0 && (
                    <span>
                      ≈ <Money micro={entry.inHome} currency={home} />
                    </span>
                  )}
                </p>
              )}
              {rule && (
                <p className="mt-0.5 text-muted">
                  {rule.keep ? (
                    <>
                      Above <Money micro={rule.keep} currency={rule.currency} />, turns into {rule.into}
                    </>
                  ) : (
                    `Turns into ${rule.into}`
                  )}{' '}
                  by itself, at most {percent(rule.maxSpreadBps)} off the rate
                </p>
              )}
            </li>
          );
        })}
      </ul>
      {!shown.length && <p className="mt-4 text-sm text-muted">The account is empty.</p>}
    </Panel>
  );
}

const STEPS: Record<string, { title: string; text: string; to: string }> = {
  money: { title: 'Put money in', text: 'Use “Add money” above.', to: '/app' },
  payees: {
    title: 'Add the first payee',
    text: 'Check the address once; it is known from then on.',
    to: '/app/payees',
  },
  team: {
    title: 'Invite a colleague',
    text: 'So that no payment rests on one person.',
    to: '/app/settings/team',
  },
  policy: {
    title: 'Set approval rules',
    text: 'How many people an amount needs.',
    to: '/app/settings/rules',
  },
  passkeys: {
    title: 'Hold your own keys',
    text: 'Replace keys kept by Payvoy with passkeys.',
    to: '/app/settings/team',
  },
};

function Setup({ data: { setup } }: { data: OpenedHome }) {
  const open = setup.filter(({ step, done }) => !done && step !== 'passkeys');
  if (!open.length) return null;
  return (
    <Panel title="Getting started">
      <ol className="space-y-3 text-sm">
        {setup.map(({ step, done }) => {
          const { title, text, to } = STEPS[step]!;
          return (
            <li key={step} className="flex gap-3">
              <span
                className={cn(
                  'mt-0.5 grid size-5 shrink-0 place-items-center rounded-full',
                  done ? 'bg-ok text-surface' : 'border-2 border-line',
                )}
              >
                {done && <Check className="size-3.5" aria-label="Done" />}
              </span>
              <span>
                {done ? (
                  <span className="text-muted">{title}</span>
                ) : (
                  <Link to={to} className="prose-link font-semibold">
                    {title}
                  </Link>
                )}
                {!done && <span className="block text-muted">{text}</span>}
              </span>
            </li>
          );
        })}
      </ol>
    </Panel>
  );
}
