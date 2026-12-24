import type { Activity, Entries, Receipts, Statement, TravelRecords } from '@payvoy/api/contract';
import { CURRENCY_CODES, formatMoney, LEDGER_KINDS, type Currency } from '@payvoy/core';
import { Download, Printer } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { CheckList } from '../../components/checks';
import { Code } from '../../components/code';
import { CurrencySelect } from '../../components/forms';
import { EntriesTable, HistoryList, PAGE, Pager } from '../../components/lists';
import { Address, Hash, Money, MoneyCell, Stamped } from '../../components/money';
import {
  Badge,
  Button,
  cn,
  Dialog,
  Empty,
  Field,
  Figure,
  Folded,
  FOLDS,
  Input,
  Load,
  PageHeader,
  Panel,
  Select,
  Table,
  Tabs,
} from '../../components/ui';
import { download, withQuery } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useAction, useApi, useSettled } from '../../lib/data';
import { formatDate, formatDateTime, today } from '../../lib/format';

type View = 'movements' | 'statement' | 'receipts' | 'travel-rule' | 'activity';
const VIEWS: { id: View; label: string }[] = [
  { id: 'movements', label: 'Movements' },
  { id: 'statement', label: 'Statement' },
  { id: 'receipts', label: 'Receipts' },
  { id: 'travel-rule', label: 'Travel Rule' },
  { id: 'activity', label: 'Activity' },
];

/** The books: what an accountant, an auditor or a tax office asks for. */
export default function RecordsPage() {
  const navigate = useNavigate();
  const { view } = useParams();
  const { is } = useAuth();
  // An arbiter has no account, so there is no money to list.
  const tabs = is('company', 'person') ? VIEWS : VIEWS.filter(({ id }) => id === 'activity');
  const shown = tabs.find(({ id }) => id === view)?.id ?? tabs[0]!.id;
  return (
    <>
      <PageHeader title="Records" />
      {tabs.length > 1 && (
        <Tabs<View>
          label="Which records"
          value={shown}
          tabs={tabs}
          onChange={(id) => void navigate(id === 'movements' ? '/app/records' : `/app/records/${id}`)}
        />
      )}
      {shown === 'movements' && <Movements />}
      {shown === 'statement' && <StatementView />}
      {shown === 'receipts' && <ReceiptsView />}
      {shown === 'travel-rule' && <TravelRule />}
      {shown === 'activity' && <ActivityView />}
    </>
  );
}

const Save = ({ path, name, children }: { path: string; name: string; children: string }) => {
  const save = useAction(() => download(path, name), { done: 'Saved.' });
  return (
    <Button variant="secondary" size="sm" loading={save.isPending} onClick={() => save.mutate()}>
      <Download className="size-4" aria-hidden /> {children}
    </Button>
  );
};

