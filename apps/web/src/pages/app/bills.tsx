import type { Bill, BillFile, Bills, ImportedBills, PaidBills, Payees } from '@payvoy/api/contract';
import { BILL_STATUSES, formatAmount, type Currency } from '@payvoy/core';
import { FilePlus, FileUp } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { LookClosely } from '../../components/checks';
import { FileDrop, Samples } from '../../components/files';
import { CountrySelect, FormDialog, FormError, MoneyField } from '../../components/forms';
import { FundingFields, useFunding } from '../../components/funding';
import { MoneyCell, MoneyList } from '../../components/money';
import { Findings } from '../../components/payees';
import {
  Badge,
  Button,
  cn,
  Dialog,
  Empty,
  Field,
  Folded,
  FOLDS,
  Input,
  Load,
  PageHeader,
  Panel,
  Select,
  Status,
  Table,
  Tabs,
} from '../../components/ui';
import { api, withQuery } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useAction, useApi, useMeta } from '../../lib/data';
import { formatDate, plural, sumByCurrency, today } from '../../lib/format';

type View = 'unpaid' | 'paid' | 'dismissed';

export default function BillsPage() {
  const [params, setParams] = useSearchParams();
  const view = (params.get('view') ?? 'unpaid') as View;
  const bills = useApi<Bills>(withQuery('/v1/bills', { status: view }), { keep: true, refetchMs: 30_000 });
  const { canWrite } = useAuth();
  const [picked, setPicked] = useState<string[]>([]);
  const [dialog, setDialog] = useState<'add' | 'import' | 'pay' | null>(null);
  const close = () => setDialog(null);
  const payable = (bill: Bill) => bill.status === 'open' && !!bill.supplier.address;
  const chosen = bills.data?.filter((bill) => picked.includes(bill.id) && payable(bill)) ?? [];
  const pick = view === 'unpaid' && canWrite;

  return (
    <>
      <PageHeader
        title="Bills"
        description="Invoices from suppliers on Payvoy arrive here by themselves. Others you import or type in."
        actions={
          canWrite && (
            <>
              <Button variant="secondary" onClick={() => setDialog('import')}>
                <FileUp className="size-4" aria-hidden /> Import
              </Button>
              <Button variant="secondary" onClick={() => setDialog('add')}>
                <FilePlus className="size-4" aria-hidden /> Type in
              </Button>
            </>
          )
        }
      />
      <Tabs<View>
        label="Which bills"
        value={view}
        onChange={(id) => {
          setPicked([]);
          setParams(id === 'unpaid' ? {} : { view: id }, { replace: true });
        }}
        tabs={[
          { id: 'unpaid', label: 'To pay' },
          { id: 'paid', label: 'Paid' },
          { id: 'dismissed', label: 'Put aside' },
        ]}
      />
      <Load query={bills}>
        {(rows) => (
          <>
            <Panel flush>
              {rows.length ? (
                <Table
                  caption="Bills"
                  head={[
                    ...(pick ? [<span className="sr-only">Pick</span>] : []),
                    'From',
                    view === 'paid' ? '~Paid' : '~Due',
                    '>Amount',
                    '~Status',
                  ]}
                >
                  {rows.map((bill) => (
                    <tr key={bill.id} className="hover:bg-sunken/50">
                      {pick && (
                        <td className="w-10">
                          <input
                            type="checkbox"
                            className="size-4 accent-ink"
                            aria-label={`Pick ${bill.number} from ${bill.supplier.name}`}
                            disabled={!payable(bill)}
                            checked={picked.includes(bill.id)}
                            onChange={({ target }) =>
                              setPicked(
                                target.checked ? [...picked, bill.id] : picked.filter((id) => id !== bill.id),
                              )
                            }
                          />
                        </td>
                      )}
                      <td className="sm:min-w-52">
                        <Link to={`/app/bills/${bill.id}`} className="font-medium hover:underline">
                          {bill.supplier.name}
                        </Link>
                        <span className="block text-muted">{bill.number}</span>
                        <Folded>
                          <span className="mb-1.5 block">
                            {bill.paidAt
                              ? `paid ${formatDate(bill.paidAt)}`
                              : `due ${formatDate(bill.dueOn)}`}
                          </span>
                          <State bill={bill} />
                        </Folded>
                        {bill.status !== 'paid' && <LookClosely found={bill.warnings} />}
                      </td>
                      <td className={cn('whitespace-nowrap', FOLDS)}>
                        {formatDate(view === 'paid' && bill.paidAt ? bill.paidAt : bill.dueOn)}
                      </td>
                      <MoneyCell
                        micro={bill.status === 'paid' ? bill.paid : bill.dueNow}
                        currency={bill.currency}
                      >
                        {bill.dueNow < bill.amount && bill.status !== 'paid' && (
                          <span className="block font-normal text-muted">of {formatAmount(bill.amount)}</span>
                        )}
                      </MoneyCell>
                      <td className={FOLDS}>
                        <State bill={bill} />
                      </td>
                    </tr>
                  ))}
                </Table>
              ) : (
                <Empty title={view === 'unpaid' ? 'No bills to pay' : 'None'}>
                  {view === 'unpaid' &&
                    'Import an e-invoice, or a payment file from your accounting software.'}
                </Empty>
              )}
            </Panel>
            {pick && rows.some(payable) && (
              <div className="sticky bottom-4 mt-6 flex flex-wrap items-center gap-x-5 gap-y-3 rounded-lg border border-line bg-surface px-5 py-3.5 shadow-lg">
                <Button disabled={!chosen.length} onClick={() => setDialog('pay')}>
                  {chosen.length ? `Pay ${plural(chosen.length, 'bill')}` : 'Pay the picked bills'}
                </Button>
                {chosen.length ? (
                  <MoneyList
                    amounts={sumByCurrency(chosen.map((bill) => ({ ...bill, amount: bill.dueNow })))}
                  />
                ) : (
                  <p className="text-sm text-muted">
                    Pick several, in any currency: they go out with one approval.
                  </p>
                )}
              </div>
            )}
          </>
        )}
      </Load>
      <PayDialog
        key={chosen.map(({ id }) => id).join()}
        open={dialog === 'pay'}
        onClose={close}
        bills={chosen}
      />
      <ImportDialog open={dialog === 'import'} onClose={close} />
      <AddDialog open={dialog === 'add'} onClose={close} />
    </>
  );
}

