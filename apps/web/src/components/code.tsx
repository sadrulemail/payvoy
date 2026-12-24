import { CopyButton } from './ui';

/** Something to copy: a command, a request, a file. */
export const Code = ({ title, children }: { title: string; children: string }) => (
  <figure className="min-w-0 overflow-hidden rounded-lg border border-line bg-surface">
    <figcaption className="flex items-center justify-between gap-4 border-b border-line py-2 pr-2 pl-4 text-sm font-semibold">
      {title}
      <CopyButton value={children} variant="ghost" />
    </figcaption>
    <pre className="overflow-x-auto p-4 font-mono text-[0.8125rem] leading-6">{children}</pre>
  </figure>
);
