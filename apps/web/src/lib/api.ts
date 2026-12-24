import { toHex } from '@payvoy/core';

const SESSION_KEY = 'payvoy.session';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: unknown = null,
  ) {
    super(message);
  }
}

export function storedToken(): string | null {
  try {
    return localStorage.getItem(SESSION_KEY);
  } catch {
    return null;
  }
}

export function storeToken(token: string | null): void {
  if (token) localStorage.setItem(SESSION_KEY, token);
  else localStorage.removeItem(SESSION_KEY);
}

let onUnauthorized: (() => void) | null = null;
let renewing = false;

/** Called when the API says the session ended, so the app can return to the sign-in page. */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  onUnauthorized = handler;
}

const authorization = (): Record<string, string> => {
  const token = storedToken();
  return token ? { authorization: `Bearer ${token}` } : {};
};

/** The error the API describes, or a plain one when something in between answered instead. */
function problem(status: number, text: string): ApiError {
  let error: { code?: string; message?: string; details?: unknown } | undefined;
  try {
    error = (JSON.parse(text) as { error?: typeof error }).error;
  } catch {
    // A proxy answered with an HTML error page.
  }
  return new ApiError(
    status,
    error?.code ?? 'ERROR',
    error?.message ?? `The server answered with an error (${status}).`,
    error?.details ?? null,
  );
}

async function send(path: string, init: RequestInit): Promise<Response> {
  const token = storedToken();
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error;
    throw new ApiError(0, 'NETWORK', 'The server could not be reached. Check your connection and try again.');
  }
  if (response.ok) return response;
  // A late answer to an older session says nothing about the one in use now.
  if (response.status === 401 && token && token === storedToken() && !renewing) onUnauthorized?.();
  throw problem(response.status, await response.text());
}

export async function api<T>(
  path: string,
  options: { method?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const { body, signal } = options;
  const response = await send(path, {
    method: options.method ?? (body === undefined ? 'GET' : 'POST'),
    headers: {
      accept: 'application/json',
      ...authorization(),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    ...(signal ? { signal } : {}),
  });
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

/** For the calls that end every session and answer with a new one. Requests still under way must not sign anybody out. */
export async function renewSession<T extends { token: string }>(path: string, body: unknown): Promise<T> {
  renewing = true;
  try {
    const answer = await api<T>(path, { body });
    storeToken(answer.token);
    return answer;
  } finally {
    renewing = false;
  }
}

/**
 * Downloads a file. It needs the session token, so a plain link would not work. With a fingerprint, the browser first
 * checks that this is the file it was made from.
 */
export async function download(path: string, name: string, sha256?: string): Promise<void> {
  const response = await send(path, { headers: authorization() });
  const blob = await response.blob();
  if (sha256 && globalThis.crypto?.subtle) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
    if (toHex(digest).slice(2) !== sha256) {
      throw new Error(
        'This is not the file that was handed in: its fingerprint is different. It was not saved.',
      );
    }
  }
  saveBlob(blob, name);
}

export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const saveJson = (value: unknown, name: string) =>
  saveBlob(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }), name);

export const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : 'Something went wrong. Try again.';

/** What the API said about single fields of a form. */
export function fieldErrors(error: unknown): { field: string; message: string }[] {
  const details = error instanceof ApiError ? error.details : null;
  return Array.isArray(details) ? (details as { field: string; message: string }[]) : [];
}

/** `/v1/orders?status=open`: leaves out what is empty. */
export function withQuery(path: string, query: Record<string, string | number | null | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== null && value !== undefined && value !== '') params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `${path}?${text}` : path;
}
