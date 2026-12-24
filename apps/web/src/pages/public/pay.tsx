import type { BillDetail, HostedInvoice, ProgramPayment } from '@payvoy/api/contract';
import { INVOICE_STATUSES } from '@payvoy/core';
import { Download, Printer, Wallet } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { InvoiceView } from '../../components/document';
import { FormError } from '../../components/forms';
import { Address, Hash, Money, Postmark, QrCode, Slip, SlipField, Stamped } from '../../components/money';
import {
  Button,
  cn,
  CopyButton,
  Heading,
  LinkButton,
  Load,
  Notice,
  Panel,
  Status,
  Tabs,
} from '../../components/ui';
import { api, download } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useAction, useApi } from '../../lib/data';
import { formatDate, formatDateTime } from '../../lib/format';
import { wallet } from '../../lib/keys';
import { payWithWallet } from '../../lib/x402';

const isUnpaid = (invoice: HostedInvoice | undefined) => !!invoice && invoice.dueNow > 0;

/** What a customer sees behind the link of an invoice. */
export default function PayPage() {
  const { token } = useParams();
  const invoice = useApi<HostedInvoice>(`/v1/pay/${token}`, {
    // Money may come from anywhere: look again while something is due.
    refetchMs: (data) => (isUnpaid(data) || data?.waiting.length ? 4000 : false),
  });
  return (
    <div className="mx-auto max-w-4xl px-5 py-10 sm:py-14">
      <Load query={invoice}>{(data) => <Page token={token!} invoice={data} />}</Load>
    </div>
  );
}

function Page({ token, invoice }: { token: string; invoice: HostedInvoice }) {
  const { document } = invoice;
  const last = invoice.payments.filter((entry) => !entry.beyond).at(-1);
  const settled = invoice.status === 'paid' && last;
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Heading className="text-3xl sm:text-4xl">
            {settled ? 'This invoice is paid' : `Invoice from ${document.seller.name}`}
          </Heading>
          <p className="mt-2 text-muted">
            {invoice.number} for {document.buyer.name}, due {formatDate(invoice.dueOn)}
          </p>
        </div>
        <Status of={INVOICE_STATUSES} code={invoice.status} />
      </div>

      <div className="relative mt-8">
        <Slip
          stub={
            <div className="space-y-3.5">
              <p className="text-base font-bold">Receipt</p>
              <SlipField label="Payable to">{document.seller.name}</SlipField>
              <SlipField label="Payable by">{document.buyer.name}</SlipField>
              <SlipField label="Reference">
                <span className="serial">{invoice.number}</span>
              </SlipField>
              <SlipField label={settled ? 'Paid' : 'Due now'}>
                <Money
                  micro={settled ? invoice.paid : invoice.dueNow}
                  currency={invoice.currency}
                  className="text-lg font-bold"
                />
              </SlipField>
            </div>
          }
        >
          <p className="text-base font-bold">Payment part</p>
          {/* A paid slip gets an empty band for the postmark. */}
          <div className={cn('mt-3.5 grid gap-5 sm:grid-cols-[8.5rem_minmax(0,1fr)]', settled && 'pb-14')}>
            {invoice.walletLink ? (
              <QrCode
                value={invoice.walletLink}
                label="Payment code for a wallet on a phone"
                className="size-34 rounded-sm"
              />
            ) : (
              <div className="grid size-34 place-items-center rounded-sm bg-sunken p-3 text-center text-xs text-muted">
                {settled ? 'Nothing left to pay' : 'Cannot be paid'}
              </div>
            )}
            <div className="min-w-0 space-y-3.5">
              <SlipField label="Amount">
                <Money
                  micro={settled ? invoice.amount : invoice.dueNow}
                  currency={invoice.currency}
                  full
                  className="text-2xl font-bold tracking-tight"
                />
                {invoice.discountApplies && document.discount && (
                  <p className="text-sm text-muted">
                    {document.discount.percent}% early payment discount taken off, until{' '}
                    {formatDate(document.discount.until)}
                  </p>
                )}
                {settled && invoice.paid < invoice.amount && (
                  <p className="text-sm text-muted">
                    <Money micro={invoice.amount - invoice.paid} currency={invoice.currency} /> less, for
                    paying early
                  </p>
                )}
                {!settled && invoice.paid > 0 && (
                  <p className="text-sm text-muted">
                    <Money micro={invoice.paid} currency={invoice.currency} /> of{' '}
                    <Money micro={invoice.amount} currency={invoice.currency} /> has arrived
                  </p>
                )}
              </SlipField>
              <SlipField label="Pay to this address, made for this invoice only">
                <Address value={invoice.payAddress} full />
              </SlipField>
              <SlipField label="Coin and network">
                {invoice.coin.symbol} on {invoice.network.name}
              </SlipField>
            </div>
          </div>
        </Slip>
        {settled && (
          <Postmark
            animate
            at={last.at}
            block={last.blockNumber}
            word="PAID"
            className="absolute right-4 -bottom-8 w-52 sm:right-8 sm:-bottom-11 sm:w-60"
          />
        )}
      </div>

      <div className="mt-14">
        {invoice.waiting.length > 0 && (
          <Notice className="mb-6" title="Money has arrived">
            It is being passed on to {document.seller.name}. This page updates by itself.
          </Notice>
        )}
        {settled ? null : invoice.status === 'cancelled' ? (
          <Notice tone="stop" title="This invoice was cancelled">
            Do not pay it. Ask {document.seller.name} if you expected something else.
          </Notice>
        ) : invoice.status === 'draft' ? (
          <Notice title="This invoice is not issued yet">
            It is still on its way to the chain. The page updates by itself.
          </Notice>
        ) : (
          <WaysToPay token={token} invoice={invoice} />
        )}
        {invoice.payments.length > 0 && <Paid invoice={invoice} className={settled ? undefined : 'mt-10'} />}
      </div>

      <Panel
        title="The invoice"
        className="mt-10"
        actions={
          <div className="no-print flex flex-wrap gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void download(`/v1/pay/${token}/e-invoice`, `${invoice.number}.xml`)}
            >
              <Download className="size-4" aria-hidden /> E-invoice (UBL)
            </Button>
            <Button variant="secondary" size="sm" onClick={() => window.print()}>
              <Printer className="size-4" aria-hidden /> Print
            </Button>
          </div>
        }
      >
        <InvoiceView document={document} />
        {invoice.issuedBlock && (
          <p className="mt-6 border-t border-line pt-4 text-sm text-muted">
            Registered in block {invoice.issuedBlock}. Only the fingerprint{' '}
            <Hash value={invoice.terms.documentHash} /> of this document is on the chain, not its content.
          </p>
        )}
      </Panel>
    </>
  );
}

