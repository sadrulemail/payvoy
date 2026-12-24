import type { ApprovedMany, Home, Inbox, OrderList } from '@payvoy/api/contract';
import { ORDER_STATUSES } from '@payvoy/core';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { LookClosely } from '../../components/checks';
import { Approvals, OrderAmounts, PAGE, Pager } from '../../components/lists';
import {
  Button,
  cn,
  Empty,
  Folded,
  FOLDS,
  Load,
  Loading,
  Notice,
  PageHeader,
  Panel,
  Status,
  Table,
  Tabs,
} from '../../components/ui';
import { api, withQuery } from '../../lib/api';
import { useAction, useApi } from '../../lib/data';
import { formatDate, fromNow, plural, shortAmount } from '../../lib/format';

type View = 'mine' | 'open' | 'all';

export default function ApprovalsPage() {
  const [params, setParams] = useSearchParams();
  const view = (params.get('view') ?? 'mine') as View;
  const inbox = useApi<Inbox>('/v1/orders/inbox', { refetchMs: 15_000 });
  const mine = inbox.data?.filter((order) => order.canApprove).length;
  return (
    <>
      <PageHeader
        title="Approvals"
        description="Money leaves the account, and rules change, only after enough people signed. The contract counts the signatures itself."
      />
      <Tabs<View>
        label="Which orders"
        value={view}
        onChange={(id) => setParams(id === 'mine' ? {} : { view: id }, { replace: true })}
        tabs={[
          { id: 'mine', label: mine ? `For you (${mine})` : 'For you' },
          { id: 'open', label: 'All open' },
          { id: 'all', label: 'Everything' },
        ]}
      />
      {view === 'mine' ? (
        <Load query={inbox}>
          {(orders) => <ForYou orders={orders.filter((order) => order.canApprove)} />}
        </Load>
      ) : (
        <Orders key={view} status={view === 'open' ? 'open' : null} />
      )}
    </>
  );
}

