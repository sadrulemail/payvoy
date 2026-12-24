import type { Order, Run } from '@payvoy/api/contract';
import { describeOrder, ORDER_STATUSES } from '@payvoy/core';
import { Fingerprint, Hourglass, Wallet } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { CheckList, Found } from '../../components/checks';
import { FormDialog, FormError } from '../../components/forms';
import { Approvals, HistoryList } from '../../components/lists';
import { Hash, Money, MoneyCell, Postmark } from '../../components/money';
import {
  Button,
  Facts,
  Field,
  Folded,
  FOLDS,
  LinkButton,
  Load,
  Notice,
  PageHeader,
  Panel,
  Status,
  Table,
  Textarea,
} from '../../components/ui';
import { api } from '../../lib/api';
import { useAction, useApi, useLookup, useMeta } from '../../lib/data';
import { formatDate, formatDateTime, plural } from '../../lib/format';
import { approve, localHash, signNow } from '../../lib/keys';
import { runListMatches } from '../../lib/proofs';

const OPEN = ['awaiting_approval', 'scheduled', 'executing'];

const METHODS: Record<string, string> = {
  passkey: 'with a passkey',
  wallet: 'in a wallet',
  hosted: 'with a key kept by Payvoy',
  office: 'by the office key',
};

export default function OrderPage() {
  const { id } = useParams();
  const order = useApi<Order>(`/v1/orders/${id}`, {
    refetchMs: (data) =>
      data?.status === 'executing' ? 1_500 : data && OPEN.includes(data.status) ? 10_000 : false,
  });
  return <Load query={order}>{(data) => <OrderView key={data.id} order={data} />}</Load>;
}

