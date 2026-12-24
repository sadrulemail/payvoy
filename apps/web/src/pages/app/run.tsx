import type { Order, Run } from '@payvoy/api/contract';
import { RUN_STATUSES, type Currency } from '@payvoy/core';
import { Plus, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { AmountInput, FormDialog } from '../../components/forms';
import { FundingFields, useFunding } from '../../components/funding';
import { HistoryList } from '../../components/lists';
import { Address, Hash, Money, MoneyCell, MoneyList, Stamped } from '../../components/money';
import { PayslipView } from '../../components/payslip';
import {
  Badge,
  Button,
  cn,
  Dialog,
  Facts,
  Field,
  Folded,
  FOLDS,
  Input,
  LinkButton,
  Load,
  Notice,
  PageHeader,
  Panel,
  Status,
  Table,
} from '../../components/ui';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useAction, useApi } from '../../lib/data';
import { formatDate, percent, plural, sumByCurrency } from '../../lib/format';
import { signNow } from '../../lib/keys';

type Line = Run['lines'][number];

export default function RunPage() {
  const { id } = useParams();
  const run = useApi<Run>(`/v1/runs/${id}`, {
    refetchMs: (data) => (data?.status === 'paying' ? 2_000 : 15_000),
  });
  return <Load query={run}>{(data) => <View key={data.id} run={data} />}</Load>;
}

