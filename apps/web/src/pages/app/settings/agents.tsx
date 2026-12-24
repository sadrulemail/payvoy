import type { Agent, AgentDetail, Agents as AgentList, NewAgent } from '@payvoy/api/contract';
import { formatMoney, type Currency } from '@payvoy/core';
import { Bot, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Code } from '../../../components/code';
import { FormDialog, MoneyField } from '../../../components/forms';
import { OrderAmounts } from '../../../components/lists';
import { Address, Money } from '../../../components/money';
import {
  Badge,
  Button,
  Dialog,
  Empty,
  Facts,
  Field,
  Input,
  LinkButton,
  Load,
  Notice,
  Panel,
  Select,
  Table,
  Textarea,
} from '../../../components/ui';
import { api } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { useApi } from '../../../lib/data';
import { formatDate, formatDateTime, formatDeadline, plural, today } from '../../../lib/format';

const STATES = {
  active: { label: 'Can pay', tone: 'ok' },
  pending: { label: 'Waits for approval', tone: 'warn' },
  ended: { label: 'Ended', tone: 'plain' },
} as const;

/** Programs that may pay by themselves, within limits the contract keeps. */
export function Agents() {
  const { isAdmin } = useAuth();
  const agents = useApi<AgentList>('/v1/agents', { refetchMs: 30_000 });
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<NewAgent | null>(null);
  const [ending, setEnding] = useState<Agent | null>(null);
  return (
    <>
      <Panel
        title="Agents"
        description="A program or an AI assistant that pays small, regular bills for you. Its limits are written into the account’s contract: whatever the program is told or tricked into, it cannot spend more, and it can only pay payees you already know."
        actions={
          isAdmin && (
            <Button size="sm" onClick={() => setCreating(true)}>
              <Plus className="size-4" aria-hidden /> New agent
            </Button>
          )
        }
      >
        <Load query={agents}>
          {(rows) =>
            rows.length ? (
              <ul className="divide-y divide-line border-y border-line">
                {rows.map((agent) => (
                  <AgentEntry
                    key={agent.id}
                    agent={agent}
                    onEnd={isAdmin ? () => setEnding(agent) : undefined}
                  />
                ))}
              </ul>
            ) : (
              <Empty title="No agents yet">
                One could, for example, pay courier bills up to 600 EUR as soon as a parcel arrived.
              </Empty>
            )
          }
        </Load>
      </Panel>
      {creating && <NewAgentDialog onClose={() => setCreating(false)} onCreated={setCreated} />}
      {created && <Created agent={created} onClose={() => setCreated(null)} />}
      {ending && <EndDialog agent={ending} onClose={() => setEnding(null)} />}
    </>
  );
}

const period = (days: number) => (days === 1 ? 'a day' : days === 7 ? 'a week' : `in ${days} days`);

function AgentEntry({ agent, onEnd }: { agent: Agent; onEnd: (() => void) | undefined }) {
  const [open, setOpen] = useState(false);
  const used = agent.perPeriod ? Math.min(agent.spent / agent.perPeriod, 1) : 0;
  return (
    <li className="py-5">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
        <Bot className="mt-0.5 size-6 shrink-0" aria-hidden />
        <div className="min-w-0 flex-1 basis-72">
          <p className="flex flex-wrap items-center gap-2 font-semibold">
            {agent.name}
            <Badge tone={STATES[agent.status].tone}>{STATES[agent.status].label}</Badge>
          </p>
          <p className="max-w-[60ch] text-sm text-muted">{agent.purpose}</p>
        </div>
        <div className="flex gap-1">
          <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? 'Close' : 'Payments'}
          </Button>
          {onEnd && agent.status !== 'ended' && (
            <Button size="sm" variant="ghost" onClick={onEnd}>
              End
            </Button>
          )}
        </div>
      </div>
      {agent.status !== 'ended' && (
        <div className="mt-4 max-w-xl sm:pl-10">
          <div
            role="meter"
            aria-label="Spent of the limit"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(used * 100)}
            className="h-2 overflow-hidden rounded-full bg-sunken"
          >
            <div className="h-full rounded-full bg-ink" style={{ width: `${used * 100}%` }} />
          </div>
          <p className="mt-2 text-sm">
            <Money micro={agent.left} currency={agent.currency} className="font-semibold" /> left of{' '}
            {formatMoney(agent.perPeriod, agent.currency)} {period(agent.periodDays)}
            {agent.periodEndsAt && agent.spent > 0 && (
              <span className="text-muted">, full again on {formatDateTime(agent.periodEndsAt)}</span>
            )}
          </p>
          <p className="text-sm text-muted">
            At most {formatMoney(agent.perPayment, agent.currency)} per payment, until{' '}
            {formatDeadline(agent.expiresAt)}
          </p>
        </div>
      )}
      {open && <AgentPayments id={agent.id} />}
    </li>
  );
}

