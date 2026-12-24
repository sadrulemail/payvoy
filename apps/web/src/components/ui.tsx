import { AlertTriangle, Check, CheckCircle2, Copy, Info, Loader2, X, XCircle } from 'lucide-react';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type SubmitEvent,
  type TextareaHTMLAttributes,
} from 'react';
import { Link, type LinkProps } from 'react-router';
import { twMerge } from 'tailwind-merge';
import { ApiError, errorMessage } from '../lib/api';

export const cn = (...classes: (string | false | null | undefined)[]) =>
  twMerge(classes.filter(Boolean).join(' '));

// ------------------------------------------------------------------ buttons

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
type Size = 'sm' | 'md' | 'lg';

const VARIANTS: Record<ButtonVariant, string> = {
  primary: 'bg-brand text-on-brand hover:bg-brand-hover',
  secondary: 'border border-edge bg-surface text-ink hover:border-ink',
  ghost: 'text-ink hover:bg-sunken',
  danger: 'border border-stop/40 bg-surface text-stop hover:bg-stop-soft',
};
const SIZES: Record<Size, string> = {
  sm: 'h-8 px-3 text-sm gap-1.5',
  md: 'h-10 px-4 text-[0.9375rem] gap-2',
  lg: 'h-12 px-6 text-base gap-2',
};

export const buttonClass = (variant: ButtonVariant = 'primary', size: Size = 'md', className?: string) =>
  cn(
    'inline-flex shrink-0 items-center justify-center rounded-md font-semibold whitespace-nowrap transition-colors disabled:pointer-events-none disabled:opacity-50',
    VARIANTS[variant],
    SIZES[size],
    className,
  );

export function Button({
  variant,
  size,
  loading,
  className,
  children,
  disabled,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; size?: Size; loading?: boolean }) {
  return (
    <button
      type="button"
      className={buttonClass(variant, size, className)}
      disabled={disabled || loading}
      {...props}
    >
      {loading && <Loader2 className="size-4 animate-spin" aria-hidden />}
      {children}
    </button>
  );
}

export const LinkButton = ({
  variant,
  size,
  className,
  ...props
}: LinkProps & { variant?: ButtonVariant; size?: Size }) => (
  <Link className={buttonClass(variant, size, className as string | undefined)} {...props} />
);

// ------------------------------------------------------------------ layout

