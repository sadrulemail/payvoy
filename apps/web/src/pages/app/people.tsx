import type { Payees, People, Person } from '@payvoy/api/contract';
import { currencyOf, isAddress, makePayslip, type Currency, type DeductionRule } from '@payvoy/core';
import { Plus, Trash2, UserPlus } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { AmountInput, CountrySelect, CurrencySelect, FormDialog, MoneyField } from '../../components/forms';
import { Address, Money, MoneyCell } from '../../components/money';
import { AddressCheck } from '../../components/payees';
import {
  Badge,
  Button,
  Choice,
  cn,
  Empty,
  Field,
  Folded,
  FOLDS,
  Input,
  Load,
  PageHeader,
  Panel,
  Select,
  Table,
} from '../../components/ui';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useApi } from '../../lib/data';
import { countryName, formatDate, today } from '../../lib/format';

export default function PeoplePage() {
  const people = useApi<People>('/v1/people');
  const { canWrite } = useAuth();
  const [adding, setAdding] = useState(false);
  const [changing, setChanging] = useState<Person | null>(null);
  const [ending, setEnding] = useState<Person | null>(null);
  return (
    <>
      <PageHeader
        title="People"
        description="Employees and contractors, with what they earn in their own currency. Payroll takes them from here."
        actions={
          canWrite && (
            <Button onClick={() => setAdding(true)}>
              <UserPlus className="size-4" aria-hidden /> Add a person
            </Button>
          )
        }
      />
      <Load query={people}>
        {(rows) => (
          <Panel flush>
            {rows.length ? (
              <Table
                caption="People on the payroll"
                head={['Name', '~Address', '~>Base pay', '~>Paid out', '~Since', ...(canWrite ? [''] : [])]}
              >
                {rows.map((person) => (
                  <tr key={person.id} className={person.endedOn ? 'text-muted' : undefined}>
                    <td className="sm:min-w-48">
                      <Link to={`/app/payees/${person.payeeId}`} className="font-medium hover:underline">
                        {person.name}
                      </Link>
                      <span className="block text-muted">
                        {person.title}, {person.contract}, {countryName(person.country)}
                      </span>
                      <Folded>
                        <Money micro={person.netPay} currency={person.currency} className="text-ink" /> paid
                        out
                        {!person.known && (
                          <span className="mt-1.5 block">
                            <Badge tone="warn">Not confirmed yet</Badge>
                          </span>
                        )}
                      </Folded>
                    </td>
                    <td className={FOLDS}>
                      <Address value={person.address} />
                      {!person.known && (
                        <span className="mt-1 block">
                          <Badge tone="warn">Not confirmed yet</Badge>
                        </span>
                      )}
                    </td>
                    <MoneyCell micro={person.basePay} currency={person.currency} folds />
                    <MoneyCell micro={person.netPay} currency={person.currency} folds />
                    <td className={cn('whitespace-nowrap', FOLDS)}>
                      {formatDate(person.startedOn)}
                      {person.endedOn && <span className="block">until {formatDate(person.endedOn)}</span>}
                    </td>
                    {canWrite && (
                      <td className="text-right whitespace-nowrap max-sm:[&>button]:ml-auto max-sm:[&>button]:flex">
                        <Button size="sm" variant="ghost" onClick={() => setChanging(person)}>
                          Change pay
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setEnding(person)}>
                          {person.endedOn ? 'End date' : 'End'}
                        </Button>
                      </td>
                    )}
                  </tr>
                ))}
              </Table>
            ) : (
              <Empty title="Nobody yet">Add the people you pay every month.</Empty>
            )}
          </Panel>
        )}
      </Load>
      {adding && <AddPerson onClose={() => setAdding(false)} />}
      {changing && <ChangePay person={changing} onClose={() => setChanging(null)} />}
      {ending && <End person={ending} onClose={() => setEnding(null)} />}
    </>
  );
}

type Rule = { key: number; label: string; by: 'percent' | 'amount'; percent: string; amount: number | null };

const startRules = (rules: DeductionRule[]): Rule[] =>
  rules.map(({ label, percent, amount }, key) => ({
    key,
    label,
    by: percent === null ? 'amount' : 'percent',
    percent: percent === null ? '' : String(percent),
    amount,
  }));

