import type { Account } from '@payvoy/api/contract';
import type { Currency } from '@payvoy/core';
import { useState } from 'react';
import { CurrencySelect, FormError } from '../../../components/forms';
import { Address } from '../../../components/money';
import { Button, Facts, Field, Input, Panel, readForm } from '../../../components/ui';
import { api } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { useAction } from '../../../lib/data';
import { countryName, formatDate } from '../../../lib/format';

const FIELDS = [
  { name: 'addressLine', label: 'Street and number', type: 'text' },
  { name: 'city', label: 'Postcode and city', type: 'text' },
  { name: 'email', label: 'Email for invoices', type: 'email' },
  { name: 'website', label: 'Website', type: 'url' },
  { name: 'registrationNo', label: 'Registration number', type: 'text' },
  { name: 'taxId', label: 'Tax number (VAT)', type: 'text' },
] as const;

export function Profile({ account: { organisation } }: { account: Account }) {
  const { isAdmin, is } = useAuth();
  const person = is('person');
  const [currency, setCurrency] = useState<Currency>(organisation.currency);
  const save = useAction(
    (form: Record<string, string>) =>
      api('/v1/account', {
        method: 'PATCH',
        body: { ...Object.fromEntries(FIELDS.map(({ name }) => [name, form[name] || null])), currency },
      }),
    { done: 'Saved.', quiet: true },
  );
  return (
    <div className="grid gap-6 lg:grid-cols-[3fr_2fr] lg:items-start">
      <form onSubmit={(event) => save.mutate(readForm(event))}>
        <Panel
          title={person ? 'Your details' : 'Company details'}
          description="They appear on your invoices and in the records that go with a payment. The chain never sees them."
        >
          <fieldset disabled={!isAdmin} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              {FIELDS.filter(({ name }) => !person || name !== 'registrationNo').map(
                ({ name, label, type }) => (
                  <Field key={name} label={label} optional>
                    {(props) => (
                      <Input {...props} name={name} type={type} defaultValue={organisation[name] ?? ''} />
                    )}
                  </Field>
                ),
              )}
              {is('company', 'person') && (
                <Field label="Main currency" hint="For totals on your desk.">
                  {(props) => <CurrencySelect {...props} value={currency} onChange={setCurrency} />}
                </Field>
              )}
            </div>
            <FormError error={save.error} />
            {isAdmin && (
              <Button type="submit" loading={save.isPending}>
                Save
              </Button>
            )}
          </fieldset>
        </Panel>
      </form>
      <Panel
        title="Fixed"
        description={
          person
            ? undefined
            : 'Name and country were checked when the account was opened. Ask Payvoy to change them.'
        }
      >
        <Facts
          items={[
            ['Name', organisation.name],
            ['Country', countryName(organisation.country)],
            ['On Payvoy since', formatDate(organisation.createdAt)],
            organisation.account && ['Account', <Address value={organisation.account} />],
          ]}
        />
      </Panel>
    </div>
  );
}
