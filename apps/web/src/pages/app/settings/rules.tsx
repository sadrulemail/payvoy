import type { Account, Order } from '@payvoy/api/contract';
import { DAY, durationText, formatMoney, policyProblem, type ApprovalPolicy } from '@payvoy/core';
import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { AmountInput, FormError } from '../../../components/forms';
import { Button, Field, Input, Notice, Panel } from '../../../components/ui';
import { api } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { useAction } from '../../../lib/data';
import { plural } from '../../../lib/format';

const approvals = (count: number) => plural(count, 'approval', 'approvals');

/** How many keys can sign. The contract counts keys and refuses rules that nobody could fulfil. */
function signersOf({ people }: Account) {
  const keys = people.flatMap((person) => person.keys).filter(({ status }) => status === 'active');
  return {
    admins: keys.filter(({ roles }) => roles.includes('admin')).length,
    approvers: keys.filter(({ roles }) => roles.includes('approver')).length,
  };
}

export function Rules({ account }: { account: Account }) {
  const { isAdmin } = useAuth();
  const [editing, setEditing] = useState(false);
  const { policy } = account.organisation;
  if (!policy) return <Notice title="Rules start with the account">Open the account first.</Notice>;
  return editing ? (
    <Editor policy={policy} signers={signersOf(account)} onClose={() => setEditing(false)} />
  ) : (
    <Panel
      title="How many people an order needs"
      description="The account’s contract counts the approvals. Nobody can skip a rule, neither in this app nor around it."
      actions={
        isAdmin && (
          <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>
            Change the rules
          </Button>
        )
      }
    >
      <InWords policy={policy} />
    </Panel>
  );
}

const InWords = ({ policy }: { policy: ApprovalPolicy }) => (
  <dl className="divide-y divide-line border-y border-line">
    {[
      ...policy.tiers.map(({ upTo, approvals: needed }, index): [string, string, string?] => [
        upTo === null
          ? policy.tiers.length > 1
            ? 'Money above that'
            : 'Money, any amount'
          : `Money up to ${formatMoney(upTo, 'USD')} a day`,
        approvals(needed),
        index === 0
          ? 'Everything that leaves on one day (UTC) is added up, exchanges too, so nobody can split a large payment into small ones. Other currencies count at the reference rate.'
          : undefined,
      ]),
      [
        policy.payeeDelay > 0
          ? `A payee that is new, or known for less than ${durationText(policy.payeeDelay)}`
          : 'A payee nobody approved before',
        policy.newPayeeApprovals > 0 ? `${approvals(policy.newPayeeApprovals)} more` : 'Nothing extra',
        'Most invoice fraud works with a new or changed address.',
      ],
      [
        'People, keys and these rules',
        plural(policy.adminApprovals, 'administrator', 'administrators'),
        policy.adminApprovals === 1 ? 'One administrator can change them alone.' : undefined,
      ],
    ].map(([what, needs, note]) => (
      <div key={what} className="grid gap-x-6 gap-y-1 py-4 sm:grid-cols-[2fr_1fr]">
        <dt>
          <span className="font-medium">{what}</span>
          {note && <span className="block max-w-[56ch] text-sm text-muted">{note}</span>}
        </dt>
        <dd className="head text-lg sm:text-right">{needs}</dd>
      </div>
    ))}
  </dl>
);

