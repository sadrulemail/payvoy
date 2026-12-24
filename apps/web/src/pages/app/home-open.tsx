import type { Home } from '@payvoy/api/contract';
import { KeyChoice } from '../../components/key-choice';
import { LinkButton, Notice, PageHeader, Panel } from '../../components/ui';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useAction } from '../../lib/data';

type Organisation = Extract<Home, { opened: false }>['organisation'];

/** The last step of joining: the first key, and with it the account on the chain. */
export function OpenAccount({ organisation }: { organisation: Organisation }) {
  const { user } = useAuth();
  const open = useAction((proof: object) => api('/v1/account/open', { body: proof }), {
    done: 'Your account is open.',
    quiet: true,
  });
  if (organisation.status === 'suspended') {
    return (
      <>
        <PageHeader title="No account" />
        <Panel title={`Payvoy has not opened an account for ${organisation.name}`}>
          <p className="max-w-[60ch] text-muted">
            The check of your sign-up ended with a no, so nothing can be paid or invoiced here. If you think
            that is a mistake, ask Payvoy to look at it again.
          </p>
        </Panel>
      </>
    );
  }
  if (organisation.status !== 'active') {
    return (
      <>
        <PageHeader title="Almost there" />
        <Panel title="Payvoy is checking your sign-up">
          <p className="max-w-[60ch] text-muted">
            New customers are compared with sanctions lists before their first payment. As soon as somebody
            has looked at it, you can make your key and open the account here.
          </p>
        </Panel>
      </>
    );
  }
  if (user?.role !== 'admin') {
    return (
      <>
        <PageHeader title="The account is not open yet" />
        <Notice>An administrator of {organisation.name} has to open it first.</Notice>
      </>
    );
  }
  return (
    <>
      <PageHeader
        title="Make your key, open the account"
        description={`${organisation.name} gets an account of its own on the chain. Only keys that you and your colleagues hold can move money out of it.`}
      />
      <div className="grid gap-10 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
        <Panel title="How do you want to approve?" description="You can change this later.">
          <KeyChoice submit="Open the account" onProof={(proof) => open.mutateAsync(proof)} />
        </Panel>
        <div className="space-y-3 text-muted">
          <h2 className="font-semibold text-ink">What happens now</h2>
          <p>
            Your device makes a key and shows Payvoy the public half. Payvoy then sets up the account contract
            with that key as its only administrator, and pays the network fee.
          </p>
          <p>
            You start with a simple rule: one approval for everything. Add colleagues and stricter rules in
            the settings before larger amounts arrive.
          </p>
        </div>
      </div>
    </>
  );
}

export const AccountMissing = () => (
  <Panel title="Open the account first">
    <p className="text-muted">You need a key and an account before you can do this.</p>
    <LinkButton to="/app" className="mt-4">
      Open the account
    </LinkButton>
  </Panel>
);
