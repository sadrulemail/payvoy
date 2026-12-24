import { Fingerprint, Server, Wallet } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useMeta } from '../lib/data';
import { connectWallet, createPasskey, passkeysWork, wallet } from '../lib/keys';
import { FormError } from './forms';
import { Button, cn } from './ui';

type Method = 'passkey' | 'wallet' | 'hosted';
export type KeyProof =
  | Awaited<ReturnType<typeof createPasskey>>
  | Awaited<ReturnType<typeof connectWallet>>
  | { method: 'hosted' };

/** A name that tells one's own devices apart in a list. */
function deviceName(): string {
  const agent = navigator.userAgent;
  const system = /iPhone|iPad/.test(agent)
    ? 'iPhone or iPad'
    : /Android/.test(agent)
      ? 'Android phone'
      : /Mac OS/.test(agent)
        ? 'Mac'
        : /Windows/.test(agent)
          ? 'Windows PC'
          : 'This device';
  return system;
}

/** The key somebody approves with: made on this device, in a wallet, or kept by Payvoy. */
export function KeyChoice({
  submit,
  onProof,
  first = 'passkey',
}: {
  submit: string;
  onProof: (proof: KeyProof) => Promise<unknown>;
  first?: Method;
}) {
  const hosted = useMeta().data?.hostedKeys ?? false;
  const [method, setMethod] = useState<Method>(first);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const options: { id: Method; icon: typeof Wallet; title: string; text: ReactNode; off?: string | null }[] =
    [
      {
        id: 'passkey',
        icon: Fingerprint,
        title: 'Passkey on this device',
        text: 'Approve with your fingerprint, face or PIN. The key never leaves the device, and the chain checks it directly.',
        off: passkeysWork() ? null : 'This browser, or this address, cannot use passkeys.',
      },
      {
        id: 'wallet',
        icon: Wallet,
        title: 'Browser wallet',
        text: 'Approve in a wallet you already have, also with a hardware key. Signing costs nothing.',
        off: wallet() ? null : 'No wallet was found in this browser.',
      },
      ...(hosted
        ? [
            {
              id: 'hosted' as const,
              icon: Server,
              title: 'Kept by Payvoy',
              text: 'Approve with one click. Quick for trying things out, but you trust this server with your key.',
            },
          ]
        : []),
    ];
  const chosen = options.find((option) => option.id === method);

  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      const label = method === 'wallet' ? 'Browser wallet' : deviceName();
      await onProof(
        method === 'passkey'
          ? await createPasskey(label)
          : method === 'wallet'
            ? await connectWallet(label)
            : { method: 'hosted' },
      );
    } catch (problem) {
      setError(problem);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <fieldset className="space-y-2">
        <legend className="sr-only">How you approve</legend>
        {options.map(({ id, icon: Icon, title, text, off }) => (
          <label
            key={id}
            className={cn(
              'flex gap-4 rounded-md border border-line p-4 has-checked:border-ink has-checked:bg-sunken/60 has-focus-visible:outline-2',
              off ? 'opacity-60' : 'cursor-pointer hover:border-muted',
            )}
          >
            <input
              type="radio"
              name="key"
              className="sr-only"
              checked={method === id}
              disabled={!!off}
              onChange={() => setMethod(id)}
            />
            <Icon className="mt-0.5 size-6 shrink-0" aria-hidden />
            <span className="min-w-0">
              <span className="block font-semibold">{title}</span>
              <span className="block text-sm text-muted">{off ?? text}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <FormError error={error} />
      <Button size="lg" onClick={() => void go()} loading={busy} disabled={!chosen || !!chosen.off}>
        {submit}
      </Button>
    </div>
  );
}
