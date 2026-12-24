import type { Account, Order, User } from '@payvoy/api/contract';
import { ROLE_DETAILS, ROLES, type HumanRole } from '@payvoy/core';
import { FileSignature, Fingerprint, Server, UserPlus, Wallet } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { FormDialog, NewPassword } from '../../../components/forms';
import { KeyChoice } from '../../../components/key-choice';
import { Address } from '../../../components/money';
import {
  Badge,
  Button,
  Checkbox,
  cn,
  Dialog,
  Field,
  Folded,
  FOLDS,
  Input,
  Notice,
  Panel,
  Select,
  Table,
} from '../../../components/ui';
import { api } from '../../../lib/api';
import { useAuth, useUser } from '../../../lib/auth';
import { fromNow } from '../../../lib/format';

type Member = Account['people'][number];
type Key = Member['keys'][number];

const KEYS = {
  hosted: { label: 'Key kept by Payvoy', icon: Server },
  passkey: { label: 'Passkey', icon: Fingerprint },
  wallet: { label: 'Wallet', icon: Wallet },
  office: { label: 'Office key', icon: FileSignature },
} as const;

const signs = (role: string) => role === 'admin' || role === 'approver';

const KeyLine = ({ item }: { item: Key }) => {
  const { label, icon: Icon } = KEYS[item.kind];
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="flex items-center gap-2 whitespace-nowrap">
        <Icon className="size-4 shrink-0 text-muted" aria-hidden />
        {label}
      </span>
      {item.kind === 'passkey' && item.label && <span className="text-muted">{item.label}</span>}
      {item.status === 'pending' && <Badge tone="warn">Waits for approval</Badge>}
    </span>
  );
};

export function Team({ account }: { account: Account }) {
  const { isAdmin, is } = useAuth();
  const user = useUser();
  const [adding, setAdding] = useState(false);
  const [changing, setChanging] = useState<Member | null>(null);
  const hasMoney = is('company', 'person');
  return (
    <>
      {!is('person') && (
        <Panel
          title="People"
          flush
          actions={
            isAdmin && (
              <Button size="sm" onClick={() => setAdding(true)}>
                <UserPlus className="size-4" aria-hidden /> Add a person
              </Button>
            )
          }
        >
          <Table
            caption="People"
            head={[
              'Name',
              '~May',
              ...(hasMoney ? ['~Approves with'] : []),
              '~Two-step sign-in',
              '~Last here',
              '',
            ]}
          >
            {account.people.map((person) => (
              <tr key={person.id} className={person.active ? undefined : 'text-muted'}>
                <td className="font-medium">
                  {person.name}
                  <span className="block font-normal text-muted">{person.title ?? person.email}</span>
                  <Folded>
                    {person.active ? person.roleLabel : <Badge tone="stop">Cannot sign in</Badge>}
                    {person.keyIsBehind && (
                      <span className="mt-1.5 block">
                        <Badge tone="warn">Still has the old rights</Badge>
                      </span>
                    )}
                  </Folded>
                </td>
                <td className={FOLDS}>
                  {person.active ? person.roleLabel : <Badge tone="stop">Cannot sign in</Badge>}
                  {person.active && person.role !== 'system' && (
                    <span className="block text-muted">{ROLE_DETAILS[person.role]}</span>
                  )}
                </td>
                {hasMoney && (
                  <td className={FOLDS}>
                    {person.keys
                      .filter(({ status }) => status !== 'removed')
                      .map((item) => (
                        <KeyLine key={item.id} item={item} />
                      ))}
                    {!person.keys.some(({ status }) => status !== 'removed') &&
                      (person.active && signs(person.role) ? (
                        <Badge tone="warn">No key yet</Badge>
                      ) : (
                        <span className="text-muted">–</span>
                      ))}
                    {person.keyIsBehind && <Badge tone="warn">Still has the old rights</Badge>}
                  </td>
                )}
                <td className={FOLDS}>
                  {person.twoStep ? <Badge tone="ok">On</Badge> : <span className="text-muted">Off</span>}
                </td>
                <td className={cn('whitespace-nowrap', FOLDS)}>
                  {person.lastLoginAt ? fromNow(person.lastLoginAt) : 'Never'}
                </td>
                <td className="text-right">
                  {person.id === user.id ? (
                    <span className="text-sm text-muted">You</span>
                  ) : (
                    isAdmin && (
                      <Button size="sm" variant="ghost" onClick={() => setChanging(person)}>
                        Change
                      </Button>
                    )
                  )}
                </td>
              </tr>
            ))}
          </Table>
        </Panel>
      )}
      {hasMoney && signs(user.role) && <YourKey account={account} />}
      {hasMoney && account.otherKeys.some(({ status }) => status === 'active') && (
        <Panel
          title="Office key"
          description="Payvoy signs paperwork with it, so that nobody has to approve every invoice. The contract does not let it move money or change settings."
        >
          <ul className="space-y-2 text-sm">
            {account.otherKeys
              .filter(({ status }) => status === 'active')
              .map((item) => (
                <li key={item.id} className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  <KeyLine item={item} />
                  {item.address && <Address value={item.address} />}
                </li>
              ))}
          </ul>
        </Panel>
      )}
      {adding && <AddPerson hosted={account.hostedKeys && is('company')} onClose={() => setAdding(false)} />}
      {changing && (
        <ChangePerson
          key={changing.id}
          person={changing}
          hosted={account.hostedKeys}
          onClose={() => setChanging(null)}
        />
      )}
    </>
  );
}

