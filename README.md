# Payvoy

**Pay companies and people in other countries, with approvals that the contract itself checks.** Payvoy is a workspace
for business payments in stablecoins: supplier bills, payroll, escrow with milestones, currency exchange, invoices and
receipts. A company's money sits in a smart account of its own. Payvoy prepares the payments and sends the transactions;
the account pays only what enough of the company's own people have signed.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/home-dark.png" />
  <img src="docs/screenshots/home.png" alt="Home page of Payvoy after a payment: euros left an account in Dublin, pesos arrived in Oaxaca, and the receipt carries a violet postmark with date and block number" />
</picture>

It is made for:

| Who                           | What they do here                                                                                                |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| **Companies that pay abroad** | Enter or import bills, approve them, pay in the supplier's currency, run payroll for people in several countries |
| **Suppliers**                 | Send invoices with a pay address of their own, deliver under escrow, turn what comes in into their own currency  |
| **Contractors, employees**    | Get paid in their currency, read their payslip, prove a payment without showing anybody else's                   |
| **Arbiters**                  | Read both sides of a dispute and sign a split                                                                    |
| **Liquidity providers**       | Quote exchange rates and settle against them                                                                     |
| **Programs and AI agents**    | Pay within a mandate that the contract enforces, pay invoices over HTTP (x402), use the books through MCP        |
| **The platform operator**     | Checks sign-ups and names that resemble one on a sanctions list, watches the system                              |
| **Anyone, no account**        | Check a receipt, an invoice or a payslip against the chain, read the public record                               |

## Look inside

<table>
  <tr valign="top">
    <td width="50%"><img src="docs/screenshots/overview.png" alt="Home page of a company with a to-do list on the left and balances in three currencies on the right" /><br /><sub><b>The day begins with a list.</b> Approvals, bills and escrow steps that wait for you.</sub></td>
    <td width="50%"><img src="docs/screenshots/approve.png" alt="Order to approve with a yellow warning and the words the browser read out of the order" /><br /><sub><b>What you sign, in words.</b> Your own browser reads them out of the order. A new address brings a warning and takes one approval more.</sub></td>
  </tr>
  <tr valign="top">
    <td><img src="docs/screenshots/changed-address.png" alt="Bill from a known supplier with a warning that the payment address has changed" /><br /><sub><b>A bill that looks wrong.</b> The supplier is known, the address is not.</sub></td>
    <td><img src="docs/screenshots/pay-run.png" alt="Payroll with five of five payments stamped, each with a receipt and a payslip" /><br /><sub><b>Payroll in one order.</b> Five people, four currencies, and a receipt for every line.</sub></td>
  </tr>
  <tr valign="top">
    <td><img src="docs/screenshots/escrow.png" alt="Escrow deal with a bar that shows half of the money paid out, and two settled milestones, the first with its postmark" /><br /><sub><b>Escrow by milestones.</b> What is paid, what is still held, and whose move it is.</sub></td>
    <td><img src="docs/screenshots/convert.png" alt="Exchange of 25,000 euros into Singapore dollars with two offers and a chart of the rate" /><br /><sub><b>Exchange.</b> Every offer side by side, and the amount below which the contract refuses.</sub></td>
  </tr>
  <tr valign="top">
    <td><img src="docs/screenshots/invoice.png" alt="Invoice with lines on the left, and payment link, QR code and its own address on the right" /><br /><sub><b>An invoice with an address of its own.</b> Money sent there settles it, from wherever it comes.</sub></td>
    <td><img src="docs/screenshots/payslip-proof.png" alt="Page that checks a payslip file: net pay, line and receipt all confirmed" /><br /><sub><b>A proof for anybody.</b> A payslip checked against the chain, without an account and without a word about colleagues.</sub></td>
  </tr>
  <tr valign="top">
    <td><img src="docs/screenshots/agents.png" alt="An agent called Freight desk with a weekly limit, what is left of it, and its payments" /><br /><sub><b>An agent on a leash.</b> Its limits are kept by the contract, whatever the program is told.</sub></td>
    <td><img src="docs/screenshots/public-record.png" alt="Dialog of the public record with three green ticks above the text of one entry" /><br /><sub><b>The public record.</b> Every entry can be proven against the chain. No customer is named in it.</sub></td>
  </tr>
</table>

