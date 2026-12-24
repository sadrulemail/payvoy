import type { Arbiters, Directory, ProposedDeal } from '@payvoy/api/contract';
import type { Currency } from '@payvoy/core';
import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { AmountInput, CurrencySelect, FormError } from '../../components/forms';
import { Money } from '../../components/money';
import { PartnerSearch } from '../../components/payees';
import {
  Button,
  Checkbox,
  Choice,
  Field,
  Input,
  Notice,
  PageHeader,
  Panel,
  Select,
  Textarea,
} from '../../components/ui';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useAction, useApi, useMeta } from '../../lib/data';
import { count, countryName, percent, plural, today } from '../../lib/format';

interface Step {
  key: number;
  title: string;
  details: string;
  amount: number | null;
  dueOn: string;
}
const number = (text: string) => Number(text.trim().replace(',', '.'));

/** Terms for a deal in steps. They become fixed once both sides have agreed. */
export default function NewDealPage() {
  const navigate = useNavigate();
  const { canWrite } = useAuth();
  const fees = useMeta().data?.fees;
  const arbiters = useApi<Arbiters>('/v1/escrow/arbiters').data ?? [];
  const [role, setRole] = useState<'buyer' | 'seller'>('buyer');
  const [partner, setPartner] = useState<Directory[number] | null>(null);
  const [checked, setChecked] = useState(false);
  const [inspector, setInspector] = useState<Directory[number] | null>(null);
  const [picked, setArbiter] = useState('');
  const [title, setTitle] = useState('');
  const [scope, setScope] = useState('');
  const [chosen, setCurrency] = useState<Currency | null>(null);
  const [steps, setSteps] = useState<Step[]>([
    { key: 0, title: '', details: '', amount: null, dueOn: today(30) },
  ]);
  const [terms, setTerms] = useState({
    reviewDays: '5',
    arbiterDays: '14',
    arbiterFee: '2',
    fallback: '50',
    acceptDays: '14',
  });
  const arbiter = arbiters.find(({ id }) => id === picked) ?? arbiters[0];
  const currency = chosen ?? partner?.currency ?? 'EUR';
  const total = steps.reduce((sum, step) => sum + (step.amount ?? 0), 0);
  const change = (key: number, part: Partial<Step>) =>
    setSteps(steps.map((step) => (step.key === key ? { ...step, ...part } : step)));

  const propose = useAction(
    () => {
      if (!partner) throw new Error(`Choose the ${role === 'buyer' ? 'seller' : 'buyer'} first.`);
      if (!arbiter) throw new Error('Choose an arbiter first.');
      if (checked && !inspector) throw new Error('Choose who checks the work, or switch it off.');
      return api<ProposedDeal>('/v1/escrow/deals', {
        body: {
          role,
          partnerOrgId: partner.id,
          arbiterOrgId: arbiter.id,
          inspectorOrgId: checked ? inspector!.id : null,
          title,
          scope,
          currency,
          arbiterFeeBps: Math.round(number(terms.arbiterFee) * 100),
          fallbackSellerBps: Math.round(number(terms.fallback) * 100),
          reviewDays: number(terms.reviewDays),
          arbiterDays: number(terms.arbiterDays),
          acceptDays: number(terms.acceptDays),
          milestones: steps.map((step) => ({
            title: step.title,
            details: step.details || null,
            amount: step.amount,
            dueOn: step.dueOn,
          })),
        },
      });
    },
    {
      quiet: true,
      onDone: ({ deal, order }) =>
        void navigate(order ? `/app/approvals/${order.id}` : `/app/escrow/${deal.id}`),
    },
  );
  if (!canWrite) return <Notice>Your sign-in can look at everything, but not propose deals.</Notice>;

  const other = partner?.name ?? (role === 'buyer' ? 'the seller' : 'the buyer');
  const [buyer, seller] = role === 'buyer' ? ['you', other] : [other, 'you'];
  const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
  const have = (who: string) => (who === 'you' ? 'have' : 'has');
  const term = (key: keyof typeof terms) => ({
    value: terms[key],
    onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
      setTerms({ ...terms, [key]: event.target.value }),
    required: true,
    inputMode: 'decimal' as const,
    className: 'figures w-24 text-right',
  });

  return (
    <>
      <PageHeader back={{ to: '/app/escrow', label: 'Escrow' }} title="Propose a deal" />
      <form
        className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] xl:items-start"
        onSubmit={(event) => {
          event.preventDefault();
          propose.mutate();
        }}
      >
        <div className="min-w-0 space-y-6">
          <Panel title="Who and what">
            <div className="space-y-4">
              <Choice
                label="You are"
                value={role}
                onChange={setRole}
                options={[
                  { id: 'buyer', label: 'The buyer', hint: 'You deposit the money.' },
                  { id: 'seller', label: 'The seller', hint: 'You deliver the work.' },
                ]}
              />
              <PartnerSearch
                label={role === 'buyer' ? 'Seller' : 'Buyer'}
                hint="Both sides need a Payvoy account, because both sign."
                picked={partner}
                onPick={setPartner}
              />
              <Field label="Title">
                {(props) => (
                  <Input
                    {...props}
                    required
                    minLength={3}
                    maxLength={120}
                    placeholder="Test bench for pressure sensors"
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                  />
                )}
              </Field>
              <Field
                label="What you agree on"
                hint="Name what can be measured: quantities, tolerances, documents. An arbiter goes by this text."
              >
                {(props) => (
                  <Textarea
                    {...props}
                    required
                    rows={5}
                    minLength={3}
                    maxLength={4000}
                    value={scope}
                    onChange={(event) => setScope(event.target.value)}
                  />
                )}
              </Field>
            </div>
          </Panel>

          <Panel
            title="Milestones"
            actions={<CurrencySelect aria-label="Currency" value={currency} onChange={setCurrency} />}
          >
            <ol className="space-y-3">
              {steps.map((step, index) => (
                <li key={step.key} className="rounded-md border border-line p-3">
                  <div className="flex items-center gap-2">
                    <span className="figures w-6 shrink-0 text-center font-bold" aria-hidden>
                      {index + 1}
                    </span>
                    <Input
                      aria-label={`Milestone ${index + 1}`}
                      placeholder="What is delivered"
                      required
                      minLength={2}
                      maxLength={120}
                      value={step.title}
                      onChange={(event) => change(step.key, { title: event.target.value })}
                    />
                    <Button
                      variant="ghost"
                      aria-label={`Remove milestone ${index + 1}`}
                      disabled={steps.length === 1}
                      onClick={() => setSteps(steps.filter(({ key }) => key !== step.key))}
                    >
                      <Trash2 className="size-4" aria-hidden />
                    </Button>
                  </div>
                  <div className="mt-3 grid gap-3 pl-8 sm:grid-cols-2">
                    <Field label={`Amount, ${currency}`}>
                      {(props) => (
                        <AmountInput
                          {...props}
                          required
                          value={step.amount}
                          onChange={(amount) => change(step.key, { amount })}
                        />
                      )}
                    </Field>
                    <Field label="Due">
                      {(props) => (
                        <Input
                          {...props}
                          type="date"
                          required
                          min={steps[index - 1]?.dueOn ?? today()}
                          value={step.dueOn}
                          onChange={(event) => change(step.key, { dueOn: event.target.value })}
                        />
                      )}
                    </Field>
                    <Field label="Accepted when" optional className="sm:col-span-2">
                      {(props) => (
                        <Input
                          {...props}
                          maxLength={1000}
                          value={step.details}
                          onChange={(event) => change(step.key, { details: event.target.value })}
                        />
                      )}
                    </Field>
                  </div>
                </li>
              ))}
            </ol>
            <div className="mt-4 flex flex-wrap items-center justify-between gap-4">
              <Button
                variant="secondary"
                disabled={steps.length >= 24}
                onClick={() =>
                  setSteps([
                    ...steps,
                    {
                      key: Math.max(...steps.map(({ key }) => key)) + 1,
                      title: '',
                      details: '',
                      amount: null,
                      dueOn: steps.at(-1)!.dueOn,
                    },
                  ])
                }
              >
                <Plus className="size-4" aria-hidden /> Add a milestone
              </Button>
              <p>
                <span className="mr-2 text-sm text-muted">Together</span>
                <Money micro={total} currency={currency} className="text-lg font-semibold" />
              </p>
            </div>
          </Panel>

          <Panel title="If you cannot agree">
            <div className="space-y-4">
              <Field label="Arbiter" hint="Decides only when one of you opens a dispute.">
                {(props) => (
                  <Select
                    {...props}
                    required
                    value={arbiter?.id ?? ''}
                    onChange={(event) => setArbiter(event.target.value)}
                  >
                    {arbiters.map((entry) => (
                      <option key={entry.id} value={entry.id}>
                        {entry.name}, {[entry.city, countryName(entry.country)].filter(Boolean).join(', ')}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <div className="grid gap-4 sm:grid-cols-3">
                <Field label="Days to decide">
                  {(props) => <Input {...props} {...term('arbiterDays')} />}
                </Field>
                <Field label="Fee of the arbiter, %">
                  {(props) => <Input {...props} {...term('arbiterFee')} />}
                </Field>
                <Field label="Seller’s share if silent, %">
                  {(props) => <Input {...props} {...term('fallback')} />}
                </Field>
              </div>
            </div>
          </Panel>

          <Panel title="Time and checks">
            <div className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-3">
                <Field label="Days to check the work">
                  {(props) => <Input {...props} {...term('reviewDays')} />}
                </Field>
                <Field label="Days to agree">{(props) => <Input {...props} {...term('acceptDays')} />}</Field>
              </div>
              <Checkbox
                label="Another company checks the work"
                hint="An inspector can accept it or ask for changes, like the buyer."
                checked={checked}
                onChange={setChecked}
              />
              {checked && <PartnerSearch label="Inspector" picked={inspector} onPick={setInspector} />}
            </div>
          </Panel>
        </div>

        <div className="min-w-0 space-y-6 xl:sticky xl:top-6">
          <Panel title="How it will run">
            <ol className="ml-5 list-decimal space-y-3 marker:font-bold">
              <li>
                {upper(buyer!)} {buyer === 'you' ? 'deposit' : 'deposits'} the money for a milestone. From
                then on neither side can take it alone.
              </li>
              <li>
                {upper(seller!)} {seller === 'you' ? 'hand' : 'hands'} in the work by the date of the
                milestone. If nothing comes, {buyer} can take the money back.
              </li>
              <li>
                {upper(buyer!)} {have(buyer!)} {plural(number(terms.reviewDays) || 0, 'day')} to accept it,
                ask for changes or open a dispute. No answer counts as accepted.
              </li>
              <li>
                In a dispute {arbiter?.name ?? 'the arbiter'} decides within{' '}
                {plural(number(terms.arbiterDays) || 0, 'day')} and gets{' '}
                {count(number(terms.arbiterFee) || 0, 2)}% of that milestone.
              </li>
              <li>
                If the arbiter stays silent, {count(number(terms.fallback) || 0, 2)}% goes to {seller} and{' '}
                {count(100 - (number(terms.fallback) || 0), 2)}% to {buyer}. Money never gets stuck.
              </li>
            </ol>
            {fees && (
              <p className="mt-4 border-t border-line pt-4 text-sm text-muted">
                Payvoy charges {percent(fees.bps)} when the money is deposited, up to {fees.capUsd} USD per
                deposit. {upper(buyer!)} {buyer === 'you' ? 'pay' : 'pays'} it.
              </p>
            )}
          </Panel>
          <FormError error={propose.error} />
          <Button type="submit" size="lg" loading={propose.isPending}>
            Propose the deal
          </Button>
        </div>
      </form>
    </>
  );
}
