import { cn } from './ui';

/** A postmark with a tick in it: paid, and stamped. */
export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-2', className)}>
      <svg viewBox="0 0 38 26" className="h-6.5 w-9.5" aria-hidden>
        <circle cx="13" cy="13" r="11.2" fill="var(--brand)" />
        <path
          d="M8 13.5l3.6 3.6L18 9.8"
          fill="none"
          stroke="#1f1a2e"
          strokeWidth="2.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M27 6.8q2.3 -2.1 4.6 0t4.6 0M27.6 13q2.2 -2.1 4.4 0t4.4 0M27 19.2q2.3 -2.1 4.6 0t4.6 0"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinecap="round"
        />
      </svg>
      <span className="text-[1.375rem] leading-none font-bold tracking-[-0.03em]">Payvoy</span>
    </span>
  );
}
