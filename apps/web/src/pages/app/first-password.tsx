import type { User } from '@payvoy/api/contract';
import { FormError, NewPassword } from '../../components/forms';
import { Logo } from '../../components/logo';
import { Button, Field, Heading, Input, readForm } from '../../components/ui';
import { api, renewSession } from '../../lib/api';
import { useAuth, useUser } from '../../lib/auth';
import { useAction } from '../../lib/data';

/** The first thing after signing in with a password that somebody else chose. Nothing else opens before that. */
export function FirstPassword() {
  const { name, email, organization } = useUser();
  const { signIn, signOut } = useAuth();
  const choose = useAction(
    async ({ current, password }: Record<string, string>) => {
      const { token } = await renewSession<{ token: string }>('/v1/auth/password', { current, password });
      return { token, user: await api<User>('/v1/auth/me') };
    },
    { quiet: true, done: 'From now on only you know it.', onDone: ({ token, user }) => signIn(token, user) },
  );
  return (
    <div className="min-h-dvh">
      <header className="bg-rail px-5 py-4 text-white">
        <Logo />
      </header>
      <main id="content" className="mx-auto max-w-md px-5 py-12 sm:py-16">
        <Heading className="text-3xl">Choose your own password</Heading>
        <p className="mt-3 text-muted">
          Welcome, {name}. An administrator of {organization.name} gave you the password you just used, so you
          are not the only one who knows it. Nothing can be done in your name until you have your own.
        </p>
        <form className="mt-8 space-y-4" onSubmit={(event) => choose.mutate(readForm(event))}>
          {/* Password managers save the new password under this name. */}
          <input type="hidden" name="email" autoComplete="username" value={email} readOnly />
          <Field label="The password you were given">
            {(props) => (
              <Input {...props} name="current" type="password" required autoComplete="current-password" />
            )}
          </Field>
          <NewPassword label="Your own password" hint="At least 12 characters." />
          <FormError error={choose.error} />
          <div className="flex items-center gap-4 pt-2">
            <Button type="submit" size="lg" loading={choose.isPending}>
              Continue
            </Button>
            <Button variant="ghost" onClick={() => void signOut()}>
              Sign out
            </Button>
          </div>
        </form>
      </main>
    </div>
  );
}
