import type { Payee, PayeeDetail } from '@payvoy/api/contract';
import type { Currency } from '@payvoy/core';
import { Send } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { CountrySelect, CurrencySelect, FormDialog } from '../../components/forms';
import { Address, MoneyCell, Stamped } from '../../components/money';
import { Findings, isLeaving, Standing } from '../../components/payees';
import {
  Badge,
  Button,
  Empty,
  Facts,
  Field,
  Input,
  LinkButton,
  Load,
  Notice,
  PageHeader,
  Panel,
  Table,
} from '../../components/ui';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useAction, useApi } from '../../lib/data';
import { countryName, formatDate, formatDateTime } from '../../lib/format';

export default function PayeePage() {
  const { id } = useParams();
  const payee = useApi<PayeeDetail>(`/v1/payees/${id}`);
  return <Load query={payee}>{(data) => <View payee={data} />}</Load>;
}

const MEANING: Record<string, string> = {
  known: 'Administrators have confirmed this address. Paying it needs no extra approval.',
  waiting:
    'Administrators have confirmed this address, but only just. Until it counts as known, a payment takes extra approvals: time to notice a mistake.',
  in_approval:
    'An administrator still has to confirm this address. A payment before that takes extra approvals.',
  unconfirmed: 'Nobody has confirmed this address. A payment takes extra approvals.',
};

function View({ payee }: { payee: PayeeDetail }) {
  const { canWrite } = useAuth();
  const navigate = useNavigate();
  const [dialog, setDialog] = useState<'edit' | 'remove' | null>(null);
  const [currency, setCurrency] = useState<Currency>(payee.currency);
  const close = () => setDialog(null);
  const ask = useAction(
    () => api<{ orderId: string }>(`/v1/payees/${payee.id}/confirm`, { method: 'POST' }),
    { onDone: ({ orderId }) => void navigate(`/app/approvals/${orderId}`) },
  );
  return (
    <>
      <PageHeader
        back={{ to: '/app/payees', label: 'Payees' }}
        title={payee.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            {payee.archived ? <Badge>Removed</Badge> : <Standing payee={payee} />}
            <span>
              {payee.isPerson ? 'Person' : 'Company'}, {countryName(payee.country)}
            </span>
          </span>
        }
        actions={
          canWrite &&
          !payee.archived && (
            <>
              {!isLeaving(payee) && (
                <Button variant="ghost" onClick={() => setDialog('remove')}>
                  Remove
                </Button>
              )}
              <Button variant="secondary" onClick={() => setDialog('edit')}>
                Edit
              </Button>
              <LinkButton to={`/app/pay?payee=${payee.id}`}>
                <Send className="size-4" aria-hidden /> Pay
              </LinkButton>
            </>
          )
        }
      />
      {payee.inReview && (
        <Notice tone="stop" className="mb-6" title="Payvoy is looking at this payee">
          The name resembles one on a sanctions list. Nothing can be paid until somebody has compared them.
        </Notice>
      )}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,8fr)_minmax(0,5fr)] lg:items-start">
        <Panel title="Payments" flush>
          {payee.history.length ? (
            <Table caption="Payments to this payee" head={['Date', '>Amount', '']}>
              {payee.history.map((entry) => (
                <tr key={entry.receiptId}>
                  <td>{formatDateTime(entry.at)}</td>
                  <MoneyCell micro={entry.amount} currency={entry.currency} />
                  <td className="text-right">
                    <Stamped receiptId={entry.receiptId} />
                  </td>
                </tr>
              ))}
            </Table>
          ) : (
            <Empty title="Not paid yet" />
          )}
        </Panel>
        <div className="space-y-6">
          <Panel title="Address">
            <Address value={payee.address} full />
            {!payee.archived && (
              <p className="mt-3 text-sm text-muted">
                {isLeaving(payee)
                  ? 'Somebody wants to remove this address. It stays until an administrator has approved that.'
                  : MEANING[payee.standing]}{' '}
                {payee.pendingOrderId && (
                  <Link to={`/app/approvals/${payee.pendingOrderId}`} className="prose-link">
                    Open the order
                  </Link>
                )}
              </p>
            )}
            {canWrite && !payee.archived && payee.standing === 'unconfirmed' && (
              <Button
                className="mt-4"
                size="sm"
                variant="secondary"
                loading={ask.isPending}
                onClick={() => ask.mutate()}
              >
                Ask for confirmation
              </Button>
            )}
          </Panel>
          {(payee.warnings.length > 0 || payee.facts.length > 0) && (
            <Panel title={`Found on ${formatDate(payee.createdAt)}, when it was added`}>
              <Findings warnings={payee.warnings} facts={payee.facts} />
            </Panel>
          )}
          <Panel title="Details">
            <Facts
              items={[
                payee.formerName && ['Was called', payee.formerName],
                ['Gets paid in', payee.currency],
                ['Email', payee.email ?? '–'],
                ['Known from', payee.knownFrom ? formatDateTime(payee.knownFrom) : '–'],
                ['Added', formatDate(payee.createdAt)],
              ]}
            />
          </Panel>
        </div>
      </div>

      <FormDialog
        open={dialog === 'edit'}
        onClose={close}
        title="Edit the payee"
        submit="Save"
        done="Saved."
        action={({ name, email, country }) =>
          api<Payee>(`/v1/payees/${payee.id}`, {
            method: 'PATCH',
            body: { name, email: email || null, country, currency },
          })
        }
      >
        <Field label="Name">
          {(props) => (
            <Input {...props} name="name" required minLength={2} maxLength={140} defaultValue={payee.name} />
          )}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Country">
            {(props) => <CountrySelect {...props} name="country" defaultValue={payee.country} />}
          </Field>
          <Field label="Gets paid in">
            {(props) => <CurrencySelect {...props} value={currency} onChange={setCurrency} />}
          </Field>
        </div>
        <Field label="Email" optional>
          {(props) => (
            <Input {...props} name="email" type="email" maxLength={200} defaultValue={payee.email ?? ''} />
          )}
        </Field>
        <p className="text-sm text-muted">
          The address cannot be changed. If they have a new one, add it as a new payee, so that it is checked
          again. Turning the name into another one takes an administrator, and for a month everybody who pays
          this address is told the old name.
        </p>
      </FormDialog>
      <FormDialog
        open={dialog === 'remove'}
        onClose={close}
        title={`Remove ${payee.name}?`}
        submit="Remove"
        danger
        done={({ orderId }) => (orderId ? 'Prepared. An administrator has to approve it.' : 'Removed.')}
        action={() => api<{ orderId: string | null }>(`/v1/payees/${payee.id}`, { method: 'DELETE' })}
        onDone={({ orderId }) => void navigate(orderId ? `/app/approvals/${orderId}` : '/app/payees')}
      >
        <p className="text-muted">
          {payee.knownFrom
            ? 'The contract knows this address. The entry goes as soon as an administrator has approved that the contract forgets it.'
            : 'The entry goes at once.'}{' '}
          Past payments stay as they are.
        </p>
      </FormDialog>
    </>
  );
}
