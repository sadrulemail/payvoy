import type { AddedPayees, Directory, Payee, PayeeCheck } from '@payvoy/api/contract';
import { currencyOf, isAddress, type Currency } from '@payvoy/core';
import { CircleCheck, OctagonX, TriangleAlert } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { api, withQuery } from '../lib/api';
import { useApi, usePreview, useSettled } from '../lib/data';
import { countryName, formatDate } from '../lib/format';
import { CountrySelect, CurrencySelect, FormDialog } from './forms';
import { Badge, Button, Choice, cn, Field, Input } from './ui';

type Standing = Pick<Payee, 'standing' | 'knownFrom' | 'inReview' | 'pendingOrderId'>;

/** Only an address the contract knows can wait for its removal. */
export const isLeaving = (payee: Standing) => payee.knownFrom !== null && payee.pendingOrderId !== null;

export const Standing = ({ payee }: { payee: Standing }) =>
  payee.inReview ? (
    <Badge tone="stop">Under review</Badge>
  ) : isLeaving(payee) ? (
    <Badge tone="warn">Removal waits for approval</Badge>
  ) : payee.standing === 'known' ? (
    <Badge tone="ok">Known</Badge>
  ) : payee.standing === 'waiting' ? (
    <Badge tone="warn">Known from {payee.knownFrom && formatDate(payee.knownFrom)}</Badge>
  ) : payee.standing === 'in_approval' ? (
    <Badge tone="warn">Waiting for approval</Badge>
  ) : (
    <Badge>Not confirmed</Badge>
  );

/** What a check found: reasons to stop, reasons to look again, and what speaks for it. */
export const Findings = ({
  problems = [],
  warnings = [],
  facts = [],
  className,
}: {
  problems?: string[];
  warnings?: string[];
  facts?: string[];
  className?: string;
}) => {
  const line = (text: string, Icon: typeof CircleCheck, tone: string) => (
    <li key={text} className="flex gap-2.5">
      <Icon className={cn('mt-0.5 size-4 shrink-0', tone)} aria-hidden />
      <span>{text}</span>
    </li>
  );
  if (!problems.length && !warnings.length && !facts.length) return null;
  return (
    <ul className={cn('space-y-2 text-sm', className)}>
      {problems.map((text) => line(text, OctagonX, 'text-stop'))}
      {warnings.map((text) => line(text, TriangleAlert, 'text-on-brand-soft'))}
      {facts.map((text) => line(text, CircleCheck, 'text-ok'))}
    </ul>
  );
};

/** Asks about an address as soon as it is complete, before any money goes there. */
export function AddressCheck({ address, name }: { address: string; name: string }) {
  const asked = useSettled({ address: address.trim(), name: name.trim() });
  const check = usePreview<PayeeCheck>(
    '/v1/payees/check',
    asked.address.length > 3 ? { address: asked.address, name: asked.name || undefined } : null,
  ).data;
  return check ? (
    <div aria-live="polite">
      <Findings problems={check.problems} warnings={check.warnings} facts={check.facts} />
    </div>
  ) : null;
}

