import { CURRENCIES, CURRENCY_CODES, formatAmount, readAmount, toMicro, type Currency } from '@payvoy/core';
import { useState, type ReactNode } from 'react';
import { errorMessage, fieldErrors } from '../lib/api';
import { useAction } from '../lib/data';
import { COUNTRIES } from '../lib/format';
import { Button, Dialog, Field, Input, Notice, readForm, Select, type ControlProps } from './ui';

export function FormError({ error }: { error: unknown }) {
  if (!error) return null;
  const fields = fieldErrors(error);
  return (
    <Notice tone="stop" title={errorMessage(error)}>
      {fields.length > 0 && (
        <ul className="list-disc pl-4">
          {fields.map(({ field, message }) => (
            <li key={field + message}>
              {field}: {message}
            </li>
          ))}
        </ul>
      )}
    </Notice>
  );
}

interface FormDialogProps<Output> {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  submit: string;
  /** The button that closes it without doing anything, where "Cancel" could be misread. */
  dismiss?: string;
  danger?: boolean;
  wide?: boolean;
  /** Receives the text of every named field. */
  action: (form: Record<string, string>) => Promise<Output>;
  done?: string | ((output: Output) => string | null);
  onDone?: (output: Output) => void;
  children?: ReactNode;
}

/** A dialog with one form: sends it, shows what went wrong next to the button, closes when it worked. */
export function FormDialog<Output>(props: FormDialogProps<Output>) {
  return (
    <Dialog open={props.open} onClose={props.onClose} title={props.title} wide={props.wide}>
      <Body {...props} />
    </Dialog>
  );
}

function Body<Output>({
  onClose,
  submit,
  dismiss = 'Cancel',
  danger,
  action,
  done,
  onDone,
  children,
}: FormDialogProps<Output>) {
  const send = useAction(action, {
    done,
    quiet: true,
    onDone(output) {
      onClose();
      onDone?.(output);
    },
  });
  return (
    <form className="space-y-4" onSubmit={(event) => send.mutate(readForm(event))}>
      {children}
      <FormError error={send.error} />
      <div className="flex justify-end gap-3 pt-2">
        <Button variant="ghost" onClick={onClose}>
          {dismiss}
        </Button>
        <Button type="submit" variant={danger ? 'danger' : 'primary'} loading={send.isPending}>
          {submit}
        </Button>
      </div>
    </form>
  );
}

const readMicro = (text: string): number | null => {
  const amount = readAmount(text);
  return amount === null ? null : toMicro(amount);
};

/** An amount as people type it: "1,250.50" or "1 250,50". Reports millionths, or null while it is not a number. */
export function AmountInput({
  value,
  onChange,
  ...props
}: {
  value: number | null;
  onChange: (micro: number | null) => void;
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
  'aria-label'?: string;
  className?: string;
} & Partial<ControlProps>) {
  const [text, setText] = useState(value === null ? '' : formatAmount(value, true));
  // Follow a value that changed from outside, but never rewrite what somebody is typing.
  const typed = readMicro(text);
  const shown = typed === value ? text : value === null ? '' : formatAmount(value, true);
  return (
    <Input
      inputMode="decimal"
      autoComplete="off"
      placeholder="0.00"
      {...props}
      value={shown}
      onChange={(event) => {
        setText(event.target.value);
        onChange(readMicro(event.target.value));
      }}
      className={props.className ?? 'figures text-right'}
    />
  );
}

export function CurrencySelect({
  value,
  onChange,
  only,
  none,
  short,
  ...props
}: {
  value: Currency | '';
  onChange: (currency: Currency) => void;
  only?: readonly Currency[];
  /** The text of an empty first choice. */
  none?: string;
  /** Codes only, where there is no room for names. */
  short?: boolean;
  name?: string;
  disabled?: boolean;
  className?: string;
  'aria-label'?: string;
} & Partial<ControlProps>) {
  return (
    <Select {...props} value={value} onChange={(event) => onChange(event.target.value as Currency)}>
      {none !== undefined && <option value="">{none}</option>}
      {(only ?? CURRENCY_CODES).map((code) => (
        <option key={code} value={code}>
          {short ? code : `${code} · ${CURRENCIES[code].name}`}
        </option>
      ))}
    </Select>
  );
}

/** Amount and currency in one line. */
export function MoneyField({
  label,
  amount,
  currency,
  onAmount,
  onCurrency,
  only,
  hint,
  error,
  required = true,
}: {
  label: string;
  amount: number | null;
  currency: Currency;
  onAmount: (micro: number | null) => void;
  onCurrency?: (currency: Currency) => void;
  only?: readonly Currency[];
  hint?: ReactNode;
  error?: string | null;
  required?: boolean;
}) {
  return (
    <Field label={label} hint={hint} error={error}>
      {(props) => (
        <div className="flex">
          <AmountInput
            {...props}
            value={amount}
            onChange={onAmount}
            required={required}
            className="figures relative rounded-r-none text-right text-lg focus:z-10"
          />
          <Select
            aria-label={`${label}: currency`}
            className="relative -ml-px w-24 shrink-0 rounded-l-none font-semibold focus:z-10"
            value={currency}
            disabled={!onCurrency}
            onChange={(event) => onCurrency?.(event.target.value as Currency)}
          >
            {(only ?? CURRENCY_CODES).map((code) => (
              <option key={code}>{code}</option>
            ))}
          </Select>
        </div>
      )}
    </Field>
  );
}

export const CountrySelect = ({
  none,
  ...props
}: {
  id?: string;
  name?: string;
  defaultValue?: string;
  value?: string;
  onChange?: (event: React.ChangeEvent<HTMLSelectElement>) => void;
  required?: boolean;
  none?: string;
}) => (
  <Select {...props}>
    {none !== undefined && <option value="">{none}</option>}
    {COUNTRIES.map((country) => (
      <option key={country.code} value={country.code}>
        {country.name}
      </option>
    ))}
  </Select>
);

/** A first or new password. The server checks the same rule. */
export const NewPassword = ({
  label = 'First password',
  hint = 'At least 12 characters. It serves only to choose their own at the first sign-in.',
}: {
  label?: string;
  hint?: string;
}) => (
  <Field label={label} hint={hint}>
    {(props) => (
      <Input
        {...props}
        name="password"
        type="password"
        required
        minLength={12}
        maxLength={200}
        autoComplete="new-password"
      />
    )}
  </Field>
);
