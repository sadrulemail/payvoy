import { Check, Loader2, TriangleAlert, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn, Notice } from './ui';

/** Marks a line in a list when the checks found something that a person should read before acting. */
export const LookClosely = ({ found }: { found: string[] }) =>
  found.length > 0 && (
    <span className="mt-1 flex items-center gap-1.5 text-on-brand-soft">
      <TriangleAlert className="size-4 shrink-0" aria-hidden /> Look at this one closely
    </span>
  );

/** The same on the page itself, with everything that was found. */
export const Found = ({ texts }: { texts: string[] }) =>
  texts.length > 0 && (
    <Notice tone="warn" className="mb-6" title="Look at this one closely">
      {texts.map((text) => (
        <p key={text}>{text}</p>
      ))}
    </Notice>
  );

export interface CheckItem {
  /** `null` while it is still being worked out. */
  ok: boolean | null;
  title: ReactNode;
  note?: ReactNode;
  /** What to say instead when it came out wrong. */
  wrong: { title: ReactNode; note?: ReactNode };
}

/** What was checked and how it came out, one line each. */
export const CheckList = ({ items, className }: { items: CheckItem[]; className?: string }) => (
  <ul className={cn('divide-y divide-line border-y border-line', className)}>
    {items.map(({ ok, wrong, ...right }, index) => {
      const { title, note } = ok === false ? wrong : right;
      return (
        <li key={index} className="flex gap-3 py-3">
          <span
            className={cn(
              'mt-0.5 grid size-5 shrink-0 place-items-center rounded-full',
              ok === null ? 'text-muted' : ok ? 'bg-ok text-surface' : 'bg-stop text-surface',
            )}
          >
            {ok === null ? (
              <Loader2 className="size-4 animate-spin" aria-label="Checking" />
            ) : ok ? (
              <Check className="size-3.5" aria-label="Correct" />
            ) : (
              <X className="size-3.5" aria-label="Wrong" />
            )}
          </span>
          <div className="min-w-0">
            <p className="font-medium">{title}</p>
            {note && <div className="text-sm break-words text-muted">{note}</div>}
          </div>
        </li>
      );
    })}
  </ul>
);
