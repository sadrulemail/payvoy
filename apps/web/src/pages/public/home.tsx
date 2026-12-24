import type { ConversionPreview, DemoPayment, PublicStats, Rates } from '@payvoy/api/contract';
import { MICRO, readAmount, toMicro, type Currency } from '@payvoy/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Check, Loader2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { CurrencySelect } from '../../components/forms';
import { Money, Postmark, QrCode, Slip, SlipField } from '../../components/money';
import * as Specimen from '../../components/specimens';
import { Button, cn, Field, Heading, Input, LinkButton, Notice, readForm } from '../../components/ui';
import { api, errorMessage } from '../../lib/api';
import { useApi, useMeta, usePreview, useSettled } from '../../lib/data';
import { count, formatRate, percent, shortAmount } from '../../lib/format';

export default function HomePage() {
  return (
    <>
      <Hero />
      <Areas />
      <Price />
      <Custody />
      <Builders />
      <CheckReceipt />
    </>
  );
}

const Section = ({ id, children, className }: { id?: string; children: ReactNode; className?: string }) => (
  <section id={id} className={cn('scroll-mt-4 border-t border-line', className)}>
    <div className="mx-auto max-w-6xl px-5 py-16 sm:py-20">{children}</div>
  </section>
);

const Title = ({ children, lead }: { children: ReactNode; lead?: ReactNode }) => (
  <div className="max-w-[62ch]">
    <h2 className="head text-3xl sm:text-4xl">{children}</h2>
    {lead && <p className="mt-4 text-lg text-muted">{lead}</p>}
  </div>
);

// ------------------------------------------------------------------ a payment to watch

function Hero() {
  const demo = useMeta().data?.network.demo ?? true;
  return (
    <div className="mx-auto max-w-6xl px-5 pt-12 pb-16 sm:pt-16 lg:grid lg:grid-cols-[minmax(0,9fr)_minmax(0,13fr)] lg:items-center lg:gap-14 lg:pb-20">
      <div>
        <Heading className="text-[2.75rem] sm:text-6xl">Business payments that arrive stamped</Heading>
        <p className="mt-6 max-w-[46ch] text-lg text-muted">
          Pay suppliers and staff in other countries with stablecoins, from an account that belongs to your
          company. The account itself checks who approved, and every payment comes back with a receipt that
          anyone can verify.
        </p>
        <div className="mt-8 flex flex-wrap gap-3">
          <LinkButton to="/signup" size="lg">
            Open an account
          </LinkButton>
          <LinkButton to="/login" size="lg" variant="secondary">
            {demo ? 'Look around as someone' : 'Sign in'}
          </LinkButton>
        </div>
      </div>
      <div className="mt-14 lg:mt-0">
        <WatchPayment />
      </div>
    </div>
  );
}

const CORNERS = ['0 0', '100% 0', '0 100%', '100% 100%']
  .flatMap((at) => [`${at} / 9px 1.5px`, `${at} / 1.5px 9px`])
  .map((place) => `linear-gradient(var(--ink) 0 0) ${place} no-repeat`)
  .join(',');

/** An empty field on a paying-in slip: four corner marks to write between. */
const Blank = ({ className }: { className?: string }) => (
  <span className={cn('block max-w-full', className)} style={{ background: CORNERS }}>
    <span className="sr-only">not filled in yet</span>
  </span>
);

const STEPS = [
  ['invoice', 'The invoice is issued', 'Its fingerprint goes on the chain.'],
  ['prepare', 'The buyer approves', 'The account checks the signature and the limit.'],
  ['pay', 'Euros go out, pesos arrive', 'One transaction: converted, paid, receipted.'],
] as const;

