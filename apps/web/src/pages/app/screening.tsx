import type { ScreeningCases } from '@payvoy/api/contract';
import { isAddress } from '@payvoy/core';
import { useState } from 'react';
import { FormDialog } from '../../components/forms';
import {
  Badge,
  Button,
  Choice,
  Empty,
  Field,
  Input,
  Load,
  PageHeader,
  Panel,
  Textarea,
  type Tone,
} from '../../components/ui';
import { api } from '../../lib/api';
import { useApi } from '../../lib/data';
import { formatDateTime, fromNow } from '../../lib/format';

type Case = ScreeningCases[number];

const STATES: Record<string, { label: string; tone: Tone }> = {
  open: { label: 'Open', tone: 'warn' },
  cleared: { label: 'Not the same', tone: 'ok' },
  confirmed: { label: 'The same: blocked', tone: 'stop' },
};

/** For the operator: names that look like one on a sanctions list, or like another customer’s. */
export default function ScreeningPage() {
  const cases = useApi<ScreeningCases>('/v1/platform/screening');
  const [deciding, setDeciding] = useState<{ entry: Case; same: boolean } | null>(null);
  const [blocking, setBlocking] = useState(false);
  return (
    <>
      <PageHeader
        title="Screening"
        description="Every new customer and payee is compared with the sanctions list, and new customers with those who are here already. A likeness holds them until somebody decides."
        actions={
          <Button variant="secondary" onClick={() => setBlocking(true)}>
            Block an address
          </Button>
        }
      />
      <Load query={cases}>
        {(rows) =>
          rows.length ? (
            <ul className="space-y-4">
              {rows.map((entry) => (
                <li key={entry.id}>
                  <Panel
                    title={entry.name}
                    description={
                      entry.context === 'Sign-up'
                        ? `Signed up ${fromNow(entry.createdAt)}`
                        : `${entry.context} of ${entry.organisation ?? 'a former customer'}, ${fromNow(entry.createdAt)}`
                    }
                    actions={<Badge tone={STATES[entry.status]?.tone}>{STATES[entry.status]?.label}</Badge>}
                  >
                    <ul className="divide-y divide-line border-y border-line">
                      {entry.matches.map((match) => (
                        <li
                          key={match.reference}
                          className="flex flex-wrap items-baseline gap-x-4 gap-y-1 py-3"
                        >
                          <span className="font-medium">{match.name}</span>
                          <span className="text-sm text-muted">
                            {match.list}, <span className="serial">{match.reference}</span>
                          </span>
                          <span className="ml-auto text-sm">
                            <span className="figures font-semibold">{Math.round(match.score * 100)}%</span>{' '}
                            alike
                          </span>
                        </li>
                      ))}
                    </ul>
                    {entry.status === 'open' ? (
                      <div className="mt-4 flex flex-wrap gap-3">
                        <Button variant="secondary" onClick={() => setDeciding({ entry, same: false })}>
                          Not the same
                        </Button>
                        <Button variant="danger" onClick={() => setDeciding({ entry, same: true })}>
                          It is the same
                        </Button>
                      </div>
                    ) : (
                      entry.reviewedAt && (
                        <div className="mt-4 text-sm">
                          {entry.reason && <p>{entry.reason}</p>}
                          <p className="text-muted">
                            Decided by {entry.reviewer ?? 'the operator'}, {formatDateTime(entry.reviewedAt)}
                          </p>
                        </div>
                      )
                    )}
                  </Panel>
                </li>
              ))}
            </ul>
          ) : (
            <Panel>
              <Empty title="No matches" />
            </Panel>
          )
        }
      </Load>
      {deciding && <DecideDialog {...deciding} onClose={() => setDeciding(null)} />}
      {blocking && <BlockDialog onClose={() => setBlocking(false)} />}
    </>
  );
}

function DecideDialog({ entry, same, onClose }: { entry: Case; same: boolean; onClose: () => void }) {
  const signUp = entry.context === 'Sign-up';
  return (
    <FormDialog
      open
      onClose={onClose}
      title={same ? `${entry.name} is on the list?` : `${entry.name} is somebody else?`}
      submit={same ? 'Block' : 'Clear'}
      danger={same}
      action={({ reason }) =>
        api(`/v1/platform/screening/${entry.id}`, {
          body: { decision: same ? 'confirmed' : 'cleared', reason },
        })
      }
      done={same ? 'Blocked.' : 'Cleared. They can go on.'}
    >
      <p className="text-muted">
        {same
          ? signUp
            ? 'The sign-up is refused and the organisation suspended.'
            : 'The address goes on the block list of the contracts. Nobody on Payvoy can pay it from then on.'
          : signUp
            ? 'The match is closed. Whether they may use Payvoy is decided under Organisations.'
            : 'The match is closed, and the payee can be paid.'}
      </p>
      <Field
        label="Why?"
        hint={
          same
            ? 'What shows that it is the same party. It stays in the history.'
            : 'What tells them apart, such as a country, a register number or a date of birth. It stays in the history.'
        }
      >
        {(props) => <Textarea {...props} name="reason" required minLength={3} maxLength={300} rows={2} />}
      </Field>
    </FormDialog>
  );
}

function BlockDialog({ onClose }: { onClose: () => void }) {
  const [what, setWhat] = useState<'block' | 'free'>('block');
  return (
    <FormDialog
      open
      onClose={onClose}
      title="Block list of the contracts"
      submit={what === 'block' ? 'Block the address' : 'Free the address'}
      danger={what === 'block'}
      action={async ({ address, reason }) => {
        if (!isAddress(address!))
          throw new Error('That is not an address. It starts with 0x and has 42 characters.');
        return api('/v1/platform/blocked-addresses', {
          body: { address, reason, blocked: what === 'block' },
        });
      }}
      done={what === 'block' ? 'The address is blocked.' : 'The address is free again.'}
    >
      <Choice<typeof what>
        label="What to do"
        value={what}
        onChange={setWhat}
        options={[
          { id: 'block', label: 'Block' },
          { id: 'free', label: 'Free' },
        ]}
      />
      <Field label="Address">
        {(props) => <Input {...props} name="address" className="serial" required autoComplete="off" />}
      </Field>
      <Field label="Reason" hint="It stays in the history.">
        {(props) => (
          <Input {...props} name="reason" required minLength={3} maxLength={300} autoComplete="off" />
        )}
      </Field>
    </FormDialog>
  );
}
