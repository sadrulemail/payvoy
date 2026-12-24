import type { Balances, ConversionPreview, Order, Rates, Trades } from '@payvoy/api/contract';
import { formatMoney, FX_TOLERANCE_BPS, isCurrency, readAmount, toMicro, type Currency } from '@payvoy/core';
import { ArrowRight, Repeat } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { Line } from '../../components/charts';
import { CurrencySelect, FormDialog, FormError, MoneyField } from '../../components/forms';
import { TradesTable } from '../../components/lists';
import { Money, Slip, SlipField } from '../../components/money';
import { Button, cn, Field, Input, Load, Notice, PageHeader, Panel } from '../../components/ui';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useAction, useApi, usePreview, useSettled } from '../../lib/data';
import { formatDate, formatDay, formatRate, percent } from '../../lib/format';

export default function ConvertPage() {
  const balances = useApi<Balances>('/v1/balances', { refetchMs: 30_000 });
  const trades = useApi<Trades>('/v1/conversions');
  return (
    <>
      <PageHeader
        title="Convert"
        description="Both amounts change hands in one step, so neither side can keep both. The rate is checked against a reference by the contract."
      />
      <Load query={balances}>
        {(data) => (
          <div className="space-y-6">
            <Exchange balances={data} />
            <Rules balances={data} />
            <Panel title="Exchanges so far" flush>
              <Load query={trades}>{(rows) => <TradesTable trades={rows} />}</Load>
            </Panel>
          </div>
        )}
      </Load>
    </>
  );
}

