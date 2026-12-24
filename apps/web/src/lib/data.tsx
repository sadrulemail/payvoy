import type { Meta } from '@payvoy/api/contract';
import type { Lookup } from '@payvoy/core';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, use, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, ApiError, errorMessage } from './api';

/** Reads a path of the API. The path is the cache key, so every page that shows the same thing shares it. */
export function useApi<T>(
  path: string | null,
  options: {
    refetchMs?: number | ((data: T | undefined) => number | false);
    /** Shows the last answer until the next one is there: for searches and filters. */
    keep?: boolean;
  } = {},
) {
  const { refetchMs, keep } = options;
  return useQuery({
    queryKey: ['api', path],
    queryFn: ({ signal }) => api<T>(path!, { signal }),
    enabled: path !== null,
    refetchInterval:
      typeof refetchMs === 'function' ? (query) => refetchMs(query.state.data) : (refetchMs ?? false),
    ...(keep ? { placeholderData: keepPreviousData } : {}),
  });
}

/**
 * Asks the server "what if": a preview that changes nothing. `null` means there is nothing to ask yet. The last answer
 * stays on screen until the next one arrives, so figures do not flicker while somebody types.
 */
export function usePreview<T>(path: string, body: object | null) {
  return useQuery({
    queryKey: ['api', path, body],
    queryFn: ({ signal }) => api<T>(path, { body, signal }),
    enabled: body !== null,
    placeholderData: (last) => (body === null ? undefined : last),
    retry: false,
  });
}

/** Network, coins and fees. They change only when the server is set up anew. */
export const useMeta = () =>
  useQuery({ queryKey: ['meta'], queryFn: () => api<Meta>('/v1/meta'), staleTime: Infinity });

/** Turns the coin addresses in a signed order into currency codes, and known addresses into names. */
export function useLookup(names: Record<string, string> = {}): Lookup {
  const meta = useMeta().data;
  return useMemo(() => {
    const coins = new Map(meta?.coins.map((coin) => [coin.address.toLowerCase(), coin.currency]));
    return {
      coin: (token) => coins.get(token.toLowerCase() as never) ?? 'an unknown coin',
      name: (address) => names[address.toLowerCase()] ?? null,
    };
  }, [meta, names]);
}

/** The value, once it has not changed for a moment: for questions to the server while somebody types. */
export function useSettled<T>(value: T, ms = 350): T {
  const [settled, setSettled] = useState(value);
  const text = JSON.stringify(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(JSON.parse(text ?? 'null') as T), ms);
    return () => clearTimeout(timer);
  }, [text, ms]);
  return settled;
}

/** The current time, renewed on a timer. */
export function useNow(everyMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}

interface Toast {
  id: number;
  text: string;
  tone: 'ok' | 'stop';
}
const ToastContext = createContext<((text: string, tone?: Toast['tone']) => void) | null>(null);
let nextToast = 1;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const show = useCallback((text: string, tone: Toast['tone'] = 'ok') => {
    const id = nextToast++;
    setToasts((current) => [...current.slice(-2), { id, text, tone }]);
    setTimeout(() => setToasts((current) => current.filter((toast) => toast.id !== id)), 6000);
  }, []);
  return (
    <ToastContext value={show}>
      {children}
      <div
        aria-live="polite"
        className="no-print pointer-events-none fixed inset-x-4 bottom-4 z-50 flex flex-col items-center gap-2 sm:left-auto sm:right-6 sm:items-end"
      >
        {toasts.map((toast) => (
          <p
            key={toast.id}
            className={`rise max-w-md rounded-md px-4 py-3 text-sm font-medium shadow-lg ${
              toast.tone === 'ok' ? 'bg-ink text-paper' : 'bg-stop text-surface'
            }`}
          >
            {toast.text}
          </p>
        ))}
      </div>
    </ToastContext>
  );
}

export function useToast() {
  const show = use(ToastContext);
  if (!show) throw new Error('useToast must be used inside ToastProvider');
  return show;
}

/** Sends a change and refreshes what is on screen. `done` is the confirmation. */
export function useAction<Input = void, Output = unknown>(
  run: (input: Input) => Promise<Output>,
  options: {
    done?: string | ((output: Output, input: Input) => string | null) | undefined;
    onDone?: ((output: Output, input: Input) => void) | undefined;
    /** The page shows the error itself. */
    quiet?: boolean;
  } = {},
) {
  const client = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: run,
    onSuccess: async (output, input) => {
      await client.invalidateQueries({ queryKey: ['api'] });
      const text = typeof options.done === 'function' ? options.done(output, input) : options.done;
      if (text) toast(text);
      options.onDone?.(output, input);
    },
    onError: (error) => {
      // Something may have changed on the server, for example an order somebody else has just approved.
      if (error instanceof ApiError && error.status === 409)
        void client.invalidateQueries({ queryKey: ['api'] });
      if (!options.quiet) toast(errorMessage(error), 'stop');
    },
  });
}

export function useTheme() {
  const [theme, setTheme] = useState(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
  return useMemo(
    () => ({
      theme,
      toggle() {
        const next = theme === 'dark' ? 'light' : 'dark';
        document.documentElement.dataset.theme = next;
        try {
          localStorage.setItem('payvoy.theme', next);
        } catch {
          // Storage is blocked: the choice lasts until the page is closed.
        }
        setTheme(next);
      },
    }),
    [theme],
  );
}