const Paid = ({ invoice, className }: { invoice: HostedInvoice; className?: string | undefined }) => (
  <Panel title="Payments" className={className}>
    <ul className="divide-y divide-line">
      {invoice.payments.map((entry) => (
        <li
          key={entry.receiptId}
          className="flex flex-wrap items-center justify-between gap-3 py-2.5 text-sm"
        >
          <span>
            <Money micro={entry.amount} currency={entry.currency} className="font-semibold" />
            {entry.beyond && <span className="text-muted"> more than was due</span>}
          </span>
          <span className="text-muted">{formatDateTime(entry.at)}</span>
          <Stamped receiptId={entry.receiptId} />
        </li>
      ))}
    </ul>
  </Panel>
);

type Way = 'payvoy' | 'transfer' | 'wallet' | 'program';

function WaysToPay({ token, invoice }: { token: string; invoice: HostedInvoice }) {
  const [way, setWay] = useState<Way>('payvoy');
  return (
    <section aria-labelledby="ways">
      <h2 id="ways" className="head mb-3 text-2xl">
        How would you like to pay?
      </h2>
      <Tabs<Way>
        label="Ways to pay"
        value={way}
        onChange={setWay}
        tabs={[
          { id: 'payvoy', label: 'From a Payvoy account' },
          { id: 'transfer', label: 'Transfer from anywhere' },
          { id: 'wallet', label: 'Wallet in this browser' },
          { id: 'program', label: 'From a program' },
        ]}
      />
      {way === 'payvoy' && <WithPayvoy token={token} invoice={invoice} />}
      {way === 'transfer' && <ByTransfer invoice={invoice} />}
      {way === 'wallet' && <WithWallet token={token} invoice={invoice} />}
      {way === 'program' && <FromProgram token={token} invoice={invoice} />}
    </section>
  );
}

const Text = ({ children }: { children: ReactNode }) => (
  <div className="max-w-[64ch] space-y-3 text-muted">{children}</div>
);