export function Panel({
  title,
  description,
  actions,
  children,
  className,
  flush,
}: {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  className?: string | undefined;
  /** No padding: for tables that reach the edges. */
  flush?: boolean;
}) {
  return (
    <section className={cn('min-w-0 rounded-lg border border-line bg-surface', className)}>
      {title && (
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-5 pt-4 pb-3">
          <div className="min-w-0">
            <h2 className="text-[1.0625rem] font-semibold">{title}</h2>
            {description && <p className="mt-0.5 max-w-[68ch] text-sm text-muted">{description}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      {children !== undefined && (
        <div className={cn(!flush && 'px-5 pb-5', !flush && !title && 'pt-5')}>{children}</div>
      )}
    </section>
  );
}

/**
 * The heading of a page. The browser tab says the same, so people can tell their tabs apart. After following a link,
 * keyboards and screen readers go on here instead of at the top of the menu.
 */
export function Heading({ className, children }: { className?: string; children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const text = heading.current?.textContent?.trim();
    if (text) document.title = `${text} · Payvoy`;
  });
  useEffect(() => {
    const { idx } = (window.history.state ?? {}) as { idx?: number };
    const active = document.activeElement;
    if (idx && (!active || active === document.body || active.closest('nav')))
      heading.current?.focus({ preventScroll: true });
  }, []);
  return (
    <h1 ref={heading} tabIndex={-1} className={cn('head outline-none', className)}>
      {children}
    </h1>
  );
}

export function PageHeader({
  title,
  description,
  actions,
  back,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  back?: { to: string; label: string };
}) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
      <div className="min-w-0">
        {back && (
          <Link to={back.to} className="no-print mb-2 inline-block text-sm text-muted hover:text-ink">
            ← {back.label}
          </Link>
        )}
        <Heading className="text-[1.75rem] sm:text-[2rem]">{title}</Heading>
        {description && <div className="mt-1.5 max-w-[68ch] text-muted">{description}</div>}
      </div>
      {actions && <div className="no-print flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

/** Label and value pairs. */
export function Facts({
  items,
  className,
}: {
  items: ([ReactNode, ReactNode] | '' | null | false | undefined)[];
  className?: string;
}) {
  return (
    <dl className={cn('@container divide-y divide-line', className)}>
      {items
        .filter((item) => !!item)
        .map(([label, value], index) => (
          <div
            key={index}
            className="grid gap-x-4 gap-y-0.5 py-2.5 first:pt-0 last:pb-0 @min-[16rem]:grid-cols-[minmax(7rem,2fr)_3fr]"
          >
            <dt className="text-sm text-muted">{label}</dt>
            <dd className="min-w-0 text-sm font-medium break-words">{value}</dd>
          </div>
        ))}
    </dl>
  );
}

export function Figure({ label, value, note }: { label: ReactNode; value: ReactNode; note?: ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="text-sm text-muted">{label}</p>
      <p className="head figures mt-1 text-2xl">{value}</p>
      {note && <p className="mt-1 text-sm text-muted">{note}</p>}
    </div>
  );
}

// ------------------------------------------------------------------ tables

/** A last column without a title holds buttons: it stays in view when a narrow screen scrolls the table. */
const PINNED =
  'max-lg:[&_td:last-child]:sticky max-lg:[&_td:last-child]:right-0 max-lg:[&_td:last-child]:bg-surface max-lg:[&_td:last-child]:bg-clip-padding';

/** For the cells of a column that phones leave out. What they say goes into `Folded`, in a cell that stays. */
export const FOLDS = 'max-sm:hidden';
export const Folded = ({ children }: { children: ReactNode }) => (
  <span className="block font-normal text-muted sm:hidden">{children}</span>
);

export function Table({
  head,
  children,
  caption,
}: {
  /** A title that starts with ">" heads a column of numbers. One that starts with "~" is left out on phones. */
  head: ReactNode[];
  children: ReactNode;
  caption: string;
}) {
  const titles = head.map((title) => {
    if (typeof title !== 'string') return { title };
    const [, folds, right, text] = /^(~?)(>?)(.*)$/.exec(title)!;
    return { title: text, folds: !!folds, right: !!right };
  });
  const pinned = titles.at(-1)?.title === '';
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-line text-left">
            {titles.map(({ title, folds, right }, index) => (
              <th
                key={index}
                scope="col"
                className={cn(
                  'px-3 py-2 font-medium whitespace-nowrap text-muted first:pl-5 last:pr-5',
                  right && 'text-right',
                  folds && FOLDS,
                )}
              >
                {title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody
          className={cn(
            'divide-y divide-line [&_td]:px-3 [&_td]:py-3 [&_td]:align-top [&_td:first-child]:pl-5 [&_td:last-child]:pr-5',
            pinned && PINNED,
          )}
        >
          {children}
        </tbody>
      </table>
    </div>
  );
}

// ------------------------------------------------------------------ forms

const CONTROL =
  'block w-full rounded-md border border-edge bg-surface px-3 py-2 text-ink placeholder:text-muted/85 hover:border-ink focus:border-ink focus:outline-2 focus:outline-offset-0 focus:outline-ink disabled:bg-sunken disabled:text-muted aria-invalid:border-stop';

export interface ControlProps {
  id: string;
  'aria-invalid'?: true;
  'aria-describedby'?: string;
}

export function Field({
  label,
  hint,
  error,
  children,
  optional,
  className,
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: string | null | undefined;
  optional?: boolean;
  children: (props: ControlProps) => ReactNode;
  className?: string;
}) {
  const id = useId();
  const note = error ?? hint;
  return (
    <div className={cn('min-w-0', className)}>
      <label htmlFor={id} className="mb-1.5 flex items-baseline justify-between gap-2 text-sm font-medium">
        <span>{label}</span>
        {optional && <span className="text-xs font-normal text-muted">optional</span>}
      </label>
      {children({
        id,
        ...(error ? { 'aria-invalid': true } : {}),
        ...(note ? { 'aria-describedby': `${id}-note` } : {}),
      })}
      {note && (
        <div id={`${id}-note`} className={cn('mt-1.5 text-xs', error ? 'text-stop' : 'text-muted')}>
          {note}
        </div>
      )}
    </div>
  );
}

export const Input = ({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) => (
  <input className={cn(CONTROL, 'h-10', className)} {...props} />
);
export const Textarea = ({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) => (
  <textarea className={cn(CONTROL, 'min-h-24', className)} {...props} />
);
export const Select = ({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) => (
  <select className={cn(CONTROL, 'h-10 pr-8', className)} {...props} />
);

export function Checkbox({
  checked,
  onChange,
  label,
  hint,
  disabled,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: ReactNode;
  hint?: ReactNode;
  disabled?: boolean;
}) {
  return (
    <label className={cn('flex gap-3 py-1', disabled ? 'opacity-60' : 'cursor-pointer')}>
      <input
        type="checkbox"
        className="mt-1 size-4 shrink-0 accent-ink"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="min-w-0">
        <span className="block text-sm font-medium">{label}</span>
        {hint && <span className="block text-sm text-muted">{hint}</span>}
      </span>
    </label>
  );
}

/** One of a few answers, side by side. */
export function Choice<T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  options: { id: T; label: ReactNode; hint?: ReactNode }[];
}) {
  const name = useId();
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-medium">{label}</legend>
      <div className="grid gap-2 sm:auto-cols-fr sm:grid-flow-col">
        {options.map((option) => (
          <label
            key={option.id}
            className="flex cursor-pointer gap-3 rounded-md border border-edge px-3 py-2.5 hover:border-ink has-checked:border-ink has-checked:bg-sunken/60 has-focus-visible:outline-2"
          >
            <input
              type="radio"
              name={name}
              className="mt-0.5 size-4 shrink-0 accent-ink"
              checked={option.id === value}
              onChange={() => onChange(option.id)}
            />
            <span className="min-w-0 text-sm">
              <span className="block font-medium">{option.label}</span>
              {option.hint && <span className="block text-muted">{option.hint}</span>}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** The text of every named field of a submitted form. */
export function readForm(event: SubmitEvent<HTMLFormElement>): Record<string, string> {
  event.preventDefault();
  return Object.fromEntries(
    [...new FormData(event.currentTarget)].map(([key, value]) => [key, String(value).trim()]),
  );
}

// ------------------------------------------------------------------ status

/** As in the code lists of @payvoy/core. `warn` is "your move", in counter yellow; `brand` is under way. */
export type Tone = 'plain' | 'brand' | 'ok' | 'warn' | 'stop' | 'stamp';
const TONES: Record<Tone, string> = {
  plain: 'bg-sunken text-muted',
  brand: 'bg-sunken text-ink',
  warn: 'bg-brand-soft text-on-brand-soft',
  ok: 'bg-ok-soft text-ok',
  stop: 'bg-stop-soft text-stop',
  stamp: 'bg-stamp-soft text-stamp',
};

export const Badge = ({ tone = 'plain', children }: { tone?: Tone; children: ReactNode }) => (
  <span
    className={cn(
      'inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs font-semibold whitespace-nowrap',
      TONES[tone],
    )}
  >
    {children}
  </span>
);

/** The badge for a code of a status list: `<Status of={BILL_STATUSES} code={bill.status} />`. */
export function Status<K extends string>({
  of,
  code,
}: {
  of: Record<K, { label: string; tone: Tone }>;
  code: K;
}) {
  const { label, tone } = of[code];
  return <Badge tone={tone}>{label}</Badge>;
}

const NOTICES = {
  plain: ['bg-sunken', 'text-muted', Info],
  ok: ['bg-ok-soft', 'text-ok', CheckCircle2],
  warn: ['bg-brand-soft', 'text-on-brand-soft', AlertTriangle],
  stop: ['bg-stop-soft', 'text-stop', XCircle],
} as const;

export function Notice({
  tone = 'plain',
  title,
  children,
  className,
}: {
  tone?: keyof typeof NOTICES;
  title?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  const [ground, color, Icon] = NOTICES[tone];
  return (
    <div
      role={tone === 'stop' ? 'alert' : undefined}
      className={cn('flex gap-3 rounded-md px-4 py-3 text-sm', ground, className)}
    >
      <Icon className={cn('mt-0.5 size-4 shrink-0', color)} aria-hidden />
      <div className="min-w-0 flex-1">
        {title && <p className="font-semibold">{title}</p>}
        {children && <div className={cn(title ? 'mt-0.5' : null)}>{children}</div>}
      </div>
    </div>
  );
}

export const Loading = ({ label = 'Loading' }: { label?: string }) => (
  <p role="status" className="flex items-center justify-center gap-2 py-16 text-sm text-muted">
    <Loader2 className="size-4 animate-spin" aria-hidden /> {label}
  </p>
);

export const Empty = ({ title, children }: { title: string; children?: ReactNode }) => (
  <div className="px-5 py-10 text-center text-sm">
    <p className="font-semibold">{title}</p>
    {children && <div className="mx-auto mt-1 max-w-[48ch] text-muted">{children}</div>}
  </div>
);

/** Shows a query: loading, the error with a way out, or the content. */
export function Load<T>({
  query,
  children,
}: {
  query: { data: T | undefined; error: unknown; isPending: boolean; refetch: () => unknown };
  children: (data: T) => ReactNode;
}) {
  if (query.data !== undefined) return <>{children(query.data)}</>;
  if (query.isPending) return <Loading />;
  if (query.error instanceof ApiError && query.error.status === 404)
    return (
      <Notice title={query.error.message}>The link may be old, or it belongs to another account.</Notice>
    );
  return (
    <Notice tone="stop" title="This could not be loaded">
      <p>{errorMessage(query.error)}</p>
      <Button variant="secondary" size="sm" className="mt-3" onClick={() => void query.refetch()}>
        Try again
      </Button>
    </Notice>
  );
}

// ------------------------------------------------------------------ dialogs, tabs, copy

export function Dialog({
  open,
  onClose,
  title,
  children,
  wide,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  wide?: boolean | undefined;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      // Only news when the person closed it, with the Escape key. The event also arrives, late, after the page itself
      // closed it, and by then the page may already show the next dialog.
      onClose={(event) => {
        if (open && !event.currentTarget.open) onClose();
      }}
      aria-labelledby={titleId}
      className={cn(
        'm-auto w-[calc(100%-2rem)] rounded-lg bg-surface p-0 text-ink shadow-2xl backdrop:bg-black/50',
        wide ? 'max-w-3xl' : 'max-w-lg',
      )}
    >
      {open && (
        <div>
          <div className="flex items-start justify-between gap-4 px-6 pt-5">
            <h2 id={titleId} className="head text-xl">
              {title}
            </h2>
            <button
              type="button"
              onClick={onClose}
              className="-mr-2 rounded-md p-2 text-muted hover:bg-sunken hover:text-ink"
              aria-label="Close"
            >
              <X className="size-5" />
            </button>
          </div>
          <div className="px-6 pt-4 pb-6">{children}</div>
        </div>
      )}
    </dialog>
  );
}

export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
  label,
}: {
  tabs: { id: T; label: ReactNode }[];
  value: T;
  onChange: (id: T) => void;
  label: string;
}) {
  return (
    <div
      role="tablist"
      aria-label={label}
      className="no-print mb-6 flex gap-6 overflow-x-auto shadow-[inset_0_-1px_0_var(--line)]"
    >
      {tabs.map((tab, index) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          aria-selected={tab.id === value}
          tabIndex={tab.id === value ? 0 : -1}
          onClick={() => onChange(tab.id)}
          onKeyDown={(event) => {
            const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
            if (!step) return;
            const next = (index + step + tabs.length) % tabs.length;
            onChange(tabs[next]!.id);
            (event.currentTarget.parentElement?.children[next] as HTMLElement | undefined)?.focus();
          }}
          className={cn(
            'border-b-[3px] py-2.5 text-[0.9375rem] font-semibold whitespace-nowrap',
            tab.id === value ? 'border-brand text-ink' : 'border-transparent text-muted hover:text-ink',
          )}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}

export function useCopy(): [boolean, (value: string) => void] {
  const [copied, setCopied] = useState(false);
  return [
    copied,
    (value) =>
      void navigator.clipboard.writeText(value).then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }),
  ];
}

export function CopyButton({
  value,
  label = 'Copy',
  variant = 'secondary',
  size = 'sm',
}: {
  value: string;
  label?: string;
  variant?: ButtonVariant;
  size?: Size;
}) {
  const [copied, copy] = useCopy();
  return (
    <Button variant={variant} size={size} onClick={() => copy(value)}>
      {copied ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />}
      <span aria-live="polite">{copied ? 'Copied' : label}</span>
    </Button>
  );
}