const State = ({ bill }: { bill: Bill }) => (
  <span className="flex flex-wrap gap-1.5">
    <Status of={BILL_STATUSES} code={bill.status} />
    {bill.overdue && <Badge tone="stop">Overdue</Badge>}
    {bill.status === 'open' && !bill.supplier.address && <Badge>No address yet</Badge>}
  </span>
);

function PayDialog({ open, onClose, bills }: { open: boolean; onClose: () => void; bills: Bill[] }) {
  const navigate = useNavigate();
  const [{ funding, useBalances, payOn }, setFunding] = useFunding();
  const warned = bills.filter((bill) => bill.warnings.length);
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title={`Pay ${plural(bills.length, 'bill')}`}
      submit="Prepare the payment"
      done="Prepared. Nothing has moved yet."
      action={() =>
        api<PaidBills>('/v1/bills/pay', {
          body: {
            billIds: bills.map(({ id }) => id),
            funding: funding ?? undefined,
            useBalances,
            executeOn: payOn,
          },
        })
      }
      onDone={(paid) => {
        // Several bills become a pay run; its order is where people approve.
        const order = 'order' in paid ? paid.order?.id : paid.id;
        void navigate(order ? `/app/approvals/${order}` : `/app/runs/${paid.id}`);
      }}
    >
      <ul className="max-h-52 divide-y divide-line overflow-y-auto rounded-md border border-line text-sm">
        {bills.map((bill) => (
          <li key={bill.id} className="flex justify-between gap-4 px-4 py-2">
            <span>
              {bill.supplier.name} <span className="text-muted">{bill.number}</span>
            </span>
            <MoneyList amounts={[{ ...bill, amount: bill.dueNow }]} />
          </li>
        ))}
      </ul>
      <Findings
        warnings={warned.flatMap((bill) => bill.warnings.map((text) => `${bill.number}: ${text}`))}
        className="rounded-md bg-brand-soft px-4 py-3 text-on-brand-soft"
      />
      <FundingFields
        value={{ funding, useBalances, payOn }}
        onChange={setFunding}
        several={bills.length > 1}
      />
    </FormDialog>
  );
}

const KINDS = {
  ubl: 'e-invoice',
  pain001: 'payment file',
  manual: 'spreadsheet',
  payvoy: 'Payvoy',
  api: 'API',
};

function ImportDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [content, setContent] = useState<string | null>(null);
  const read = useAction(
    (text: string) => api<BillFile>('/v1/bills/read-file', { body: { content: text } }),
    {
      quiet: true,
    },
  );
  const save = useAction(() => api<ImportedBills>('/v1/bills/import', { body: { content } }), {
    quiet: true,
    done: ({ imported, skipped }) =>
      `${plural(imported, 'bill')} saved${skipped ? `, ${skipped} left out` : ''}.`,
    onDone: () => finish(),
  });
  const finish = () => {
    setContent(null);
    read.reset();
    save.reset();
    onClose();
  };
  const rows = read.data ?? [];
  const usable = rows.filter((row) => !row.error).length;
  const sample = useMeta().data?.network.demo;
  return (
    <Dialog open={open} onClose={finish} title="Import bills" wide>
      <div className="space-y-5">
        <FileDrop
          label="E-invoice, payment file or spreadsheet"
          accept=".xml,.csv,text/xml,application/xml,text/csv"
          onText={(text) => {
            setContent(text);
            read.mutate(text);
          }}
          hint={
            <>
              E-invoices in UBL, as used in Peppol, payment files in ISO 20022 (pain.001), or CSV with the
              columns supplier, amount and currency.{' '}
              {sample && (
                <Samples
                  files={[
                    ['e-invoice.xml', 'e-invoice'],
                    ['bills-pain001.xml', 'payment file'],
                    ['bills.csv', 'spreadsheet'],
                  ]}
                />
              )}
            </>
          }
        />
        <FormError error={read.error} />
        {rows.length > 0 && (
          <div className="overflow-hidden rounded-md border border-line">
            <Table caption="In the file" head={['From', 'Due', '>Amount', 'Found']}>
              {rows.map((row, index) => (
                <tr key={index}>
                  <td className="min-w-40">
                    <span className="font-medium">{row.supplierName}</span>
                    <span className="block text-muted">
                      {row.number}, {KINDS[row.source]}
                    </span>
                  </td>
                  <td className="whitespace-nowrap">{formatDate(row.dueOn)}</td>
                  <MoneyCell micro={row.amount} currency={row.currency} />
                  <td className="min-w-52">
                    <Findings
                      problems={row.error ? [row.error] : []}
                      warnings={row.warnings}
                      facts={row.payeeId ? ['Payee is in your address book.'] : []}
                    />
                  </td>
                </tr>
              ))}
            </Table>
          </div>
        )}
        <FormError error={save.error} />
        <div className="flex justify-end gap-3">
          <Button variant="ghost" onClick={finish}>
            Cancel
          </Button>
          <Button disabled={!usable} loading={save.isPending || read.isPending} onClick={() => save.mutate()}>
            {usable ? `Save ${plural(usable, 'bill')}` : 'Save'}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function AddDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const payees = useApi<Payees>(open ? '/v1/payees' : null).data ?? [];
  const [payeeId, setPayeeId] = useState('');
  const [amount, setAmount] = useState<number | null>(null);
  const [currency, setCurrency] = useState<Currency>('EUR');
  const payee = payees.find(({ id }) => id === payeeId);
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title="Type in a bill"
      submit="Save"
      done="Saved."
      action={(form) =>
        api<Bill>('/v1/bills', {
          body: {
            supplierName: payee?.name ?? form.supplierName,
            supplierCountry: payee?.country ?? (form.supplierCountry || null),
            address: payee?.address ?? null,
            payeeId: payee?.id ?? null,
            number: form.number,
            currency,
            amount,
            issuedOn: form.issuedOn,
            dueOn: form.dueOn,
          },
        })
      }
      onDone={(bill) => {
        setAmount(null);
        void navigate(`/app/bills/${bill.id}`);
      }}
    >
      <Field label="From">
        {(props) => (
          <Select
            {...props}
            value={payeeId}
            onChange={(event) => {
              setPayeeId(event.target.value);
              const next = payees.find(({ id }) => id === event.target.value);
              if (next) setCurrency(next.currency);
            }}
          >
            <option value="">Somebody else</option>
            {payees.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {!payee && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name">
            {(props) => <Input {...props} name="supplierName" required minLength={2} maxLength={140} />}
          </Field>
          <Field label="Country">
            {(props) => <CountrySelect {...props} name="supplierCountry" none="Choose" required />}
          </Field>
        </div>
      )}
      <Field label="Number on the bill">
        {(props) => <Input {...props} name="number" required maxLength={60} />}
      </Field>
      <MoneyField
        label="Amount"
        amount={amount}
        onAmount={setAmount}
        currency={currency}
        onCurrency={setCurrency}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Date">
          {(props) => <Input {...props} type="date" name="issuedOn" required defaultValue={today()} />}
        </Field>
        <Field label="Due">
          {(props) => <Input {...props} type="date" name="dueOn" required defaultValue={today(30)} />}
        </Field>
      </div>
    </FormDialog>
  );
}