function WatchPayment() {
  const client = useQueryClient();
  const demo = useMeta().data?.network.demo ?? true;
  const send = useMutation({
    mutationFn: () => api<DemoPayment>('/v1/demo/payment', { method: 'POST' }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['api', '/v1/stats'] }),
  });
  const paid = send.data;

  return (
    <figure>
      <div className="relative" aria-live="polite">
        <Slip
          wide
          stub={
            <div className="space-y-3.5">
              <p className="text-base font-bold">Receipt</p>
              <SlipField label="Paid by">
                {paid?.from.name ?? 'Harbour Lane Interiors Ltd'}
                <br />
                Dublin, Ireland
              </SlipField>
              <SlipField label="Payable to">
                {paid?.to.name ?? 'Taller Ocotillo S.A. de C.V.'}
                <br />
                Oaxaca, Mexico
              </SlipField>
              <SlipField label="Left the account">
                {paid ? (
                  <Money micro={paid.payment.sent} currency="EUR" className="text-lg font-bold" />
                ) : (
                  <Blank className="mt-1 h-7 w-32" />
                )}
              </SlipField>
            </div>
          }
        >
          <p className="text-base font-bold">Payment part</p>
          <div className="mt-3.5 grid gap-5 @min-[20rem]:grid-cols-[7.5rem_minmax(0,1fr)]">
            {paid ? (
              <QrCode
                value={`${window.location.origin}/verify/${paid.receipt.receiptId}`}
                label="Code that opens the receipt"
                className="size-30"
              />
            ) : (
              <Blank className="size-30" />
            )}
            <div className="space-y-3.5">
              <SlipField label="Amount">
                {paid ? (
                  <Money
                    micro={paid.payment.received}
                    currency="MXN"
                    className="text-xl font-bold tracking-tight @min-[24rem]:text-2xl"
                  />
                ) : (
                  <Blank className="mt-1 h-8 w-44" />
                )}
              </SlipField>
              <SlipField label="For">{paid?.goods ?? 'Furniture for a shop'}</SlipField>
            </div>
          </div>
          {/* The empty band below is for the postmark. */}
          <div className="mt-4 grid grid-cols-2 gap-5 pb-16 @min-[37rem]:pb-12">
            <SlipField label="Invoice">
              {paid ? (
                <span className="serial">{paid.invoice.number}</span>
              ) : (
                <Blank className="mt-1 h-6 w-28" />
              )}
            </SlipField>
            <SlipField label="Exchange rate">
              {paid ? `1 EUR = ${formatRate(paid.payment.rate)} MXN` : <Blank className="mt-1 h-6 w-36" />}
            </SlipField>
          </div>
        </Slip>
        {paid && (
          <Postmark
            key={paid.receipt.receiptId}
            animate
            at={paid.receipt.paidAt}
            block={paid.receipt.blockNumber}
            className="absolute -bottom-9 left-[38%] w-52 min-[39.5rem]:-bottom-12 min-[39.5rem]:left-[21%] min-[39.5rem]:w-60"
          />
        )}
      </div>

      {demo && (
        <figcaption className="mt-14">
          <ol className="grid gap-x-6 gap-y-3 sm:grid-cols-3">
            {STEPS.map(([key, title, note]) => (
              <li key={key} className="border-t-2 border-ink pt-2 text-sm">
                <span className="flex items-baseline justify-between gap-2 font-semibold">
                  {title}
                  {paid && (
                    <span className="figures text-xs font-medium text-muted">{paid.millis[key]} ms</span>
                  )}
                  {send.isPending && (
                    <Loader2 className="size-3.5 shrink-0 animate-spin self-center" aria-hidden />
                  )}
                </span>
                <span className="text-muted">{note}</span>
              </li>
            ))}
          </ol>
          <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-3">
            <Button onClick={() => send.mutate()} loading={send.isPending}>
              {paid ? 'Send another one' : 'Send this payment'}
            </Button>
            {paid ? (
              <Link to={`/verify/${paid.receipt.receiptId}`} className="prose-link font-medium">
                Check this receipt yourself
              </Link>
            ) : (
              <p className="max-w-[44ch] text-sm text-muted">
                It really runs, with demo coins between two made-up companies on a demo chain. On a public
                network it takes as long as that network needs for a block.
              </p>
            )}
          </div>
          {send.error && (
            <Notice tone="stop" className="mt-4" title="The demo payment did not go through">
              {errorMessage(send.error)}
            </Notice>
          )}
        </figcaption>
      )}
    </figure>
  );
}

