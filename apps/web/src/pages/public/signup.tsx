import type { User } from '@payvoy/api/contract';
import { currencyOf, type Currency } from '@payvoy/core';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { CountrySelect, CurrencySelect, FormError, NewPassword } from '../../components/forms';
import { Button, Choice, Field, Heading, Input, readForm } from '../../components/ui';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useAction, useMeta } from '../../lib/data';

export default function SignupPage() {
  const { signIn } = useAuth();
  const navigate = useNavigate();
  const demo = useMeta().data?.network.demo;
  const [kind, setKind] = useState<'company' | 'person'>('company');
  const [country, setCountry] = useState('');
  const [currency, setCurrency] = useState<Currency>('USD');
  const create = useAction(
    (form: Record<string, string>) =>
      api<{ token: string; user: User }>('/v1/auth/signup', {
        body: {
          organisation: {
            name: kind === 'company' ? form.organisation : form.name,
            kind,
            country,
            currency,
          },
          person: { name: form.name, email: form.email, password: form.password },
        },
      }),
    {
      quiet: true,
      onDone(answer) {
        signIn(answer.token, answer.user);
        void navigate('/app');
      },
    },
  );

  return (
    <div className="mx-auto max-w-xl px-5 py-12 sm:py-16">
      <Heading className="text-4xl">Open an account</Heading>
      <p className="mt-3 text-muted">
        First your sign-in. After that you make the key that approves payments, and the account opens on the
        chain.
        {demo && ' This is a demo network, so please do not use real names or a password you use elsewhere.'}
      </p>
      <form className="mt-8 space-y-5" onSubmit={(event) => create.mutate(readForm(event))}>
        <Choice
          label="Who is it for?"
          value={kind}
          onChange={setKind}
          options={[
            { id: 'company', label: 'A company', hint: 'Several people, approval rules, payroll' },
            { id: 'person', label: 'Just me', hint: 'Get paid, invoice, hold and convert money' },
          ]}
        />
        {kind === 'company' && (
          <Field label="Name of the company">
            {(props) => (
              <Input
                {...props}
                name="organisation"
                required
                minLength={2}
                maxLength={140}
                autoComplete="organization"
              />
            )}
          </Field>
        )}
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Country">
            {(props) => (
              <CountrySelect
                {...props}
                required
                none="Choose"
                value={country}
                onChange={(event) => {
                  setCountry(event.target.value);
                  setCurrency(currencyOf(event.target.value));
                }}
              />
            )}
          </Field>
          <Field label="Main currency" hint="You can hold all of them.">
            {(props) => <CurrencySelect {...props} value={currency} onChange={setCurrency} />}
          </Field>
        </div>
        <Field label="Your name">
          {(props) => (
            <Input {...props} name="name" required minLength={2} maxLength={120} autoComplete="name" />
          )}
        </Field>
        <Field label="Email">
          {(props) => (
            <Input {...props} name="email" type="email" required maxLength={200} autoComplete="email" />
          )}
        </Field>
        <NewPassword
          label="Password"
          hint="At least 12 characters. It signs you in, but cannot move money by itself."
        />
        <FormError error={create.error} />
        <Button type="submit" size="lg" loading={create.isPending}>
          Continue
        </Button>
      </form>
      <p className="mt-6 text-sm text-muted">
        You already have an account?{' '}
        <Link to="/login" className="prose-link">
          Sign in
        </Link>
      </p>
    </div>
  );
}