const ABOUT_KEY: Record<Key['kind'], string> = {
  hosted:
    'You approve with one click. That is quick, but you trust this server with your key. With a passkey or a wallet, nobody else can approve in your name, Payvoy included.',
  passkey:
    'Your key is on your own device. The account’s contract checks your fingerprint or PIN approval itself.',
  wallet: 'Your key is in your own wallet. The account’s contract checks its signature itself.',
  office: '',
};

function YourKey({ account }: { account: Account }) {
  const user = useUser();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const keys = account.people.find(({ id }) => id === user.id)?.keys ?? [];
  const active = keys.find(({ status }) => status === 'active');
  const pending = keys.find(({ status }) => status === 'pending');
  return (
    <Panel
      title="Your key"
      description={active ? ABOUT_KEY[active.kind] : 'You approve with a key. You have none yet.'}
      actions={
        !pending && (
          <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
            {active ? 'Replace it' : 'Choose a key'}
          </Button>
        )
      }
    >
      <div className="space-y-2 text-sm">
        {active && (
          <p className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <KeyLine item={active} />
            {active.address && <Address value={active.address} />}
          </p>
        )}
        {pending && <KeyLine item={pending} />}
      </div>
      <Dialog open={open} onClose={() => setOpen(false)} title="How do you want to approve?">
        <p className="mb-4 text-sm text-muted">
          The new key works once administrators approved it. The one you have now is removed after that.
        </p>
        <KeyChoice
          submit="Use this key"
          first={active?.kind === 'passkey' ? 'wallet' : 'passkey'}
          onProof={async (proof) => {
            const order = await api<Order>('/v1/account/key', { method: 'PUT', body: proof });
            await navigate(`/app/approvals/${order.id}`);
          }}
        />
      </Dialog>
    </Panel>
  );
}

const RoleField = ({ value, onChange }: { value: HumanRole; onChange: (role: HumanRole) => void }) => (
  <Field label="May do" hint={ROLE_DETAILS[value]}>
    {(props) => (
      <Select {...props} value={value} onChange={(event) => onChange(event.target.value as HumanRole)}>
        {(Object.keys(ROLE_DETAILS) as HumanRole[]).map((role) => (
          <option key={role} value={role}>
            {ROLES[role]}
          </option>
        ))}
      </Select>
    )}
  </Field>
);

