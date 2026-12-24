import type { Account, Balances, Order } from '@payvoy/api/contract';
import { DAY, durationText, isAddress, type Currency } from '@payvoy/core';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { FormDialog, MoneyField } from '../../../components/forms';
import { Address } from '../../../components/money';
import { Button, Facts, Field, Input, Notice, Panel } from '../../../components/ui';
import { api } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { useAction, useApi } from '../../../lib/data';
import { formatDateTime, plural } from '../../../lib/format';
import { signNow } from '../../../lib/keys';

/**
 * Prepares a change of the account and signs it at once: in an emergency nobody should have to look for the order first.
 * Shows the order unless it went through already.
 */
function useOrder<Input = void>(prepare: (input: Input) => Promise<Order>, done: string) {
  const navigate = useNavigate();
  return {
    action: async (input: Input) => signNow(await prepare(input)),
    done: (order: Order) => (order.status === 'done' ? done : null),
    onDone: (order: Order) => {
      if (order.status !== 'done') void navigate(`/app/approvals/${order.id}`);
    },
  };
}

export function Safety({ account }: { account: Account }) {
  if (!account.organisation.account) return <Notice title="Open the account first" />;
  return (
    <>
      <Recovery account={account} />
      <Freeze account={account} />
      <RecoveryContact account={account} />
      <Withdraw account={account} />
    </>
  );
}

/** Only while somebody is bringing in a new key. */
function Recovery({ account }: { account: Account }) {
  const { recovery } = account.organisation;
  const { canWrite } = useAuth();
  const order = useOrder(
    () => api<Order>('/v1/account/stop-recovery', { method: 'POST' }),
    'The recovery is stopped.',
  );
  const stop = useAction(order.action, order);
  if (!recovery) return null;
  return (
    <Notice tone="stop" title="Somebody is bringing in a new key">
      <p>
        The recovery contact asked for it. The new key gets all rights on {formatDateTime(recovery.readyAt)}{' '}
        unless one of you stops it. If nobody in your team knows about this, stop it now.
      </p>
      {canWrite && (
        <Button variant="danger" className="mt-3" loading={stop.isPending} onClick={() => stop.mutate()}>
          Stop the recovery
        </Button>
      )}
    </Notice>
  );
}

function Freeze({ account }: { account: Account }) {
  const { frozen, policy } = account.organisation;
  const { canWrite, isAdmin } = useAuth();
  const [open, setOpen] = useState(false);
  const change = useOrder(
    () => api<Order>('/v1/account/freeze', { body: { frozen: !frozen } }),
    frozen ? 'Money can leave the account again.' : 'The account is frozen.',
  );
  return (
    <Panel
      title="Emergency stop"
      description="Stops everything that leaves the account: payments, pay runs, agents and exchanges. Money can still arrive. One administrator or approver is enough to pull it."
      actions={
        (frozen ? isAdmin : canWrite) && (
          <Button size="sm" variant={frozen ? 'primary' : 'danger'} onClick={() => setOpen(true)}>
            {frozen ? 'Let money leave again' : 'Freeze the account'}
          </Button>
        )
      }
    >
      <p className="flex items-center gap-2 font-medium">
        <span
          className={frozen ? 'size-2.5 rounded-full bg-stop' : 'size-2.5 rounded-full bg-ok'}
          aria-hidden
        />
        {frozen ? 'The account is frozen. No money leaves.' : 'The account works normally.'}
      </p>
      <FormDialog
        open={open}
        onClose={() => setOpen(false)}
        title={frozen ? 'Let money leave again?' : 'Freeze the account?'}
        submit={frozen ? 'Let money leave again' : 'Freeze now'}
        danger={!frozen}
        {...change}
        action={() => change.action()}
      >
        <p>
          {frozen
            ? `This takes ${plural(policy?.adminApprovals ?? 1, 'administrator', 'administrators')}. Planned payments go out as soon as it is approved.`
            : 'Nothing can leave the account from then on, whoever has approved it. To undo it, you need the administrators.'}
        </p>
      </FormDialog>
    </Panel>
  );
}