const toRules = (rows: Rule[]): DeductionRule[] =>
  rows
    .filter((row) => row.label.trim())
    .map((row) => ({
      label: row.label.trim(),
      percent: row.by === 'percent' ? Number(row.percent.replace(',', '.')) || 0 : null,
      amount: row.by === 'amount' ? (row.amount ?? 0) : null,
    }));

/** What is withheld every month, and what is left. */
function Deductions({
  rows,
  onChange,
  basePay,
  currency,
}: {
  rows: Rule[];
  onChange: (rows: Rule[]) => void;
  basePay: number | null;
  currency: Currency;
}) {
  const change = (key: number, part: Partial<Rule>) =>
    onChange(rows.map((row) => (row.key === key ? { ...row, ...part } : row)));
  const payslip = makePayslip(basePay ?? 0, [], toRules(rows));
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-medium">Withheld every month</legend>
      <ul className="space-y-2">
        {rows.map((row) => (
          <li key={row.key} className="flex gap-2">
            <Input
              aria-label="What for"
              placeholder="Income tax"
              maxLength={60}
              value={row.label}
              onChange={(event) => change(row.key, { label: event.target.value })}
            />
            {row.by === 'percent' ? (
              <Input
                aria-label="Per cent"
                inputMode="decimal"
                className="figures w-24 shrink-0 text-right"
                value={row.percent}
                onChange={(event) => change(row.key, { percent: event.target.value })}
              />
            ) : (
              <AmountInput
                aria-label="Amount"
                className="figures w-28 shrink-0 text-right"
                value={row.amount}
                onChange={(amount) => change(row.key, { amount })}
              />
            )}
            <Select
              aria-label="Per cent or amount"
              className="w-20 shrink-0"
              value={row.by}
              onChange={(event) => change(row.key, { by: event.target.value as Rule['by'] })}
            >
              <option value="percent">%</option>
              <option value="amount">{currency}</option>
            </Select>
            <Button
              variant="ghost"
              aria-label={`Remove ${row.label || 'this line'}`}
              onClick={() => onChange(rows.filter(({ key }) => key !== row.key))}
            >
              <Trash2 className="size-4" aria-hidden />
            </Button>
          </li>
        ))}
      </ul>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
        {rows.length < 8 && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              onChange([
                ...rows,
                {
                  key: Math.max(-1, ...rows.map(({ key }) => key)) + 1,
                  label: '',
                  by: 'percent',
                  percent: '',
                  amount: null,
                },
              ])
            }
          >
            <Plus className="size-4" aria-hidden /> Add a deduction
          </Button>
        )}
        <p className="text-sm">
          <span className="text-muted">Paid out: </span>
          <Money micro={payslip.net} currency={currency} className="font-semibold" />
        </p>
      </div>
      <p className="mt-2 text-sm text-muted">
        Payvoy applies what you enter. It does not know tax law, and does not pay tax offices for you.
      </p>
    </fieldset>
  );
}

