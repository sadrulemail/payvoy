import type { Balances, Payees, Run, RunFile } from '@payvoy/api/contract';
import { isAddress, type Currency } from '@payvoy/core';
import { Plus, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { FileDrop, Samples } from '../../components/files';
import { AmountInput, CurrencySelect, FormError } from '../../components/forms';
import { FundingFields, useFunding } from '../../components/funding';
import { MoneyList } from '../../components/money';
import { Findings } from '../../components/payees';
import { Button, Field, Input, Notice, PageHeader, Panel } from '../../components/ui';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useAction, useApi, useMeta } from '../../lib/data';
import { formatDate, plural, sumByCurrency, today } from '../../lib/format';

interface Entry {
  key: number;
  payeeId: string | null;
  name: string;
  address: string;
  currency: Currency;
  amount: number | null;
  reference: string;
  warnings: string[];
  error: string | null;
}

/** Many payments at once: from the address book, from a spreadsheet, or typed in. */
export default function BatchPage() {
  const navigate = useNavigate();
  const { canWrite } = useAuth();
  const demo = useMeta().data?.network.demo;
  const book = useApi<Payees>('/v1/payees').data ?? [];
  const home = useApi<Balances>('/v1/balances').data?.home;
  const [title, setTitle] = useState(`Payments ${formatDate(today())}`);
  const [funding, setFunding] = useFunding();
  const [rows, setRows] = useState<Entry[]>([]);
  const next = useRef(0);
  const add = (entries: Omit<Entry, 'key'>[]) =>
    setRows((now) => [...now, ...entries.map((entry) => ({ ...entry, key: next.current++ }))]);
  const change = (key: number, part: Partial<Entry>) =>
    setRows(rows.map((row) => (row.key === key ? { ...row, ...part, error: null } : row)));

  const read = useAction((content: string) => api<RunFile>('/v1/runs/read-file', { body: { content } }), {
    quiet: true,
    onDone: add,
  });
  const good = (row: Entry) =>
    row.name.trim().length > 1 && isAddress(row.address.trim()) && !!row.amount && !row.error;
  const bad = rows.filter((row) => !good(row)).length;
  const save = useAction(
    () =>
      api<Run>('/v1/runs/batch', {
        body: {
          title,
          funding: funding.funding ?? home,
          useBalances: funding.useBalances,
          payOn: funding.payOn,
          lines: rows.map(({ payeeId, name, address, currency, amount, reference }) => ({
            payeeId,
            name: name.trim(),
            address: address.trim(),
            currency,
            amount,
            reference: reference.trim() || undefined,
          })),
        },
      }),
    { quiet: true, onDone: (run) => void navigate(`/app/runs/${run.id}`) },
  );
  if (!canWrite) return <Notice>Your sign-in can look at everything, but not prepare payments.</Notice>;

  return (
    <>
      <PageHeader
        back={{ to: '/app/runs', label: 'Pay runs' }}
        title="Pay a list"
        description="Up to 500 payments in any currency, with one approval for all of them."
      />
      <form
        className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] xl:items-start"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <div className="min-w-0 space-y-6">
          <Panel title="Who gets paid">
            <FileDrop
              label="Take the list from a spreadsheet"
              accept=".csv,text/csv"
              onText={(text) => read.mutate(text)}
              hint={
                <>
                  CSV with the columns name, address, amount and currency.{' '}
                  {demo && <Samples files={[['payments.csv', 'spreadsheet']]} />}
                </>
              }
            />
            <div className="mt-4 empty:hidden">
              <FormError error={read.error} />
            </div>
            <ul className="mt-5 space-y-3">
              {rows.map((row, index) => (
                <li key={row.key} className="rounded-md border border-line p-3">
                  <div className="grid gap-2 sm:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
                    <Input
                      aria-label={`Name, line ${index + 1}`}
                      placeholder="Name"
                      list="payees"
                      maxLength={140}
                      value={row.name}
                      onChange={(event) => {
                        const known = book.find((entry) => entry.name === event.target.value);
                        change(row.key, {
                          name: event.target.value,
                          payeeId: known?.id ?? null,
                          ...(known
                            ? { address: known.address, currency: known.currency, warnings: [] }
                            : {}),
                        });
                      }}
                    />
                    <Input
                      aria-label={`Wallet address, line ${index + 1}`}
                      placeholder="0x…"
                      className="serial"
                      spellCheck={false}
                      value={row.address}
                      aria-invalid={row.address.trim().length > 41 && !isAddress(row.address.trim())}
                      onChange={(event) => change(row.key, { address: event.target.value, payeeId: null })}
                    />
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <AmountInput
                      aria-label={`Amount, line ${index + 1}`}
                      className="figures w-36 text-right"
                      value={row.amount}
                      onChange={(amount) => change(row.key, { amount })}
                    />
                    <CurrencySelect
                      short
                      aria-label={`Currency, line ${index + 1}`}
                      className="w-24"
                      value={row.currency}
                      onChange={(currency) => change(row.key, { currency })}
                    />
                    <Input
                      aria-label={`Message, line ${index + 1}`}
                      placeholder="Message to the payee (optional)"
                      className="min-w-40 flex-1 basis-40"
                      maxLength={140}
                      value={row.reference}
                      onChange={(event) => change(row.key, { reference: event.target.value })}
                    />
                    <Button
                      variant="ghost"
                      aria-label={`Remove line ${index + 1}`}
                      onClick={() => setRows(rows.filter(({ key }) => key !== row.key))}
                    >
                      <Trash2 className="size-4" aria-hidden />
                    </Button>
                  </div>
                  <Findings
                    problems={row.error ? [row.error] : []}
                    warnings={row.warnings}
                    className="mt-3"
                  />
                </li>
              ))}
            </ul>
            <datalist id="payees">
              {book.map((entry) => (
                <option key={entry.id} value={entry.name} />
              ))}
            </datalist>
            <Button
              variant="secondary"
              className="mt-4"
              disabled={rows.length >= 500}
              onClick={() =>
                add([
                  {
                    payeeId: null,
                    name: '',
                    address: '',
                    currency: rows.at(-1)?.currency ?? 'USD',
                    amount: null,
                    reference: '',
                    warnings: [],
                    error: null,
                  },
                ])
              }
            >
              <Plus className="size-4" aria-hidden /> Add a line
            </Button>
          </Panel>
        </div>
        <Panel title="The run">
          <div className="space-y-4">
            <Field label="Title">
              {(props) => (
                <Input
                  {...props}
                  required
                  minLength={2}
                  maxLength={120}
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                />
              )}
            </Field>
            <FundingFields value={funding} onChange={setFunding} />
            {rows.length > 0 && (
              <div className="border-t border-line pt-4">
                <p className="mb-1 text-sm text-muted">{plural(rows.length, 'payment')}</p>
                <MoneyList
                  amounts={sumByCurrency(
                    rows.map(({ currency, amount }) => ({ currency, amount: amount ?? 0 })),
                  )}
                />
              </div>
            )}
            <FormError error={save.error} />
            <Button
              type="submit"
              size="lg"
              className="w-full"
              loading={save.isPending}
              disabled={!rows.length || bad > 0}
            >
              See what it costs
            </Button>
            {bad > 0 && (
              <p className="text-sm text-muted">
                {plural(bad, 'line')} {bad === 1 ? 'still lacks' : 'still lack'} a name, a correct address or
                an amount.
              </p>
            )}
          </div>
        </Panel>
      </form>
    </>
  );
}