/** Either amount can be typed; the other one follows. Pages that need a currency link here with ?buy=BRL&amount=1200. */
function Exchange({ balances }: { balances: Balances }) {
  const navigate = useNavigate();
  const { canWrite } = useAuth();
  const [params] = useSearchParams();
  const wanted = params.get('buy');
  const target = isCurrency(wanted) ? wanted : balances.home;
  const richest = [...balances.accounts]
    .filter(({ currency }) => currency !== target)
    .sort((a, b) => b.usd - a.usd)[0];
  const [sell, setSell] = useState<Currency>(richest?.currency ?? (target === 'USD' ? 'EUR' : 'USD'));
  const [buy, setBuy] = useState<Currency>(target);
  const [{ side, amount }, setTyped] = useState<{ side: 'sellAmount' | 'buyAmount'; amount: number | null }>(
    () => {
      const needed = wanted ? readAmount(params.get('amount') ?? '') : null;
      return needed ? { side: 'buyAmount', amount: toMicro(needed) } : { side: 'sellAmount', amount: null };
    },
  );
  const account = balances.accounts.find(({ currency }) => currency === sell);
  const available = Math.max((account?.amount ?? 0) - (account?.planned ?? 0), 0);
  const body = amount ? { sell, buy, [side]: amount } : null;
  const preview = usePreview<ConversionPreview>('/v1/fx/preview', useSettled(body, 250));
  const best = amount ? preview.data?.offers[0] : undefined;
  const given = side === 'sellAmount' ? amount : best ? preview.data!.sellAmount : null;
  const order = useAction(() => api<Order>('/v1/conversions', { body: body! }), {
    quiet: true,
    onDone: ({ id }) => void navigate(`/app/approvals/${id}`),
  });
  // The same currency on both sides makes no sense: the other side takes over what was there before.
  const from = (next: Currency) => {
    if (next === buy) setBuy(sell);
    setSell(next);
  };
  const into = (next: Currency) => {
    if (next === sell) setSell(buy);
    setBuy(next);
  };
  return (
    <div className="grid gap-6 xl:grid-cols-2 xl:items-start">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          order.mutate();
        }}
      >
        <Panel title="Exchange now">
          <div className="space-y-4">
            <MoneyField
              label="You give"
              amount={given}
              currency={sell}
              onAmount={(next) => setTyped({ side: 'sellAmount', amount: next })}
              onCurrency={from}
              hint={
                <>
                  {formatMoney(available, sell)} free.{' '}
                  {available > 0 && (
                    <button
                      type="button"
                      className="prose-link"
                      onClick={() => setTyped({ side: 'sellAmount', amount: available })}
                    >
                      Take all of it
                    </button>
                  )}
                </>
              }
            />
            <MoneyField
              label={side === 'buyAmount' ? 'You get at least' : 'You get about'}
              amount={side === 'buyAmount' ? amount : (best?.buyAmount ?? null)}
              currency={buy}
              onAmount={(next) => setTyped({ side: 'buyAmount', amount: next })}
              onCurrency={into}
            />
            {amount && preview.data && (
              <Slip
                stub={
                  <div className="space-y-3">
                    <SlipField label="From">{best?.provider ?? '–'}</SlipField>
                    <SlipField label="Rate">
                      {best ? (
                        <span className="figures">
                          1 {sell} = {formatRate(best.rate)} {buy}
                        </span>
                      ) : (
                        '–'
                      )}
                    </SlipField>
                  </div>
                }
              >
                {best ? (
                  <>
                    <p className="text-sm">
                      {percent(best.spreadBps)} off the reference rate. The contract refuses anything below{' '}
                      <Money
                        micro={preview.data.minBuyAmount ?? 0}
                        currency={buy}
                        className="font-semibold"
                      />
                      .
                    </p>
                    {side === 'buyAmount' && (
                      <p className="mt-2 text-sm text-muted">
                        You give {percent(FX_TOLERANCE_BPS)} more than the offer costs right now, so that the
                        amount arrives even if the rate moves. All of it is exchanged.
                      </p>
                    )}
                    {preview.data.offers.length > 1 && (
                      <ul className="mt-3 divide-y divide-line border-t border-line text-sm">
                        {preview.data.offers.map((offer) => (
                          <li
                            key={offer.provider}
                            className={cn(
                              'flex justify-between gap-4 py-1.5',
                              offer === best ? 'font-medium' : 'text-muted',
                            )}
                          >
                            <span>{offer.provider}</span>
                            {side === 'sellAmount' ? (
                              <Money micro={offer.buyAmount} currency={buy} />
                            ) : (
                              <Money micro={offer.sellAmount} currency={sell} />
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </>
                ) : (
                  <p className="text-sm">
                    Nobody offers this exchange at the moment. Try a smaller amount or another currency.
                  </p>
                )}
              </Slip>
            )}
            <FormError error={order.error ?? preview.error} />
            {given !== null && given > available && (
              <Notice tone="warn">This is more than the {sell} balance has free.</Notice>
            )}
            {canWrite && (
              <Button
                type="submit"
                loading={order.isPending}
                disabled={!best || given === null || given > available}
              >
                Prepare the exchange
              </Button>
            )}
          </div>
        </Panel>
      </form>
      <RateHistory sell={sell} buy={buy} />
    </div>
  );
}

function RateHistory({ sell, buy }: { sell: Currency; buy: Currency }) {
  const rates = useApi<Rates>('/v1/fx/rates?days=90', { refetchMs: 60_000 });
  return (
    <Load query={rates}>
      {(data) => {
        const [from, to] = [sell, buy].map((code) =>
          data.currencies.find(({ currency }) => currency === code),
        );
        const other = new Map(to?.history.map(({ date, usd }) => [date, usd]));
        const points = (from?.history ?? []).flatMap(({ date, usd }) => {
          const base = other.get(date);
          return base ? [{ key: date, title: formatDay(date), value: usd / base }] : [];
        });
        const first = points[0]?.value;
        const last = points.at(-1)?.value;
        const change = first && last ? (100 * (last - first)) / first : 0;
        return (
          <Panel title={`1 ${sell} in ${buy}`} description={data.source}>
            {points.length > 1 && last ? (
              <>
                <p className="mb-3">
                  <span className="figures head text-2xl">{formatRate(last)}</span>{' '}
                  <span className="text-sm text-muted">
                    {change >= 0 ? 'up' : 'down'} {Math.abs(change).toFixed(1)}% since{' '}
                    {formatDate(points[0]!.key)}
                  </span>
                </p>
                <Line label={`Value of 1 ${sell} in ${buy}`} points={points} format={formatRate} name={buy} />
              </>
            ) : (
              <p className="text-muted">No history for this pair yet.</p>
            )}
          </Panel>
        );
      }}
    </Load>
  );
}

type Rule = Balances['rules'][number];

/** Standing orders the contract carries out by itself, whoever sends the money. */
function Rules({ balances }: { balances: Balances }) {
  const { isAdmin } = useAuth();
  const [editing, setEditing] = useState<Currency | null>(null);
  const rule = (currency: Currency) => balances.rules.find((entry) => entry.currency === currency);
  return (
    <Panel
      title="Convert by itself"
      description="For money that arrives in a currency you do not want to hold. A rule is part of your account's contract: it can only turn one of your balances into another."
      flush
    >
      <ul className="divide-y divide-line border-t border-line">
        {balances.accounts.map(({ currency, amount }) => {
          const now = rule(currency);
          return (
            <li key={currency} className="flex flex-wrap items-center gap-x-6 gap-y-1 px-5 py-3">
              <Money micro={amount} currency={currency} className="w-44 font-semibold" />
              <span className="min-w-0 flex-1 basis-60 text-sm">
                {now ? (
                  <span className="flex flex-wrap items-center gap-x-2">
                    <Repeat className="size-4" aria-hidden />
                    {now.keep > 0
                      ? `Everything above ${formatMoney(now.keep, currency)}`
                      : 'Everything that arrives'}
                    <ArrowRight className="size-4" aria-label="into" /> {now.into}
                    <span className="text-muted">
                      at most {percent(now.maxSpreadBps)} off the reference rate
                    </span>
                  </span>
                ) : (
                  <span className="text-muted">
                    {currency === balances.home ? 'Your main currency. Stays as it is.' : 'Stays as it is.'}
                  </span>
                )}
              </span>
              {isAdmin && (
                <Button size="sm" variant="ghost" onClick={() => setEditing(currency)}>
                  {now ? 'Change' : 'Set a rule'}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {editing && (
        <RuleDialog
          key={editing}
          currency={editing}
          home={balances.home}
          rule={rule(editing)}
          held={balances.accounts.find(({ currency }) => currency === editing)?.amount ?? 0}
          onClose={() => setEditing(null)}
        />
      )}
    </Panel>
  );
}

function RuleDialog({
  currency,
  home,
  rule,
  held,
  onClose,
}: {
  currency: Currency;
  home: Currency;
  rule: Rule | undefined;
  /** What the account holds in this currency now. */
  held: number;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const [into, setInto] = useState<Currency | ''>(rule?.into ?? (currency === home ? '' : home));
  const [keep, setKeep] = useState<number | null>(rule?.keep ?? null);
  const [spread, setSpread] = useState(String((rule?.maxSpreadBps ?? 100) / 100));
  const above = held - (keep ?? 0);
  return (
    <FormDialog
      open
      onClose={onClose}
      title={`When ${currency} arrives`}
      submit="Prepare the rule"
      action={() =>
        api<Order>(`/v1/conversion-rules/${currency}`, {
          method: 'PUT',
          body: into
            ? { into, keep: keep ?? 0, maxSpreadBps: Math.round(Number(spread.replace(',', '.')) * 100) }
            : { into: null },
        })
      }
      onDone={({ id }) => void navigate(`/app/approvals/${id}`)}
    >
      <Field label="Convert it into">
        {(props) => <CurrencySelect {...props} value={into} onChange={setInto} none="Nothing, keep it" />}
      </Field>
      {into && (
        <>
          <MoneyField
            label="Always keep"
            amount={keep}
            currency={currency}
            onAmount={setKeep}
            required={false}
            hint="For bills you pay in this currency."
          />
          <Field
            label="At most this far off the reference rate, %"
            hint="If no provider is that good, the money waits and the rule tries again."
          >
            {(props) => (
              <Input
                {...props}
                inputMode="decimal"
                required
                className="figures w-28 text-right"
                value={spread}
                onChange={(event) => setSpread(event.target.value)}
              />
            )}
          </Field>
          {above > 0 && (
            <Notice>
              It starts with what is there: {formatMoney(above, currency)} are converted as soon as the rule
              is approved.
            </Notice>
          )}
        </>
      )}
    </FormDialog>
  );
}
