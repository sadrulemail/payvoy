import { API_SCOPES, WEBHOOK_EVENTS, type ApiScope } from '@payvoy/core';
import { ExternalLink } from 'lucide-react';
import type { ReactNode } from 'react';
import { Code } from '../../components/code';
import { Address } from '../../components/money';
import { buttonClass, Heading, Table } from '../../components/ui';
import { useMeta } from '../../lib/data';

const Part = ({
  id,
  title,
  text,
  children,
}: {
  id: string;
  title: string;
  text: ReactNode;
  children: ReactNode;
}) => (
  <section
    id={id}
    className="grid scroll-mt-6 gap-x-14 gap-y-6 border-t border-line py-12 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]"
  >
    <div className="min-w-0">
      <h2 className="head text-2xl">{title}</h2>
      <div className="mt-3 max-w-[56ch] space-y-3 text-muted">{text}</div>
    </div>
    <div className="min-w-0 space-y-5">{children}</div>
  </section>
);

const TOOLS: [string, string, ApiScope | null][] = [
  ['check_receipt', 'Checks a receipt against the contract', null],
  ['get_invoice_to_pay', 'Reads the invoice behind a payment link', null],
  ['get_rates', 'Reference rates', null],
  ['preview_conversion', 'What a conversion would give now', null],
  ['get_balances', 'Balances of the account', 'records:read'],
  ['list_entries', 'Money in and out', 'records:read'],
  ['list_payees', 'The address book', 'records:read'],
  ['list_unpaid_bills', 'Bills that wait to be paid', 'records:read'],
  ['list_invoices', 'Invoices and who has paid', 'records:read'],
  ['get_order', 'How far an order is, and who approved it', 'records:read'],
  ['issue_invoice', 'Writes and issues an invoice', 'invoices:write'],
  ['preview_payment', 'Cost, fee, warnings and approvals of a payment', 'payments:draft'],
  ['prepare_payment', 'Prepares a payment that people then approve', 'payments:draft'],
  ['get_mandate', 'What the agent may still spend', 'agent:pay'],
  ['pay_within_mandate', 'Pays at once, inside the mandate', 'agent:pay'],
];

const CONTRACTS: Record<string, string> = {
  settlement: 'Payments, invoices and receipts',
  escrow: 'Escrow',
  fx: 'Currency exchange',
  factory: 'Company accounts',
  screening: 'Block list',
  anchor: 'Public record',
};

