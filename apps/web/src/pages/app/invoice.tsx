import type { Extract, Invoice } from '@payvoy/api/contract';
import { INVOICE_FIELD_LABELS, INVOICE_STATUSES } from '@payvoy/core';
import { Download, ExternalLink, FileKey2 } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { InvoiceView } from '../../components/document';
import { FormDialog } from '../../components/forms';
import { HistoryList } from '../../components/lists';
import { Address, Hash, Money, QrCode, Stamped } from '../../components/money';
import {
  Button,
  buttonClass,
  Checkbox,
  CopyButton,
  Facts,
  Input,
  Load,
  Notice,
  PageHeader,
  Panel,
  Status,
} from '../../components/ui';
import { api, download, saveJson } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useAction, useApi } from '../../lib/data';
import { formatDate, formatDateTime } from '../../lib/format';

export default function InvoicePage() {
  const { id } = useParams();
  const invoice = useApi<Invoice>(`/v1/invoices/${id}`, { refetchMs: 10_000 });
  return <Load query={invoice}>{(data) => <View invoice={data} />}</Load>;
}

function View({ invoice }: { invoice: Invoice }) {
  const { canWrite } = useAuth();
  const [dialog, setDialog] = useState<'cancel' | 'extract' | null>(null);
  const close = () => setDialog(null);
  const path = `/v1/invoices/${invoice.id}`;
  const collects = ['open', 'overdue', 'part_paid'].includes(invoice.status);
  const file = useAction(() => download(`${path}/e-invoice`, `${invoice.number}.xml`), { done: 'Saved.' });

  return (
    <>
      <PageHeader
        back={{ to: '/app/invoices', label: 'Invoices' }}
        title={
          <>
            Invoice <span className="serial">{invoice.number}</span>
          </>
        }
        description={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Status of={INVOICE_STATUSES} code={invoice.status} />
            <span>
              {invoice.customer.name}, due {formatDate(invoice.dueOn)}
            </span>
          </span>
        }
        actions={
          <>
            {canWrite && ['open', 'overdue'].includes(invoice.status) && (
              <Button variant="ghost" onClick={() => setDialog('cancel')}>
                Cancel it
              </Button>
            )}
            <Button variant="secondary" onClick={() => setDialog('extract')}>
              <FileKey2 className="size-4" aria-hidden /> Show a part
            </Button>
            <Button variant="secondary" loading={file.isPending} onClick={() => file.mutate()}>
              <Download className="size-4" aria-hidden /> E-invoice
            </Button>
          </>
        }
      />
      {invoice.waiting.length > 0 && (
        <Notice className="mb-6" title="Money is waiting at the payment address">
          It arrived and is about to be booked. This takes a few seconds.
        </Notice>
      )}
      {invoice.status === 'draft' && (
        <Notice tone="warn" className="mb-6" title="Not registered on the chain yet">
          Payvoy keeps trying. Send the link once this notice is gone.
        </Notice>
      )}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] xl:items-start">
        <div className="min-w-0 space-y-6">
          <Panel title="The invoice">
            <InvoiceView document={invoice.document} />
          </Panel>
          {invoice.payments.length > 0 && (
            <Panel title="Payments">
              <ul className="divide-y divide-line">
                {invoice.payments.map((payment) => (
                  <li
                    key={payment.receiptId}
                    className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3 first:pt-0 last:pb-0"
                  >
                    <div className="min-w-0">
                      <Money micro={payment.amount} currency={payment.currency} className="font-semibold" />
                      <p className="text-sm text-muted">
                        {formatDateTime(payment.at)} from <Address value={payment.payer} />
                      </p>
                      {payment.beyond && (
                        <p className="text-sm">More than was due, or in another currency. It is yours.</p>
                      )}
                    </div>
                    <Stamped receiptId={payment.receiptId} />
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </div>

        <div className="grid min-w-0 gap-6 md:grid-cols-2 xl:grid-cols-1">
          {collects && <Collect invoice={invoice} />}
          <Panel title="On the chain">
            <Facts
              items={[
                ['Registered', invoice.issuedAt && formatDateTime(invoice.issuedAt)],
                ['Invoice no.', <Hash value={invoice.invoiceId} />],
                ['Fingerprint', <Hash value={invoice.documentHash} />],
                invoice.issuedTx && [
                  'Transaction',
                  <Hash value={invoice.issuedTx} href={invoice.explorerUrl} />,
                ],
                !!invoice.issuedBlock && ['Block', <span className="figures">{invoice.issuedBlock}</span>],
              ]}
            />
            <p className="mt-4 text-sm text-muted">
              Anybody who has the invoice can compare it with the fingerprint. From the fingerprint alone
              nobody can tell what is on it.
            </p>
          </Panel>
          {invoice.history.length > 0 && (
            <Panel title="History">
              <HistoryList entries={invoice.history} />
            </Panel>
          )}
        </div>
      </div>

      <FormDialog
        open={dialog === 'cancel'}
        onClose={close}
        title={`Cancel invoice ${invoice.number}?`}
        submit="Cancel the invoice"
        dismiss="Keep it"
        danger
        done="Cancelled."
        action={() => api<Invoice>(`${path}/cancel`, { method: 'POST' })}
      >
        <p className="text-muted">
          The contract then accepts no more payments for it. Money that still arrives at its address reaches
          you anyway, marked as beyond the invoice.
        </p>
      </FormDialog>
      {dialog === 'extract' && <ExtractDialog invoice={invoice} onClose={close} />}
    </>
  );
}

function Collect({ invoice }: { invoice: Invoice }) {
  return (
    <Panel title="Get paid">
      <p className="text-sm text-muted">Due now</p>
      <Money micro={invoice.dueNow} currency={invoice.currency} className="head text-2xl" />
      {invoice.customer.onPayvoy ? (
        <p className="mt-2 text-sm text-muted">{invoice.customer.name} sees it among the bills on Payvoy.</p>
      ) : (
        <p className="mt-2 text-sm text-muted">Send this link. It opens without an account.</p>
      )}
      <div className="mt-4 flex gap-2">
        <Input
          readOnly
          aria-label="Payment link"
          className="serial text-sm"
          value={invoice.link}
          onFocus={(event) => event.target.select()}
        />
        <CopyButton value={invoice.link} label="Copy" size="md" />
      </div>
      <div className="mt-5 flex flex-wrap items-center gap-5">
        <QrCode value={invoice.link} label="Payment link as a QR code" className="w-32" />
        <div className="min-w-0 flex-1 basis-40 space-y-3 text-sm">
          <p>
            <span className="block text-muted">Its own address</span>
            <Address value={invoice.payAddress} />
          </p>
          <Link to={`/pay/${invoice.linkToken}`} className={buttonClass('secondary', 'sm')}>
            <ExternalLink className="size-4" aria-hidden /> See it as the customer
          </Link>
        </div>
      </div>
    </Panel>
  );
}

const USUAL = ['number', 'issuedOn', 'buyer', 'totals', 'currency'];

/** Proves some fields of the invoice to a bank, an auditor or customs, and keeps the others to yourself. */
function ExtractDialog({ invoice, onClose }: { invoice: Invoice; onClose: () => void }) {
  const [fields, setFields] = useState<string[]>(USUAL);
  const filled = Object.keys(INVOICE_FIELD_LABELS).filter(
    (field) => invoice.document[field as keyof Invoice['document']] !== null,
  );
  return (
    <FormDialog
      open
      onClose={onClose}
      title="Show a part of this invoice"
      submit="Save the file"
      action={() => {
        if (!fields.length) throw new Error('Choose at least one field.');
        return api<Extract>(`/v1/invoices/${invoice.id}/extract`, { body: { fields } });
      }}
      done="Saved."
      onDone={(extract) => saveJson(extract, `${invoice.number}-extract.json`)}
    >
      <p className="text-sm text-muted">
        For a bank, an auditor or customs. They drop the file on{' '}
        <Link to="/verify" className="prose-link">
          the verify page
        </Link>{' '}
        and see that these fields belong to the registered invoice. Of the others they see only that they
        exist.
      </p>
      <fieldset className="grid gap-x-6 gap-y-2.5 sm:grid-cols-2">
        <legend className="sr-only">Fields to show</legend>
        {filled.map((field) => (
          <Checkbox
            key={field}
            label={INVOICE_FIELD_LABELS[field]!}
            checked={fields.includes(field)}
            onChange={(on) => setFields(on ? [...fields, field] : fields.filter((entry) => entry !== field))}
          />
        ))}
      </fieldset>
    </FormDialog>
  );
}
