import type { ReceiptCheck, RegisteredInvoice } from '@payvoy/api/contract';
import {
  CURRENCIES,
  formatMoney,
  fromSeconds,
  INVOICE_FIELD_LABELS,
  isHash32,
  type JsonValue,
} from '@payvoy/core';
import { FileCheck2, Printer } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router';
import { CheckList } from '../../components/checks';
import { Address, Hash, Money, Postmark, Slip, SlipField } from '../../components/money';
import {
  Button,
  CopyButton,
  Facts,
  Field,
  Heading,
  Input,
  Load,
  Notice,
  Panel,
  readForm,
} from '../../components/ui';
import { errorMessage } from '../../lib/api';
import { useApi } from '../../lib/data';
import { count, deadlineDay, formatDate, formatDateTime, formatMonth, plural } from '../../lib/format';
import {
  extractFieldsMatch,
  extractIdMatches,
  payslipInList,
  readProof,
  receiptMatches,
  type ExtractFile,
  type PayslipFile,
} from '../../lib/proofs';

export default function VerifyPage() {
  const { id } = useParams();
  const [file, setFile] = useState<ExtractFile | PayslipFile | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const navigate = useNavigate();

  const open = async (picked: File | undefined) => {
    if (!picked) return;
    setProblem(null);
    setFile(null);
    try {
      setFile(await readProof(picked));
      if (id) void navigate('/verify');
    } catch (error) {
      setProblem(errorMessage(error));
    }
  };

  return (
    <div className="mx-auto max-w-4xl px-5 py-12 sm:py-16">
      <Heading className="text-4xl">Check a receipt or a proof</Heading>
      <p className="mt-3 max-w-[62ch] text-lg text-muted">
        Work the numbers out here, in your own browser, and compare them with what the contract on the chain
        says. You need no account.
      </p>
      <div className="no-print mt-8 grid gap-x-10 gap-y-6 md:grid-cols-2">
        <form
          className="flex items-end gap-3"
          onSubmit={(event) => {
            const { id: next } = readForm(event);
            setFile(null);
            setProblem(null);
            void navigate(`/verify/${next}`);
          }}
        >
          <Field label="Receipt number" className="flex-1">
            {(props) => (
              <Input
                key={id}
                {...props}
                name="id"
                required
                defaultValue={id}
                className="serial"
                placeholder="0x…"
              />
            )}
          </Field>
          <Button type="submit">Check</Button>
        </form>
        <FilePicker onPick={(picked) => void open(picked)} />
      </div>
      {problem && (
        <Notice tone="stop" title="This file could not be read" className="mt-6">
          {problem}
        </Notice>
      )}
      <div className="mt-10">
        {file ? (
          file.kind === 'payvoy.payslip' ? (
            <PayslipResult file={file} />
          ) : (
            <ExtractResult file={file} />
          )
        ) : (
          id && <ReceiptResult id={id.trim().toLowerCase()} />
        )}
      </div>
    </div>
  );
}