/** Finds somebody who has an account on Payvoy, by name. */
export function PartnerSearch({
  label,
  hint,
  picked,
  onPick,
}: {
  label: string;
  hint?: ReactNode;
  picked: Directory[number] | null;
  onPick: (partner: Directory[number] | null) => void;
}) {
  const [text, setText] = useState('');
  const query = useSettled(text.trim(), 250);
  const found = useApi<Directory>(query.length > 1 ? withQuery('/v1/directory', { query }) : null, {
    keep: true,
  });
  if (picked) {
    return (
      <div>
        <p className="mb-1.5 text-sm font-medium">{label}</p>
        <div className="flex items-center justify-between gap-4 rounded-md border border-line bg-sunken/60 px-4 py-2.5">
          <span className="min-w-0">
            <span className="block font-semibold">{picked.name}</span>
            <span className="block text-sm text-muted">
              {picked.kindLabel}, {[picked.city, countryName(picked.country)].filter(Boolean).join(', ')}
            </span>
          </span>
          <Button size="sm" variant="secondary" onClick={() => onPick(null)}>
            Change
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div>
      <Field label={label} hint={hint}>
        {(props) => (
          <Input
            {...props}
            type="search"
            value={text}
            placeholder="Type part of the name"
            autoComplete="off"
            onChange={(event) => setText(event.target.value)}
          />
        )}
      </Field>
      {query.length > 1 && found.data && (
        <ul
          className="mt-2 divide-y divide-line overflow-hidden rounded-md border border-line"
          aria-live="polite"
        >
          {found.data.map((partner) => (
            <li key={partner.id}>
              <button
                type="button"
                className="w-full px-4 py-2.5 text-left hover:bg-sunken"
                onClick={() => onPick(partner)}
              >
                <span className="block font-medium">{partner.name}</span>
                <span className="block text-sm text-muted">
                  {partner.kindLabel},{' '}
                  {[partner.city, countryName(partner.country)].filter(Boolean).join(', ')}
                </span>
              </button>
            </li>
          ))}
          {!found.data.length && (
            <li className="px-4 py-2.5 text-sm text-muted">
              Nobody by that name. People are found only by their full name.
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

/** A new entry for the address book: a Payvoy customer, or any address after a check. */
export function AddPayee({
  open,
  onClose,
  start,
}: {
  open: boolean;
  onClose: () => void;
  start?: { name?: string; address?: string; country?: string | null; currency?: Currency };
}) {
  const navigate = useNavigate();
  const [where, setWhere] = useState<'payvoy' | 'elsewhere'>(start ? 'elsewhere' : 'payvoy');
  const [partner, setPartner] = useState<Directory[number] | null>(null);
  const [kind, setKind] = useState<'company' | 'person'>('company');
  const [name, setName] = useState(start?.name ?? '');
  const [address, setAddress] = useState(start?.address ?? '');
  const [country, setCountry] = useState(start?.country ?? '');
  const [currency, setCurrency] = useState<Currency | ''>(start?.currency ?? '');
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title="Add a payee"
      submit="Add"
      action={({ email }) => {
        if (where === 'payvoy' && !partner) throw new Error('Pick somebody first.');
        return api<AddedPayees>('/v1/payees', {
          body: {
            payees: [
              where === 'payvoy'
                ? { name: partner!.name, orgId: partner!.id }
                : {
                    name,
                    address: address.trim(),
                    isPerson: kind === 'person',
                    country,
                    currency: currency || currencyOf(country),
                    email: email || null,
                  },
            ],
          },
        });
      }}
      done={({ orderId }) => (orderId ? 'Saved. An administrator has to confirm it.' : 'Added.')}
      onDone={({ ids, orderId }) =>
        void navigate(orderId ? `/app/approvals/${orderId}` : `/app/payees/${ids[0]}`)
      }
    >
      <Choice
        label="Where is their account?"
        value={where}
        onChange={setWhere}
        options={[
          { id: 'payvoy', label: 'On Payvoy', hint: 'Identity already checked' },
          { id: 'elsewhere', label: 'Somewhere else', hint: 'You have a wallet address' },
        ]}
      />
      {where === 'payvoy' ? (
        <PartnerSearch label="Name" picked={partner} onPick={setPartner} />
      ) : (
        <>
          <Choice
            label="Who is it?"
            value={kind}
            onChange={setKind}
            options={[
              { id: 'company', label: 'A company' },
              { id: 'person', label: 'A person' },
            ]}
          />
          <Field label="Name">
            {(props) => (
              <Input
                {...props}
                required
                maxLength={140}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            )}
          </Field>
          <Field
            label="Wallet address"
            error={
              address.trim().length > 41 && !isAddress(address.trim())
                ? 'This is not a wallet address.'
                : null
            }
          >
            {(props) => (
              <Input
                {...props}
                required
                className="serial"
                placeholder="0x…"
                spellCheck={false}
                value={address}
                onChange={(e) => setAddress(e.target.value)}
              />
            )}
          </Field>
          <AddressCheck address={address} name={name} />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Country">
              {(props) => (
                <CountrySelect
                  {...props}
                  required
                  none="Choose"
                  value={country}
                  onChange={(e) => setCountry(e.target.value)}
                />
              )}
            </Field>
            <Field label="Gets paid in">
              {(props) => (
                <CurrencySelect
                  {...props}
                  value={currency || (country ? currencyOf(country) : 'USD')}
                  onChange={setCurrency}
                />
              )}
            </Field>
          </div>
          <Field label="Email" optional>
            {(props) => <Input {...props} name="email" type="email" maxLength={200} />}
          </Field>
        </>
      )}
      <p className="text-sm text-muted">
        One administrator confirms the address. From then on it is known, and paying it needs no extra
        approval.
      </p>
    </FormDialog>
  );
}