function View({ run }: { run: Run }) {
  const { canWrite } = useAuth();
  const navigate = useNavigate();
  const [dialog, setDialog] = useState<'edit' | 'discard' | 'stop' | null>(null);
  const [funding, setFunding] = useFunding({
    funding: run.funding,
    useBalances: run.useBalances,
    payOn: run.payOn,
  });
  const close = () => setDialog(null);
  const path = `/v1/runs/${run.id}`;
  const draft = run.status === 'draft';
  const failed = run.lines.filter((line) => line.status === 'failed').length;
  const partly = run.lines.some((line) => line.status === 'paid');

  const submit = useAction(() => api<Run>(`${path}/submit`, { method: 'POST' }), {
    done: 'Sent for approval.',
    onDone: (sent) => void (sent.order && navigate(`/app/approvals/${sent.order.id}`)),
  });
  const retry = useAction(() => api<Run>(`${path}/retry`, { method: 'POST' }), {
    done: (after) => (after.status === 'paid' ? 'Everybody is paid.' : 'Tried again.'),
  });
  const rest = useAction(() => api<Run>(`${path}/repeat-unpaid`, { method: 'POST' }), {
    done: 'A new draft with the payments that are missing.',
    onDone: (copy) => void navigate(`/app/runs/${copy.id}`),
  });

  return (
    <>
      <PageHeader
        back={{ to: '/app/runs', label: 'Pay runs' }}
        title={run.title}
        description={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Status of={RUN_STATUSES} code={run.status} />
            <span>
              <span className="serial">{run.reference}</span>
              {run.createdBy && `, prepared by ${run.createdBy}`}, {formatDate(run.createdAt)}
            </span>
          </span>
        }
        actions={
          canWrite && (
            <>
              {draft && (
                <>
                  <Button variant="ghost" onClick={() => setDialog('discard')}>
                    Throw away
                  </Button>
                  <Button variant="secondary" onClick={() => setDialog('edit')}>
                    Change
                  </Button>
                  <Button
                    onClick={() => submit.mutate()}
                    loading={submit.isPending}
                    disabled={!run.plan || run.plan.short.length > 0}
                  >
                    Send for approval
                  </Button>
                </>
              )}
              {['paying', 'incomplete'].includes(run.status) && (
                <Button variant="ghost" onClick={() => setDialog('stop')}>
                  Stop it
                </Button>
              )}
              {run.repeatable > 0 && (
                <Button variant="secondary" onClick={() => rest.mutate()} loading={rest.isPending}>
                  {partly ? 'Pay the rest in a new run' : 'Prepare it again'}
                </Button>
              )}
              {run.status === 'incomplete' && (
                <Button onClick={() => retry.mutate()} loading={retry.isPending}>
                  Try again
                </Button>
              )}
              {run.orderId && !draft && (
                <LinkButton to={`/app/approvals/${run.orderId}`} variant="secondary">
                  Open the order
                </LinkButton>
              )}
            </>
          )
        }
      />
      {run.planError && (
        <Notice tone="stop" className="mb-6" title="This run cannot be paid like this">
          {run.planError}
        </Notice>
      )}
      {run.plan?.short.map((entry) => (
        <Notice key={entry.currency} tone="stop" className="mb-6" title={`Not enough ${entry.currency}`}>
          It takes <Money micro={entry.needed} currency={entry.currency} />, and the balance is{' '}
          <Money micro={entry.available} currency={entry.currency} />. Pay from another balance, or add money
          first.
        </Notice>
      ))}
      {failed > 0 && (
        <Notice tone="stop" className="mb-6" title={`${plural(failed, 'payment')} did not go out`}>
          {partly && 'The others are paid. '}The reason stands next to each one below, and no money left the
          account for them.
          {run.status === 'incomplete' &&
            ' Try again once it is solved. Or stop this run, and pay them in a new one.'}
        </Notice>
      )}
      {['paying', 'paid', 'incomplete', 'stopped'].includes(run.status) && <Progress lines={run.lines} />}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] xl:items-start">
        <Lines run={run} editable={draft && canWrite} />
        <div className="grid min-w-0 gap-6 md:grid-cols-2 xl:grid-cols-1">
          {run.plan ? <Plan plan={run.plan} funding={run.funding} /> : <Taken run={run} />}
          {run.history.length > 0 && (
            <Panel title="History">
              <HistoryList entries={run.history} />
            </Panel>
          )}
        </div>
      </div>

      <FormDialog
        open={dialog === 'edit'}
        onClose={close}
        title="Change the run"
        submit="Save"
        done="Saved."
        action={({ title }) =>
          api<Run>(path, {
            method: 'PATCH',
            body: {
              title,
              payOn: funding.payOn,
              useBalances: funding.useBalances,
              funding: funding.funding ?? run.funding,
            },
          })
        }
      >
        <Field label="Title">
          {(props) => (
            <Input {...props} name="title" required minLength={2} maxLength={120} defaultValue={run.title} />
          )}
        </Field>
        <FundingFields value={funding} onChange={setFunding} />
      </FormDialog>
      <FormDialog
        open={dialog === 'discard'}
        onClose={close}
        title="Throw this draft away?"
        submit="Throw away"
        danger
        done="Thrown away."
        action={() => api(`${path}/discard`, { method: 'POST' })}
        onDone={() => void navigate('/app/runs')}
      >
        <p className="text-muted">
          Nobody has approved it, so nothing was paid.
          {run.lines.some((line) => line.billId) && ' The bills in it can be paid another way.'}
        </p>
      </FormDialog>
      <FormDialog
        open={dialog === 'stop'}
        onClose={close}
        title="Stop the rest of this run?"
        submit="Stop it"
        danger
        done={(order) => (order.status === 'done' ? 'Stopped.' : null)}
        action={async () => signNow(await api<Order>(`${path}/stop`, { method: 'POST' }))}
        onDone={(order) => {
          if (order.status !== 'done') void navigate(`/app/approvals/${order.id}`);
        }}
      >
        <p className="text-muted">
          What is paid stays paid. From the stop on the contract refuses every other payment of this run, and
          you can put them into a new one. It takes one approval by somebody who may approve.
        </p>
      </FormDialog>
    </>
  );
}

function Progress({ lines }: { lines: Run['lines'] }) {
  const paid = lines.filter((line) => line.status === 'paid').length;
  return (
    <div className="mb-6">
      <div className="h-2 overflow-hidden rounded-full bg-line" aria-hidden>
        <div className="h-full bg-stamp" style={{ width: `${(100 * paid) / Math.max(lines.length, 1)}%` }} />
      </div>
      <p className="mt-1.5 text-sm text-muted">
        {paid} of {plural(lines.length, 'payment')} stamped
      </p>
    </div>
  );
}

