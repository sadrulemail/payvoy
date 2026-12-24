import type { Deal, DealDecision, Order } from '@payvoy/api/contract';
import {
  addDays,
  DEAL_STATUSES,
  DECISIONS,
  formatMoney,
  fromMicro,
  MILESTONE_STATUSES,
  OUTCOMES,
  portion,
  type Decision,
} from '@payvoy/core';
import { Check, FileText, Hourglass } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { Attachments, type Attachment } from '../../components/files';
import { FormDialog } from '../../components/forms';
import { HistoryList, moveText } from '../../components/lists';
import { Hash, Money, Postmark, Slip, SlipField } from '../../components/money';
import {
  Badge,
  Button,
  type ButtonVariant,
  Facts,
  Field,
  Input,
  LinkButton,
  Load,
  Notice,
  PageHeader,
  Panel,
  Status,
  Textarea,
} from '../../components/ui';
import { api, download, withQuery } from '../../lib/api';
import { useAuth, useUser } from '../../lib/auth';
import { useAction, useApi } from '../../lib/data';
import {
  count,
  deadlineDay,
  fileSize,
  formatDate,
  formatDateTime,
  formatDeadline,
  fromNow,
  plural,
} from '../../lib/format';
import { signNow } from '../../lib/keys';

type Milestone = Deal['milestones'][number];
type Open = { decision: Decision | 'state'; index: number } | null;

export default function DealPage() {
  const { id } = useParams();
  const deal = useApi<Deal>(`/v1/escrow/deals/${id}`, { refetchMs: 10_000 });
  return <Load query={deal}>{(data) => <View deal={data} />}</Load>;
}

const centsUp = (micro: number) => Math.ceil(micro / 10_000) * 10_000;

/** Prepared already and only waiting for signatures, so the page does not offer it a second time. */
const prepared = (deal: Deal, decision: Decision, index = 0): boolean =>
  deal.waiting.some((order) => order.decision === decision && (order.milestone ?? 0) === index);

const YOU = {
  buyer: 'You are the buyer',
  seller: 'You are the seller',
  arbiter: 'You are the arbiter',
  inspector: 'You inspect the work',
};

function View({ deal }: { deal: Deal }) {
  const { canWrite } = useAuth();
  const [open, setOpen] = useState<Open>(null);
  // A link to a milestone was followed before the deal had loaded.
  const { hash } = useLocation();
  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView();
  }, [hash]);
  const deposit = deal.waiting.some(({ kind }) => kind === 'fund_escrow') ? null : deal.deposit;
  const party = deal.role === 'buyer' || deal.role === 'seller';
  const canClose = party && ['proposed', 'active'].includes(deal.status) && !prepared(deal, 'close');

  return (
    <>
      <PageHeader
        back={
          deal.role === 'arbiter'
            ? { to: '/app', label: 'Your desk' }
            : { to: '/app/escrow', label: 'Escrow' }
        }
        title={deal.title}
        description={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Status of={DEAL_STATUSES} code={deal.status} />
            <span>
              {YOU[deal.role]}
              {party && `, with ${deal.partner}`}. <span className="serial">{deal.reference}</span>
            </span>
          </span>
        }
        actions={
          canWrite && (
            <>
              {canClose && (
                <Button variant="ghost" onClick={() => setOpen({ decision: 'close', index: 0 })}>
                  Close the deal
                </Button>
              )}
              {deal.canAgree && !prepared(deal, 'agree') && (
                <Button onClick={() => setOpen({ decision: 'agree', index: 0 })}>Agree to the deal</Button>
              )}
            </>
          )
        }
      />
      {canWrite &&
        deal.yourMove
          .filter(({ milestone }) => milestone)
          .map((move) => (
            <Notice key={`${move.kind} ${move.milestone}`} tone="warn" className="mb-6" title="Your move">
              <Link to={`#milestone-${move.milestone! + 1}`} className="prose-link">
                {moveText(move)}
              </Link>
            </Notice>
          ))}
      {deal.waiting.map((order) => (
        <Notice key={order.id} className="mb-6" title="Waiting for approval">
          <Link to={`/app/approvals/${order.id}`} className="prose-link">
            {order.title}
          </Link>
        </Notice>
      ))}
      {deal.status === 'proposed' && !deal.canAgree && deal.waiting.length === 0 && (
        <Notice className="mb-6" title="Not agreed yet">
          {[deal.parties.buyer, deal.parties.seller]
            .filter((side) => !side.agreed)
            .map((side) => side.name)
            .join(' and ')}{' '}
          can agree until {formatDateTime(deal.acceptBy)}.
        </Notice>
      )}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] xl:items-start">
        <div className="min-w-0 space-y-6">
          <Balance deal={deal} />
          <ol className="space-y-6">
            {deal.milestones.map((milestone) => (
              <li key={milestone.index} id={`milestone-${milestone.index + 1}`} className="scroll-mt-6">
                <MilestoneSlip
                  deal={deal}
                  milestone={milestone}
                  canWrite={canWrite}
                  deposit={canWrite && deposit?.first === milestone.index ? deposit : null}
                  onOpen={(decision) => setOpen({ decision, index: milestone.index })}
                />
              </li>
            ))}
          </ol>
        </div>
        <div className="grid min-w-0 gap-6 md:grid-cols-2 xl:grid-cols-1">
          <Terms deal={deal} />
          {deal.history.length > 0 && (
            <Panel title="History">
              <HistoryList entries={deal.history} />
            </Panel>
          )}
        </div>
      </div>
      {open &&
        (open.decision === 'state' ? (
          <StatementDialog deal={deal} index={open.index} onClose={() => setOpen(null)} />
        ) : (
          <DecisionDialog
            key={open.decision + open.index}
            deal={deal}
            milestone={deal.milestones[open.index]!}
            decision={open.decision}
            onClose={() => setOpen(null)}
          />
        ))}
    </>
  );
}

