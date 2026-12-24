import type { Home } from '@payvoy/api/contract';
import { useMemo } from 'react';
import { BarList, Columns } from '../../components/charts';
import { Row } from '../../components/lists';
import { Address, Hash, Money, MoneyList } from '../../components/money';
import { Badge, Button, Empty, Facts, Figure, Notice, PageHeader, Panel } from '../../components/ui';
import { api } from '../../lib/api';
import { useAction } from '../../lib/data';
import {
  count,
  countryName,
  formatDate,
  formatDateTime,
  formatDay,
  fromNow,
  plural,
  shortAmount,
} from '../../lib/format';

type OperatorData = Extract<Home, { kind: 'operator' }>;

/** Totals per week, Monday to Sunday, for the last thirteen weeks: also those in which nothing happened. */
function weekly(days: OperatorData['volume']) {
  const monday = new Date();
  monday.setHours(12, 0, 0, 0);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  return Array.from({ length: 13 }, (_, index) => {
    const start = new Date(monday);
    start.setDate(start.getDate() - 7 * (12 - index));
    const end = new Date(start);
    end.setDate(end.getDate() + 6);
    const [from, to] = [start, end].map((day) => day.toLocaleDateString('sv')) as [string, string];
    const inside = days.filter(({ day }) => day >= from && day <= to);
    return {
      key: from,
      title: `Week of ${formatDate(from)}, ${plural(
        inside.reduce((sum, entry) => sum + entry.count, 0),
        'payment',
      )}`,
      short: formatDay(from),
      values: [inside.reduce((sum, entry) => sum + entry.usd, 0) / 1e6],
    };
  });
}

export function OperatorHome({ data }: { data: OperatorData }) {
  const { totals, queues, volume, currencies, corridors, feeBalance, system } = data;
  const weeks = useMemo(() => weekly(volume), [volume]);
  const run = useAction(() => api('/v1/platform/keeper', { method: 'POST' }), {
    done: 'Went through everything once.',
  });
  const waiting = queues.review + queues.hits;
  const { last } = system.keeper;
  const problems = Object.entries(last?.errors ?? {});
  return (
    <>
      <PageHeader
        title={waiting ? `${plural(waiting, 'case')} to look at` : 'Nothing waits for you'}
        description="Payvoy as its operator sees it: amounts and countries, but not what customers pay for."
      />
      {problems.length > 0 && (
        <Notice tone="stop" className="mb-6" title="The last automatic run had problems">
          {problems.map(([task, error]) => (
            <p key={task}>
              {task}: {error}
            </p>
          ))}
        </Notice>
      )}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,8fr)_minmax(0,5fr)] lg:items-start">
        <div className="min-w-0 space-y-6">
          <Panel>
            <div className="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4">
              <Figure
                label="Paid in 30 days"
                value={shortAmount(totals.last30)}
                note={`USD, ${shortAmount(totals.usd)} in all`}
              />
              <Figure
                label="Payments"
                value={count(totals.payments)}
                note={`${count(totals.invoices)} invoices`}
              />
              <Figure
                label="Customers"
                value={count(totals.companies + totals.people)}
                note={`in ${totals.countries} countries`}
              />
              <Figure label="In escrow" value={shortAmount(totals.escrow)} note="USD, held by the contract" />
            </div>
          </Panel>
          <Panel title="Volume per week" description="All payments, in USD at the rate of the day.">
            <Columns
              label="Volume per week in USD"
              unit="USD"
              series={[{ name: 'Paid', color: 'in' }]}
              rows={weeks}
              labelEvery={3}
            />
          </Panel>
          <div className="grid gap-6 sm:grid-cols-2">
            <Panel title="From where to where" description="In USD.">
              <BarList
                label="Volume by pair of countries"
                rows={corridors.slice(0, 6).map((entry) => ({
                  key: entry.from + entry.to,
                  name: `${countryName(entry.from)} to ${countryName(entry.to)}`,
                  value: entry.usd,
                  text: shortAmount(entry.usd),
                }))}
              />
            </Panel>
            <Panel title="In which currency" description="In USD.">
              <BarList
                label="Volume by currency"
                rows={currencies.map((entry) => ({
                  key: entry.currency,
                  name: entry.currency,
                  note: plural(entry.count, 'payment'),
                  value: entry.usd,
                  text: shortAmount(entry.usd),
                }))}
              />
            </Panel>
          </div>
        </div>
        <div className="min-w-0 space-y-6">
          <Panel title="To do" flush>
            {waiting ? (
              <ul className="divide-y divide-line border-t border-line">
                {queues.review > 0 && (
                  <Row
                    to="/app/organisations"
                    title={plural(queues.review, 'sign-up')}
                    note="Release them, or not"
                    action="Look"
                  />
                )}
                {queues.hits > 0 && (
                  <Row
                    to="/app/screening"
                    title={plural(queues.hits, 'screening match', 'screening matches')}
                    note="A name looks like one on a list"
                    action="Decide"
                  />
                )}
              </ul>
            ) : (
              <Empty title="All done" />
            )}
          </Panel>
          <Panel
            title="System"
            actions={
              <Button size="sm" variant="secondary" onClick={() => run.mutate()} loading={run.isPending}>
                Run now
              </Button>
            }
          >
            <Facts
              items={[
                ['Chain', `${system.network}, no. ${system.chainId}`],
                [
                  'Blocks read',
                  system.indexed >= system.block ? (
                    <>
                      {count(system.indexed)} <Badge tone="ok">Up to date</Badge>
                    </>
                  ) : (
                    `${count(system.indexed)} of ${count(system.block)}`
                  ),
                ],
                [
                  'Automatic run',
                  last
                    ? `${fromNow(last.at)}, took ${count(last.millis)} ms`
                    : 'not since the server started',
                ],
                ['Orders stuck', count(queues.stuck)],
                ['Payments being passed on', count(queues.collecting)],
                ['Payouts held back by screening', count(queues.held)],
                [
                  'Record on the chain',
                  system.lastAnchor
                    ? `up to entry ${count(system.lastAnchor.lastSeq)}, ${formatDateTime(system.lastAnchor.createdAt)}`
                    : 'not yet',
                ],
              ]}
            />
          </Panel>
          <Panel
            title="Fees earned"
            description={`${shortAmount(totals.fees)} USD in all. In the fee account now:`}
          >
            <MoneyList amounts={feeBalance} />
          </Panel>
          <Panel title="Contracts">
            <Facts
              items={[
                ...Object.entries(system.contracts).map(
                  ([name, address]): [React.ReactNode, React.ReactNode] => [
                    <span className="inline-block first-letter:uppercase">{name}</span>,
                    <Hash value={address} />,
                  ],
                ),
                ['Sends the transactions', <Address value={system.operator} />],
              ]}
            />
          </Panel>
          <Panel title="Converted for customers">
            <Money micro={totals.converted} currency="USD" className="text-xl font-semibold" />
          </Panel>
        </div>
      </div>
    </>
  );
}
