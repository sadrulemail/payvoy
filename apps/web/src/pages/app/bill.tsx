import type { Bill, BillDetail, Payees } from '@payvoy/api/contract';
import { BILL_STATUSES } from '@payvoy/core';
import { Send } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { Found } from '../../components/checks';
import { InvoiceView } from '../../components/document';
import { FormDialog } from '../../components/forms';
import { Address, BigMoney, Money, Stamped } from '../../components/money';
import { AddPayee } from '../../components/payees';
import {
  Badge,
  Button,
  Facts,
  Field,
  LinkButton,
  Load,
  Notice,
  PageHeader,
  Panel,
  Select,
  Status,
} from '../../components/ui';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useAction, useApi } from '../../lib/data';
import { countryName, formatDate } from '../../lib/format';

const SOURCES: Record<string, string> = {
  payvoy: 'Issued on Payvoy',
  ubl: 'E-invoice (UBL)',
  pain001: 'Payment file (pain.001)',
  manual: 'Typed in, or from a spreadsheet',
  api: 'API',
};

export default function BillPage() {
  const { id } = useParams();
  const bill = useApi<BillDetail>(`/v1/bills/${id}`, { refetchMs: 15_000 });
  return <Load query={bill}>{(data) => <View bill={data} />}</Load>;
}

function View({ bill }: { bill: BillDetail }) {
  const { canWrite } = useAuth();
  const [dialog, setDialog] = useState<'link' | 'add' | null>(null);
  const payees = useApi<Payees>(dialog === 'link' ? '/v1/payees' : null).data ?? [];
  const open = bill.status === 'open';
  const putAside = useAction(
    () => api<Bill>(`/v1/bills/${bill.id}`, { method: 'PATCH', body: { dismissed: open } }),
    { done: open ? 'Put aside.' : 'Back on the list.' },
  );
  const { supplier } = bill;
  const less = bill.dueNow < bill.amount && bill.status !== 'paid';

  return (
    <>
      <PageHeader
        back={{ to: '/app/bills', label: 'Bills' }}
        title={`${bill.number} from ${supplier.name}`}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <Status of={BILL_STATUSES} code={bill.status} />
            {bill.overdue && <Badge tone="stop">Overdue</Badge>}
            <span>due {formatDate(bill.dueOn)}</span>
          </span>
        }
        actions={
          canWrite && (
            <>
              {(open || bill.status === 'dismissed') && (
                <Button variant="ghost" loading={putAside.isPending} onClick={() => putAside.mutate()}>
                  {open ? 'Put aside' : 'Take back'}
                </Button>
              )}
              {open && supplier.address && (
                <LinkButton to={`/app/pay?bill=${bill.id}`}>
                  <Send className="size-4" aria-hidden /> Pay
                </LinkButton>
              )}
            </>
          )
        }
      />
      {bill.status !== 'paid' && <Found texts={bill.warnings} />}
      {open && !supplier.address && (
        <Notice className="mb-6" title="Where should the money go?">
          <p>The bill does not name an address.</p>
          {canWrite && (
            <div className="mt-3 flex flex-wrap gap-2">
              <Button size="sm" onClick={() => setDialog('link')}>
                Choose from the address book
              </Button>
              <Button size="sm" variant="secondary" onClick={() => setDialog('add')}>
                Add a payee
              </Button>
            </div>
          )}
        </Notice>
      )}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,8fr)_minmax(0,5fr)] lg:items-start">
        {bill.document ? (
          <Panel>
            <InvoiceView document={bill.document} />
          </Panel>
        ) : (
          <Panel title="Bill">
            <Facts
              items={[
                ['Number', bill.number],
                ['From', `${supplier.name}${supplier.country ? `, ${countryName(supplier.country)}` : ''}`],
                ['Date', formatDate(bill.issuedOn)],
                ['Due', formatDate(bill.dueOn)],
                ['Amount', <Money micro={bill.amount} currency={bill.currency} />],
              ]}
            />
          </Panel>
        )}
        <div className="space-y-6">
          <Panel title={bill.status === 'paid' ? 'Paid' : 'To pay'}>
            <BigMoney micro={bill.status === 'paid' ? bill.paid : bill.dueNow} currency={bill.currency} />
            {less && (
              <p className="mt-1 text-sm text-muted">
                Instead of <Money micro={bill.amount} currency={bill.currency} />, after a discount or a part
                payment.
              </p>
            )}
            <Facts
              className="mt-4 border-t border-line pt-4"
              items={[
                supplier.address ? ['Goes to', <Address value={supplier.address} full />] : null,
                bill.payeeId
                  ? [
                      'Payee',
                      <Link to={`/app/payees/${bill.payeeId}`} className="prose-link">
                        {bill.payeeKnown ? 'In the address book' : 'Added, but not known yet'}
                      </Link>,
                    ]
                  : supplier.address && ['Payee', 'Not in the address book'],
                bill.paidAt && ['Paid', formatDate(bill.paidAt)],
                bill.receiptId && ['Receipt', <Stamped receiptId={bill.receiptId}>See the stamp</Stamped>],
                bill.orderId && [
                  'Order',
                  <Link to={`/app/approvals/${bill.orderId}`} className="prose-link">
                    Open
                  </Link>,
                ],
                ['Came in as', SOURCES[bill.source]],
              ]}
            />
            {bill.invoiceId && bill.status !== 'paid' && (
              <p className="mt-4 text-sm text-muted">
                This invoice is registered on the chain. The contract takes no more than what is still due, so
                it cannot be paid twice.
              </p>
            )}
          </Panel>
        </div>
      </div>

      <FormDialog
        open={dialog === 'link'}
        onClose={() => setDialog(null)}
        title="Who is this bill from?"
        submit="Use this payee"
        done="Saved."
        action={({ payeeId }) => api<Bill>(`/v1/bills/${bill.id}`, { method: 'PATCH', body: { payeeId } })}
      >
        <Field label="Payee">
          {(props) => (
            <Select {...props} name="payeeId" required defaultValue="">
              <option value="">Choose</option>
              {payees.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </FormDialog>
      <AddPayee
        open={dialog === 'add'}
        onClose={() => setDialog(null)}
        start={{ name: supplier.name, country: supplier.country, currency: bill.currency }}
      />
    </>
  );
}