function Movements() {
  const [filter, setFilter] = useState({ currency: '', kind: '', from: '', to: '', search: '' });
  const [page, setPage] = useState(0);
  const settled = useSettled(filter, 250);
  const entries = useApi<Entries>(
    withQuery('/v1/entries', { ...settled, limit: PAGE, offset: page * PAGE }),
    {
      keep: true,
    },
  );
  const change = (part: Partial<typeof filter>) => {
    setPage(0);
    setFilter({ ...filter, ...part });
  };
  return (
    <>
      <div className="mb-5 flex flex-wrap items-end gap-3">
        <Field label="Search" className="min-w-48 flex-1">
          {(props) => (
            <Input
              {...props}
              type="search"
              placeholder="Name, reference or address"
              value={filter.search}
              onChange={(event) => change({ search: event.target.value })}
            />
          )}
        </Field>
        <Field label="Currency" className="w-32">
          {(props) => (
            <Select
              {...props}
              value={filter.currency}
              onChange={(event) => change({ currency: event.target.value })}
            >
              <option value="">All</option>
              {CURRENCY_CODES.map((code) => (
                <option key={code}>{code}</option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Kind" className="w-44">
          {(props) => (
            <Select {...props} value={filter.kind} onChange={(event) => change({ kind: event.target.value })}>
              <option value="">All</option>
              {Object.entries(LEDGER_KINDS).map(([code, label]) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="From" className="w-40">
          {(props) => (
            <Input
              {...props}
              type="date"
              value={filter.from}
              onChange={(event) => change({ from: event.target.value })}
            />
          )}
        </Field>
        <Field label="To" className="w-40">
          {(props) => (
            <Input
              {...props}
              type="date"
              value={filter.to}
              onChange={(event) => change({ to: event.target.value })}
            />
          )}
        </Field>
        <Save path={withQuery('/v1/entries.csv', settled)} name="payvoy-movements.csv">
          Spreadsheet
        </Save>
      </div>
      <Load query={entries}>
        {(rows) => (
          <>
            <Panel flush>
              <EntriesTable entries={rows} />
            </Panel>
            <Pager page={page} onPage={setPage} rows={rows.length} />
          </>
        )}
      </Load>
    </>
  );
}

const monthStart = (month: string) => `${month}-01`;
const monthEnd = (month: string) => {
  const [year, number] = month.split('-').map(Number);
  return `${month}-${String(new Date(Date.UTC(year!, number!, 0)).getUTCDate()).padStart(2, '0')}`;
};

/** The books are Payvoy's, the balance is the coin contract's. Both figures are named, whatever comes out. */
function bookCheck({ check, currency }: Statement) {
  const note = (
    <>
      All movements ever booked add up to {formatMoney(check.booked, currency)}. The coin contract says the
      account holds {formatMoney(check.onChain, currency)}. Compared on {formatDateTime(check.at)}.
    </>
  );
  return {
    ok: check.matches,
    title: 'The books match the chain',
    note,
    wrong: { title: 'The books and the chain disagree', note },
  };
}

function StatementView() {
  const [currency, setCurrency] = useState<Currency>('EUR');
  const [month, setMonth] = useState(today().slice(0, 7));
  const period = { currency, from: monthStart(month), to: monthEnd(month) };
  const statement = useApi<Statement>(month ? withQuery('/v1/statement', period) : null, { keep: true });
  return (
    <>
      <div className="no-print mb-5 flex flex-wrap items-end gap-3">
        <Field label="Currency" className="w-56">
          {(props) => <CurrencySelect {...props} value={currency} onChange={setCurrency} />}
        </Field>
        <Field label="Month" className="w-48">
          {(props) => (
            <Input
              {...props}
              type="month"
              required
              max={today().slice(0, 7)}
              value={month}
              onChange={(event) => event.target.value && setMonth(event.target.value)}
            />
          )}
        </Field>
        <Save path={withQuery('/v1/statement.camt053', period)} name={`payvoy-${currency}-${month}.xml`}>
          For accounting (camt.053)
        </Save>
        <Button variant="secondary" size="sm" onClick={() => window.print()}>
          <Printer className="size-4" aria-hidden /> Print
        </Button>
      </div>
      <Load query={statement}>
        {(data) => (
          <div className="space-y-6">
            <Panel
              title={`Statement in ${data.currency}`}
              description={`${data.owner}, ${formatDate(data.from)} to ${formatDate(data.to)}`}
            >
              <div className="grid gap-5 sm:grid-cols-4">
                <Figure label="Before" value={<Money micro={data.opening} currency={data.currency} />} />
                <Figure label="Came in" value={<Money micro={data.incoming} currency={data.currency} />} />
                <Figure label="Went out" value={<Money micro={-data.outgoing} currency={data.currency} />} />
                <Figure label="After" value={<Money micro={data.closing} currency={data.currency} />} />
              </div>
              <CheckList className="mt-6" items={[bookCheck(data)]} />
              <p className="mt-4 text-sm text-muted">
                Account <Address value={data.account} full />, coin {data.coin}
              </p>
            </Panel>
            <Panel flush>
              {data.entries.length ? (
                <Table
                  caption="Movements in this month"
                  head={['~Date', 'With', '~What', '>Amount', '~>Balance', '']}
                >
                  {data.entries.map((entry) => (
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
                      <MoneyCell micro={entry.balance} currency={entry.currency} folds />
                      <td className="text-right">
                        {entry.receiptId && <Stamped receiptId={entry.receiptId} short />}
                      </td>
                    </tr>
                  ))}
                </Table>
              ) : (
                <Empty title="Nothing moved">No money came in or went out in this month and currency.</Empty>
              )}
            </Panel>
          </div>
        )}
      </Load>
    </>
  );
}

function ReceiptsView() {
  const [direction, setDirection] = useState<'' | 'in' | 'out'>('');
  const [page, setPage] = useState(0);
  const receipts = useApi<Receipts>(
    withQuery('/v1/receipts', { direction, limit: PAGE, offset: page * PAGE }),
    {
      keep: true,
    },
  );
  return (
    <>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
        <p className="max-w-[62ch] text-muted">
          The contract itself issues a receipt for each payment, with a number that comes from its contents.
          Send anybody the link: they need no account to check it.
        </p>
        <Field label="Show" className="w-52">
          {(props) => (
            <Select
              {...props}
              value={direction}
              onChange={(event) => {
                setPage(0);
                setDirection(event.target.value as typeof direction);
              }}
            >
              <option value="">Paid and received</option>
              <option value="out">Paid</option>
              <option value="in">Received</option>
            </Select>
          )}
        </Field>
      </div>
      <Load query={receipts}>
        {(rows) => (
          <>
            <Panel flush>
              {rows.length ? (
                <Table caption="Receipts" head={['~No.', '~Date', 'With', '~For', '>Amount', '']}>
                  {rows.map((receipt) => (
                    <tr key={receipt.receiptId}>
                      <td className={cn('figures', FOLDS)}>{receipt.number}</td>
                      <td className={cn('whitespace-nowrap', FOLDS)}>{formatDateTime(receipt.paidAt)}</td>
                      <td className="font-medium">
                        {receipt.counterparty ?? (
                          <Address value={receipt.direction === 'in' ? receipt.payer : receipt.payee} />
                        )}
                        <span className="block font-normal text-muted">
                          {receipt.direction === 'in' ? 'paid you' : 'was paid by you'}
                        </span>
                        <Folded>{formatDate(receipt.paidAt)}</Folded>
                      </td>
                      <td className={FOLDS}>
                        {receipt.details}
                        {receipt.reference && (
                          <span className="serial block text-muted">{receipt.reference}</span>
                        )}
                      </td>
                      <MoneyCell micro={receipt.amount} currency={receipt.currency} />
                      <td className="text-right">
                        <Stamped receiptId={receipt.receiptId} short />
                      </td>
                    </tr>
                  ))}
                </Table>
              ) : (
                <Empty title="No receipts yet">They appear with the first payment.</Empty>
              )}
            </Panel>
            <Pager page={page} onPage={setPage} rows={rows.length} />
          </>
        )}
      </Load>
    </>
  );
}

function TravelRule() {
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const records = useApi<TravelRecords>(withQuery('/v1/travel-rule', { limit: PAGE, offset: page * PAGE }), {
    keep: true,
  });
  return (
    <>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
        <p className="max-w-[68ch] text-muted">
          Many countries want the names of sender and recipient to travel with a payment, in the EU from the
          first cent. Payvoy writes them down in the common format (IVMS 101) and hands them to the other side
          if that side is on Payvoy. The chain never sees them.
        </p>
        <Save path="/v1/travel-rule.csv" name="payvoy-travel-rule.csv">
          Spreadsheet
        </Save>
      </div>
      <Load query={records}>
        {(rows) => (
          <>
            <Panel flush>
              {rows.length ? (
                <Table
                  caption="Travel Rule records"
                  head={['~Date', '~From', 'To', '>Amount', '~Handed over', '']}
                >
                  {rows.map((record) => (
                    <tr key={record.id}>
                      <td className={cn('whitespace-nowrap', FOLDS)}>{formatDate(record.at)}</td>
                      <td className={FOLDS}>{record.sender}</td>
                      <td>
                        {record.recipient}
                        <Folded>
                          from {record.sender}, {formatDate(record.at)}
                        </Folded>
                      </td>
                      <MoneyCell micro={record.amount} currency={record.currency} />
                      <td className={FOLDS}>
                        {record.status === 'delivered' ? (
                          <Badge tone="ok">On Payvoy</Badge>
                        ) : (
                          <Badge>Kept on file: own wallet</Badge>
                        )}
                      </td>
                      <td className="text-right">
                        <Button size="sm" variant="ghost" onClick={() => setOpen(record.id)}>
                          Open
                        </Button>
                      </td>
                    </tr>
                  ))}
                </Table>
              ) : (
                <Empty title="No records yet">
                  They are written with each payment above the limit of your country.
                </Empty>
              )}
            </Panel>
            <Pager page={page} onPage={setPage} rows={rows.length} />
          </>
        )}
      </Load>
      <Dialog open={!!open} onClose={() => setOpen(null)} title="Record in the IVMS 101 format" wide>
        {open && <TravelRecord id={open} />}
      </Dialog>
    </>
  );
}

function TravelRecord({ id }: { id: string }) {
  const record = useApi<object>(`/v1/travel-rule/${id}`);
  return (
    <Load query={record}>{(data) => <Code title="IVMS 101">{JSON.stringify(data, null, 2)}</Code>}</Load>
  );
}

function ActivityView() {
  const [page, setPage] = useState(0);
  const activity = useApi<Activity>(withQuery('/v1/activity', { limit: PAGE, offset: page * PAGE }), {
    keep: true,
  });
  return (
    <Load query={activity}>
      {(rows) => (
        <>
          <Panel
            title="Who did what"
            description={
              <>
                Each entry contains the fingerprint of the one before it, and the last fingerprint goes on the
                chain. Nobody, Payvoy included, can change an old entry unnoticed.{' '}
                <Link to="/record" className="prose-link">
                  The public record
                </Link>
              </>
            }
          >
            {rows.length ? <HistoryList entries={rows} references /> : <Empty title="Nothing yet" />}
          </Panel>
          <Pager page={page} onPage={setPage} rows={rows.length} />
        </>
      )}
    </Load>
  );
}
