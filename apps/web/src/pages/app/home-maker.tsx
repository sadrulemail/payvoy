import type { Desk } from '@payvoy/api/contract';
import { CURRENCIES, CURRENCY_CODES, type Currency } from '@payvoy/core';
import { useState } from 'react';
import { FormDialog, MoneyField } from '../../components/forms';
import { TradesTable } from '../../components/lists';
import { Address, Money, MoneyCell } from '../../components/money';
import { Badge, Button, Facts, Field, Figure, Input, PageHeader, Panel, Table } from '../../components/ui';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useAction, useMeta } from '../../lib/data';
import { count, percent, shortAmount } from '../../lib/format';

/** Hundredths of a per cent, from what somebody typed as per cent. */
const toBps = (text: string | undefined) => Math.round(Number((text || '0').replace(',', '.')) * 100);

/** The desk of a liquidity provider: what it holds, its margins, and what it traded. */
export function MakerHome({ desk }: { desk: Desk }) {
  const { isAdmin } = useAuth();
  const demo = useMeta().data?.network.demo;
  const [open, setOpen] = useState<'terms' | 'demo' | null>(null);
  const [max, setMax] = useState<number | null>(desk.maxUsd);
  const [amount, setAmount] = useState<number | null>(100_000_000_000);
  const [currency, setCurrency] = useState<Currency>('USD');
  const close = () => setOpen(null);
  const toggle = useAction(() => api('/v1/desk', { method: 'PATCH', body: { active: !desk.active } }), {
    done: desk.active ? 'You no longer quote.' : 'You quote again.',
  });
  return (
    <>
      <PageHeader
        title="Desk"
        description="Customers’ conversions are filled from what you hold here, whenever your rate is the best one. Both sides move in the same transaction."
        actions={
          isAdmin && (
            <>
              <Button variant="secondary" onClick={() => toggle.mutate()} loading={toggle.isPending}>
                {desk.active ? 'Stop quoting' : 'Quote again'}
              </Button>
              <Button onClick={() => setOpen('terms')}>Change terms</Button>
            </>
          )
        }
      />
      <div className="space-y-6">
        <Panel>
          <div className="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4">
            <Figure
              label="Status"
              value={desk.active ? 'Quoting' : 'Paused'}
              note={desk.active ? 'in every direction you hold' : 'no customer sees your rates'}
            />
            <Figure label="Trades" value={count(desk.totals.trades)} />
            <Figure label="Volume" value={shortAmount(desk.totals.volumeUsd)} note="USD" />
            <Figure
              label="Earned"
              value={shortAmount(desk.totals.earnedUsd)}
              note="USD, against the reference rate"
            />
          </div>
        </Panel>
        <div className="grid gap-6 lg:grid-cols-[minmax(0,8fr)_minmax(0,5fr)] lg:items-start">
          <Panel
            title="Holdings"
            flush
            actions={
              demo &&
              isAdmin && (
                <Button size="sm" variant="secondary" onClick={() => setOpen('demo')}>
                  Take some demo money
                </Button>
              )
            }
          >
            <Table caption="Holdings" head={['Currency', '>Amount', '>In USD']}>
              {desk.holdings.map((entry) => (
                <tr key={entry.currency}>
                  <td>
                    <b>{entry.currency}</b>{' '}
                    <span className="text-muted">{CURRENCIES[entry.currency].name}</span>
                  </td>
                  <MoneyCell micro={entry.amount} currency={entry.currency} />
                  <MoneyCell micro={entry.usd} currency="USD" />
                </tr>
              ))}
            </Table>
          </Panel>
          <Panel title="Terms">
            <Facts
              items={[
                ['Your margin', percent(desk.spreadBps)],
                ...CURRENCY_CODES.filter((code) => desk.extraBps[code]).map((code): [string, string] => [
                  `On top for ${code}`,
                  percent(desk.extraBps[code]!),
                ]),
                ['Largest trade', <Money micro={desk.maxUsd} currency="USD" />],
                ['The contract refuses above', percent(desk.maxSpreadBps)],
                ['Account', <Address value={desk.account} />],
              ]}
            />
          </Panel>
        </div>
        <Panel
          title={
            <>
              Trades <Badge>{count(desk.totals.trades)}</Badge>
            </>
          }
          flush
        >
          <TradesTable trades={desk.trades} provider={false} />
        </Panel>
      </div>

      <FormDialog
        open={open === 'terms'}
        onClose={close}
        title="Change terms"
        submit="Save"
        done="New quotes use these terms."
        action={(form) =>
          api('/v1/desk', {
            method: 'PATCH',
            body: {
              spreadBps: toBps(form.spread),
              extraBps: Object.fromEntries(CURRENCY_CODES.map((code) => [code, toBps(form[code])])),
              maxUsd: max,
            },
          })
        }
      >
        <Field label="Margin, in per cent of the reference rate">
          {(props) => (
            <Input
              {...props}
              name="spread"
              inputMode="decimal"
              required
              defaultValue={desk.spreadBps / 100}
            />
          )}
        </Field>
        <fieldset>
          <legend className="mb-1.5 text-sm font-medium">On top, for currencies that cost you more</legend>
          <div className="grid grid-cols-3 gap-3">
            {CURRENCY_CODES.map((code) => (
              <label key={code} className="text-sm text-muted">
                {code}
                <Input
                  name={code}
                  inputMode="decimal"
                  className="mt-1"
                  defaultValue={(desk.extraBps[code] ?? 0) / 100}
                />
              </label>
            ))}
          </div>
        </fieldset>
        <MoneyField
          label="Largest single trade"
          amount={max}
          onAmount={setMax}
          currency="USD"
          only={['USD']}
        />
      </FormDialog>
      <FormDialog
        open={open === 'demo'}
        onClose={close}
        title="Take some demo money"
        submit="Add it"
        done="Added to your holdings."
        action={() =>
          api('/v1/balances/demo-money', { body: { currency, amount: Math.floor((amount ?? 0) / 1e6) } })
        }
      >
        <MoneyField
          label="Amount"
          amount={amount}
          onAmount={setAmount}
          currency={currency}
          onCurrency={setCurrency}
          hint="Whole units. These coins have no value."
        />
      </FormDialog>
    </>
  );
}