function AddPerson({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const staff = (useApi<People>('/v1/people').data ?? []).filter(({ endedOn }) => !endedOn);
  const book = (useApi<Payees>('/v1/payees').data ?? []).filter(
    ({ id, isPerson }) => isPerson && !staff.some(({ payeeId }) => payeeId === id),
  );
  const [from, setFrom] = useState('');
  const known = book.find(({ id }) => id === from);
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [country, setCountry] = useState('');
  const [currency, setCurrency] = useState<Currency | null>(null);
  const [contract, setContract] = useState<'employee' | 'contractor'>('employee');
  const [basePay, setBasePay] = useState<number | null>(null);
  const [rules, setRules] = useState<Rule[]>([]);
  const paidIn = currency ?? known?.currency ?? (country ? currencyOf(country) : 'EUR');
  return (
    <FormDialog
      open
      wide
      onClose={onClose}
      title="Add a person"
      submit="Add"
      action={({ title, startedOn, email }) =>
        api<{ people: People; orderId: string | null }>('/v1/people', {
          body: {
            people: [
              {
                name: known?.name ?? name.trim(),
                address: known?.address ?? address.trim(),
                country: known?.country ?? country,
                email: known ? known.email : email || null,
                currency: paidIn,
                contract,
                title,
                basePay,
                deductions: toRules(rules),
                startedOn,
              },
            ],
          },
        })
      }
      done={({ orderId }) => (orderId ? 'Added. An administrator confirms the address.' : 'Added.')}
      onDone={({ orderId }) => orderId && void navigate(`/app/approvals/${orderId}`)}
    >
      {book.length > 0 && (
        <Field label="Person">
          {(props) => (
            <Select {...props} value={from} onChange={(event) => setFrom(event.target.value)}>
              <option value="">Somebody new</option>
              {book.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}, from the address book
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}
      {!known && (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name">
              {(props) => (
                <Input
                  {...props}
                  required
                  minLength={2}
                  maxLength={140}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              )}
            </Field>
            <Field label="Lives in">
              {(props) => (
                <CountrySelect
                  {...props}
                  required
                  none="Choose"
                  value={country}
                  onChange={(event) => setCountry(event.target.value)}
                />
              )}
            </Field>
          </div>
          <Field
            label="Wallet address"
            error={
              address.trim().length > 41 && !isAddress(address.trim())
                ? 'This is not a wallet address.'
                : null
            }
          >
            {(props) => (
              <Input
                {...props}
                required
                className="serial"
                placeholder="0x…"
                spellCheck={false}
                value={address}
                onChange={(event) => setAddress(event.target.value)}
              />
            )}
          </Field>
          <AddressCheck address={address} name={name} />
          <Field label="Email" optional>
            {(props) => <Input {...props} name="email" type="email" maxLength={200} />}
          </Field>
        </>
      )}
      <Choice
        label="Works as"
        value={contract}
        onChange={setContract}
        options={[
          { id: 'employee', label: 'Employee' },
          { id: 'contractor', label: 'Contractor' },
        ]}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Job title">
          {(props) => <Input {...props} name="title" required minLength={2} maxLength={80} />}
        </Field>
        <Field label="Since">
          {(props) => <Input {...props} name="startedOn" type="date" required defaultValue={today()} />}
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Base pay per month">
          {(props) => <AmountInput {...props} required value={basePay} onChange={setBasePay} />}
        </Field>
        <Field label="Currency">
          {(props) => <CurrencySelect {...props} value={paidIn} onChange={setCurrency} disabled={!!known} />}
        </Field>
      </div>
      <Deductions rows={rules} onChange={setRules} basePay={basePay} currency={paidIn} />
    </FormDialog>
  );
}

function ChangePay({ person, onClose }: { person: Person; onClose: () => void }) {
  const [basePay, setBasePay] = useState<number | null>(person.basePay);
  const [rules, setRules] = useState(() => startRules(person.deductions));
  return (
    <FormDialog
      open
      wide
      onClose={onClose}
      title={`Pay of ${person.name}`}
      submit="Save"
      done="Saved. It counts from the next payroll you start."
      action={({ title }) =>
        api<People>(`/v1/people/${person.id}`, {
          method: 'PATCH',
          body: { title, basePay, deductions: toRules(rules) },
        })
      }
    >
      <Field label="Job title">
        {(props) => (
          <Input {...props} name="title" required minLength={2} maxLength={80} defaultValue={person.title} />
        )}
      </Field>
      <MoneyField
        label="Base pay per month"
        amount={basePay}
        onAmount={setBasePay}
        currency={person.currency}
      />
      <Deductions rows={rules} onChange={setRules} basePay={basePay} currency={person.currency} />
    </FormDialog>
  );
}

function End({ person, onClose }: { person: Person; onClose: () => void }) {
  return (
    <FormDialog
      open
      onClose={onClose}
      title={person.endedOn ? `Last day of ${person.name}` : `End the contract of ${person.name}?`}
      submit="Save"
      done="Saved."
      action={({ endedOn }) =>
        api<People>(`/v1/people/${person.id}`, { method: 'PATCH', body: { endedOn: endedOn || null } })
      }
    >
      <Field
        label="Last day"
        optional={!!person.endedOn}
        hint={
          person.endedOn
            ? 'Leave it empty to continue the contract.'
            : 'The payroll of that month is the last one with this person.'
        }
      >
        {(props) => (
          <Input
            {...props}
            name="endedOn"
            type="date"
            required={!person.endedOn}
            min={person.startedOn}
            defaultValue={person.endedOn ?? today()}
          />
        )}
      </Field>
    </FormDialog>
  );
}
