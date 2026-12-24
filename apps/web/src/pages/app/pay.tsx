import type { Balances, Bill, Order, Payees, PaymentPreview } from '@payvoy/api/contract';
import { isAddress, type Currency, type Hex } from '@payvoy/core';
import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { FormError, MoneyField } from '../../components/forms';
import { Address, Money, Slip, SlipField } from '../../components/money';
import { AddressCheck, Findings, Standing } from '../../components/payees';
import {
  Button,
  Choice,
  Empty,
  Field,
  Input,
  Load,
  Notice,
  PageHeader,
  Panel,
  Select,
} from '../../components/ui';
import { api } from '../../lib/api';
import { useAuth, useUser } from '../../lib/auth';
import { useAction, useApi, usePreview, useSettled } from '../../lib/data';
import { amountText, formatDate, formatRate, percent, plural, today } from '../../lib/format';
import { AccountMissing } from './home-open';

/** One payment: to somebody in the address book, to a new address, or for a bill. */
export default function PayPage() {
  const [params] = useSearchParams();
  const billId = params.get('bill');
  const payees = useApi<Payees>('/v1/payees');
  const balances = useApi<Balances>('/v1/balances');
  const bill = useApi<Bill>(billId && `/v1/bills/${billId}`);
  const { canWrite } = useAuth();
  if (!canWrite) return <Notice>Your sign-in can look at everything, but not prepare payments.</Notice>;
  return (
    <Load query={payees}>
      {(book) => (
        <Load query={balances}>
          {(money) =>
            !money.account ? (
              <AccountMissing />
            ) : billId ? (
              <Load query={bill}>
                {(data) => <Form key={data.id} book={book} balances={money} bill={data} />}
              </Load>
            ) : (
              <Form key={params.get('payee')} book={book} balances={money} payeeId={params.get('payee')} />
            )
          }
        </Load>
      )}
    </Load>
  );
}

function Form({
  book,
  balances,
  payeeId = null,
  bill,
}: {
  book: Payees;
  balances: Balances;
  payeeId?: string | null;
  bill?: Bill;
}) {
  const user = useUser();
  const navigate = useNavigate();
  const first = book.find(({ id }) => id === payeeId);
  const [mode, setMode] = useState<'book' | 'new'>(book.length ? 'book' : 'new');
  const [picked, setPicked] = useState(first?.id ?? '');
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [amount, setAmount] = useState<number | null>(null);
  const [currency, setCurrency] = useState<Currency>(first?.currency ?? balances.home);
  const [funding, setFunding] = useState<Currency>(balances.home);
  const [when, setWhen] = useState<'now' | 'day'>('now');
  const [executeOn, setExecuteOn] = useState(today(1));
  const [remittance, setRemittance] = useState('');
  const [note, setNote] = useState('');

  const payee = book.find(({ id }) => id === picked);
  const target = bill
    ? { billId: bill.id }
    : mode === 'book'
      ? payee && { payeeId: payee.id }
      : isAddress(address.trim()) &&
        name.trim().length > 1 && { to: { address: address.trim() as Hex, name: name.trim() } };
  const body = target &&
    (bill || amount) && {
      ...target,
      ...(bill ? {} : { amount, currency }),
      funding,
      executeOn: when === 'day' ? executeOn : null,
      note: note.trim() || undefined,
      remittance: remittance.trim() || undefined,
    };
  const asked = useSettled(body || null);
  const preview = usePreview<PaymentPreview>('/v1/payments/preview', asked);
  const send = useAction(() => api<Order>('/v1/payments', { body: body || {} }), {
    quiet: true,
    done: 'Prepared. Nothing has moved yet.',
    onDone: (order) => void navigate(`/app/approvals/${order.id}`),
  });

  return (
    <>
      <PageHeader
        title={bill ? `Pay ${bill.number}` : 'New payment'}
        {...(bill ? { back: { to: `/app/bills/${bill.id}`, label: 'Bill' } } : {})}
        description="You prepare it here. It leaves the account once enough people have approved it."
      />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] xl:items-start">
        <Panel>
          <form
            className="space-y-5"
            onSubmit={(event) => {
              event.preventDefault();
              send.mutate();
            }}
          >
            {!bill && (
              <>
                {book.length > 0 && (
                  <Choice
                    label="To"
                    value={mode}
                    onChange={setMode}
                    options={[
                      { id: 'book', label: 'Address book' },
                      { id: 'new', label: 'New address' },
                    ]}
                  />
                )}
                {mode === 'book' ? (
                  <div className="space-y-2">
                    <Select
                      aria-label="Payee"
                      required
                      value={picked}
                      onChange={(event) => {
                        setPicked(event.target.value);
                        const next = book.find(({ id }) => id === event.target.value);
                        if (next) setCurrency(next.currency);
                      }}
                    >
                      <option value="">Choose a payee</option>
                      {book.map((entry) => (
                        <option key={entry.id} value={entry.id}>
                          {entry.name}
                        </option>
                      ))}
                    </Select>
                    {payee && (
                      <p className="flex flex-wrap items-center gap-3 text-sm">
                        <Address value={payee.address} /> <Standing payee={payee} />
                      </p>
                    )}
                  </div>
                ) : (
                  <>
                    <Field label="Name">
                      {(props) => (
                        <Input
                          {...props}
                          required
                          maxLength={140}
                          value={name}
                          onChange={(event) => setName(event.target.value)}
                        />
                      )}
                    </Field>
                    <Field label="Wallet address">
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
                  </>
                )}
                <MoneyField
                  label="They receive"
                  amount={amount}
                  onAmount={setAmount}
                  currency={currency}
                  onCurrency={setCurrency}
                />
              </>
            )}
            <Field
              label="Pay from"
              hint={
                funding !== (bill?.currency ?? currency) && 'The amount is exchanged in the same transaction.'
              }
            >
              {(props) => (
                <Select
                  {...props}
                  value={funding}
                  onChange={(event) => setFunding(event.target.value as Currency)}
                >
                  {balances.accounts
                    .filter((entry) => entry.amount || entry.currency === funding)
                    .map((entry) => (
                      <option key={entry.currency} value={entry.currency}>
                        {entry.currency} balance, {amountText(entry.amount)}
                      </option>
                    ))}
                </Select>
              )}
            </Field>
            <Choice
              label="When"
              value={when}
              onChange={setWhen}
              options={[
                { id: 'now', label: 'As soon as it is approved' },
                { id: 'day', label: 'On a certain day' },
              ]}
            />
            {when === 'day' && (
              <Field label="Day" hint="The contract does not accept the payment earlier.">
                {(props) => (
                  <Input
                    {...props}
                    type="date"
                    required
                    min={today(1)}
                    value={executeOn}
                    onChange={(event) => setExecuteOn(event.target.value)}
                  />
                )}
              </Field>
            )}
            {!bill && (
              <Field
                label="Message to the payee"
                optional
                hint="They see it with the payment. It is not on the chain."
              >
                {(props) => (
                  <Input
                    {...props}
                    maxLength={140}
                    value={remittance}
                    onChange={(event) => setRemittance(event.target.value)}
                  />
                )}
              </Field>
            )}
            <Field label="Note for whoever approves" optional>
              {(props) => (
                <Input
                  {...props}
                  maxLength={300}
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                />
              )}
            </Field>
            <FormError error={send.error} />
            <Button
              type="submit"
              size="lg"
              loading={send.isPending}
              disabled={!body || preview.data?.enough === false}
            >
              Prepare the payment
            </Button>
          </form>
        </Panel>

        <div className="min-w-0 space-y-5">
          {preview.data && asked ? (
            <PreviewSlip preview={preview.data} from={user.organization.name} />
          ) : preview.error ? (
            <FormError error={preview.error} />
          ) : (
            <Slip stub={<p className="font-bold">Receipt</p>}>
              <Empty title="What it costs, and who has to approve it">
                Fill in the payment, and it appears here before you send anything.
              </Empty>
            </Slip>
          )}
        </div>
      </div>
    </>
  );
}

