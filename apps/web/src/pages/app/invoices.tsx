import type { Invoices } from '@payvoy/api/contract';
import { formatAmount, INVOICE_STATUSES } from '@payvoy/core';
import { FilePlus } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { PAGE, Pager } from '../../components/lists';
import { MoneyCell, MoneyList } from '../../components/money';
import {
  cn,
  Empty,
  Folded,
  FOLDS,
  LinkButton,
  Load,
  PageHeader,
  Panel,
  Status,
  Table,
  Tabs,
} from '../../components/ui';
import { withQuery } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useApi } from '../../lib/data';
import { formatDate, sumByCurrency } from '../../lib/format';

type View = 'all' | 'unpaid' | 'overdue' | 'paid' | 'cancelled';
const VIEWS: { id: View; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'unpaid', label: 'Unpaid' },
  { id: 'overdue', label: 'Overdue' },
  { id: 'paid', label: 'Paid' },
  { id: 'cancelled', label: 'Cancelled' },
];

export default function InvoicesPage() {
  const [params, setParams] = useSearchParams();
  const view = VIEWS.find(({ id }) => id === params.get('status'))?.id ?? 'all';
  const [page, setPage] = useState(0);
  const invoices = useApi<Invoices>(
    withQuery('/v1/invoices', {
      status: view === 'all' ? undefined : view,
      limit: PAGE,
      offset: page * PAGE,
    }),
    { keep: true, refetchMs: 30_000 },
  );
  const { canWrite } = useAuth();
  const owed = (rows: Invoices) =>
    sumByCurrency(rows.map((row) => ({ ...row, amount: row.amount - row.paid })));
  return (
    <>
      <PageHeader
        title="Invoices"
        description="Each invoice has a payment address of its own, so money that arrives is matched by itself."
        actions={
          canWrite && (
            <LinkButton to="/app/invoices/new">
              <FilePlus className="size-4" aria-hidden /> New invoice
            </LinkButton>
          )
        }
      />
      <Tabs<View>
        label="Which invoices"
        value={view}
        onChange={(id) => {
          setPage(0);
          setParams(id === 'all' ? {} : { status: id }, { replace: true });
        }}
        tabs={VIEWS}
      />
      <Load query={invoices}>
        {(rows) => (
          <>
            {['unpaid', 'overdue'].includes(view) && rows.length > 0 && (
              <div className="mb-5">
                <p className="mb-1 text-sm text-muted">Still to come</p>
                <MoneyList amounts={owed(rows)} />
              </div>
            )}
            <Panel flush>
              {rows.length ? (
                <Table
                  caption="Invoices"
                  head={['Invoice', '~Customer', '~Issued', '~Due', '>Amount', '~Status']}
                >
                  {rows.map((invoice) => (
                    <tr key={invoice.id}>
                      <td className="whitespace-nowrap">
                        <Link
                          to={`/app/invoices/${invoice.id}`}
                          className="serial font-medium hover:underline"
                        >
                          {invoice.number}
                        </Link>
                        <Folded>
                          <span className="block whitespace-normal">{invoice.customer.name}</span>
                          <span className="mb-1.5 block">due {formatDate(invoice.dueOn)}</span>
                          <Status of={INVOICE_STATUSES} code={invoice.status} />
                        </Folded>
                      </td>
                      <td className={cn('min-w-44', FOLDS)}>{invoice.customer.name}</td>
                      <td className={cn('whitespace-nowrap', FOLDS)}>{formatDate(invoice.issuedOn)}</td>
                      <td className={cn('whitespace-nowrap', FOLDS)}>{formatDate(invoice.dueOn)}</td>
                      <MoneyCell micro={invoice.amount} currency={invoice.currency}>
                        {invoice.paid > 0 && invoice.status !== 'paid' && (
                          <span className="block font-normal text-muted">
                            {formatAmount(invoice.paid)} has arrived
                          </span>
                        )}
                      </MoneyCell>
                      <td className={FOLDS}>
                        <Status of={INVOICE_STATUSES} code={invoice.status} />
                      </td>
                    </tr>
                  ))}
                </Table>
              ) : (
                <Empty title={view === 'all' ? 'No invoices yet' : 'Nothing here'}>
                  {view === 'all'
                    ? 'Write the first one. Your customer needs no account to pay it.'
                    : 'No invoice has this status right now.'}
                </Empty>
              )}
            </Panel>
            <Pager page={page} onPage={setPage} rows={rows.length} />
          </>
        )}
      </Load>
    </>
  );
}