// ------------------------------------------------------------------ the six areas

const AREAS: { title: string; text: ReactNode; specimen: ReactNode }[] = [
  {
    title: 'Pay, once enough people said yes',
    text: (
      <>
        <p>
          You decide how many approvals an amount needs. The rule lives in your account on the chain, so
          neither Payvoy nor someone with a stolen password can get around it. Splitting a payment does not
          help either: limits count per day.
        </p>
        <p>People approve with a fingerprint or face on their own phone, and see in words what they sign.</p>
      </>
    ),
    specimen: <Specimen.Approval />,
  },
  {
    title: 'Suppliers in other countries',
    text: (
      <>
        <p>
          Import the bills your suppliers already send: e-invoices in the European format, bank payment files,
          or type them in. Check the address with the supplier once; from then on it is known to your account.
        </p>
        <p>
          New addresses need an extra approval. If one looks like an address you know, but is not, you hear
          about it before money leaves.
        </p>
      </>
    ),
    specimen: <Specimen.Lookalike />,
  },
  {
    title: 'Escrow, released in milestones',
    text: (
      <>
        <p>
          The buyer’s money waits in a contract, milestone by milestone. It is released when the buyer accepts
          the work, or when the review period passes in silence.
        </p>
        <p>
          In a dispute, an arbiter you both chose decides. If the arbiter does not answer either, the split
          you agreed at the start applies, so money never gets stuck.
        </p>
      </>
    ),
    specimen: <Specimen.Milestones />,
  },
  {
    title: 'Payroll and batches',
    text: (
      <>
        <p>
          Approve one list, and up to 500 people are paid in their own currencies. Each sees their own payslip
          and nobody else’s. Names never go on the chain; addresses and amounts do, as with any stablecoin.
        </p>
        <p>
          If one line cannot be paid, the others go out anyway, and that line can be tried again. No line is
          ever paid twice.
        </p>
      </>
    ),
    specimen: <Specimen.PayRun />,
  },
  {
    title: 'Currencies convert themselves',
    text: (
      <>
        <p>
          Hold euros, owe pesos: the conversion happens inside the payment. Providers compete for it, and the
          contract refuses anything too far from the reference rate.
        </p>
        <p>
          Or set a standing rule: whatever arrives in one currency is turned into yours, down to the reserve
          you want to keep.
        </p>
      </>
    ),
    specimen: <Specimen.Conversion />,
  },
  {
    title: 'Invoices and receipts that prove themselves',
    text: (
      <>
        <p>
          Every invoice has its own payment address, so money that arrives is matched to it without a
          reference number. Customers pay from Payvoy, from any wallet, or from a program.
        </p>
        <p>
          The document stays private. When a bank or auditor asks, show the fields they need; they can check
          those against the chain without seeing the rest.
        </p>
      </>
    ),
    specimen: <Specimen.Extract />,
  },
];

function Areas() {
  const stats = useApi<PublicStats>('/v1/stats').data;
  return (
    <Section id="areas">
      <Title
        lead={
          stats && (
            <>
              On this network so far: {count(stats.payments)} payments worth{' '}
              <span className="figures">{shortAmount(stats.volumeUsd)} USD</span> between companies and people
              in {stats.countries} countries, {count(stats.invoices)} invoices, and{' '}
              <span className="figures">{shortAmount(stats.inEscrowUsd)} USD</span> waiting in escrow.
            </>
          )
        }
      >
        From the invoice to the books
      </Title>
      <div className="mt-12">
        {AREAS.map(({ title, text, specimen }) => (
          <div
            key={title}
            className="grid gap-x-14 gap-y-6 border-t border-line py-10 first:border-t-0 first:pt-0 last:pb-0 lg:grid-cols-[minmax(0,6fr)_minmax(0,5fr)]"
          >
            <div className="max-w-[58ch]">
              <h3 className="head text-2xl">{title}</h3>
              <div className="mt-3 space-y-3 text-[1.0625rem] text-muted">{text}</div>
            </div>
            <div className="min-w-0 self-center">{specimen}</div>
          </div>
        ))}
      </div>
    </Section>
  );
}

