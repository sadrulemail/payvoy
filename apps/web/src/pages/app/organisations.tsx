import type { Organisations } from '@payvoy/api/contract';
import { currencyOf, ORG_KINDS, type OrgKind } from '@payvoy/core';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { CountrySelect, FormDialog, FormError, NewPassword } from '../../components/forms';
import { PAGE, Pager } from '../../components/lists';
import { Address } from '../../components/money';
import {
  Badge,
  Button,
  Choice,
  cn,
  Dialog,
  Empty,
  Facts,
  Field,
  FOLDS,
  Input,
  Load,
  PageHeader,
  Panel,
  Select,
  Table,
  type Tone,
} from '../../components/ui';
import { api, withQuery } from '../../lib/api';
import { useAction, useApi } from '../../lib/data';
import { countryName, formatDate } from '../../lib/format';

type Organisation = Organisations[number];

const STATES: Record<Organisation['status'], { label: string; tone: Tone }> = {
  review: { label: 'Waits for you', tone: 'warn' },
  active: { label: 'Active', tone: 'ok' },
  suspended: { label: 'Suspended', tone: 'stop' },
};

/** For the operator: who is on the platform, and who asked to join. */
export default function OrganisationsPage() {
  const [kind, setKind] = useState<OrgKind | ''>('');
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const [admitting, setAdmitting] = useState(false);
  const list = useApi<Organisations>(
    withQuery('/v1/platform/organisations', { kind, limit: PAGE, offset: page * PAGE }),
    { keep: true },
  );
  return (
    <>
      <PageHeader
        title="Organisations"
        actions={
          <Button onClick={() => setAdmitting(true)}>
            <Plus className="size-4" aria-hidden /> Admit a provider or arbiter
          </Button>
        }
      />
      <Field label="Show" className="mb-5 w-56">
        {(props) => (
          <Select
            {...props}
            value={kind}
            onChange={(event) => {
              setPage(0);
              setKind(event.target.value as OrgKind | '');
            }}
          >
            <option value="">Everyone</option>
            {Object.entries(ORG_KINDS).map(([code, { label }]) => (
              <option key={code} value={code}>
                {label}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Load query={list}>
        {(rows) => {
          const shown = rows.find(({ id }) => id === open);
          return (
            <>
              <Panel flush>
                {rows.length ? (
                  <Table caption="Organisations" head={['Name', '~Kind', '~>People', '~Joined', 'State', '']}>
                    {rows.map((row) => (
                      <tr key={row.id}>
                        <td className="font-medium">
                          {row.name}
                          <span className="block font-normal text-muted">
                            {[row.city, countryName(row.country)].filter(Boolean).join(', ')}
                          </span>
                        </td>
                        <td className={FOLDS}>{row.kindLabel}</td>
                        <td className={cn('figures text-right', FOLDS)}>{row.people}</td>
                        <td className={cn('whitespace-nowrap', FOLDS)}>{formatDate(row.createdAt)}</td>
                        <td>
                          <span className="flex flex-wrap gap-1">
                            <Badge tone={STATES[row.status].tone}>{STATES[row.status].label}</Badge>
                            {row.frozen && <Badge tone="stop">Frozen by its owners</Badge>}
                          </span>
                        </td>
                        <td className="text-right">
                          <Button
                            size="sm"
                            variant={row.status === 'review' ? 'primary' : 'ghost'}
                            onClick={() => setOpen(row.id)}
                          >
                            {row.status === 'review' ? 'Check' : 'Open'}
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </Table>
                ) : (
                  <Empty title="Nobody here" />
                )}
              </Panel>
              <Pager page={page} onPage={setPage} rows={rows.length} />
              <Dialog open={!!shown} onClose={() => setOpen(null)} title={shown?.name ?? ''}>
                {shown && <Details organisation={shown} />}
              </Dialog>
            </>
          );
        }}
      </Load>
      {admitting && <Admit onClose={() => setAdmitting(false)} />}
    </>
  );
}

function Details({ organisation }: { organisation: Organisation }) {
  const { id, status, name } = organisation;
  const change = useAction(
    (next: 'active' | 'suspended') =>
      api(`/v1/platform/organisations/${id}/status`, { body: { status: next } }),
    {
      quiet: true,
      done: (_, next) =>
        next === 'active'
          ? `${name} can start.`
          : `${name} is ${status === 'review' ? 'refused' : 'suspended'}.`,
    },
  );
  return (
    <div className="space-y-5">
      <Facts
        items={[
          ['State', <Badge tone={STATES[status].tone}>{STATES[status].label}</Badge>],
          ['Kind', organisation.kindLabel],
          [
            'Address',
            [organisation.addressLine, organisation.city, countryName(organisation.country)]
              .filter(Boolean)
              .join(', '),
          ],
          !!organisation.registrationNo && ['Registration number', organisation.registrationNo],
          !!organisation.taxId && ['Tax number', organisation.taxId],
          !!organisation.email && ['Email', organisation.email],
          !!organisation.website && ['Website', organisation.website],
          !!organisation.account && ['Account', <Address value={organisation.account} />],
        ]}
      />
      {status === 'suspended' ? (
        <p className="text-sm text-muted">
          A suspended organisation cannot use Payvoy. Its money stays its own: the account’s contract still
          obeys its keys, and the way out still works.
        </p>
      ) : (
        status === 'review' && (
          <p className="text-sm text-muted">
            Compare the details with the company register, and look at open screening matches first.
          </p>
        )
      )}
      <FormError error={change.error} />
      {organisation.kind !== 'operator' && (
        <div className="flex flex-wrap gap-3">
          {status !== 'active' && (
            <Button
              loading={change.isPending && change.variables === 'active'}
              onClick={() => change.mutate('active')}
            >
              {status === 'review' ? 'Release' : 'Let it back in'}
            </Button>
          )}
          {status !== 'suspended' && (
            <Button
              variant="danger"
              loading={change.isPending && change.variables === 'suspended'}
              onClick={() => change.mutate('suspended')}
            >
              {status === 'review' ? 'Refuse' : 'Suspend'}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function Admit({ onClose }: { onClose: () => void }) {
  const [kind, setKind] = useState<'maker' | 'arbiter'>('arbiter');
  const [country, setCountry] = useState('CH');
  return (
    <FormDialog
      open
      onClose={onClose}
      title="Admit a provider or arbiter"
      submit="Admit"
      action={({ name, person, email, password }) =>
        api<{ name: string }>('/v1/platform/organisations', {
          body: { organisation: { name, kind, country }, person: { name: person, email, password } },
        })
      }
      done={({ name }) => `${name} can sign in.`}
    >
      <Choice<typeof kind>
        label="As"
        value={kind}
        onChange={setKind}
        options={[
          { id: 'arbiter', label: 'Arbiter', hint: 'Decides disputes in escrow' },
          { id: 'maker', label: 'Liquidity provider', hint: 'Exchanges currencies' },
        ]}
      />
      <Field label="Name of the organisation">
        {(props) => <Input {...props} name="name" required minLength={2} autoComplete="off" />}
      </Field>
      <Field label="Country" hint={`Accounts are kept in ${currencyOf(country)}.`}>
        {(props) => (
          <CountrySelect {...props} value={country} onChange={(event) => setCountry(event.target.value)} />
        )}
      </Field>
      <Field label="Administrator">
        {(props) => <Input {...props} name="person" required minLength={2} autoComplete="off" />}
      </Field>
      <Field label="Email">
        {(props) => <Input {...props} name="email" type="email" required autoComplete="off" />}
      </Field>
      <NewPassword />
    </FormDialog>
  );
}