function FilePicker({ onPick }: { onPick: (file: File | undefined) => void }) {
  const inputId = useId();
  const [over, setOver] = useState(false);
  return (
    <div>
      <p className="mb-1.5 text-sm font-medium" id={`${inputId}-label`}>
        Extract of an invoice, or a payslip
      </p>
      <label
        htmlFor={inputId}
        onDragOver={(event) => {
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => {
          event.preventDefault();
          setOver(false);
          onPick(event.dataTransfer.files[0]);
        }}
        className={`flex h-10 cursor-pointer items-center gap-2 rounded-md border border-dashed px-3 text-sm has-focus-visible:outline-2 ${
          over
            ? 'border-ink bg-brand-soft text-on-brand-soft'
            : 'border-muted/60 text-muted hover:border-ink hover:text-ink'
        }`}
      >
        <FileCheck2 className="size-4 shrink-0" aria-hidden />
        Choose the file, or drop it here
        <input
          id={inputId}
          type="file"
          accept=".json,application/json"
          className="sr-only"
          aria-describedby={`${inputId}-label`}
          onChange={(event) => {
            onPick(event.target.files?.[0]);
            event.target.value = '';
          }}
        />
      </label>
    </div>
  );
}

// ------------------------------------------------------------------ a receipt

function ReceiptResult({ id }: { id: string }) {
  const valid = isHash32(id);
  const receipt = useApi<ReceiptCheck>(valid ? `/v1/receipts/${id}` : null);
  if (!valid) {
    return (
      <Notice tone="stop" title="This is not a receipt number">
        It begins with 0x and has 64 more characters, from 0 to 9 and a to f.
      </Notice>
    );
  }
  if (receipt.error) {
    return (
      <Notice tone="stop" title="The contract never issued a receipt with this number">
        Check that every character is there. If somebody sent you this as proof of a payment, do not rely on
        it.
      </Notice>
    );
  }
  return (
    <Load query={receipt}>
      {(data) => {
        const { check } = data;
        const own = receiptMatches(data);
        const good = own && check.issued;
        const isInvoice = !/^0x0+$/.test(data.invoiceId);
        return (
          <div>
            <div className="relative mb-14">
              <Slip
                stub={
                  <div className="space-y-3.5">
                    <p className="text-base font-bold">Receipt no. {count(data.number)}</p>
                    <SlipField label="Amount">
                      <Money micro={data.amount} currency={data.currency} className="text-xl font-bold" />
                    </SlipField>
                    <SlipField label="Paid on">{formatDateTime(data.paidAt)}</SlipField>
                    <SlipField label="Reference">
                      <span className="serial">{data.reference ?? 'none'}</span>
                    </SlipField>
                  </div>
                }
              >
                {/* The empty band below is for the postmark. */}
                <div className="grid gap-x-6 gap-y-3.5 pb-24 sm:grid-cols-2 min-[32.5rem]:pb-14">
                  <SlipField label="Paid from">
                    <Address value={data.payer} full />
                  </SlipField>
                  <SlipField label="Paid to">
                    <Address value={data.payee} full />
                  </SlipField>
                  <SlipField label="Coin">
                    {data.coin}, {CURRENCIES[data.currency].name}
                  </SlipField>
                  <SlipField label="Fee, paid on top">
                    <Money micro={data.fee} currency={data.currency} />
                  </SlipField>
                </div>
              </Slip>
              {good && check.blockTime && (
                <Postmark
                  animate
                  at={check.blockTime}
                  block={check.blockNumber!}
                  className="absolute right-4 -bottom-6 w-56 min-[32.5rem]:right-auto min-[32.5rem]:-bottom-10 min-[32.5rem]:left-[21%] min-[32.5rem]:w-60"
                />
              )}
            </div>

            <Panel
              title={good ? 'This receipt is genuine' : 'Do not rely on this receipt'}
              actions={
                <div className="no-print flex gap-2">
                  <CopyButton value={window.location.href} label="Copy the link" />
                  <Button variant="secondary" size="sm" onClick={() => window.print()}>
                    <Printer className="size-4" aria-hidden /> Print
                  </Button>
                </div>
              }
            >
              <CheckList
                items={[
                  {
                    ok: own,
                    title: 'The number fits everything the receipt says',
                    note: 'Worked out in your browser from the two accounts, the amount, the fee, the time and the reference. Change one character, and the number is another one.',
                    wrong: {
                      title: 'The number does not fit what the receipt says',
                      note: 'Worked out in your browser, the accounts, amounts and time give another number. Something was changed.',
                    },
                  },
                  {
                    ok: check.issued,
                    title: 'The settlement contract issued it',
                    note: check.issued && (
                      <>
                        In block {count(check.blockNumber!)} of {data.chain.network}, by the contract{' '}
                        <Hash value={data.chain.settlement} />, in the same transaction that moved the money.
                      </>
                    ),
                    wrong: {
                      title: 'The settlement contract did not issue it',
                      note: 'The contract does not know this number.',
                    },
                  },
                ]}
              />
              <Facts
                className="mt-5"
                items={[
                  [
                    'For an invoice',
                    isInvoice ? (
                      <Hash value={data.invoiceId} />
                    ) : (
                      'No: a payment without a registered invoice'
                    ),
                  ],
                  ['Transaction', <Hash value={data.txHash} href={data.explorerUrl} />],
                  ['Network', `${data.chain.network}, chain ${data.chain.chainId}`],
                ]}
              />
              <p className="mt-5 text-sm text-muted">
                The chain knows accounts, not names. Ask the other side which account is theirs, or compare it
                with an earlier payment.
              </p>
            </Panel>
          </div>
        );
      }}
    </Load>
  );
}

// ------------------------------------------------------------------ files

/** A revealed field, whatever it holds, in words. */
function fieldText(path: string, value: JsonValue, currency: string): ReactNode {
  if (value === null) return 'none';
  if (path === 'issuedOn' || path === 'dueOn') return formatDate(String(value));
  if (path === 'totals') {
    const { net, tax, total } = value as { net: number; tax: number; total: number };
    return `${formatMoney(total, currency)} (net ${formatMoney(net, currency)}, tax ${formatMoney(tax, currency)})`;
  }
  if (path === 'seller' || path === 'buyer') {
    const party = value as { name: string; address: string | null; country: string; taxId: string | null };
    return [party.name, party.address, party.country, party.taxId].filter(Boolean).join(', ');
  }
  if (path === 'lines') {
    const lines = value as { description: string; quantity: number; unitPrice: number }[];
    return (
      <ul>
        {lines.map((line, index) => (
          <li key={index}>
            {count(line.quantity, 3)} × {line.description}, {formatMoney(line.unitPrice, currency)} each
          </li>
        ))}
      </ul>
    );
  }
  if (path === 'discount') {
    const { percent, until } = value as { percent: number; until: string };
    return `${percent}% until ${formatDate(until)}`;
  }
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

/** Why the contract could not be compared with a file: it answered something else, or did not answer. */
const noMatch = (error: Error | null, otherwise: string) => (error ? errorMessage(error) : otherwise);

function ExtractResult({ file }: { file: ExtractFile }) {
  const registered = useApi<RegisteredInvoice>(
    isHash32(file.invoiceId) ? `/v1/registered-invoices/${file.invoiceId}` : null,
  );
  const fields = extractFieldsMatch(file);
  const id = extractIdMatches(file);
  const onChain = registered.data;
  const same = onChain
    ? onChain.documentHash === file.terms.documentHash &&
      onChain.issuer === file.issuer &&
      onChain.chain.chainId === file.chainId &&
      onChain.chain.settlement === file.settlement
    : registered.isPending
      ? null
      : false;
  const currency = onChain?.currency ?? '';
  const good = fields && id && same;
  return (
    <Panel
      title={
        same === null
          ? 'Checking the extract'
          : good
            ? 'This extract is genuine'
            : 'Do not rely on this extract'
      }
    >
      <CheckList
        items={[
          {
            ok: fields,
            title: 'The fields belong to one sealed document',
            note: `${plural(file.revealed.length, 'field')} shown, ${plural(Object.keys(file.hidden).length, 'field')} kept private. Their fingerprints together give the fingerprint of the invoice.`,
            wrong: {
              title: 'The fields are not those of the sealed document',
              note: 'Worked out again, their fingerprints do not give the fingerprint of the invoice. Something was changed.',
            },
          },
          {
            ok: id,
            title: 'The invoice number on the chain fits this document',
            note: <Hash value={file.invoiceId} />,
            wrong: {
              title: 'The invoice number on the chain belongs to another document',
              note: 'Its issuer, amount, dates or fingerprint are not the ones in this file.',
            },
          },
          {
            ok: same,
            title: 'The contract has this invoice',
            note: onChain
              ? `Registered ${onChain.issuedAt ? `on ${formatDateTime(onChain.issuedAt)}` : ''}${onChain.issuedBlock ? ` in block ${count(onChain.issuedBlock)}` : ''} by the account that gets the money.`
              : 'Asking the contract.',
            wrong: {
              title: 'The contract does not have this invoice',
              note: noMatch(registered.error, 'Under this number it has another issuer or another document.'),
            },
          },
        ]}
      />
      <h3 className="mt-6 mb-2 font-semibold">What it shows</h3>
      <Facts
        items={[
          ...file.revealed.map(({ path, value }): [ReactNode, ReactNode] => [
            INVOICE_FIELD_LABELS[path] ?? path,
            fieldText(path, value, currency),
          ]),
          ...(Object.keys(file.hidden).map((path) => [
            INVOICE_FIELD_LABELS[path] ?? path,
            <span className="font-normal text-muted">kept private by the sender</span>,
          ]) as [ReactNode, ReactNode][]),
        ]}
      />
      {onChain && (
        <>
          <h3 className="mt-6 mb-2 font-semibold">What the chain says today</h3>
          <Facts
            items={[
              ['Amount', <Money micro={onChain.amount} currency={onChain.currency} />],
              [
                'Paid so far',
                <>
                  <Money micro={onChain.paid} currency={onChain.currency} />
                  {onChain.status === 'paid' && ', in full'}
                  {onChain.status === 'cancelled' && '. The issuer cancelled this invoice.'}
                </>,
              ],
              ['Due', deadlineDay(onChain.dueAt)],
              ['Money goes to', <Address value={onChain.payee} full />],
            ]}
          />
        </>
      )}
    </Panel>
  );
}

function PayslipResult({ file }: { file: PayslipFile }) {
  const receipt = useApi<ReceiptCheck>(isHash32(file.receiptId) ? `/v1/receipts/${file.receiptId}` : null);
  const { line } = file.proof;
  const data = receipt.data;
  const inList = payslipInList(file);
  const net = file.payslip
    ? file.payslip.net === file.amount && line.amount === file.amount
    : line.amount === file.amount;
  const paid = data
    ? receiptMatches(data) &&
      data.check.issued &&
      data.amount === line.amount &&
      data.payee === line.payee &&
      data.token === line.token &&
      data.memo === line.memo &&
      data.currency === file.currency
    : receipt.isPending
      ? null
      : false;
  const good = inList && net && paid;
  return (
    <Panel
      title={
        paid === null ? 'Checking the payslip' : good ? 'This was really paid' : 'Do not rely on this payslip'
      }
    >
      <CheckList
        items={[
          {
            ok: net,
            title: 'The net pay is the amount of the payment',
            note: formatMoney(file.amount, file.currency),
            wrong: {
              title: 'The net pay is not the amount of the payment',
              note: `The payment was over ${formatMoney(line.amount, file.currency)}.`,
            },
          },
          {
            ok: inList,
            title: 'The line belongs to the list that was approved',
            note: (
              <>
                Line {line.index + 1} of the list with the fingerprint <Hash value={file.proof.linesRoot} />
              </>
            ),
            wrong: {
              title: 'The line does not belong to the list that was approved',
              note: 'Worked out from this line, the list has another fingerprint. Something was changed.',
            },
          },
          {
            ok: paid,
            title: 'The settlement contract issued a receipt for exactly this line',
            note: data
              ? `Receipt no. ${count(data.number)}, block ${count(data.blockNumber)}, ${formatDateTime(data.paidAt)}`
              : 'Asking the contract.',
            wrong: {
              title: 'There is no receipt for exactly this line',
              note: noMatch(
                receipt.error,
                'The receipt named in the file is about another payee, amount, coin or reference.',
              ),
            },
          },
        ]}
      />
      <Facts
        className="mt-5"
        items={[
          ['Name', file.name],
          ['Employer', file.employer],
          ['For', file.period ? formatMonth(file.period) : file.title],
          file.payslip && ['Gross pay', formatMoney(file.payslip.gross, file.currency)],
          ['Net pay', formatMoney(file.amount, file.currency)],
          data && ['Paid from', <Address value={data.payer} full />],
          data && ['Paid to', <Address value={data.payee} full />],
          data && ['Paid on', formatDate(fromSeconds(new Date(data.paidAt).getTime() / 1000))],
        ]}
      />
      <p className="mt-5 text-sm text-muted">
        The names and the gross pay come from the file; the chain knows accounts and amounts only. If they
        matter to you, ask the employer to confirm that the paying account is theirs.
      </p>
    </Panel>
  );
}