// ------------------------------------------------------------------ what it costs

function Price() {
  const fees = useMeta().data?.fees;
  const [text, setText] = useState('10,000');
  const [sell, setSell] = useState<Currency>('EUR');
  const [buy, setBuy] = useState<Currency>('MXN');
  const parsed = readAmount(text);
  const amount = parsed !== null && parsed > 0 && parsed <= 1e9 ? toMicro(parsed) : null;
  const same = sell === buy;
  const question = useSettled(same || amount === null ? null : { sell, buy, sellAmount: amount });
  const quote = usePreview<ConversionPreview>('/v1/fx/preview', question);
  const rates = useApi<Rates>('/v1/fx/rates?days=1').data;

  const best = same ? undefined : quote.data?.offers[0];
  const arriving = same ? amount : (best?.buyAmount ?? null);
  const fair = same ? amount : (quote.data?.fairAmount ?? null);
  const usd = rates?.currencies.find((entry) => entry.currency === buy)?.usd;
  const cap = fees && usd ? Math.round((fees.capUsd / usd) * MICRO) : Infinity;
  // The fee comes on top of what the payee gets, so what is there has to cover both.
  const fee =
    fees && arriving !== null ? Math.min(Math.round((arriving * fees.bps) / (10_000 + fees.bps)), cap) : null;
  const received = arriving !== null && fee !== null ? arriving - fee : null;
  const cost = fair && received !== null ? (1 - received / fair) * 10_000 : null;

  return (
    <Section id="price" className="bg-surface">
      <div className="grid gap-x-16 gap-y-10 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <div>
          <Title>Two prices, both shown before you sign</Title>
          <div className="mt-5 max-w-[52ch] space-y-3 text-[1.0625rem] text-muted">
            <p>
              Paying costs {fees ? percent(fees.bps) : '0.1%'} of the amount, never more than{' '}
              {fees?.capUsd ?? 25} USD. Getting paid is free.
            </p>
            <p>
              Converting costs the difference between the provider’s rate and the reference rate. The contract
              refuses anything above {fees ? percent(fees.maxSpreadBps) : '1%'}, and your approval names the
              most that may leave your account.
            </p>
          </div>
        </div>
        <div>
          <div className="grid gap-4 sm:grid-cols-[1fr_10.5rem_10.5rem]">
            <Field label="You send">
              {(props) => (
                <Input
                  {...props}
                  inputMode="decimal"
                  className="figures text-right"
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                />
              )}
            </Field>
            <Field label="From">
              {(props) => <CurrencySelect {...props} short value={sell} onChange={setSell} />}
            </Field>
            <Field label="They hold">
              {(props) => <CurrencySelect {...props} short value={buy} onChange={setBuy} />}
            </Field>
          </div>
          <dl className="mt-6 divide-y divide-line border-y border-line" aria-live="polite">
            {!same && (
              <Row label={best ? `Exchange rate, from ${best.provider}` : 'Exchange rate'}>
                {best ? `1 ${sell} = ${formatRate(best.rate)} ${buy}` : '–'}
              </Row>
            )}
            <Row label="Payvoy’s fee">
              <Money micro={fee} currency={buy} />
            </Row>
            <Row label="They receive">
              <Money micro={received} currency={buy} className="head text-3xl" />
            </Row>
            <Row label="Everything together, against the reference rate">
              {cost !== null ? percent(cost) : '–'}
            </Row>
          </dl>
          <p className="mt-3 text-sm text-muted">
            {amount === null
              ? 'Enter an amount between 0 and one billion.'
              : quote.error && !same
                ? errorMessage(quote.error)
                : `${rates?.source ?? 'Reference rates'}. The rate is what providers offer at this moment.`}
          </p>
        </div>
      </div>
    </Section>
  );
}