function Editor({
  policy,
  signers,
  onClose,
}: {
  policy: ApprovalPolicy;
  signers: { admins: number; approvers: number };
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const [draft, setDraft] = useState(policy);
  const { tiers } = draft;
  const setTier = (index: number, change: Partial<(typeof tiers)[number]>) =>
    setDraft({ ...draft, tiers: tiers.map((tier, at) => (at === index ? { ...tier, ...change } : tier)) });
  const unfinished = tiers.slice(0, -1).some(({ upTo }) => upTo === null);
  const problem = unfinished ? 'Enter an amount for each limit.' : policyProblem(draft, signers);
  const send = useAction(() => api<Order>('/v1/account/policy', { method: 'PUT', body: draft }), {
    quiet: true,
    onDone: ({ id }) => void navigate(`/app/approvals/${id}`),
  });
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        send.mutate();
      }}
    >
      <Panel
        title="Change the rules"
        description={`The account has ${plural(signers.approvers, 'key', 'keys')} that can approve money and ${plural(signers.admins, 'administrator key', 'administrator keys')}.`}
      >
        <div className="space-y-6">
          <fieldset>
            <legend className="mb-2 font-semibold">Money that leaves on one day</legend>
            <ul className="divide-y divide-line border-y border-line">
              {tiers.map((tier, index) => {
                const last = index === tiers.length - 1;
                const name = last ? 'Above that' : `Limit ${index + 1}`;
                return (
                  <li key={index} className="flex flex-wrap items-center gap-3 py-3">
                    <span className="flex w-72 max-w-full items-center gap-2 text-sm">
                      {last ? (
                        tiers.length > 1 ? (
                          'Above that'
                        ) : (
                          'Any amount'
                        )
                      ) : (
                        <>
                          <span className="w-10 shrink-0">Up to</span>
                          <AmountInput
                            aria-label={`${name}: up to, in USD`}
                            value={tier.upTo}
                            onChange={(upTo) => setTier(index, { upTo })}
                            required
                          />
                          USD
                        </>
                      )}
                    </span>
                    <Amount
                      label={`${name}: approvals`}
                      value={tier.approvals}
                      min={1}
                      onChange={(needed) => setTier(index, { approvals: needed })}
                    />
                    <span className="text-sm text-muted">
                      {tier.approvals === 1 ? 'approval' : 'approvals'}
                    </span>
                    {!last && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="ml-auto"
                        aria-label={`Remove limit ${index + 1}`}
                        onClick={() => setDraft({ ...draft, tiers: tiers.filter((_, at) => at !== index) })}
                      >
                        <Trash2 className="size-4" aria-hidden />
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
            {tiers.length < 5 && (
              <Button
                size="sm"
                variant="ghost"
                className="mt-2"
                onClick={() =>
                  setDraft({
                    ...draft,
                    tiers: [
                      ...tiers.slice(0, -1),
                      { upTo: null, approvals: tiers.at(-2)?.approvals ?? 1 },
                      tiers.at(-1)!,
                    ],
                  })
                }
              >
                <Plus className="size-4" aria-hidden /> Add a limit
              </Button>
            )}
          </fieldset>
          <div className="grid gap-5 sm:grid-cols-3">
            <Field label="More approvals for a new payee">
              {(props) => (
                <Amount
                  {...props}
                  value={draft.newPayeeApprovals}
                  min={0}
                  onChange={(newPayeeApprovals) => setDraft({ ...draft, newPayeeApprovals })}
                />
              )}
            </Field>
            <Field label="Days a payee counts as new">
              {(props) => (
                <Amount
                  {...props}
                  value={Math.round(draft.payeeDelay / DAY)}
                  min={0}
                  max={90}
                  onChange={(days) => setDraft({ ...draft, payeeDelay: days * DAY })}
                />
              )}
            </Field>
            <Field label="Administrators for settings">
              {(props) => (
                <Amount
                  {...props}
                  value={draft.adminApprovals}
                  min={1}
                  onChange={(adminApprovals) => setDraft({ ...draft, adminApprovals })}
                />
              )}
            </Field>
          </div>
          {problem && <Notice tone="warn">{problem}</Notice>}
          <FormError error={send.error} />
          <div className="flex flex-wrap gap-3">
            <Button type="submit" disabled={!!problem} loading={send.isPending}>
              Propose these rules
            </Button>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
          </div>
        </div>
      </Panel>
    </form>
  );
}

const Amount = ({
  label,
  value,
  onChange,
  max = 20,
  ...props
}: {
  label?: string;
  value: number;
  min: number;
  max?: number;
  onChange: (value: number) => void;
}) => (
  <Input
    {...props}
    type="number"
    aria-label={label}
    required
    max={max}
    className="figures w-24 text-right"
    value={Number.isNaN(value) ? '' : value}
    onChange={(event) => onChange(event.target.valueAsNumber)}
  />
);