function AddPerson({ hosted, onClose }: { hosted: boolean; onClose: () => void }) {
  const { is } = useAuth();
  const [role, setRole] = useState<HumanRole>('member');
  return (
    <FormDialog
      open
      onClose={onClose}
      title="Add a person"
      submit="Add"
      action={({ name, email, title, password }) =>
        api<User>('/v1/account/people', { body: { name, email, title: title || null, role, password } })
      }
      done={(added) => `${added.name} can sign in now.`}
    >
      <Field label="Name">{(props) => <Input {...props} name="name" required autoComplete="off" />}</Field>
      <Field label="Email">
        {(props) => <Input {...props} name="email" type="email" required autoComplete="off" />}
      </Field>
      <Field label="Job title" optional>
        {(props) => <Input {...props} name="title" autoComplete="off" />}
      </Field>
      <RoleField value={role} onChange={setRole} />
      <NewPassword />
      {is('company') && signs(role) && (
        <p className="text-sm text-muted">
          {hosted
            ? 'Their key has to be approved before they can approve payments. You find the order under Approvals.'
            : 'They choose their key themselves, under Settings, after the first sign-in.'}
        </p>
      )}
    </FormDialog>
  );
}

function ChangePerson({ person, hosted, onClose }: { person: Member; hosted: boolean; onClose: () => void }) {
  const { is } = useAuth();
  const before = person.role as HumanRole;
  const [role, setRole] = useState<HumanRole>(before);
  const [active, setActive] = useState(person.active);
  const [renew, setRenew] = useState(false);
  const [resetTwoStep, setResetTwoStep] = useState(false);
  const change = {
    // Sent again, the same role asks administrators once more about the key.
    ...(role !== before || person.keyIsBehind ? { role } : {}),
    ...(active !== person.active ? { active } : {}),
    ...(resetTwoStep ? { resetTwoStep } : {}),
  };
  const key = person.keys.find(({ status }) => status === 'active');
  const hasKey = key !== undefined;
  const willSign = active && signs(role);
  // Somebody who sets a password could sign in with it and use the key kept here. So both change together, or not at all.
  const withNewKey = (renew || resetTwoStep) && willSign && hosted && is('company') && key?.kind === 'hosted';
  let onChain = '';
  if (is('company') && (change.role || change.active !== undefined)) {
    if (hasKey || (willSign && hosted))
      onChain = ' Their key gets its new rights once administrators approved the order, under Approvals.';
    else if (willSign) onChain = ' They choose their key themselves, under Settings, after the next sign-in.';
  }
  return (
    <FormDialog
      open
      onClose={onClose}
      title={person.name}
      submit="Save"
      action={({ password }) =>
        api<User>(`/v1/account/people/${person.id}`, {
          method: 'PATCH',
          body: { ...change, ...(renew ? { password } : {}) },
        })
      }
      done={withNewKey ? 'Prepared. It counts once administrators approved it.' : 'Saved.'}
    >
      {person.keyIsBehind && (
        <Notice tone="warn" title="The contract goes by the old rights">
          Administrators did not approve the last change to this key. Save, and they are asked again.
        </Notice>
      )}
      <RoleField value={role} onChange={setRole} />
      <div>
        <Checkbox label="Can sign in" checked={active} onChange={setActive} />
        <Checkbox label="Give a new first password" checked={renew} onChange={setRenew} />
        {person.twoStep && (
          <Checkbox
            label="Turn off two-step sign-in"
            hint="For somebody who lost both the phone and the recovery codes."
            checked={resetTwoStep}
            onChange={setResetTwoStep}
          />
        )}
      </div>
      {renew && <NewPassword />}
      <p className="text-sm text-muted">
        {withNewKey
          ? `Whoever gives out a password could also approve with the key Payvoy keeps for ${person.name}. So this starts to work together with a new key, once administrators approved it, under Approvals.`
          : `Saving signs ${person.name} out everywhere.${onChain}`}
      </p>
    </FormDialog>
  );
}
