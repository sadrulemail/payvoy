import { FileUp, Paperclip, X } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { fileSize } from '../lib/format';
import { cn } from './ui';

/** Picks a file, by click or by dropping it here, and hands over its text. */
export function FileDrop({
  label,
  hint,
  accept,
  onText,
}: {
  label: string;
  hint?: ReactNode;
  accept: string;
  onText: (text: string, name: string) => void;
}) {
  const id = useId();
  const [over, setOver] = useState(false);
  const [name, setName] = useState<string | null>(null);
  const take = async (file: File | undefined) => {
    if (!file) return;
    setName(file.name);
    onText(await file.text(), file.name);
  };
  return (
    <div>
      <label
        htmlFor={id}
        onDragOver={(event) => {
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => {
          event.preventDefault();
          setOver(false);
          void take(event.dataTransfer.files[0]);
        }}
        className={cn(
          'flex cursor-pointer items-center gap-4 rounded-md border border-dashed px-5 py-6 hover:border-ink has-focus-visible:outline-2',
          over ? 'border-ink bg-sunken' : 'border-muted',
        )}
      >
        <FileUp className="size-6 shrink-0" aria-hidden />
        <span>
          <span className="block font-semibold">{name ?? label}</span>
          <span className="block text-sm text-muted">
            {name ? 'Pick another file' : 'Click, or drop the file here'}
          </span>
        </span>
        <input
          id={id}
          type="file"
          accept={accept}
          className="sr-only"
          onChange={(event) => {
            void take(event.target.files?.[0]);
            // The same file again, after it was corrected, should count as a change.
            event.target.value = '';
          }}
        />
      </label>
      {hint && <p className="mt-2 text-sm text-muted">{hint}</p>}
    </div>
  );
}

export interface Attachment {
  name: string;
  type: string;
  size: number;
  /** Base64, the way the API takes files. */
  content: string;
}
const MAX_FILES = 5;
const MAX_BYTES = 3 * 1024 * 1024;

const toBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

/** Papers to hand in: photos, reports, delivery notes. */
export function Attachments({
  files,
  onChange,
}: {
  files: Attachment[];
  onChange: (files: Attachment[]) => void;
}) {
  const id = useId();
  const [problem, setProblem] = useState<string | null>(null);
  const take = async (picked: File[]) => {
    const wrong = picked.find((file) => !file.size || file.size > MAX_BYTES);
    if (wrong) return setProblem(`${wrong.name} is empty or larger than ${fileSize(MAX_BYTES)}.`);
    if (files.length + picked.length > MAX_FILES) return setProblem(`Up to ${MAX_FILES} files.`);
    setProblem(null);
    const added = await Promise.all(
      picked.map(async (file) => ({
        name: file.name.slice(-120),
        type: file.type || 'application/octet-stream',
        size: file.size,
        content: await toBase64(file),
      })),
    );
    onChange([...files, ...added]);
  };
  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-3">
        <label
          htmlFor={id}
          className="inline-flex cursor-pointer items-center gap-2 text-sm font-semibold hover:underline has-focus-visible:outline-2"
        >
          <Paperclip className="size-4" aria-hidden /> Add files
          <input
            id={id}
            type="file"
            multiple
            className="sr-only"
            onChange={(event) => {
              void take([...(event.target.files ?? [])]);
              event.target.value = '';
            }}
          />
        </label>
        <span className="text-sm text-muted">
          Up to {MAX_FILES}, {fileSize(MAX_BYTES)} each
        </span>
      </div>
      {files.length > 0 && (
        <ul className="mt-2 space-y-1">
          {files.map((file, index) => (
            <li key={index} className="flex items-center gap-2 text-sm">
              <span className="min-w-0 truncate">{file.name}</span>
              <span className="shrink-0 text-muted">{fileSize(file.size)}</span>
              <button
                type="button"
                className="ml-auto shrink-0 rounded p-1 hover:bg-sunken"
                aria-label={`Remove ${file.name}`}
                onClick={() => onChange(files.filter((_, position) => position !== index))}
              >
                <X className="size-4" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      {problem && (
        <p role="alert" className="mt-2 text-sm font-medium text-stop">
          {problem}
        </p>
      )}
    </div>
  );
}

/** Files to try an import with. */
export const Samples = ({ files }: { files: [string, string][] }) => (
  <>
    No file at hand? Save a sample:{' '}
    {files.map(([file, label], index) => (
      <span key={file}>
        {index > 0 && ', '}
        <a href={`/samples/${file}`} download className="prose-link">
          {label}
        </a>
      </span>
    ))}
    .
  </>
);