export default function DevelopersPage() {
  const meta = useMeta().data;
  const { origin } = window.location;
  const chainId = meta?.network.chainId ?? 31337;
  const settlement = meta?.contracts.settlement ?? '0x…';
  return (
    <div className="mx-auto max-w-6xl px-5 py-12 sm:py-16">
      <Heading className="text-4xl sm:text-5xl">Connect your software</Heading>
      <p className="mt-4 max-w-[60ch] text-lg text-muted">
        Programs can read your books, write invoices, and prepare payments and pay runs. Approving stays with
        people, or with an agent inside the limits people gave it.
      </p>
      <a href="/docs" className={buttonClass('primary', 'lg', 'mt-7')}>
        Open the API reference <ExternalLink className="size-4" aria-hidden />
      </a>

      <div className="mt-14">
        <Part
          id="api"
          title="API"
          text={
            <>
              <p>
                JSON over HTTPS. Create a key under Settings, with only the rights it needs, and send it as a
                bearer token. Amounts are whole numbers in millionths: 250 EUR is{' '}
                <code className="serial">250000000</code>.
              </p>
              <p>
                A payment prepared this way waits for approval like any other. With an{' '}
                <code className="serial">Idempotency-Key</code>, a request that is sent twice is carried out
                once.
              </p>
            </>
          }
        >
          <Code title="Prepare a payment">{`curl ${origin}/v1/payments \\
  -H "Authorization: Bearer $PAYVOY_KEY" \\
  -H "Idempotency-Key: order-4711" \\
  -H "Content-Type: application/json" \\
  -d '{
    "payeeId": "8d5a0e5e-…",
    "amount": 250000000,
    "currency": "EUR",
    "remittance": "Order 4711"
  }'`}</Code>
        </Part>

        <Part
          id="mcp"
          title="Agents, over MCP"
          text={
            <>
              <p>
                Payvoy is an MCP server. An assistant with a key can read the books, write invoices and
                prepare payments. With a mandate, it can also pay: the account’s contract checks every limit,
                so nothing the agent is told or tricked into can go beyond them.
              </p>
              <p>
                Four of the tools need no key at all. The ones that write take a{' '}
                <code className="serial">requestId</code>, and paying requires it: an agent that lost the
                answer can ask again without paying twice.
              </p>
            </>
          }
        >
          <Code title="Settings of an MCP client">{`{
  "mcpServers": {
    "payvoy": {
      "type": "http",
      "url": "${origin}/mcp",
      "headers": { "Authorization": "Bearer pvk_…" }
    }
  }
}`}</Code>
          <div className="rounded-lg border border-line bg-surface">
            <Table caption="Tools of the MCP server" head={['Tool', 'What it does', 'Right']}>
              {TOOLS.map(([name, what, scope]) => (
                <tr key={name}>
                  <td className="serial whitespace-nowrap">{name}</td>
                  <td>{what}</td>
                  <td className="serial whitespace-nowrap text-muted">{scope ?? 'none'}</td>
                </tr>
              ))}
            </Table>
          </div>
        </Part>

        <Part
          id="x402"
          title="Paying over HTTP, with x402"
          text={
            <>
              <p>
                Every invoice has an address for programs. Ask for it, and the answer is{' '}
                <code className="serial">402 Payment Required</code> with the price. Sign a transfer to the
                address it names, ask again, and the receipts come back.
              </p>
              <p>
                Version 2 of the protocol, scheme <code className="serial">exact</code>. Payvoy pays the
                network fee.
              </p>
            </>
          }
        >
          <Code title="The conversation">{`GET /v1/x402/invoices/vF5z0HWH…

402 Payment Required
PAYMENT-REQUIRED: eyJ4NDAyVmVyc2lvbiI6Mi…
  → 480.00 EUR, to 0x6f4b…fba2, on eip155:${chainId}

GET /v1/x402/invoices/vF5z0HWH…
PAYMENT-SIGNATURE: eyJ4NDAyVmVyc2lvbiI6Mi…

200 OK
PAYMENT-RESPONSE: eyJzdWNjZXNzIjp0cnVlLC…`}</Code>
        </Part>

        <Part
          id="webhooks"
          title="Webhooks"
          text={
            <>
              <p>
                Payvoy calls your address when something happens. If you do not answer, it tries up to seven
                more times over three hours. Check the signature before you believe a call, and refuse old
                timestamps.
              </p>
              <ul className="space-y-1">
                {Object.entries(WEBHOOK_EVENTS).map(([event, text]) => (
                  <li key={event}>
                    <code className="serial text-ink">{event}</code>
                    <br />
                    {text}
                  </li>
                ))}
              </ul>
            </>
          }
        >
          <Code title="Checking a call, in Node.js">{`import { createHmac, timingSafeEqual } from 'node:crypto';

export function isFromPayvoy(secret, header, rawBody) {
  const { t, v1 } = Object.fromEntries(
    header.split(',').map((part) => part.split('=')),
  );
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const expected = createHmac('sha256', secret)
    .update(\`\${t}.\${rawBody}\`)
    .digest();
  const given = Buffer.from(v1, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}`}</Code>
        </Part>

        <Part
          id="contracts"
          title="Contracts"
          text={
            <>
              <p>
                Nothing here depends on this website. Ask the contracts directly: a receipt number that the
                settlement contract knows was issued when the money moved.
              </p>
              <p>
                Each account also publishes an ERC-7730 file, so wallets can show in words what an order does.
              </p>
            </>
          }
        >
          <Code title="Check a receipt without Payvoy">{`cast call ${settlement} \\
  "receiptBlock(bytes32)(uint64)" 0x<receipt number> \\
  --rpc-url <a node of chain ${chainId}>`}</Code>
          {meta && (
            <div className="rounded-lg border border-line bg-surface">
              <Table caption="Addresses of the contracts" head={['Contract', 'Address']}>
                {[
                  ...Object.entries(CONTRACTS).map(([key, name]) => [
                    name,
                    meta.contracts[key as keyof typeof meta.contracts],
                  ]),
                  ...meta.coins.map((coin) => [`${coin.symbol}, ${coin.currencyName}`, coin.address]),
                ].map(([name, value]) => (
                  <tr key={value}>
                    <td>{name}</td>
                    <td>
                      <Address value={value} full />
                    </td>
                  </tr>
                ))}
              </Table>
            </div>
          )}
        </Part>

        <Part
          id="scopes"
          title="Rights of a key"
          text={<p>A key has only what you tick. None of them can approve anything or change settings.</p>}
        >
          <div className="rounded-lg border border-line bg-surface">
            <Table caption="Rights of an API key" head={['Right', 'What it allows']}>
              {Object.entries(API_SCOPES).map(([scope, text]) => (
                <tr key={scope}>
                  <td className="serial whitespace-nowrap">{scope}</td>
                  <td>{text}</td>
                </tr>
              ))}
            </Table>
          </div>
        </Part>
      </div>
    </div>
  );
}