function RecoveryContact({ account }: { account: Account }) {
  const { guardian } = account.organisation;
  const { isAdmin } = useAuth();
  const [open, setOpen] = useState<'change' | 'remove' | null>(null);
  const change = useOrder(
    (body: { address: string | null; delayDays?: number }) =>
      api<Order>('/v1/account/guardian', { method: 'PUT', body }),
    'Saved.',
  );
  return (
    <Panel
      title="Recovery contact"
      description="For the day when all keys are lost. This address can bring in a new key, but only after a waiting time, in which any of you can stop it. It can never move money."
      actions={
        isAdmin && (
          <>
            {guardian && (
              <Button size="sm" variant="ghost" onClick={() => setOpen('remove')}>
                Remove
              </Button>
            )}
            <Button size="sm" variant="secondary" onClick={() => setOpen('change')}>
              {guardian ? 'Change' : 'Name a contact'}
            </Button>
          </>
        )
      }
    >
      {guardian ? (
        <Facts
          items={[
            ['Address', <Address value={guardian.address} full />],
            !!guardian.delay && ['Waiting time', durationText(guardian.delay)],
          ]}
        />
      ) : (
        <p className="text-muted">
          Nobody yet. If you lose every key, the money in the account is out of reach for good, for Payvoy
          too. Passkeys and keys kept by Payvoy would also be lost if this website were ever gone: only
          wallets work without it.
        </p>
      )}
      <FormDialog
        open={open === 'change'}
        onClose={() => setOpen(null)}
        title="Recovery contact"
        submit="Prepare"
        {...change}
        action={async ({ address, days }) => {
          if (!isAddress(address!))
            throw new Error('That is not an address. It starts with 0x and has 42 characters.');
          return change.action({ address, delayDays: Number(days) });
        }}
      >
        <Field
          label="Address"
          hint="For example a hardware wallet in your safe, or the wallet of your lawyer or a sister company."
        >
          {(props) => <Input {...props} name="address" className="serial" required autoComplete="off" />}
        </Field>
        <Field
          label="Waiting time in days"
          hint="Long enough for one of you to notice, also in the holidays."
        >
          {(props) => (
            <Input
              {...props}
              name="days"
              type="number"
              min={1}
              max={90}
              required
              defaultValue={guardian?.delay ? Math.round(guardian.delay / DAY) : 14}
              className="figures w-24 text-right"
            />
          )}
        </Field>
      </FormDialog>
      <FormDialog
        open={open === 'remove'}
        onClose={() => setOpen(null)}
        title="Remove the recovery contact?"
        submit="Remove"
        danger
        {...change}
        action={() => change.action({ address: null })}
      >
        <p>If all keys are lost after that, nobody can get at the money any more.</p>
      </FormDialog>
    </Panel>
  );
}

function Withdraw({ account }: { account: Account }) {
  const navigate = useNavigate();
  const { canWrite } = useAuth();
  const { account: address, policy, currency: home } = account.organisation;
  const balances = useApi<Balances>('/v1/balances');
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState<number | null>(null);
  const [currency, setCurrency] = useState<Currency>(home);
  const most = policy?.tiers.at(-1)?.approvals ?? 1;
  return (
    <Panel
      title="The way out"
      description="The account is a contract that belongs to you. If you leave Payvoy, or if its payment contract ever stands still, you can send the money anywhere directly from the account."
      actions={
        canWrite && (
          <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
            Withdraw
          </Button>
        )
      }
    >
      <Facts items={[address && ['Your account', <Address value={address} full />]]} />
      <FormDialog
        open={open}
        onClose={() => setOpen(false)}
        title="Withdraw from the account"
        submit="Prepare the withdrawal"
        action={async ({ to, name, note }) => {
          if (!isAddress(to!))
            throw new Error('That is not an address. It starts with 0x and has 42 characters.');
          return api<Order>('/v1/withdrawals', {
            body: { address: to, name, currency, amount, note: note || null },
          });
        }}
        onDone={({ id }) => void navigate(`/app/approvals/${id}`)}
      >
        <Notice tone="plain">
          Use this for your own addresses. It needs {plural(most, 'approval', 'approvals')} at any amount and
          gives no receipt. To pay somebody, make a payment.
        </Notice>
        <MoneyField
          label="Amount"
          amount={amount}
          currency={currency}
          onAmount={setAmount}
          onCurrency={setCurrency}
        />
        {balances.data && (
          <p className="!mt-1.5 text-sm text-muted">
            <button
              type="button"
              className="prose-link"
              onClick={() =>
                setAmount(balances.data.accounts.find((entry) => entry.currency === currency)?.amount ?? null)
              }
            >
              The whole balance
            </button>
          </p>
        )}
        <Field label="To address">
          {(props) => <Input {...props} name="to" className="serial" required autoComplete="off" />}
        </Field>
        <Field label="Whose address is it?">
          {(props) => <Input {...props} name="name" required autoComplete="off" />}
        </Field>
        <Field label="Reason" optional>
          {(props) => <Input {...props} name="note" autoComplete="off" />}
        </Field>
      </FormDialog>
    </Panel>
  );
}