<table>
  <tr valign="top">
    <td width="33%"><img src="docs/screenshots/phone-approve.png" alt="Order to approve on a phone, with the warning about a new address" /><br /><sub><b>Approving</b> on a phone</sub></td>
    <td width="33%"><img src="docs/screenshots/phone-pay.png" alt="Payment page of an invoice on a phone with a QR code" /><br /><sub><b>Paying</b> an invoice from its link</sub></td>
    <td width="33%"><img src="docs/screenshots/phone-payslips.png" alt="Payslip on a phone with a postmark" /><br /><sub><b>A payslip,</b> stamped by the chain</sub></td>
  </tr>
</table>

[docs/TOUR.md](docs/TOUR.md) shows all pages, person by person.

## Start it

You need Docker, and Node 22.13 or later with pnpm (`corepack enable`) to create the secrets file.

```sh
pnpm env:init                # once: writes .env with random secrets
docker compose up --build    # first build takes a few minutes, then the demo loads in about a minute
```

Open <http://localhost:8880>. The sign-in page lists eight made-up people who already do business with each other. One
click signs you in as any of them.

The stack listens on this computer only. The demo chain is saved every few seconds, so a power cut can cost it the last
blocks. Payvoy notices that its books and the chain no longer agree, stops, and says so. To start again with a fresh
demo, delete its data:

```sh
docker compose down --volumes    # deletes everything recorded in this stack
docker compose up --detach
```

If port 8880 or 8554 is taken, set `WEB_HOST_PORT` or `ANVIL_HOST_PORT` in `.env`, and `STACK_PUBLIC_URL` to the address
people will open. Passkeys belong to that address: one made on `localhost` does not work on `127.0.0.1`.

### Ten minutes with the demo

1. **Watch a payment.** On the home page press _Send this payment_. A shop fitter in Dublin pays a workshop in Oaxaca:
   invoice, approval, euros into pesos, payment, receipt. Then check the receipt yourself.
2. **Approve something.** Sign in as _Maeve Corrigan_, open _Approvals_ and the payment to Okonkwo Optics. _What you
   sign_ is read from the order by your browser, not taken from the server. It needs two approvals although the amount is
   small, because the address is new. _Inés Duarte_ can give the second one.
3. **A bill that looks wrong.** Under _Bills_, open INV-2026-0005-R from Talleres Mirasol. The name is known, the payment
   address is another one: the classic sign of invoice fraud.
4. **Payroll.** Under _Pay runs_, open December: five people, four currencies, one order to approve, exchange included.
5. **A payslip that proves itself.** As _Ana Beatriz Moura_, open _My pay_ and save a payslip with its proof. Drop the
   file on _Check a receipt or a proof_: it shows that the employer approved exactly this payslip, and says nothing about
   colleagues.
6. **A dispute.** As _Judith Amankwah_, open _Exhibition stand design_, read both sides and decide on a split.
7. **An agent on a leash.** As Maeve, open _Settings_, then _Agents_: the freight desk may pay up to 600 euros at a time
   and 1,800 a week, to known payees only. The contract refuses the rest.

## How it works

1. **An account of its own.** Every company gets a smart account. It knows the keys of the company's people (a passkey in
   a phone or laptop, a wallet, or a key kept by Payvoy), what each key may do, and the rules: how much may leave per day
   with one approval, how much with two, how long a new address has to wait.
2. **An order in plain words.** Somebody prepares a payment. Whoever approves sees what the signature covers, in words,
   along with everything that looks unusual.
3. **Approvals.** An approval is a signature over the order. The contract counts them and checks rights, daily limits, the
   address book and the dates. If one is missing, nothing moves.
4. **Exchange and payment in one step.** If the payee wants another currency, the best offer settles in the same
   transaction. Either both happen or neither.
5. **A receipt.** The settlement contract issues a numbered receipt. The two parties see what it was for. On the chain
   there are amounts, addresses and a random number, but no names and no texts.
6. **No cost for the network.** Payvoy sends the transactions and pays for them. Its fee is 0.1% on top of a payment, 25
   dollars at most.

### The parts

![Three layers. On your devices: people, programs and anybody who checks a receipt. On Payvoy's server: web app and API, sender, keeper, indexer and PostgreSQL. On the chain: the company's account with the contracts it calls. Signed orders go down, what really happened comes back up, and one line leads past the server.](docs/diagrams/overview.svg)

Approval keys stay with people, unless they let Payvoy keep one. The server prepares orders, carries them once they are
signed, and keeps the books. The contracts check every signature and every limit themselves, and move the money. Nothing
counts as paid until it has been read back from a block.

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) has the other drawings: a payment step by step, the contracts, the escrow, the
proofs and the database.

## What is in the box

- **Payments** in six currencies, at once or on a day the contract waits for. Every new address is compared with the ones
  you know, and a name on a sanctions list stops the payment until somebody has looked at it