function OrderView({ order }: { order: Order }) {
  const run = useApi<Run>(
    order.kind === 'pay_run' && order.links.runId ? `/v1/runs/${order.links.runId}` : null,
    { refetchMs: (data) => (data?.status === 'paying' ? 2_000 : 15_000) },
  );
  const waiting = order.status === 'awaiting_approval';
  return (
    <>
      <PageHeader
        back={{ to: '/app/approvals', label: 'Approvals' }}
        title={order.title}
        description={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Status of={ORDER_STATUSES} code={order.status} />
            <span>
              <span className="serial">{order.reference}</span>, prepared by {order.createdBy ?? 'Payvoy'},{' '}
              {formatDateTime(order.createdAt)}
            </span>
          </span>
        }
      />
      <Outcome order={order} run={run.data} />
      {['awaiting_approval', 'scheduled'].includes(order.status) && <Found texts={order.warnings} />}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,8fr)_minmax(0,5fr)] lg:items-start">
        <div className="min-w-0 space-y-6">
          <Signed order={order} run={run.data} />
          {run.data && <Lines run={run.data} />}
        </div>
        <div className="min-w-0 space-y-6">
          <Panel title="Approvals">
            <Approvals given={order.approvals.given} needed={order.approvals.needed} />
            {waiting && order.approvals.why.length > 0 && (
              <ul className="mt-2 space-y-1 text-sm text-muted">
                {order.approvals.why.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            )}
            {order.signedBy.length > 0 && (
              <ul className="mt-4 space-y-2 border-t border-line pt-4 text-sm">
                {order.signedBy.map(({ person, method, at }) => (
                  <li key={person + at}>
                    <b className="font-semibold">{person}</b>{' '}
                    <span className="text-muted">
                      {METHODS[method] ?? method}, {formatDateTime(at)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <Decide order={order} />
          </Panel>
          <About order={order} />
          <Panel title="History">
            <HistoryList entries={order.history} />
          </Panel>
        </div>
      </div>
    </>
  );
}

/** What became of the order: the postmark once it is settled, the reason when it is not. */
function Outcome({ order, run }: { order: Order; run: Run | undefined }) {
  if (order.status === 'executing') {
    return (
      <Notice className="mb-6" title="On its way">
        Everything is signed, and the transaction was sent. The stamp follows in a few seconds.
      </Notice>
    );
  }
  if (order.status === 'scheduled') {
    return (
      <Notice tone="ok" className="mb-6" title="Approved">
        {order.error ??
          (order.notBefore
            ? `It goes out on ${formatDate(order.notBefore)}. The contract does not accept it earlier.`
            : 'It goes out within seconds.')}
      </Notice>
    );
  }
  if (order.status === 'failed' || order.status === 'rejected') {
    return (
      <Notice
        tone="stop"
        className="mb-6"
        title={order.status === 'failed' ? 'It did not go through' : 'Turned down'}
      >
        {order.error ?? 'No reason was given.'}
        {order.status === 'failed' && order.group === 'money' && ' No money left the account.'}
      </Notice>
    );
  }
  if (order.status !== 'done' || !order.executedAt || order.blockNumber === null) return null;
  const paid = run?.lines.filter((line) => line.status === 'paid').length ?? 0;
  const missing = run && run.status !== 'paying' ? run.lines.length - paid : 0;
  return (
    <div className="mb-6 flex flex-wrap items-center gap-x-8 gap-y-4 rounded-lg border border-line bg-surface px-6 py-4">
      <Postmark
        at={order.executedAt}
        block={order.blockNumber}
        word={order.receipt ? 'PAID' : 'DONE'}
        className="w-44 text-stamp"
      />
      <div className="min-w-0 flex-1 basis-64">
        <p className="text-lg font-semibold">
          {order.receipt ? (
            <>
              <Money micro={order.receipt.amount} currency={order.receipt.currency} /> arrived
              {order.counterparty?.name && ` at ${order.counterparty.name}`}
            </>
          ) : run ? (
            `${paid} of ${plural(run.lines.length, 'payment')} arrived`
          ) : (
            'Settled on the chain'
          )}
        </p>
        {missing > 0 && (
          <p className="mt-0.5 text-sm font-medium text-stop">
            {plural(missing, 'payment')} did not go out. The pay run says why.
          </p>
        )}
        <p className="mt-0.5 text-sm text-muted">
          Block {order.blockNumber}, transaction <Hash value={order.txHash} href={order.explorerUrl} />
        </p>
      </div>
      {order.receipt && (
        <LinkButton to={`/verify/${order.receipt.receiptId}`} variant="secondary">
          Open the receipt
        </LinkButton>
      )}
      {order.kind === 'pay_run' && order.links.runId && (
        <LinkButton to={`/app/runs/${order.links.runId}`} variant="secondary">
          Open the pay run
        </LinkButton>
      )}
    </div>
  );
}

/** The fields under the signature, in words. They are read from the order itself, not from what the server says about it. */
function Signed({ order, run }: { order: Order; run: Run | undefined }) {
  const lookup = useLookup(order.names);
  const meta = useMeta().data;
  const words = describeOrder(order.kind, order.message as never, lookup);
  const hash = localHash(order);
  const root = order.kind === 'pay_run' ? (order.message as { linesRoot: `0x${string}` }).linesRoot : null;
  return (
    <Panel
      title={
        order.status === 'awaiting_approval'
          ? 'What you sign'
          : order.approvals.given
            ? 'What was signed'
            : 'What it would have done'
      }
      description="Read from the order itself, the way a hardware wallet would show it."
    >
      <p className="mb-4 text-lg font-semibold">{words.title}</p>
      <Facts
        items={words.lines.map(({ label, value }): [ReactNode, ReactNode] => [
          label,
          /^0x[0-9a-f]{64}$/i.test(value) ? <Hash value={value} /> : value,
        ])}
      />
      <CheckList
        className="mt-5"
        items={[
          {
            ok: hash === order.hash,
            title: 'This is exactly what goes to the chain',
            note: (
              <>
                Your browser worked out the fingerprint from the lines above:{' '}
                <span className="serial break-all">{hash}</span>
              </>
            ),
            wrong: {
              title: 'The server wants something else signed. Do not approve this.',
              note: 'The lines above give another fingerprint than the one the server names.',
            },
          },
          ...(root && run && meta
            ? [
                listCheck(
                  runListMatches(
                    run.lines,
                    root,
                    (currency) => meta.coins.find((coin) => coin.currency === currency)!.address,
                  ),
                  run.lines.length,
                ),
              ]
            : []),
        ]}
      />
    </Panel>
  );
}

const listCheck = (ok: boolean, count: number) => ({
  ok,
  title: `The ${plural(count, 'payment')} below ${count === 1 ? 'is' : 'are'} the list you approve`,
  note: 'The contract pays only what is on the list with this fingerprint, and each line once.',
  wrong: {
    title: 'The list below is not the one in this order. Do not approve this.',
    note: 'Worked out from its lines, it has another fingerprint than the one you would sign.',
  },
});

const Lines = ({ run }: { run: Run }) => (
  <Panel title={plural(run.lines.length, 'payment')} flush>
    <Table caption="Payments in this run" head={['To', '~Reference', '>Amount']}>
      {run.lines.map((line) => (
        <tr key={line.id}>
          <td>
            <span className="font-medium">{line.name}</span>
            <span className="serial block text-muted" title={line.address}>
              {line.address.slice(0, 8)}…{line.address.slice(-6)}
            </span>
            {line.remittance && <Folded>{line.remittance}</Folded>}
          </td>
          <td className={FOLDS}>
            {line.remittance && <span className="block">{line.remittance}</span>}
            <span className="serial text-muted">{line.reference}</span>
          </td>
          <MoneyCell micro={line.amount} currency={line.currency} />
        </tr>
      ))}
    </Table>
  </Panel>
);

/** Approve, turn down, take back. */
function Decide({ order }: { order: Order }) {
  const [dialog, setDialog] = useState<'reject' | 'cancel' | null>(null);
  const navigate = useNavigate();
  const kind = order.you.key?.kind;
  const sign = useAction(() => approve(order), {
    quiet: true,
    done: (after) => {
      const { given, needed } = after.approvals;
      if (after.status === 'done' && after.kind === 'pay_run') return 'Approved. The payments go out now.';
      if (after.status === 'done') return after.receipt ? 'Paid and stamped.' : 'Done.';
      if (after.status === 'failed') return null;
      if (after.status !== 'awaiting_approval') return 'Approved.';
      return `Your approval counts. ${plural(needed - given, 'more approval')} to go.`;
    },
  });
  const { canApprove, canCancel, obstacle } = order.you;
  const waiting = order.status === 'awaiting_approval';
  if (!waiting && !canCancel) return null;

  return (
    <div className="mt-5 space-y-3 border-t border-line pt-5">
      {canApprove && (
        <>
          <Button size="lg" className="w-full" loading={sign.isPending} onClick={() => sign.mutate()}>
            {kind === 'passkey' ? (
              <>
                <Fingerprint className="size-5" aria-hidden /> Approve with your passkey
              </>
            ) : kind === 'wallet' ? (
              <>
                <Wallet className="size-5" aria-hidden /> Approve in your wallet
              </>
            ) : (
              'Approve'
            )}
          </Button>
          <FormError error={sign.error} />
        </>
      )}
      {waiting && !canApprove && obstacle && (
        <p className="flex gap-2 text-sm text-muted">
          <Hourglass className="mt-0.5 size-4 shrink-0" aria-hidden /> {obstacle}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {canApprove && (
          <Button variant="secondary" size="sm" onClick={() => setDialog('reject')}>
            Turn down
          </Button>
        )}
        {canCancel && (
          <Button variant="secondary" size="sm" onClick={() => setDialog('cancel')}>
            {waiting ? 'Take it back' : 'Stop it'}
          </Button>
        )}
      </div>

      <FormDialog
        open={dialog === 'reject'}
        onClose={() => setDialog(null)}
        title="Turn this down?"
        submit="Turn down"
        danger
        done="Turned down."
        action={({ reason }) => api<Order>(`/v1/orders/${order.id}/reject`, { body: { reason } })}
      >
        <Field label="Why" hint={`${order.createdBy ?? 'The person who prepared it'} sees this.`}>
          {(props) => <Textarea {...props} name="reason" rows={3} required maxLength={300} />}
        </Field>
      </FormDialog>
      <FormDialog
        open={dialog === 'cancel'}
        onClose={() => setDialog(null)}
        title={waiting ? 'Take this order back?' : 'Stop this order?'}
        submit={waiting ? 'Take it back' : 'Stop it'}
        danger
        action={async () => {
          const made = await api<{ order: Order; stop: Order | null }>(`/v1/orders/${order.id}/cancel`, {
            method: 'POST',
          });
          return made.stop && signNow(made.stop);
        }}
        done={(stop) => (!stop ? 'Taken back.' : stop.status === 'done' ? 'Stopped.' : null)}
        onDone={(stop) => {
          if (stop && stop.status !== 'done') void navigate(`/app/approvals/${stop.id}`);
        }}
      >
        <p className="text-muted">
          {waiting
            ? 'Nobody can approve it any more. You can prepare it again at any time.'
            : order.you.key
              ? 'It is fully signed already, so the contract itself has to refuse it from now on. Your approval is enough for that.'
              : 'It is fully signed already, so the contract itself has to refuse it from now on. That takes one approval by anybody who may approve.'}
        </p>
      </FormDialog>
    </div>
  );
}

function About({ order }: { order: Order }) {
  const { links } = order;
  const items: [ReactNode, ReactNode][] = [];
  if (order.valueUsd !== null) items.push(['Worth about', <Money micro={order.valueUsd} currency="USD" />]);
  if (order.note) items.push(['Note', order.note]);
  if (links.remittance) items.push(['Message to the payee', links.remittance]);
  if (order.notBefore) items.push(['Goes out', formatDate(order.notBefore)]);
  const to: [string | undefined, string][] = [
    [links.payeeIds?.length === 1 ? `/app/payees/${links.payeeIds[0]}` : undefined, 'Payee'],
    ...(links.billIds ?? []).map((id): [string, string] => [`/app/bills/${id}`, 'Bill']),
    [links.runId && `/app/runs/${links.runId}`, 'Pay run'],
    [links.invoiceId && `/app/invoices/${links.invoiceId}`, 'Invoice'],
    [links.dealId && `/app/escrow/${links.dealId}`, 'Escrow deal'],
    [links.agentId && '/app/settings/agents', 'Agent'],
    [links.stops && `/app/approvals/${links.stops}`, 'Order to stop'],
  ];
  const shown = to.filter((entry): entry is [string, string] => !!entry[0]);
  if (shown.length) {
    items.push([
      'Belongs to',
      <span className="flex flex-wrap gap-x-4 gap-y-1">
        {shown.map(([path, label], index) => (
          <Link key={path} to={path} className="prose-link">
            {label}
            {shown.filter((entry) => entry[1] === label).length > 1 && ` ${index + 1}`}
          </Link>
        ))}
      </span>,
    ]);
  }
  return (
    items.length > 0 && (
      <Panel title="About it">
        <Facts items={items} />
      </Panel>
    )
  );
}
