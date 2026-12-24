import type { ApiKeys, NewApiKey, NewWebhook, Webhooks } from '@payvoy/api/contract';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Code } from '../../../components/code';
import { FormDialog } from '../../../components/forms';
import {
  Badge,
  Button,
  Checkbox,
  cn,
  Dialog,
  Empty,
  Field,
  Folded,
  FOLDS,
  Input,
  Load,
  Notice,
  Panel,
  Table,
} from '../../../components/ui';
import { api } from '../../../lib/api';
import { useAction, useApi } from '../../../lib/data';
import { formatDate, fromNow } from '../../../lib/format';

/** Keys and messages for other programs: bookkeeping, a shop, an assistant. */
export const Connections = () => (
  <>
    <Keys />
    <Hooks />
  </>
);

const toggled = <T,>(list: T[], item: T, on: boolean) =>
  on ? [...list, item] : list.filter((entry) => entry !== item);

function Keys() {
  const keys = useApi<ApiKeys>('/v1/api-keys');
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<NewApiKey | null>(null);
  const [revoking, setRevoking] = useState<ApiKeys['apiKeys'][number] | null>(null);
  return (
    <Panel
      title="API keys"
      description={
        <>
          For your own programs. What they prepare waits for people to approve it. Only an agent’s key can
          pay, within the agent’s limits.{' '}
          <Link to="/developers" className="prose-link">
            How to connect
          </Link>
        </>
      }
      flush
      actions={
        <Button size="sm" onClick={() => setCreating(true)}>
          <Plus className="size-4" aria-hidden /> New key
        </Button>
      }
    >
      <Load query={keys}>
        {({ apiKeys, scopes }) => (
          <>
            {apiKeys.length ? (
              <Table caption="API keys" head={['Name', '~May', '~Last used', '']}>
                {apiKeys.map((key) => (
                  <tr key={key.id} className={key.status === 'revoked' ? 'text-muted' : undefined}>
                    <td className="font-medium">
                      {key.name}
                      <span className="serial block font-normal text-muted">{key.prefix}…</span>
                      <Folded>{key.scopes.map((scope) => scopes[scope]).join('. ')}.</Folded>
                    </td>
                    <td className={cn('max-w-md text-sm', FOLDS)}>
                      <ul>
                        {key.scopes.map((scope) => (
                          <li key={scope}>{scopes[scope]}</li>
                        ))}
                      </ul>
                    </td>
                    <td className={cn('whitespace-nowrap', FOLDS)}>
                      {key.lastUsedAt ? fromNow(key.lastUsedAt) : 'Never'}
                      <span className="block text-muted">
                        made {formatDate(key.createdAt)} by {key.createdBy}
                      </span>
                    </td>
                    <td className="text-right">
                      {key.status === 'revoked' ? (
                        <Badge>Revoked</Badge>
                      ) : key.agent ? (
                        <Link to="/app/settings/agents" className="text-sm hover:underline">
                          Agent
                        </Link>
                      ) : (
                        <Button size="sm" variant="ghost" onClick={() => setRevoking(key)}>
                          Revoke
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </Table>
            ) : (
              <Empty title="No keys yet" />
            )}
            {creating && <NewKey scopes={scopes} onClose={() => setCreating(false)} onCreated={setCreated} />}
          </>
        )}
      </Load>
      <Dialog open={!!created} onClose={() => setCreated(null)} title="Your new key" wide>
        {created && (
          <div className="space-y-4">
            <Notice tone="warn" title="Copy it now, it is not shown again" />
            <Code title={created.apiKey.name}>{created.key}</Code>
            <Button onClick={() => setCreated(null)}>I have copied it</Button>
          </div>
        )}
      </Dialog>
      {revoking && (
        <FormDialog
          open
          onClose={() => setRevoking(null)}
          title={`Revoke “${revoking.name}”?`}
          submit="Revoke"
          danger
          action={() => api(`/v1/api-keys/${revoking.id}`, { method: 'DELETE' })}
          done="The key no longer works."
        >
          <p>Programs that use it stop working at once. This cannot be undone.</p>
        </FormDialog>
      )}
    </Panel>
  );
}

function NewKey({
  scopes,
  onClose,
  onCreated,
}: {
  scopes: ApiKeys['scopes'];
  onClose: () => void;
  onCreated: (key: NewApiKey) => void;
}) {
  const [chosen, setChosen] = useState<string[]>(['records:read']);
  return (
    <FormDialog
      open
      onClose={onClose}
      title="New API key"
      submit="Make the key"
      action={({ name }) => {
        if (!chosen.length) throw new Error('Choose at least one right.');
        return api<NewApiKey>('/v1/api-keys', { body: { name, scopes: chosen } });
      }}
      onDone={onCreated}
    >
      <Field label="What is it for?">
        {(props) => (
          <Input {...props} name="name" required minLength={2} maxLength={80} placeholder="Bookkeeping" />
        )}
      </Field>
      <fieldset>
        <legend className="mb-1 text-sm font-medium">The program may</legend>
        {Object.entries(scopes)
          // Only an agent can send payments, and it gets its own key with its mandate.
          .filter(([scope]) => scope !== 'agent:pay')
          .map(([scope, label]) => (
            <Checkbox
              key={scope}
              label={label}
              checked={chosen.includes(scope)}
              onChange={(on) => setChosen(toggled(chosen, scope, on))}
            />
          ))}
      </fieldset>
    </FormDialog>
  );
}

const DELIVERY = {
  delivered: { label: 'Delivered', tone: 'ok' },
  pending: { label: 'Trying', tone: 'warn' },
  failed: { label: 'Failed', tone: 'stop' },
} as const;

function Hooks() {
  const hooks = useApi<Webhooks>('/v1/webhooks', { refetchMs: 20_000 });
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<NewWebhook | null>(null);
  const [removing, setRemoving] = useState<Webhooks['webhooks'][number] | null>(null);
  const test = useAction((id: string) => api<Webhooks>(`/v1/webhooks/${id}/test`, { method: 'POST' }), {
    done: 'Test message sent. The result is in the list.',
  });
  return (
    <Panel
      title="Webhooks"
      description="Payvoy tells your program as soon as something happens. Each message is signed, and repeated for about three hours if your program does not answer."
      actions={
        <Button size="sm" variant="secondary" onClick={() => setCreating(true)}>
          <Plus className="size-4" aria-hidden /> Add
        </Button>
      }
    >
      <Load query={hooks}>
        {({ events, webhooks, deliveries }) => {
          const active = webhooks.filter((hook) => hook.active);
          const label = (event: string) =>
            event === 'webhook.test' ? 'Test message' : (events[event as keyof typeof events] ?? event);
          return (
            <>
              {active.length ? (
                <ul className="divide-y divide-line border-y border-line">
                  {active.map((hook) => (
                    <li key={hook.id} className="flex flex-wrap items-start gap-x-4 gap-y-2 py-4">
                      <div className="min-w-0 flex-1 basis-72">
                        <p className="serial break-all">{hook.url}</p>
                        <p className="text-sm text-muted">{hook.events.map(label).join(' · ')}</p>
                      </div>
                      <Button
                        size="sm"
                        variant="ghost"
                        loading={test.isPending && test.variables === hook.id}
                        onClick={() => test.mutate(hook.id)}
                      >
                        Send a test
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setRemoving(hook)}>
                        Remove
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : (
                <Empty title="No webhooks yet" />
              )}
              {deliveries.length > 0 && (
                <div className="mt-6">
                  <h3 className="mb-2 font-semibold">Last messages</h3>
                  <Table caption="Last messages" head={['Sent', 'What', 'Result', '>Tries']}>
                    {deliveries.map((delivery) => {
                      const state = DELIVERY[delivery.status as keyof typeof DELIVERY] ?? DELIVERY.pending;
                      return (
                        <tr key={delivery.id}>
                          <td className="whitespace-nowrap">{fromNow(delivery.createdAt)}</td>
                          <td>{label(delivery.event)}</td>
                          <td>
                            <Badge tone={state.tone}>{state.label}</Badge>
                            {delivery.lastError && delivery.status !== 'delivered' && (
                              <span className="mt-1 block max-w-md text-sm break-words text-muted">
                                {delivery.lastError}
                              </span>
                            )}
                          </td>
                          <td className="figures text-right">{delivery.attempts}</td>
                        </tr>
                      );
                    })}
                  </Table>
                </div>
              )}
              {creating && (
                <NewHook events={events} onClose={() => setCreating(false)} onCreated={setCreated} />
              )}
            </>
          );
        }}
      </Load>
      <Dialog open={!!created} onClose={() => setCreated(null)} title="Signing secret" wide>
        {created && (
          <div className="space-y-4">
            <Notice tone="warn" title="Copy it now, it is not shown again">
              Your program needs it to check that a message really comes from Payvoy.{' '}
              <Link to="/developers#webhooks" className="prose-link">
                How to check a message
              </Link>
            </Notice>
            <Code title="Secret">{created.secret}</Code>
            <Button onClick={() => setCreated(null)}>I have copied it</Button>
          </div>
        )}
      </Dialog>
      {removing && (
        <FormDialog
          open
          onClose={() => setRemoving(null)}
          title="Remove this webhook?"
          submit="Remove"
          danger
          action={() => api(`/v1/webhooks/${removing.id}`, { method: 'DELETE' })}
          done="Removed."
        >
          <p className="serial break-all">{removing.url}</p>
        </FormDialog>
      )}
    </Panel>
  );
}

function NewHook({
  events,
  onClose,
  onCreated,
}: {
  events: Webhooks['events'];
  onClose: () => void;
  onCreated: (hook: NewWebhook) => void;
}) {
  const [chosen, setChosen] = useState<string[]>(Object.keys(events));
  return (
    <FormDialog
      open
      onClose={onClose}
      title="Add a webhook"
      submit="Add"
      action={({ url }) => {
        if (!chosen.length) throw new Error('Choose at least one event.');
        return api<NewWebhook>('/v1/webhooks', { body: { url, events: chosen } });
      }}
      onDone={onCreated}
    >
      <Field label="Address of your program">
        {(props) => (
          <Input
            {...props}
            name="url"
            type="url"
            className="serial"
            required
            placeholder="https://example.com/payvoy"
          />
        )}
      </Field>
      <fieldset>
        <legend className="mb-1 text-sm font-medium">Send a message when</legend>
        {Object.entries(events).map(([event, label]) => (
          <Checkbox
            key={event}
            label={label}
            checked={chosen.includes(event)}
            onChange={(on) => setChosen(toggled(chosen, event, on))}
          />
        ))}
      </fieldset>
    </FormDialog>
  );
}