/** Where the money of the whole deal is. */
function Balance({ deal }: { deal: Deal }) {
  const parts = [
    { key: 'settled', label: 'Paid out', amount: deal.settled, className: 'bg-stamp' },
    { key: 'held', label: 'In escrow', amount: deal.inEscrow, className: 'bg-brand' },
    {
      key: 'open',
      label: 'Not deposited',
      amount: deal.amount - deal.settled - deal.inEscrow,
      className: 'bg-line',
    },
  ];
  return (
    <div>
      <div className="flex h-3 gap-0.5 overflow-hidden rounded-full" aria-hidden>
        {parts.map(
          ({ key, amount, className }) =>
            amount > 0 && (
              <div key={key} className={className} style={{ width: `${(100 * amount) / deal.amount}%` }} />
            ),
        )}
      </div>
      <dl className="mt-3 flex flex-wrap gap-x-8 gap-y-2">
        {parts.map(({ key, label, amount, className }) => (
          <div key={key}>
            <dt className="flex items-center gap-2 text-sm text-muted">
              <span className={`size-2.5 rounded-full ${className}`} aria-hidden /> {label}
            </dt>
            <dd>
              <Money micro={amount} currency={deal.currency} className="font-semibold" />
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

const handedIn = (milestone: Milestone): boolean =>
  milestone.documents.some(({ kind }) => kind === 'evidence');

/** What happens next, told so that nobody has to know the rules by heart. */
function whatNext(deal: Deal, milestone: Milestone): ReactNode {
  const { buyer, seller, arbiter } = deal.parties;
  const you = (role: Deal['role'], name: string) => (deal.role === role ? 'You' : name);
  const have = (role: Deal['role']) => (deal.role === role ? 'have' : 'has');
  const due = new Date(milestone.dueAt).getTime();
  const { deadline } = milestone;
  switch (milestone.status) {
    case 'planned':
      return deal.status === 'closed'
        ? 'The deal was closed before the money for this one was deposited.'
        : deal.role === 'buyer'
          ? milestone.index === (deal.deposit?.first ?? milestone.index)
            ? `Deposit the money, so that ${seller.name} can start without a risk.`
            : `Its deposit comes after the one for milestone ${milestone.index}.`
          : `${buyer.name} has not deposited the money yet. ${deal.role === 'seller' ? 'Wait for it before you start.' : ''}`;
    case 'funded':
      return due > Date.now()
        ? handedIn(milestone)
          ? `${you('seller', seller.name)} ${have('seller')} until ${formatDeadline(milestone.dueAt)} to hand in the work again, with the changes.`
          : `The money is there. ${you('seller', seller.name)} ${have('seller')} until ${formatDeadline(milestone.dueAt)} to hand in the work.`
        : `The date has passed and ${handedIn(milestone) ? 'the changes were not' : 'nothing was'} handed in. ${you('buyer', buyer.name)} can take the money back or give more time.`;
    case 'submitted':
      return deadline && new Date(deadline).getTime() > Date.now()
        ? `The work is handed in. ${you('buyer', buyer.name)} ${have('buyer')} until ${formatDateTime(deadline)} to look at it. No answer counts as accepted, and ${deal.role === 'seller' ? 'you are' : `${seller.name} is`} paid.`
        : `The time to look at the work is over, so it counts as accepted. The money goes to ${deal.role === 'seller' ? 'you' : seller.name} within minutes.`;
    case 'disputed':
      return deadline && new Date(deadline).getTime() > Date.now()
        ? `${you('arbiter', arbiter.name)} ${have('arbiter')} until ${formatDateTime(deadline)} to decide. Without a decision, ${count(deal.document.fallbackSellerPercent, 2)}% goes to ${deal.role === 'seller' ? 'you' : seller.name} and the rest to ${deal.role === 'buyer' ? 'you' : buyer.name}.`
        : 'The arbiter did not decide in time. The split agreed at the start applies within minutes.';
    case 'settled':
      return `${OUTCOMES[milestone.outcome]}, ${formatDate(milestone.settledAt)}.`;
    default:
      return null;
  }
}

const BUTTONS: Record<Decision, { label: string; variant: ButtonVariant; done: string }> = {
  agree: { label: 'Agree', variant: 'primary', done: 'You agreed to the deal.' },
  submit: { label: 'Hand in the work', variant: 'primary', done: 'Handed in.' },
  approve: { label: 'Accept and pay', variant: 'primary', done: 'Accepted and paid.' },
  accept_split: { label: 'Accept the split', variant: 'primary', done: 'Both shares are paid.' },
  resolve: { label: 'Decide', variant: 'primary', done: 'Decided and paid out.' },
  request_changes: { label: 'Ask for changes', variant: 'secondary', done: 'The seller can read it now.' },
  extend: { label: 'Give more time', variant: 'secondary', done: 'The new date is set.' },
  propose_split: { label: 'Offer a split', variant: 'ghost', done: 'The other side has your offer.' },
  refund: { label: 'Return the money', variant: 'ghost', done: 'The money went back.' },
  dispute: { label: 'Open a dispute', variant: 'ghost', done: 'The arbiter has it now.' },
  close: { label: 'Close', variant: 'ghost', done: 'The deal is closed.' },
};
const RANK = Object.keys(BUTTONS);

type Deposit = NonNullable<Deal['deposit']>;

/** The buyer's next deposit, or the way to the money if the account does not hold enough of it. */
function DepositButtons({ deal, deposit }: { deal: Deal; deposit: Deposit }) {
  const navigate = useNavigate();
  const fund = useAction(
    (many: number) =>
      api<Order>(`/v1/escrow/deals/${deal.id}/fund`, { body: { first: deposit.first, count: many } }),
    { onDone: (order) => void navigate(`/app/approvals/${order.id}`) },
  );
  const missing = centsUp(Math.max(deposit.cost - deposit.held, 0));
  // Work on another milestone is still going on, so this one can wait.
  const variant = deal.inEscrow > 0 ? 'secondary' : 'primary';
  return (
    <>
      {missing > 0 ? (
        <LinkButton
          size="sm"
          variant={variant}
          to={withQuery('/app/convert', { buy: deal.currency, amount: fromMicro(missing) })}
        >
          Get {formatMoney(missing, deal.currency)}
        </LinkButton>
      ) : (
        <Button size="sm" variant={variant} loading={fund.isPending} onClick={() => fund.mutate(1)}>
          Deposit the money
        </Button>
      )}
      {deposit.count > 1 && deposit.held >= deposit.costOfAll && (
        <Button
          size="sm"
          variant="secondary"
          loading={fund.isPending}
          onClick={() => fund.mutate(deposit.count)}
        >
          Deposit for all {deposit.count}
        </Button>
      )}
    </>
  );
}

function MilestoneSlip({
  deal,
  milestone,
  canWrite,
  deposit,
  onOpen,
}: {
  deal: Deal;
  milestone: Milestone;
  canWrite: boolean;
  /** Set on the milestone the buyer's next deposit is for. */
  deposit: Deposit | null;
  onOpen: (decision: Decision | 'state') => void;
}) {
  const { paidOut, offer } = milestone;
  // Paying before the work is handed in is possible, but not what the page should push.
  const early = milestone.status === 'funded' && milestone.choices.includes('approve');
  const choices = milestone.choices
    .filter((decision) => !prepared(deal, decision, milestone.index))
    .map((decision) => ({
      decision,
      ...(early && decision === 'approve'
        ? {
            label: handedIn(milestone) ? 'Accept it as it is' : 'Pay without delivery',
            variant: 'ghost' as const,
            rank: RANK.length,
          }
        : { ...BUTTONS[decision], rank: RANK.indexOf(decision) }),
    }))
    .sort((a, b) => a.rank - b.rank);
  return (
    <Slip
      stub={
        <div className="flex h-full flex-col gap-3">
          <p className="font-bold">
            Milestone {milestone.index + 1} of {deal.milestoneCount}
          </p>
          <SlipField label="Amount">
            <Money micro={milestone.amount} currency={deal.currency} className="text-base font-semibold" />
          </SlipField>
          <SlipField label="Due">{deadlineDay(milestone.dueAt)}</SlipField>
          {milestone.settledAt && milestone.settledBlock !== null && (
            <Postmark
              at={milestone.settledAt}
              block={milestone.settledBlock}
              className="mt-auto w-44 max-w-full text-stamp"
            />
          )}
        </div>
      }
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <h2 className="head text-lg">{milestone.title}</h2>
        <Status of={MILESTONE_STATUSES} code={milestone.status} />
      </div>
      {milestone.details && (
        <p className="mt-1 max-w-prose whitespace-pre-line text-muted">{milestone.details}</p>
      )}
      {deal.status !== 'proposed' && <p className="mt-3 max-w-prose">{whatNext(deal, milestone)}</p>}
      {deposit && (
        <p className="mt-1 max-w-prose text-sm text-muted">
          It takes <Money micro={deposit.cost} currency={deal.currency} />, fee included. Your account holds{' '}
          <Money micro={deposit.held} currency={deal.currency} />.
        </p>
      )}

      {offer && (
        <Notice
          className="mt-4"
          tone={offer.byYou ? 'plain' : 'warn'}
          title={offer.byYou ? 'You offered a split' : 'You got an offer'}
        >
          {deal.parties.seller.name} gets{' '}
          <Money micro={portion(milestone.amount, offer.sellerBps)} currency={deal.currency} />,{' '}
          {deal.parties.buyer.name} gets{' '}
          <Money
            micro={milestone.amount - portion(milestone.amount, offer.sellerBps)}
            currency={deal.currency}
          />{' '}
          back.
        </Notice>
      )}
      {paidOut && (
        <dl className="mt-4 flex flex-wrap gap-x-8 gap-y-2 text-sm">
          {(['seller', 'buyer', 'arbiter'] as const)
            .filter((role) => paidOut[role] > 0)
            .map((role) => (
              <div key={role}>
                <dt className="text-muted">
                  {role === 'buyer' ? `Back to ${deal.parties.buyer.name}` : deal.parties[role].name}
                </dt>
                <dd>
                  <Money micro={paidOut[role]} currency={deal.currency} className="font-semibold" />
                </dd>
              </div>
            ))}
        </dl>
      )}

      {milestone.documents.length > 0 && <Papers deal={deal} documents={milestone.documents} />}

      {canWrite && (choices.length > 0 || milestone.canState || deposit) && (
        <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-line pt-4">
          {deposit && <DepositButtons deal={deal} deposit={deposit} />}
          {milestone.canState && (
            <Button
              size="sm"
              variant={
                deal.yourMove.some(({ kind, milestone: at }) => kind === 'answer' && at === milestone.index)
                  ? 'primary'
                  : 'secondary'
              }
              onClick={() => onOpen('state')}
            >
              Tell the arbiter your side
            </Button>
          )}
          {choices.map(({ decision, label, variant }) => (
            <Button key={decision} size="sm" variant={variant} onClick={() => onOpen(decision)}>
              {label}
            </Button>
          ))}
        </div>
      )}
    </Slip>
  );
}

const KINDS = {
  evidence: 'handed in',
  changes: 'asked for changes',
  dispute: 'opened a dispute',
  statement: 'told the arbiter',
  decision: 'decided',
};

/** Everything that was handed in or said about a milestone, oldest first. */
const Papers = ({ deal, documents }: { deal: Deal; documents: Milestone['documents'] }) => (
  <ol className="mt-5 space-y-4 border-t border-line pt-4">
    {documents.map((document) => (
      <li key={document.id} className="text-sm">
        <p className="flex flex-wrap gap-x-3 text-muted">
          <span>
            <span className="font-semibold text-ink">{document.from}</span> {KINDS[document.kind]},{' '}
            {fromNow(document.at)}
          </span>
          {document.onChain && (
            <span className="inline-flex items-center gap-1 whitespace-nowrap text-stamp">
              <Check className="size-3.5" aria-hidden /> sealed on the chain
            </span>
          )}
        </p>
        <p className="mt-1 max-w-prose whitespace-pre-line">{document.text}</p>
        {document.files.length > 0 && (
          <ul className="mt-2 flex flex-wrap gap-2">
            {document.files.map((file) => (
              <li key={file.id} className="min-w-0">
                <FileButton dealId={deal.id} file={file} />
              </li>
            ))}
          </ul>
        )}
      </li>
    ))}
  </ol>
);

function FileButton({
  dealId,
  file,
}: {
  dealId: string;
  file: Milestone['documents'][number]['files'][number];
}) {
  const save = useAction(
    () => download(`/v1/escrow/deals/${dealId}/files/${file.id}`, file.name, file.sha256),
    {
      done: 'Saved. Its fingerprint matches the one that was handed in.',
    },
  );
  return (
    <button
      type="button"
      disabled={save.isPending}
      className="inline-flex max-w-full items-center gap-2 rounded-md border border-line bg-surface px-3 py-1.5 text-left hover:border-ink"
      onClick={() => save.mutate()}
    >
      {save.isPending ? (
        <Hourglass className="size-4 shrink-0" aria-hidden />
      ) : (
        <FileText className="size-4 shrink-0" aria-hidden />
      )}
      <span className="min-w-0 truncate font-medium">{file.name}</span>
      <span className="shrink-0 text-muted">{fileSize(file.size)}</span>
    </button>
  );
}

function Terms({ deal }: { deal: Deal }) {
  const { buyer, seller, arbiter, inspector } = deal.parties;
  const { document } = deal;
  const side = (party: { name: string; agreed: boolean }) => (
    <>
      {party.name}{' '}
      {party.agreed ? <Badge tone="ok">Agreed</Badge> : deal.status === 'proposed' && <Badge>Not yet</Badge>}
    </>
  );
  return (
    <Panel title={deal.status === 'proposed' ? 'What is proposed' : 'What was agreed'}>
      <p className="mb-4 text-sm whitespace-pre-line">{document.scope}</p>
      <Facts
        items={[
          ['Buyer', side(buyer)],
          ['Seller', side(seller)],
          inspector && ['Inspector', inspector.name],
          ['Arbiter', `${arbiter.name}, ${count(document.arbiterFeePercent, 2)}% of a disputed milestone`],
          ['Time to check', plural(document.reviewDays, 'day')],
          ['Time to decide', plural(document.arbiterDays, 'day')],
          [
            'If the arbiter is silent',
            `${count(document.fallbackSellerPercent, 2)}% to the seller, ${count(100 - document.fallbackSellerPercent, 2)}% to the buyer`,
          ],
          ['Fingerprint', <Hash value={deal.documentHash} />],
          deal.openedTx && ['Opened', <Hash value={deal.openedTx} href={deal.explorerUrl} />],
        ]}
      />
    </Panel>
  );
}

/** How a milestone is divided, down to the last cent, the way the contract does it. */
function Shares({
  deal,
  amount,
  sellerBps,
  feeBps = 0,
}: {
  deal: Deal;
  amount: number;
  sellerBps: number;
  feeBps?: number;
}) {
  const fee = portion(amount, feeBps);
  const seller = portion(amount - fee, sellerBps);
  const rows = [
    [deal.parties.seller.name, seller],
    [`${deal.parties.buyer.name}, back`, amount - fee - seller],
    ...(feeBps ? [[`${deal.parties.arbiter.name}, fee`, fee]] : []),
  ] as [string, number][];
  return (
    <dl className="divide-y divide-line border-y border-line text-sm">
      {rows.map(([name, value]) => (
        <div key={name} className="flex justify-between gap-4 py-2">
          <dt>{name}</dt>
          <dd>
            <Money micro={value} currency={deal.currency} className="font-semibold" />
          </dd>
        </div>
      ))}
    </dl>
  );
}

const WITH_WORDS: Partial<Record<Decision, string>> = {
  submit: 'What do you deliver?',
  request_changes: 'What has to change?',
  dispute: 'What went wrong?',
  resolve: 'Your reasons',
};

/** No money moves, and the contract asks for one signature only: these are signed from the dialog. */
const AT_ONCE: Decision[] = ['agree', 'submit', 'request_changes', 'extend', 'dispute', 'close'];

function DecisionDialog({
  deal,
  milestone,
  decision,
  onClose,
}: {
  deal: Deal;
  milestone: Milestone;
  decision: Decision;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const { organization } = useUser();
  const [files, setFiles] = useState<Attachment[]>([]);
  const [percent, setPercent] = useState('50');
  const share = Math.min(Math.max(Number(percent.replace(',', '.')) || 0, 0), 100);
  const sellerBps = Math.round(share * 100);
  const { document, parties } = deal;
  const words = WITH_WORDS[decision];
  const splits = decision === 'propose_split' || decision === 'resolve';
  const amount = (
    <Money micro={milestone.amount} currency={deal.currency} className="font-semibold text-ink" />
  );

  const explain: Record<Decision, ReactNode> = {
    agree: (
      <>
        You agree to {plural(deal.milestoneCount, 'milestone')} over{' '}
        <Money micro={deal.amount} currency={deal.currency} className="font-semibold text-ink" />, with{' '}
        {parties.arbiter.name} as the arbiter. Nobody can change these terms afterwards.
      </>
    ),
    submit: `${parties.buyer.name} then has ${plural(document.reviewDays, 'day')} to answer. If nobody answers, the work counts as accepted and you are paid.`,
    approve: (
      <>
        {amount} goes to {parties.seller.name} at once. This cannot be undone.
        {milestone.status === 'funded' && !handedIn(milestone) && ' Nothing has been handed in yet.'}
      </>
    ),
    request_changes: `${parties.seller.name} gets at least ${plural(document.reviewDays, 'day')} for the changes. When the work is handed in again, the time to check it starts anew.`,
    extend: `It is due on ${deadlineDay(milestone.dueAt)} now. A later date cannot be taken back.`,
    dispute: `${parties.arbiter.name} hears both sides and decides within ${plural(document.arbiterDays, 'day')}. A decision costs ${count(document.arbiterFeePercent, 2)}% of the milestone. You can still agree on a split until then, without that fee.`,
    propose_split: 'Nothing moves until the other side accepts. A new offer replaces this one.',
    accept_split: 'Both shares are paid at once. This cannot be undone.',
    refund: (
      <>
        {amount} goes back to {parties.buyer.name}, and the milestone is over. This cannot be undone.
      </>
    ),
    resolve: 'Your decision is carried out at once and is final. Both sides read your reasons.',
    close:
      deal.status === 'proposed'
        ? 'The proposal ends. No money was deposited.'
        : 'Milestones without a deposit fall away. Those with money in escrow go on as agreed.',
  };

  return (
    <FormDialog
      open
      onClose={onClose}
      title={
        decision === 'approve' && milestone.status === 'funded'
          ? handedIn(milestone)
            ? 'Accept it as it is?'
            : 'Pay without a delivery?'
          : DECISIONS[decision].label
      }
      submit={decision === 'resolve' ? 'Decide and pay out' : BUTTONS[decision].label}
      danger={decision === 'refund' || decision === 'close' || decision === 'dispute'}
      action={async ({ text, dueOn }) => {
        const made = await api<DealDecision>(`/v1/escrow/deals/${deal.id}/decide`, {
          body: {
            decision,
            milestone: milestone.index,
            ...(splits ? { sellerBps } : {}),
            ...(dueOn ? { dueOn } : {}),
            ...(words
              ? { text, files: files.map(({ name, type, content }) => ({ name, type, content })) }
              : {}),
          },
        });
        return made.order && AT_ONCE.includes(decision)
          ? { ...made, order: await signNow(made.order) }
          : made;
      }}
      done={({ order }) => (order?.status === 'awaiting_approval' ? null : BUTTONS[decision].done)}
      onDone={({ order }) => {
        if (order?.status === 'awaiting_approval') void navigate(`/app/approvals/${order.id}`);
      }}
    >
      <p className="max-w-prose text-muted">{explain[decision]}</p>
      {splits && (
        <>
          <Field label={`Share of ${parties.seller.name}, %`}>
            {(props) => (
              <Input
                {...props}
                inputMode="decimal"
                required
                className="figures w-28 text-right"
                value={percent}
                onChange={(event) => setPercent(event.target.value)}
              />
            )}
          </Field>
          <Shares
            deal={deal}
            amount={milestone.amount}
            sellerBps={sellerBps}
            feeBps={decision === 'resolve' ? deal.terms.arbiterFeeBps : 0}
          />
        </>
      )}
      {decision === 'accept_split' && milestone.offer && (
        <Shares deal={deal} amount={milestone.amount} sellerBps={milestone.offer.sellerBps} />
      )}
      {decision === 'extend' && (
        <Field label="New date">
          {(props) => (
            <Input
              {...props}
              name="dueOn"
              type="date"
              required
              min={addDays(milestone.dueAt.slice(0, 10), 1)}
            />
          )}
        </Field>
      )}
      {words && (
        <>
          <Field
            label={words}
            hint={`${decision === 'resolve' ? 'Both sides' : 'The other side and the arbiter'} can read it. The chain gets only its fingerprint.`}
          >
            {(props) => <Textarea {...props} name="text" rows={5} required minLength={3} maxLength={4000} />}
          </Field>
          <Attachments files={files} onChange={setFiles} />
        </>
      )}
      {decision === 'accept_split' && (
        <p className="text-sm text-muted">
          Signed for {organization.name}, once enough people have approved it.
        </p>
      )}
    </FormDialog>
  );
}

function StatementDialog({ deal, index, onClose }: { deal: Deal; index: number; onClose: () => void }) {
  const [files, setFiles] = useState<Attachment[]>([]);
  return (
    <FormDialog
      open
      onClose={onClose}
      title="Tell the arbiter your side"
      submit="Send"
      done="Sent."
      action={({ text }) =>
        api<Deal>(`/v1/escrow/deals/${deal.id}/statements`, {
          body: {
            milestone: index,
            text,
            files: files.map(({ name, type, content }) => ({ name, type, content })),
          },
        })
      }
    >
      <Field label="What happened" hint={`${deal.parties.arbiter.name} and the other side read it.`}>
        {(props) => <Textarea {...props} name="text" rows={6} required minLength={3} maxLength={4000} />}
      </Field>
      <Attachments files={files} onChange={setFiles} />
    </FormDialog>
  );
}
