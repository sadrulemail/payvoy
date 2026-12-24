/** Codes and messages of a server that is still starting, restarting, or not reachable yet. */
const NOT_READY = [
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  '57P03', // PostgreSQL: cannot connect now (starting up or recovering)
  'fetch failed',
  'HTTP request failed',
];

export function isNotReady(error: unknown): boolean {
  const { code, name, message, cause } = (error ?? {}) as Record<string, unknown>;
  if (NOT_READY.some((sign) => code === sign || String(message).includes(sign))) return true;
  return name === 'TimeoutError' || (cause !== undefined && isNotReady(cause));
}

/**
 * Repeats `attempt` while the other side is still starting. After a reboot every container starts at once, so
 * the database and the chain may need a moment longer than the API. Any other error is thrown at once.
 */
export async function whenReady<T>(
  what: string,
  attempt: () => Promise<T>,
  options: { log?: (message: string) => void; timeoutMs?: number; intervalMs?: number } = {},
): Promise<T> {
  const deadline = Date.now() + (options.timeoutMs ?? 60_000);
  for (let tries = 1; ; tries += 1) {
    try {
      return await attempt();
    } catch (error) {
      if (!isNotReady(error) || Date.now() > deadline) throw error;
      if (tries === 1) options.log?.(`Waiting for ${what} to accept connections`);
      await new Promise((resolve) => setTimeout(resolve, options.intervalMs ?? 1000));
    }
  }
}