const Row = ({ label, children }: { label: ReactNode; children: ReactNode }) => (
  <div className="flex items-baseline justify-between gap-6 py-3">
    <dt className="text-muted">{label}</dt>
    <dd className="figures text-right font-semibold">{children}</dd>
  </div>
);

// ------------------------------------------------------------------ whose money it is

function Custody() {
  return (
    <Section id="custody">
      <Title lead="Payvoy carries orders to the chain. It cannot write them.">Your account, your keys</Title>
      <div className="mt-10 grid gap-x-12 gap-y-8 md:grid-cols-3">
        {[
          [
            'The account is a contract that belongs to your company',
            'It holds your money and moves it only for orders your people signed. Nobody can replace its code, not even Payvoy.',
          ],
          [
            'Keys stay on your devices',
            'A passkey lives in a phone or laptop and never leaves it. The chain checks its signature directly. Browser wallets work too.',
          ],
          [
            'There is always a way out',
            'Your approvers can move everything to another address without any part of Payvoy, even while Payvoy is paused or gone.',
          ],
        ].map(([title, text]) => (
          <div key={title} className="border-t-2 border-ink pt-4">
            <h3 className="text-lg font-semibold">{title}</h3>
            <p className="mt-2 text-muted">{text}</p>
          </div>
        ))}
      </div>
      <p className="mt-8 max-w-[72ch] text-sm text-muted">
        For trying things out, Payvoy can also keep a key for you on its server. That is convenient, and it
        means trusting the server. With a passkey or a wallet you do not have to.
      </p>
    </Section>
  );
}

// ------------------------------------------------------------------ programs

function Builders() {
  return (
    <Section className="bg-surface">
      <div className="grid gap-x-16 gap-y-10 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <div>
          <Title>Software may pay too, within limits</Title>
          <div className="mt-5 max-w-[52ch] space-y-3 text-[1.0625rem] text-muted">
            <p>
              Give an AI agent a mandate: this much per payment, this much per month, only payees you know,
              until this date. The contract enforces it, so a confused agent cannot spend more.
            </p>
            <p>
              Agents talk to Payvoy over MCP. Your own systems use the API and webhooks. Any program can pay
              an invoice over plain HTTP with the x402 protocol.
            </p>
          </div>
          <LinkButton to="/developers" variant="secondary" className="mt-6">
            Read how it works <ArrowRight className="size-4" aria-hidden />
          </LinkButton>
        </div>
        <Specimen.Mandate />
      </div>
    </Section>
  );
}

// ------------------------------------------------------------------ receipts

function CheckReceipt() {
  const navigate = useNavigate();
  return (
    <Section>
      <div className="grid items-end gap-x-16 gap-y-8 lg:grid-cols-2">
        <Title lead="You need no account for this, and you do not have to believe us: the page asks the contract on the chain.">
          Did someone send you a receipt?
        </Title>
        <form
          className="flex items-end gap-3"
          onSubmit={(event) => void navigate(`/verify/${readForm(event).id}`)}
        >
          <Field label="Receipt number" className="flex-1">
            {(props) => (
              <Input
                {...props}
                name="id"
                required
                className="serial h-12"
                placeholder="0x…"
                pattern="\s*0x[0-9a-fA-F]{64}\s*"
                title="0x and 64 characters from 0-9 and a-f"
              />
            )}
          </Field>
          <Button type="submit" size="lg">
            <Check className="size-4" aria-hidden /> Check
          </Button>
        </form>
      </div>
    </Section>
  );
}