function ForYou({ orders }: { orders: Inbox }) {
  const [picked, setPicked] = useState<string[]>([]);
  const chosen = orders.filter(({ id }) => picked.includes(id));
  // Payvoy can sign several at once only with keys it keeps. A passkey or wallet shows each order by itself.
  const home = useApi<Home>('/v1/home').data;
  const several = !!home && 'yourKey' in home && home.yourKey?.kind === 'hosted';
  const approve = useAction(
    () => api<ApprovedMany>('/v1/orders/approve', { body: { ids: chosen.map(({ id }) => id) } }),
    {
      done: ({ results }) => {
        const failed = results.filter(({ error }) => error);
        return failed.length ? null : `${plural(results.length, 'order')} approved.`;
      },
      onDone: () => setPicked([]),
    },
  );
  const problems = approve.data?.results.filter(({ error }) => error) ?? [];
  const value = chosen.reduce((sum, order) => sum + (order.valueUsd ?? 0), 0);

  return (
    <div className="space-y-6">
      {problems.length > 0 && (
        <Notice tone="stop" title={`${plural(problems.length, 'order')} could not be approved`}>
          {problems.map(({ id, error }) => (
            <p key={id}>{error}</p>
          ))}
        </Notice>
      )}
      <Panel flush>
        {orders.length ? (
          <Table
            caption="Orders waiting for you"
            head={[
              ...(several ? [<span className="sr-only">Pick</span>] : []),
              'Order',
              '~Prepared by',
              '~Approvals',
              '>At most',
              '~',
            ]}
          >
            {orders.map((order) => (
              <tr key={order.id}>
                {several && (
                  <td className="w-10">
                    <input
                      type="checkbox"
                      className="size-4 accent-ink"
                      aria-label={`Pick ${order.title}`}
                      title={order.warnings.length ? 'Open this one by itself' : undefined}
                      disabled={order.warnings.length > 0}
                      checked={picked.includes(order.id)}
                      onChange={({ target }) =>
                        setPicked(
                          target.checked ? [...picked, order.id] : picked.filter((id) => id !== order.id),
                        )
                      }
                    />
                  </td>
                )}
                <td className="sm:min-w-56">
                  <Link to={`/app/approvals/${order.id}`} className="font-medium hover:underline">
                    {order.title}
                  </Link>
                  <span className="block text-muted">
                    {order.kindLabel}
                    {order.note && `: ${order.note}`}
                  </span>
                  <Folded>
                    <Approvals given={order.approvals.given} needed={order.approvals.needed} />
                  </Folded>
                  <LookClosely found={order.warnings} />
                </td>
                <td className={cn('whitespace-nowrap', FOLDS)}>
                  {order.createdBy ?? 'Payvoy'}
                  <span className="block text-muted">{fromNow(order.createdAt)}</span>
                </td>
                <td className={FOLDS}>
                  <Approvals given={order.approvals.given} needed={order.approvals.needed} />
                </td>
                <td className="figures text-right">
                  <OrderAmounts order={order} />
                </td>
                <td className={cn('text-right', FOLDS)}>
                  <Link
                    to={`/app/approvals/${order.id}`}
                    className="prose-link font-semibold whitespace-nowrap"
                  >
                    Look
                  </Link>
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty title="Nothing waits for your approval">Orders that others prepare show up here.</Empty>
        )}
      </Panel>
      {several && orders.length > 1 && (
        <div className="flex flex-wrap items-center gap-4">
          <Button disabled={!chosen.length} loading={approve.isPending} onClick={() => approve.mutate()}>
            {chosen.length ? `Approve ${plural(chosen.length, 'order')}` : 'Approve the picked orders'}
          </Button>
          <p className="text-sm text-muted">
            {chosen.length
              ? value > 0 && `Worth about ${shortAmount(value)} USD together.`
              : 'Pick orders to approve several at once.'}
          </p>
        </div>
      )}
    </div>
  );
}

function Orders({ status }: { status: string | null }) {
  const [page, setPage] = useState(0);
  const orders = useApi<OrderList>(withQuery('/v1/orders', { status, limit: PAGE, offset: page * PAGE }), {
    refetchMs: 15_000,
    keep: true,
  });
  if (orders.isPending) return <Loading />;
  return (
    <Load query={orders}>
      {(rows) => (
        <Panel flush>
          {rows.length ? (
            <Table caption="Orders" head={['Order', '~Prepared', '~Approvals', '>At most', '~Status']}>
              {rows.map((order) => (
                <tr key={order.id} className="relative hover:bg-sunken/50">
                  <td className="sm:min-w-56">
                    <Link
                      to={`/app/approvals/${order.id}`}
                      className="font-medium after:absolute after:inset-0"
                    >
                      {order.title}
                    </Link>
                    <span className="block text-muted max-sm:hidden">
                      <span className="serial">{order.reference}</span>, {order.kindLabel}
                    </span>
                    <Folded>
                      <span className="mb-1.5 block">{formatDate(order.createdAt)}</span>
                      <Status of={ORDER_STATUSES} code={order.status} />
                    </Folded>
                  </td>
                  <td className={cn('whitespace-nowrap', FOLDS)}>
                    {formatDate(order.createdAt)}
                    <span className="block text-muted">{order.createdBy ?? 'Payvoy'}</span>
                  </td>
                  <td className={FOLDS}>
                    <Approvals given={order.approvals.given} needed={order.approvals.needed} />
                  </td>
                  <td className="figures text-right">
                    <OrderAmounts order={order} />
                  </td>
                  <td className={FOLDS}>
                    <Status of={ORDER_STATUSES} code={order.status} />
                  </td>
                </tr>
              ))}
            </Table>
          ) : (
            <Empty title={status ? 'No open orders' : 'No orders yet'} />
          )}
          <Pager page={page} onPage={setPage} rows={rows.length} />
        </Panel>
      )}
    </Load>
  );
}