function AgentPayments({ id }: { id: string }) {
  const detail = useApi<AgentDetail>(`/v1/agents/${id}`);
  return (
    <div className="mt-5 sm:pl-10">
      <Load query={detail}>
        {(data) => (
          <div className="space-y-4">
            <Facts
              items={[
                ['Its address', <Address value={data.address} />],
                ['Since', formatDate(data.createdAt)],
                data.pendingOrderId && [
                  'Open order',
                  <Link to={`/app/approvals/${data.pendingOrderId}`} className="prose-link">
                    Waits for approval
                  </Link>,
                ],
              ]}
            />
            {data.activity.length ? (
              <Table caption="What the agent did" head={['Date', 'What', '>Amount']}>
                {data.activity.map((order) => (
                  <tr key={order.id}>
                    <td className="whitespace-nowrap">{formatDate(order.createdAt)}</td>
                    <td>
                      <Link to={`/app/approvals/${order.id}`} className="font-medium hover:underline">
                        {order.title}
                      </Link>
                      {order.note && <span className="block text-muted">{order.note}</span>}
                    </td>
                    <td className="text-right">
                      <OrderAmounts order={order} />
                    </td>
                  </tr>
                ))}
              </Table>
            ) : (
              <p className="text-sm text-muted">It has not paid anything yet.</p>
            )}
          </div>
        )}
      </Load>
    </div>
  );
}

const PERIODS = [
  [1, 'Day'],
  [7, 'Week'],
  [30, '30 days'],
] as const;

function NewAgentDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (agent: NewAgent) => void;
}) {
  const { user } = useAuth();
  const [currency, setCurrency] = useState<Currency>(user?.organization.country === 'US' ? 'USD' : 'EUR');
  const [perPayment, setPerPayment] = useState<number | null>(null);
  const [perPeriod, setPerPeriod] = useState<number | null>(null);
  const [periodDays, setPeriodDays] = useState(7);
  return (
    <FormDialog
      open
      onClose={onClose}
      title="New agent"
      submit="Prepare the mandate"
      action={({ name, purpose, expiresOn }) =>
        api<NewAgent>('/v1/agents', {
          body: { name, purpose, currency, perPayment, perPeriod, periodDays, expiresOn },
        })
      }
      onDone={onCreated}
    >
      <Field label="Name">
        {(props) => (
          <Input {...props} name="name" required minLength={2} maxLength={60} placeholder="Freight desk" />
        )}
      </Field>
      <Field label="What it is for">
        {(props) => <Textarea {...props} name="purpose" rows={2} required minLength={3} maxLength={300} />}
      </Field>
      <MoneyField
        label="At most per payment"
        amount={perPayment}
        currency={currency}
        onAmount={setPerPayment}
        onCurrency={setCurrency}
      />
      <MoneyField label="At most in total" amount={perPeriod} currency={currency} onAmount={setPerPeriod} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Total counts per">
          {(props) => (
            <Select
              {...props}
              value={periodDays}
              onChange={(event) => setPeriodDays(Number(event.target.value))}
            >
              {PERIODS.map(([days, label]) => (
                <option key={days} value={days}>
                  {label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Valid until">
          {(props) => (
            <Input
              {...props}
              name="expiresOn"
              type="date"
              required
              min={today()}
              max={today(365)}
              defaultValue={today(180)}
            />
          )}
        </Field>
      </div>
      <p className="text-sm text-muted">
        Payvoy’s fee counts towards the limits. The agent starts once administrators approved the mandate.
      </p>
    </FormDialog>
  );
}

/** The key exists in readable form only in this answer. */
function Created({ agent: { agent, order, key }, onClose }: { agent: NewAgent; onClose: () => void }) {
  return (
    <Dialog open onClose={onClose} title={`${agent.name}: its key`} wide>
      <div className="space-y-4">
        <Notice tone="warn" title="Copy the key now, it is not shown again">
          Give it to the program and to nobody else. If it gets lost, end the agent: that stops the key at
          once.
        </Notice>
        <Code title="API key">{key}</Code>
        <Code title="For an assistant that speaks MCP">
          {JSON.stringify(
            {
              mcpServers: {
                payvoy: {
                  type: 'http',
                  url: `${window.location.origin}/mcp`,
                  headers: { Authorization: `Bearer ${key}` },
                },
              },
            },
            null,
            2,
          )}
        </Code>
        <div className="flex flex-wrap items-center gap-3">
          {order.status === 'awaiting_approval' && (
            <LinkButton to={`/app/approvals/${order.id}`}>Go to the approval</LinkButton>
          )}
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
          <span className="text-sm text-muted">
            {order.approvals.given} of {plural(order.approvals.needed, 'approval', 'approvals')}
          </span>
        </div>
      </div>
    </Dialog>
  );
}

function EndDialog({ agent, onClose }: { agent: Agent; onClose: () => void }) {
  const navigate = useNavigate();
  return (
    <FormDialog
      open
      onClose={onClose}
      title={`End ${agent.name}?`}
      submit="End the agent"
      danger
      action={() => api<{ order: { id: string } | null }>(`/v1/agents/${agent.id}/end`, { method: 'POST' })}
      onDone={({ order }) => {
        if (order) void navigate(`/app/approvals/${order.id}`);
      }}
    >
      <p>
        Its key stops working at once.{' '}
        {agent.status === 'active' &&
          'The mandate in the contract ends when one administrator approves that, which is the next step.'}
      </p>
    </FormDialog>
  );
}