/** What somebody gets, and the payslip it comes from. */
const PaidOut = ({ line, onPayslip }: { line: Line; onPayslip: () => void }) => (
  <>
    <Money micro={line.amount} currency={line.currency} className="font-medium" />
    {line.payslip && (
      <button
        type="button"
        className="prose-link ml-auto block text-sm"
        onClick={onPayslip}
        aria-label={`Payslip of ${line.name}`}
      >
        Payslip
      </button>
    )}
  </>
);

function Lines({ run, editable }: { run: Run; editable: boolean }) {
  const [shown, setShown] = useState<Line | null>(null);
  const [extras, setExtras] = useState<Line | null>(null);
  const payroll = run.lines.some((line) => line.payslip);
  const settled = run.status !== 'draft';
  const drop = useAction(
    (line: Line) => api<Run>(`/v1/runs/${run.id}/lines/${line.id}`, { method: 'DELETE' }),
    {
      done: (_, line) => `${line.name} is left out.`,
    },
  );
  return (
    <Panel
      title={payroll ? plural(run.lines.length, 'person', 'people') : plural(run.lines.length, 'payment')}
      flush
    >
      <Table
        caption="Payments in this run"
        head={[
          'To',
          payroll ? '~>Gross' : '~Reference',
          `${editable ? '~' : ''}>${payroll ? 'Paid out' : 'Amount'}`,
          ...(settled ? ['Status'] : []),
          ...(editable ? [''] : []),
        ]}
      >
        {run.lines.map((line) => (
          <tr key={line.id}>
            <td className="sm:min-w-44">
              <span className="block font-medium">{line.name}</span>
              <Address value={line.address} />
              {line.remittance && <Folded>{line.remittance}</Folded>}
              {editable && (
                <span className="mt-1 flex items-baseline gap-4 *:ml-0 sm:hidden">
                  <PaidOut line={line} onPayslip={() => setShown(line)} />
                </span>
              )}
            </td>
            {payroll ? (
              <MoneyCell micro={line.payslip?.gross} currency={line.currency} folds />
            ) : (
              <td className={cn('min-w-32', FOLDS)}>
                {line.remittance && <span className="block">{line.remittance}</span>}
                <span className="serial text-muted">{line.reference}</span>
              </td>
            )}
            <td className={cn('text-right whitespace-nowrap', editable && FOLDS)}>
              <PaidOut line={line} onPayslip={() => setShown(line)} />
            </td>
            {settled && (
              <td className="min-w-32">
                {line.receiptId ? (
                  <Stamped receiptId={line.receiptId} />
                ) : line.status === 'failed' ? (
                  <>
                    <Badge tone="stop">Not paid</Badge>
                    <span className="mt-1 block text-stop">{line.error}</span>
                  </>
                ) : (
                  <span className="text-muted">Not paid yet</span>
                )}
              </td>
            )}
            {editable && (
              <td className="text-right whitespace-nowrap">
                {line.payslip && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="px-2"
                    aria-label={`Extra pay for ${line.name}`}
                    onClick={() => setExtras(line)}
                  >
                    <Plus className="size-4" aria-hidden /> <span className="max-sm:hidden">Extra</span>
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  className="px-2"
                  aria-label={`Leave out ${line.name}`}
                  onClick={() => drop.mutate(line)}
                >
                  <X className="size-4" aria-hidden />
                </Button>
              </td>
            )}
          </tr>
        ))}
      </Table>
      <Dialog open={!!shown} onClose={() => setShown(null)} title={shown ? `Payslip of ${shown.name}` : ''}>
        {shown?.payslip && <PayslipView payslip={shown.payslip} currency={shown.currency} />}
      </Dialog>
      {extras && <Extras run={run} line={extras} onClose={() => setExtras(null)} />}
    </Panel>
  );
}

/** Bonus, overtime, expenses: on top of base pay, this time only. */
function Extras({ run, line, onClose }: { run: Run; line: Line; onClose: () => void }) {
  type Entry = { key: number; label: string; amount: number | null };
  const [rows, setRows] = useState<Entry[]>(() => {
    const now = (line.payslip?.extras ?? []).map((extra, key) => ({ ...extra, key }));
    return now.length ? now : [{ key: 0, label: '', amount: null }];
  });
  const change = (key: number, part: Partial<Entry>) =>
    setRows(rows.map((row) => (row.key === key ? { ...row, ...part } : row)));
  return (
    <FormDialog
      open
      onClose={onClose}
      title={`Extra pay for ${line.name}`}
      submit="Save"
      done="Saved."
      action={() =>
        api<Run>(`/v1/runs/${run.id}/lines/${line.id}/extras`, {
          method: 'PUT',
          body: {
            extras: rows
              .filter((row) => row.label.trim() && row.amount)
              .map(({ label, amount }) => ({ label, amount })),
          },
        })
      }
    >
      <p className="text-sm text-muted">
        In {line.currency}, for this month only. Deductions given in per cent apply to it as well.
      </p>
      <ul className="space-y-2">
        {rows.map((row) => (
          <li key={row.key} className="flex gap-2">
            <Input
              aria-label="What for"
              placeholder="Bonus"
              maxLength={60}
              value={row.label}
              onChange={(event) => change(row.key, { label: event.target.value })}
            />
            <AmountInput
              aria-label="Amount"
              className="figures w-36 shrink-0 text-right"
              value={row.amount}
              onChange={(amount) => change(row.key, { amount })}
            />
            <Button
              variant="ghost"
              aria-label="Remove this line"
              onClick={() => setRows(rows.filter((entry) => entry.key !== row.key))}
            >
              <Trash2 className="size-4" aria-hidden />
            </Button>
          </li>
        ))}
      </ul>
      {rows.length < 8 && (
        <Button
          size="sm"
          variant="secondary"
          onClick={() =>
            setRows([
              ...rows,
              { key: Math.max(-1, ...rows.map((row) => row.key)) + 1, label: '', amount: null },
            ])
          }
        >
          <Plus className="size-4" aria-hidden /> Another line
        </Button>
      )}
    </FormDialog>
  );
}

function Plan({ plan, funding }: { plan: NonNullable<Run['plan']>; funding: Currency }) {
  return (
    <Panel title="What it takes" description="Fees included, at the rates of this minute.">
      <ul className="divide-y divide-line text-sm">
        {plan.needs.map((need) => {
          const trade = plan.conversions.find((entry) => entry.currency === need.currency);
          return (
            <li key={need.currency + need.source} className="py-2.5 first:pt-0">
              <p className="flex justify-between gap-4 font-medium">
                <span>{plural(need.count, 'payment')}</span>
                <Money micro={need.amount + need.fee} currency={need.currency} />
              </p>
              <p className="text-muted">
                {need.source === 'balance' || !trade ? (
                  `From your ${need.currency} balance`
                ) : (
                  <>
                    Exchanged for <Money micro={trade.cost} currency={funding} /> by {trade.provider},{' '}
                    {percent(trade.spreadBps)} off the rate
                  </>
                )}
              </p>
            </li>
          );
        })}
      </ul>
      <p className="mt-4 border-t border-ink pt-3 text-sm font-semibold">Never more than</p>
      <MoneyList amounts={plan.budgets.map(({ currency, maxSpend }) => ({ currency, amount: maxSpend }))} />
      <p className="mt-2 text-sm text-muted">These limits are part of what people approve.</p>
    </Panel>
  );
}

const Taken = ({ run }: { run: Run }) => (
  <Panel title="About it">
    <Facts
      items={[
        ['Payments', <MoneyList amounts={sumByCurrency(run.lines)} />],
        run.budgets.length > 0 && [
          'Never more than',
          <MoneyList
            amounts={run.budgets.map(({ currency, maxSpend }) => ({ currency, amount: maxSpend }))}
          />,
        ],
        ['Pay day', run.payOn ? formatDate(run.payOn) : 'Once approved'],
        run.finishedAt && [run.status === 'paid' ? 'Finished' : 'Ended', formatDate(run.finishedAt)],
        run.linesRoot && ['Fingerprint of the list', <Hash value={run.linesRoot} />],
      ]}
    />
  </Panel>
);
