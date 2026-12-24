import type { User } from '@payvoy/api/contract';
import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router';
import { FormError } from '../../components/forms';
import { Button, Field, Heading, Input, readForm } from '../../components/ui';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useAction, useMeta } from '../../lib/data';

type Answer = { token: string; user: User } | { mfaRequired: true; challenge: string };

export default function LoginPage() {
  const { user, signIn } = useAuth();
  const navigate = useNavigate();
  const state = useLocation().state as { from?: string } | null;
  const demo = useMeta().data?.demo;
  const [challenge, setChallenge] = useState<string | null>(null);

  const enter = useAction(
    (input: { path: string; body: object }) => api<Answer>(input.path, { body: input.body }),
    {
      quiet: true,
      onDone(answer) {
        if ('mfaRequired' in answer) return setChallenge(answer.challenge);
        signIn(answer.token, answer.user);
        void navigate(state?.from ?? '/app', { replace: true });
      },
    },
  );
  const login = (email: string, password: string) =>
    enter.mutate({ path: '/v1/auth/login', body: { email, password } });

  if (user && !enter.isPending) return <Navigate to={state?.from ?? '/app'} replace />;

  return (
    <div className="mx-auto grid max-w-6xl gap-x-16 gap-y-12 px-5 py-12 sm:py-16 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <div>
        <Heading className="text-4xl">{challenge ? 'One more step' : 'Sign in'}</Heading>
        {challenge ? (
          <form
            key="code"
            className="mt-8 space-y-4"
            onSubmit={(event) =>
              enter.mutate({
                path: '/v1/auth/login/verify',
                body: { challenge, code: readForm(event).code },
              })
            }
          >
            <Field label="Code from your authenticator app" hint="Or one of your recovery codes.">
              {(props) => (
                <Input
                  {...props}
                  name="code"
                  required
                  autoFocus
                  autoComplete="one-time-code"
                  className="serial h-12 text-lg tracking-widest"
                />
              )}
            </Field>
            <FormError error={enter.error} />
            <div className="flex items-center gap-4">
              <Button type="submit" size="lg" loading={enter.isPending}>
                Continue
              </Button>
              <Button variant="ghost" onClick={() => setChallenge(null)}>
                Start again
              </Button>
            </div>
          </form>
        ) : (
          <form
            key="password"
            className="mt-8 space-y-4"
            onSubmit={(event) => {
              const form = readForm(event);
              login(form.email!, form.password!);
            }}
          >
            <Field label="Email">
              {(props) => <Input {...props} name="email" type="email" required autoComplete="username" />}
            </Field>
            <Field label="Password">
              {(props) => (
                <Input {...props} name="password" type="password" required autoComplete="current-password" />
              )}
            </Field>
            <FormError error={enter.error} />
            <Button type="submit" size="lg" loading={enter.isPending}>
              Sign in
            </Button>
            <p className="pt-2 text-sm text-muted">
              No account yet?{' '}
              <Link to="/signup" className="prose-link">
                Open one
              </Link>
            </p>
          </form>
        )}
      </div>

      {demo && !challenge && (
        <section aria-labelledby="demo-title">
          <h2 id="demo-title" className="head text-2xl">
            Or look around as someone from the demo
          </h2>
          <p className="mt-2 max-w-[60ch] text-muted">
            Eight made-up people who already do business with each other. What you change, the others see.
          </p>
          <ul className="mt-6 border-t border-line">
            {demo.accounts.map((account) => (
              <li key={account.email} className="border-b border-line">
                <button
                  type="button"
                  disabled={enter.isPending}
                  onClick={() => login(account.email, demo.password)}
                  className="group grid w-full gap-x-6 py-3.5 text-left hover:bg-sunken/60 disabled:opacity-60 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] sm:px-3"
                >
                  <span>
                    <span className="block font-semibold group-hover:underline">{account.person}</span>
                    <span className="block text-sm text-muted">
                      {account.organisation === account.person ? account.role : account.organisation}
                    </span>
                  </span>
                  <span className="text-sm text-muted">
                    {account.organisation !== account.person && (
                      <span className="block font-medium text-ink">{account.role}</span>
                    )}
                    {account.about}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
