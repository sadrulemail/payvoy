import type { Balances } from '@payvoy/api/contract';
import type { Currency } from '@payvoy/core';
import { useState } from 'react';
import { useApi } from '../lib/data';
import { amountText, today } from '../lib/format';
import { Checkbox, Choice, Field, Input, Select } from './ui';

export interface Funding {
  /** Which balance pays; null is the home currency. */
  funding: Currency | null;
  useBalances: boolean;
  payOn: string | null;
}

/** Where the money comes from, and when it goes. The same questions for bills, batches and payroll. */
export function useFunding(start: Partial<Funding> = {}) {
  return useState<Funding>({ funding: null, useBalances: true, payOn: null, ...start });
}

export function FundingFields({
  value,
  onChange,
  several = true,
}: {
  value: Funding;
  onChange: (value: Funding) => void;
  /** More than one payment: balances in the same currency can go first. */
  several?: boolean;
}) {
  const balances = useApi<Balances>('/v1/balances').data;
  const chosen = value.funding ?? balances?.home;
  return (
    <>
      <Field label="Pay from">
        {(props) => (
          <Select
            {...props}
            value={chosen ?? ''}
            disabled={!balances}
            onChange={(event) => onChange({ ...value, funding: event.target.value as Currency })}
          >
            {balances?.accounts
              .filter((entry) => entry.amount || entry.currency === chosen)
              .map((entry) => (
                <option key={entry.currency} value={entry.currency}>
                  {entry.currency} balance, {amountText(entry.amount)}
                </option>
              ))}
          </Select>
        )}
      </Field>
      {several && (
        <Checkbox
          checked={value.useBalances}
          onChange={(useBalances) => onChange({ ...value, useBalances })}
          label="Use balances in the same currency first"
          hint="Only what they do not cover is exchanged."
        />
      )}
      <Choice
        label="When"
        value={value.payOn ? 'day' : 'now'}
        onChange={(when) => onChange({ ...value, payOn: when === 'day' ? today(1) : null })}
        options={[
          { id: 'now', label: 'Once approved' },
          { id: 'day', label: 'On a certain day' },
        ]}
      />
      {value.payOn && (
        <Field label="Day" hint="The contract does not accept it earlier.">
          {(props) => (
            <Input
              {...props}
              type="date"
              required
              min={today()}
              value={value.payOn!}
              onChange={(event) => onChange({ ...value, payOn: event.target.value || today(1) })}
            />
          )}
        </Field>
      )}
    </>
  );
}