function PreviewSlip({ preview, from }: { preview: PaymentPreview; from: string }) {
  const { amount, currency, fee, funding, cost, maxSpend, conversion, approvals } = preview;
  const line = (label: ReactNode, value: ReactNode) => (
    <div className="flex items-baseline justify-between gap-4 py-1.5">
      <dt className="text-muted">{label}</dt>
      <dd className="figures text-right font-medium">{value}</dd>
    </div>
  );
  return (
    <>
      <Slip
        stub={
          <div className="space-y-3">
            <p className="font-bold">Receipt</p>
            <SlipField label="From">{from}</SlipField>
            <SlipField label="To">{preview.to.name}</SlipField>
            <SlipField label="Amount">
              <Money micro={amount} currency={currency} className="font-semibold" />
            </SlipField>
            <SlipField label="Date">
              {preview.executeOn ? formatDate(preview.executeOn) : 'Once it is approved'}
            </SlipField>
          </div>
        }
      >
        <div className="space-y-4">
          <p className="font-bold">Payment</p>
          <SlipField label="Account / payable to">
            <Address value={preview.to.address} name={preview.to.name} full />
          </SlipField>
          <div>
            <p className="text-[0.6875rem] leading-4 font-bold">They receive</p>
            <Money micro={amount} currency={currency} className="head text-2xl" />
          </div>
          <dl className="divide-y divide-line border-y border-line text-sm">
            {conversion &&
              line(
                `Exchange at 1 ${funding} = ${formatRate(conversion.rate)} ${currency}`,
                `${percent(conversion.spreadBps)} off the rate`,
              )}
            {line('Payvoy’s fee', <Money micro={fee} currency={currency} />)}
            {line('Leaves your account', <Money micro={cost} currency={funding} className="font-semibold" />)}
            {maxSpend > cost && line('Never more than', <Money micro={maxSpend} currency={funding} />)}
          </dl>
          {conversion && (
            <p className="text-xs text-muted">
              Offer of {conversion.provider}. If the rate moves by more than{' '}
              {percent(conversion.toleranceBps)} before everybody has approved, the payment stops instead of
              costing more.
            </p>
          )}
        </div>
      </Slip>
      {!preview.enough && (
        <Notice tone="stop" title="Not enough money">
          The balance is <Money micro={preview.balance} currency={funding} />.{' '}
          <Link to="/app/convert" className="prose-link">
            Convert another balance
          </Link>{' '}
          or pay from it directly.
        </Notice>
      )}
      <Panel title={`Takes ${plural(approvals.needed, 'approval')}`}>
        <ul className="space-y-1 text-sm text-muted">
          {approvals.why.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
        <Findings
          warnings={preview.warnings}
          facts={preview.facts}
          className="mt-4 border-t border-line pt-4 empty:hidden"
        />
      </Panel>
    </>
  );
}