function WithPayvoy({ token, invoice }: { token: string; invoice: HostedInvoice }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const known = invoice.customer.onPayvoy;
  const take = useAction(() => api<BillDetail>('/v1/bills/from-link', { body: { token } }), {
    quiet: true,
    onDone: ({ id }) => void navigate(`/app/bills/${id}`),
  });
  return (
    <>
      <Text>
        <p>
          {known
            ? 'The invoice is in the bills of the customer it was issued to, ready to be approved.'
            : 'Put the invoice among your bills, and the right people in your company approve it there.'}{' '}
          You can pay from any currency you hold: it is converted in the same transaction.
        </p>
      </Text>
      {user && !known ? (
        <Button className="mt-5" loading={take.isPending} onClick={() => take.mutate()}>
          Add it to my bills
        </Button>
      ) : (
        <LinkButton
          to={user ? '/app/bills' : '/login'}
          state={{ from: known ? '/app/bills' : `/pay/${token}` }}
          className="mt-5"
        >
          {user ? 'Open my bills' : 'Sign in to pay'}
        </LinkButton>
      )}
      <div className="mt-4 max-w-[64ch] empty:hidden">
        <FormError error={take.error} />
      </div>
      {!user && !known && (
        <p className="mt-3 text-sm text-muted">
          No account yet?{' '}
          <Link to="/signup" className="prose-link">
            Open one
          </Link>
          , or use one of the other ways.
        </p>
      )}
    </>
  );
}

const ByTransfer = ({ invoice }: { invoice: HostedInvoice }) => (
  <Text>
    <p>
      Send{' '}
      <Money micro={invoice.dueNow} currency={invoice.currency} full className="font-semibold text-ink" /> in{' '}
      <b className="text-ink">{invoice.coin.symbol}</b> on {invoice.network.name} to the address on the slip,
      from an exchange or any wallet. On a phone, scan the code.
    </p>
    <p>
      The address belongs to this invoice alone, so you need no reference. Whatever arrives there can only go
      to {invoice.document.seller.name}, also if you send it in parts.
    </p>
    <div className="flex flex-wrap gap-2 pt-1">
      <CopyButton value={invoice.payAddress} label="Copy the address" />
      <CopyButton value={String(invoice.dueNow / 1e6)} label="Copy the amount" />
    </div>
  </Text>
);

function WithWallet({ token, invoice }: { token: string; invoice: HostedInvoice }) {
  const pay = useAction(() => payWithWallet(token, invoice), {
    quiet: true,
    done: 'Paid. The receipt is on its way.',
  });
  return (
    <>
      <Text>
        <p>
          Your wallet asks for one signature. Payvoy sends it to the coin’s contract and pays the network fee,
          so {invoice.coin.symbol} is all your wallet needs. The amount and the address are part of the
          signature.
        </p>
      </Text>
      {wallet() ? (
        <Button className="mt-5" onClick={() => pay.mutate()} loading={pay.isPending}>
          <Wallet className="size-4" aria-hidden /> Pay with this wallet
        </Button>
      ) : (
        <Notice className="mt-5 max-w-xl" title="There is no wallet in this browser">
          Install one as a browser extension, or open this page in the browser of your wallet app.
        </Notice>
      )}
      <div className="mt-4 max-w-xl">
        <FormError error={pay.error} />
      </div>
    </>
  );
}

function FromProgram({ token, invoice }: { token: string; invoice: HostedInvoice }) {
  const [run, setRun] = useState<ProgramPayment | null>(null);
  const demo = useAction(() => api<ProgramPayment>(`/v1/pay/${token}/demo-wallet`, { method: 'POST' }), {
    quiet: true,
    onDone: setRun,
  });
  return (
    <>
      <Text>
        <p>
          Software pays over plain HTTP, with version 2 of the x402 protocol: it asks for the invoice, is told
          the price, signs, and asks again.
        </p>
      </Text>
      <div className="mt-4 flex max-w-2xl items-center gap-3 rounded-md bg-sunken px-4 py-3">
        <code className="serial min-w-0 flex-1">GET {invoice.x402Url}</code>
        <CopyButton value={invoice.x402Url} label="Copy" />
      </div>
      {invoice.network.demo && !run && (
        <Button variant="secondary" className="mt-4" onClick={() => demo.mutate()} loading={demo.isPending}>
          Let a demo program pay this
        </Button>
      )}
      <FormError error={demo.error} />
      {run && (
        <ol className="mt-6 max-w-2xl space-y-3">
          {run.steps.map((step, index) => (
            <li key={index} className="rounded-md border border-line bg-surface p-4 text-sm">
              <p className="font-semibold">
                {index + 1}. {step.title}
                {step.answer && <span className="serial ml-2 text-muted">HTTP {step.answer}</span>}
              </p>
              <details className="mt-1">
                <summary className="text-muted">
                  Header <code className="serial">{step.header}</code>
                </summary>
                <pre className="mt-2 max-h-64 overflow-auto rounded bg-sunken p-3 text-xs">
                  {JSON.stringify(step.content, null, 2)}
                </pre>
              </details>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}
