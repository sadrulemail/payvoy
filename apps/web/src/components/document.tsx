import { discountedAmount, lineNet, TAX_TREATMENTS, type InvoiceDocument, type Party } from '@payvoy/core';
import type { ReactNode } from 'react';
import { amountText, count, countryName, formatDate } from '../lib/format';
import { Money } from './money';

const PartyBlock = ({ label, party }: { label: string; party: Party }) => (
  <div className="min-w-0">
    <p className="text-xs font-bold">{label}</p>
    <p className="mt-0.5 font-semibold break-words">{party.name}</p>
    <p className="break-words text-muted">
      {party.address && (
        <>
          {party.address}
          <br />
        </>
      )}
      {countryName(party.country)}
      {party.taxId && (
        <>
          <br />
          Tax no. {party.taxId}
        </>
      )}
    </p>
  </div>
);

const Total = ({ label, children, strong }: { label: ReactNode; children: ReactNode; strong?: boolean }) => (
  <div
    className={
      strong
        ? 'flex justify-between gap-6 border-t border-ink pt-2 text-base font-bold'
        : 'flex justify-between gap-6'
    }
  >
    <dt className={strong ? undefined : 'text-muted'}>{label}</dt>
    <dd>{children}</dd>
  </div>
);

/** An invoice as people know it: who, what, how much. */
export function InvoiceView({ document }: { document: InvoiceDocument }) {
  const { currency, totals, discount } = document;
  return (
    <div className="@container text-sm">
      <div className="grid gap-x-8 gap-y-5 @sm:grid-cols-2 @xl:grid-cols-3">
        <PartyBlock label="From" party={document.seller} />
        <PartyBlock label="To" party={document.buyer} />
        <dl className="grid grid-cols-[auto_1fr] content-start gap-x-4 gap-y-0.5 @sm:max-@xl:col-span-2">
          <dt className="text-muted">Invoice</dt>
          <dd className="serial font-medium">{document.number}</dd>
          <dt className="text-muted">Issued</dt>
          <dd>{formatDate(document.issuedOn)}</dd>
          <dt className="text-muted">Due</dt>
          <dd>{formatDate(document.dueOn)}</dd>
          {document.reference && (
            <>
              <dt className="text-muted">Your order</dt>
              <dd className="break-words">{document.reference}</dd>
            </>
          )}
        </dl>
      </div>
      <div className="mt-6 overflow-x-auto">
        <table className="w-full">
          <caption className="sr-only">What is invoiced</caption>
          <thead>
            <tr className="border-b border-ink text-left">
              <th scope="col" className="py-2 pr-3 font-semibold">
                Description
              </th>
              <th scope="col" className="px-3 py-2 text-right font-semibold">
                Quantity
              </th>
              <th scope="col" className="px-3 py-2 text-right font-semibold">
                Price, {currency}
              </th>
              <th scope="col" className="px-3 py-2 text-right font-semibold">
                Tax
              </th>
              <th scope="col" className="py-2 pl-3 text-right font-semibold">
                Net, {currency}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line border-b border-line">
            {document.lines.map((line, index) => (
              <tr key={index} className="align-top">
                <td className="min-w-40 py-2 pr-3">{line.description}</td>
                <td className="figures px-3 py-2 text-right">{count(line.quantity, 3)}</td>
                <td className="figures px-3 py-2 text-right">{amountText(line.unitPrice)}</td>
                <td className="figures px-3 py-2 text-right">{count(line.taxRate, 2)}%</td>
                <td className="figures py-2 pl-3 text-right">{amountText(lineNet(line))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-4 flex flex-wrap items-start justify-between gap-x-10 gap-y-4">
        <div className="max-w-[44ch] space-y-1.5 text-muted">
          {document.taxTreatment !== 'standard' && <p>{TAX_TREATMENTS[document.taxTreatment].label}.</p>}
          {document.notes && <p className="whitespace-pre-line">{document.notes}</p>}
          {discount && (
            <p>
              Paid by {formatDate(discount.until)}: {count(discount.percent, 2)}% less,{' '}
              <Money
                micro={discountedAmount(totals.total, Math.round(discount.percent * 100))}
                currency={currency}
              />
              .
            </p>
          )}
        </div>
        <dl className="ml-auto w-full max-w-72 space-y-1.5">
          <Total label="Net">
            <Money micro={totals.net} currency={currency} />
          </Total>
          {document.taxTreatment === 'standard' &&
            totals.taxes.map(({ rate, tax }) => (
              <Total key={rate} label={`Tax, ${count(rate, 2)}%`}>
                <Money micro={tax} currency={currency} />
              </Total>
            ))}
          <Total label="Total" strong>
            <Money micro={totals.total} currency={currency} />
          </Total>
        </dl>
      </div>
    </div>
  );
}
