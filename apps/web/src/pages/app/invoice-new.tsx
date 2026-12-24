import type { Directory, Home, Invoice, InvoicePreview } from '@payvoy/api/contract';
import {
  suggestTreatment,
  TAX_TREATMENT_CODES,
  TAX_TREATMENTS,
  type Currency,
  type TaxTreatment,
} from '@payvoy/core';
import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { InvoiceView } from '../../components/document';
import { AmountInput, CountrySelect, CurrencySelect, FormError } from '../../components/forms';
import { PartnerSearch } from '../../components/payees';
import {
  Button,
  Checkbox,
  Choice,
  Field,
  Input,
  Notice,
  PageHeader,
  Panel,
  Select,
  Textarea,
} from '../../components/ui';
import { api } from '../../lib/api';
import { useAuth, useUser } from '../../lib/auth';
import { useAction, useApi, usePreview, useSettled } from '../../lib/data';
import { today } from '../../lib/format';

interface Line {
  key: number;
  description: string;
  quantity: string;
  unitPrice: number | null;
  taxRate: string;
}
const emptyLine = (key: number): Line => ({
  key,
  description: '',
  quantity: '1',
  unitPrice: null,
  taxRate: '',
});
const number = (text: string) => Number(text.trim().replace(',', '.'));

/** An invoice, seen the way the customer will see it while it is being written. */
export default function NewInvoicePage() {
  const navigate = useNavigate();
  const { canWrite } = useAuth();
  const { organization } = useUser();
  const home = useApi<Home>('/v1/home').data;
  const homeCurrency = home?.kind === 'account' && home.opened ? home.balances.home : null;

  const [where, setWhere] = useState<'payvoy' | 'elsewhere'>('payvoy');
  const [partner, setPartner] = useState<Directory[number] | null>(null);
  const [customer, setCustomer] = useState({ name: '', country: '', address: '', taxId: '', email: '' });
  const [picked, setCurrency] = useState<Currency | null>(null);
  const [lines, setLines] = useState<Line[]>([emptyLine(0)]);
  const [treatment, setTreatment] = useState<TaxTreatment | null>(null);
  const [invoiceNumber, setNumber] = useState('');
  const [issuedOn, setIssuedOn] = useState(today());
  const [dueOn, setDueOn] = useState(today(30));
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [discount, setDiscount] = useState<{ percent: string; until: string } | null>(null);

  const country = where === 'payvoy' ? partner?.country : customer.country;
  const suggested = country ? suggestTreatment(organization.country, country) : 'standard';
  const taxTreatment = treatment ?? suggested;
  const currency = picked ?? (where === 'payvoy' ? partner?.currency : null) ?? homeCurrency ?? 'EUR';
  const change = (key: number, part: Partial<Line>) =>
    setLines(lines.map((line) => (line.key === key ? { ...line, ...part } : line)));
  const about = (part: Partial<typeof customer>) => setCustomer({ ...customer, ...part });

  const named = where === 'payvoy' ? !!partner : customer.name.trim().length > 1 && !!customer.country;
  const complete = lines.every(
    (line) => line.description.trim() && number(line.quantity) > 0 && line.unitPrice !== null,
  );
  const body =
    named && complete && dueOn && issuedOn && (!discount || (number(discount.percent) > 0 && discount.until))
      ? {
          ...(where === 'payvoy' ? { customerOrgId: partner!.id } : { customer }),
          number: invoiceNumber || null,
          currency,
          issuedOn,
          dueOn,
          taxTreatment,
          reference: reference || null,
          notes: notes || null,
          discount: discount && { percent: number(discount.percent), until: discount.until },
          lines: lines.map((line) => ({
            description: line.description.trim(),
            quantity: number(line.quantity),
            unitPrice: line.unitPrice!,
            taxRate: taxTreatment === 'standard' ? number(line.taxRate) || 0 : 0,
          })),
        }
      : null;
  // The preview does without the email address, which is wrong for as long as somebody is typing it.
  const draft = body && where === 'elsewhere' ? { ...body, customer: { ...customer, email: null } } : body;
  const preview = usePreview<InvoicePreview>('/v1/invoices/preview', useSettled(draft));
  const issue = useAction(() => api<Invoice>('/v1/invoices', { body: body! }), {
    quiet: true,
    done: ({ number: issued }) => `Invoice ${issued} is registered.`,
    onDone: ({ id }) => void navigate(`/app/invoices/${id}`),
  });
  if (!canWrite) return <Notice>Your sign-in can look at everything, but not write invoices.</Notice>;

  return (
    <>
      <PageHeader back={{ to: '/app/invoices', label: 'Invoices' }} title="New invoice" />
      <form
        className="grid gap-6 xl:grid-cols-2 xl:items-start"
        onSubmit={(event) => {
          event.preventDefault();
          if (body) issue.mutate();
        }}
      >
        <div className="min-w-0 space-y-6">
          <Panel title="Customer">
            <div className="space-y-4">
              <Choice
                label="Who gets it"
                value={where}
                onChange={setWhere}
                options={[
                  { id: 'payvoy', label: 'A Payvoy customer', hint: 'It appears among their bills.' },
                  { id: 'elsewhere', label: 'Anybody else', hint: 'They get a link and need no account.' },
                ]}
              />
              {where === 'payvoy' ? (
                <PartnerSearch label="Customer" picked={partner} onPick={setPartner} />
              ) : (
                <>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="Name">
                      {(props) => (
                        <Input
                          {...props}
                          required
                          minLength={2}
                          maxLength={140}
                          value={customer.name}
                          onChange={(event) => about({ name: event.target.value })}
                        />
                      )}
                    </Field>
                    <Field label="Country">
                      {(props) => (
                        <CountrySelect
                          {...props}
                          required
                          none="Choose"
                          value={customer.country}
                          onChange={(event) => about({ country: event.target.value })}
                        />
                      )}
                    </Field>
                  </div>
                  <Field label="Address" optional>
                    {(props) => (
                      <Input
                        {...props}
                        maxLength={200}
                        value={customer.address}
                        onChange={(event) => about({ address: event.target.value })}
                      />
                    )}
                  </Field>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="Tax number" optional>
                      {(props) => (
                        <Input
                          {...props}
                          maxLength={40}
                          value={customer.taxId}
                          onChange={(event) => about({ taxId: event.target.value })}
                        />
                      )}
                    </Field>
                    <Field label="Email" optional>
                      {(props) => (
                        <Input
                          {...props}
                          type="email"
                          maxLength={200}
                          value={customer.email}
                          onChange={(event) => about({ email: event.target.value })}
                        />
                      )}
                    </Field>
                  </div>
                </>
              )}
            </div>
          </Panel>

          <Panel title="What it is for">
            <div className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Currency">
                  {(props) => <CurrencySelect {...props} value={currency} onChange={setCurrency} />}
                </Field>
                <Field
                  label="Tax"
                  hint={treatment ? undefined : 'Suggested from both countries. No tax advice.'}
                >
                  {(props) => (
                    <Select
                      {...props}
                      value={taxTreatment}
                      onChange={(event) => setTreatment(event.target.value as TaxTreatment)}
                    >
                      {TAX_TREATMENT_CODES.map((code) => (
                        <option key={code} value={code}>
                          {TAX_TREATMENTS[code].label}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
              </div>
              <ul className="space-y-3">
                {lines.map((line, index) => (
                  <li key={line.key} className="rounded-md border border-line p-3">
                    <Input
                      aria-label={`Description, line ${index + 1}`}
                      placeholder="What did you deliver?"
                      required
                      maxLength={300}
                      value={line.description}
                      onChange={(event) => change(line.key, { description: event.target.value })}
                    />
                    <div className="mt-2 flex flex-wrap items-end gap-2">
                      <Field label="Quantity" className="w-24">
                        {(props) => (
                          <Input
                            {...props}
                            inputMode="decimal"
                            className="figures text-right"
                            value={line.quantity}
                            onChange={(event) => change(line.key, { quantity: event.target.value })}
                          />
                        )}
                      </Field>
                      <Field label={`Price, ${currency}`} className="grow basis-36">
                        {(props) => (
                          <AmountInput
                            {...props}
                            required
                            value={line.unitPrice}
                            onChange={(unitPrice) => change(line.key, { unitPrice })}
                          />
                        )}
                      </Field>
                      {taxTreatment === 'standard' && (
                        <Field label="Tax, %" className="w-20">
                          {(props) => (
                            <Input
                              {...props}
                              inputMode="decimal"
                              placeholder="0"
                              className="figures text-right"
                              value={line.taxRate}
                              onChange={(event) => change(line.key, { taxRate: event.target.value })}
                            />
                          )}
                        </Field>
                      )}
                      <Button
                        variant="ghost"
                        aria-label={`Remove line ${index + 1}`}
                        disabled={lines.length === 1}
                        onClick={() => setLines(lines.filter(({ key }) => key !== line.key))}
                      >
                        <Trash2 className="size-4" aria-hidden />
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
              <Button
                variant="secondary"
                disabled={lines.length >= 100}
                onClick={() =>
                  setLines([
                    ...lines,
                    {
                      ...emptyLine(Math.max(...lines.map(({ key }) => key)) + 1),
                      taxRate: lines.at(-1)!.taxRate,
                    },
                  ])
                }
              >
                <Plus className="size-4" aria-hidden /> Add a line
              </Button>
            </div>
          </Panel>

          <Panel title="Terms">
            <div className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-3">
                <Field label="Number">
                  {(props) => (
                    <Input
                      {...props}
                      className="serial"
                      maxLength={40}
                      placeholder={preview.data?.document.number ?? 'Next number'}
                      value={invoiceNumber}
                      onChange={(event) => setNumber(event.target.value)}
                    />
                  )}
                </Field>
                <Field label="Issued">
                  {(props) => (
                    <Input
                      {...props}
                      type="date"
                      required
                      max={today(1)}
                      value={issuedOn}
                      onChange={(event) => setIssuedOn(event.target.value)}
                    />
                  )}
                </Field>
                <Field label="Due">
                  {(props) => (
                    <Input
                      {...props}
                      type="date"
                      required
                      min={today()}
                      value={dueOn}
                      onChange={(event) => setDueOn(event.target.value)}
                    />
                  )}
                </Field>
              </div>
              <Checkbox
                label="Discount for early payment"
                hint="The contract works it out: whoever pays in time pays less."
                checked={!!discount}
                onChange={(on) => setDiscount(on ? { percent: '2', until: today(10) } : null)}
              />
              {discount && (
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Discount, %">
                    {(props) => (
                      <Input
                        {...props}
                        inputMode="decimal"
                        required
                        className="figures"
                        value={discount.percent}
                        onChange={(event) => setDiscount({ ...discount, percent: event.target.value })}
                      />
                    )}
                  </Field>
                  <Field label="If paid by">
                    {(props) => (
                      <Input
                        {...props}
                        type="date"
                        required
                        min={today()}
                        max={dueOn}
                        value={discount.until}
                        onChange={(event) => setDiscount({ ...discount, until: event.target.value })}
                      />
                    )}
                  </Field>
                </div>
              )}
              <Field label="Customer’s order number" optional>
                {(props) => (
                  <Input
                    {...props}
                    maxLength={80}
                    value={reference}
                    onChange={(event) => setReference(event.target.value)}
                  />
                )}
              </Field>
              <Field label="Notes" optional>
                {(props) => (
                  <Textarea
                    {...props}
                    rows={3}
                    maxLength={1000}
                    value={notes}
                    onChange={(event) => setNotes(event.target.value)}
                  />
                )}
              </Field>
            </div>
          </Panel>
        </div>

        <div className="min-w-0 space-y-6 xl:sticky xl:top-6">
          <Panel title="What your customer sees">
            {preview.data ? (
              <InvoiceView document={preview.data.document} />
            ) : (
              <p className="max-w-prose text-muted">
                Name the customer and fill in one line. The invoice builds itself here while you type.
              </p>
            )}
          </Panel>
          <FormError error={issue.error ?? (body ? preview.error : null)} />
          <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
            <Button type="submit" size="lg" loading={issue.isPending} disabled={!body || !!preview.error}>
              Issue it
            </Button>
            <p className="max-w-[44ch] flex-1 basis-64 text-sm text-muted">
              Only a fingerprint, the amount and the terms go on the chain. Nobody can read there what you
              sold.
            </p>
          </div>
        </div>
      </form>
    </>
  );
}