- **Bills** by hand, from a UBL e-invoice, from a payment link, or from a bank file (pain.001) or spreadsheet
- **Payroll and batches** of up to 500 lines in several currencies, approved as one order. A line that fails does not hold up
  the others, and nobody is paid twice within a run
- **Escrow by milestones** with files, change requests, an optional inspector, an arbiter, and an answer for every silence:
  a buyer who does not react has accepted, an arbiter who does not react is replaced by a split agreed beforehand
- **Currency exchange** at the best of several quotes, within a distance from the reference rate that the contract checks,
  and rules that convert by themselves what comes in
- **Invoices** registered on the chain by a fingerprint, each with a pay address: money sent there from anywhere settles the
  invoice. Early-payment discounts, QR code, payment page, EN 16931 e-invoice
- **Receipts and proofs** that open without an account, and a public record that is hash-linked and anchored on the chain
- **Rules the contract enforces**: tiers per day, new payees, agent mandates, a recovery contact, a freeze button
- **A way out**: `pnpm leave` takes the money out with the approvers' own wallets, without this server or its database
- **Passkeys** checked on the chain (EIP-7951), and ERC-7730 descriptors, so a hardware wallet can show what it signs
- **For programs**: an API with an OpenAPI reference at `/docs`, scoped keys, idempotency keys, signed webhooks, x402
  invoices, and an MCP endpoint at `/mcp` with 15 tools
- **For the books**: ledger with references, camt.053 statements, spreadsheets, Travel Rule records (IVMS 101)
- Two-step sign-in, light and dark theme, phone layout

## Develop

```sh
pnpm install
pnpm env:init
pnpm chain          # terminal 1: a local chain on port 8554 (needs Foundry)
pnpm dev            # terminal 2: API on 4800, web on 5873, embedded database
```

Stop the Docker stack first (`docker compose stop`), because both chains use port 8554. The demo takes two to three
minutes to load here, and the page shows live data only after that.

Chain and database live in `apps/api/data` and belong together. Delete the whole folder to load the demo again.

| Command                | What it does                                                               |
| ---------------------- | -------------------------------------------------------------------------- |
| `pnpm check`           | Everything: format, lint, types, all tests, contract tests                 |
| `pnpm test`            | Rules (`packages/core`) and API tests. The API tests start their own chain |
| `pnpm test:contracts`  | Foundry unit, fuzz and invariant tests                                     |
| `pnpm contracts:build` | Compile the contracts and refresh the ABI the API uses                     |
| `pnpm leave`           | Withdraw from an account without Payvoy (see docs/SECURITY.md)             |

The API and contract tests need [Foundry](https://getfoundry.sh).

```
contracts/       company account, settlement, exchange, escrow, screening, anchor, and demo coins
packages/core/   the rules, shared by API and web: orders in words, policies, e-invoices, bank files, proofs
apps/api/        Fastify API, PostgreSQL (or embedded PGlite), indexer, keeper, MCP and x402
apps/web/        React web app
```

## Before real use

This is a complete, working product with **made-up demo data and demo coins**. It is not a licensed payment service, and
these limits matter:

- **There is no way to a bank account.** Money goes in and out as stablecoins. Turning them into bank money needs a
  licensed partner in each country. This is the most important next step.
- **Moving money needs advice from a lawyer.** Depending on the country, a service like this needs a licence (in the EU
  under MiCA, possibly PSD2 as well), even though the money stays in the customers' own contracts.
- **Get the contracts audited.** They have unit, fuzz and invariant tests, but no outside auditor has seen them.
- **The demo people use keys kept by Payvoy.** That is convenient, and it means the server could sign for them. With
  passkeys or wallets it cannot. Turn `HOSTED_KEYS` off for real money.
- **The coins and rates are simulated.** `LIVE_RATES=true` takes the European Central Bank's daily rates; the coins stay
  test tokens until you name real ones.
- **The sanctions list is made up.** Load the real lists before anyone is paid.
- **No e-mail is sent.** Payvoy shows links and first passwords to copy. Invitations and password resets by e-mail need a
  mail service.
- **Tax notes are suggestions.** Payvoy proposes a VAT treatment and keeps Travel Rule records, but it is no tax or legal
  advice, and payroll calculates no taxes.
- **One chain at a time**, and all amounts on it are public.

[docs/SECURITY.md](docs/SECURITY.md) has the checklist for going live and says what you have to trust,
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains how the parts work together, and
[docs/RESEARCH.md](docs/RESEARCH.md) lists the market facts, standards and incidents behind the design, with sources.

## License

[MIT](LICENSE)
