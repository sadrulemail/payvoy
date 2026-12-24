# Architecture

## The parts

```
 browser ──► nginx ──► web app (static files)
                  └──► API (Fastify) ──► PostgreSQL
                          │
                          ├── indexer: reads what the contracts did and writes the books
                          ├── keeper: does what is due
                          ├── anchor job: Merkle roots of the public record
                          └──► EVM chain: one account per customer, Settlement, FxDesk, MilestoneEscrow,
                                          Screening, AuditAnchor
```

The contracts decide everything that moves money. The database holds what does not belong on a public chain (names,
texts, files) and the books. Nothing counts as paid because the API sent it. It counts once the indexer has read it from a
block.

| Package         | Job                                                                                                               |
| --------------- | ----------------------------------------------------------------------------------------------------------------- |
| `packages/core` | Rules without side effects, used by API and web: orders and their words, policies, e-invoices, bank files, proofs |
| `contracts`     | Solidity 0.8.28, OpenZeppelin 5                                                                                   |
| `apps/api`      | HTTP API, MCP endpoint, x402, indexer, keeper, webhooks, demo data                                                |
| `apps/web`      | React 19, public site and workspace                                                                               |

## The contracts

| Contract                          | Job                                                                                                                     |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `CompanyAccount` + `AccountRules` | Keys, rights, approval rules, address book, mandates, pay runs. Two halves with one storage, because of the 24 KB limit |
| `AccountFactory`                  | Creates accounts as small copies at an address that depends on their first keys and rules                               |
| `Settlement`                      | Invoices, payments, receipts and the fee                                                                                |
| `PayAddress`                      | The address of one invoice. It exists only once money has arrived, and can pass it on only through `Settlement`         |
| `FxDesk`                          | Settles a provider's signed offer: both currencies or neither, within a limit around the reference price                |
| `MilestoneEscrow`                 | Deals, deposits, deadlines, disputes                                                                                    |
| `Screening`                       | Blocked addresses, with room for an outside list behind it                                                              |
| `AuditAnchor`                     | Roots of the public record, without gaps                                                                                |

None of them can be upgraded. A new version means new contracts and moving over.

## The life of a payment

1. **Prepare.** The API works out fee, rate, approvals and warnings, and stores an order: an EIP-712 message with payee,
   amount, the most that may leave the account, the first and last moment it is valid, and a random number.
2. **Approve.** The browser computes the hash and the words from that message by itself (`core/orders`) and refuses if the
   server asks for another signature. A passkey, a wallet or a key kept by Payvoy signs the hash.
3. **Send.** Once enough approvals are there and the day has come, the API asks the providers for offers if a conversion is
   needed, takes the best one, and sends the transaction. Anybody else could send it too: only the signatures count.
4. **Check.** `CompanyAccount.pay` checks dates, that the order is new, every signature and its right, the number of
   approvals, and the most that may leave. `Settlement` checks both sides against the block list, moves the money, takes
   the fee and issues the receipt.
5. **Read back.** The indexer reads all events of the transaction together, writes the ledger, marks bill or run line as
   paid, notes the Travel Rule record and queues the webhooks.

Every order works once. There is no running number, so one stuck payment does not hold up the next.

## Rules in the account

- **Tiers are totals per day**, counted for each number of approvals. Cutting a large payment into small ones does not get
  by with fewer people. Conversions count as well. Without a fresh price an amount counts as unlimited.
- **A new payee** costs an extra approval until the waiting time is over, but never more than there are approvers.
- **Settings** take approvals by administrators. Freezing, stopping an order and ending a recovery take one key, so
  whoever spots trouble can act at once.
- **A mandate** lets an agent's key pay known payees in one coin, up to a limit per payment and per period.
- **Leaving** works without Payvoy: `withdraw` is a plain transfer that touches no other Payvoy contract, so neither a
  pause nor the block list can lock money in. `pnpm leave` prepares and sends such an order without the server.

## Pay runs

One order covers the whole list through a Merkle root of its lines, a budget per coin, and the coins the run may buy. The
lines follow, up to 25 per transaction. A line that fails (a blocked address, a refused transfer) is noted and can be tried
again; a paid line cannot be paid a second time. `stopOrder` ends the rest.

## Escrow

A milestone is planned, funded, handed in and settled, with a dispute as the detour. Each wait has an end that anybody can
trigger: the buyer's silence is acceptance, a missed date lets the buyer take the money back, the arbiter's silence brings
the split agreed at the start. A side that cannot receive the coin has its share kept for it, and the other side is paid
all the same.

## Public and private

- **Documents** (invoices, deals, escrow papers) stay in the database. The chain gets one hash. Each field has a salt of
  its own, so nobody can guess a small document from its hash, and one field can be shown and checked while the others stay
  hidden (`core/sealed`).
- **References** on the chain are random. Only the two parties can see what a payment was for.
- **Payslips** are leaves of the run's Merkle tree. A person can prove their own line without showing the others.
- **Amounts and addresses** are public, as on every open chain.

## Following the chain

The indexer remembers the last block it read, with its hash. If that block is gone or is a different one, Payvoy stops:
nothing is sent, the API answers 503 with the reason, and `/health` says so. Otherwise payments could stand in blocks that
count as read, and nobody would notice them. It goes on by itself when the block is back. On a network that can rewrite
blocks, `CHAIN_CONFIRMATIONS` says how many to wait for.

The keeper sends planned payments, goes on with pay runs, passes on money at invoice addresses, applies escrow deadlines
and conversion rules. It has no rights of its own: every one of these steps is open to anybody on the contracts.

## The public record

Every event is stored with the hash of the one before it. A job builds a Merkle tree over the new events and writes the
root with its range to `AuditAnchor`, which refuses gaps. Customers appear as "A company" or "A person", because an entry
can never be edited. The page works out an entry's path to the root in the browser, and names the contract call with which
anybody can ask the chain about that root.

## Money and time

Amounts are integers in millionths of a currency, in the database, in the API and on the chain. Coins therefore need six
decimals, like USDC and EURC; the API refuses to start with any other. A day is a UTC day, in the contract as well as in the
app.

## Decisions worth knowing

- **An own account contract instead of ERC-4337 or a Safe.** The rules a finance team needs (daily totals per number of
  approvals, new payees, pay runs with a budget) are the product. Here they stand in one place and not in a stack of
  modules. The price is that this contract has less history behind it, so it needs its own audit.
- **Payvoy pays for the transactions.** An order carries its signatures, so anybody can send it, and customers never need a
  coin for network fees.
- **Offers instead of a pool.** Providers quote firm prices for a named customer. There is no slippage and nothing for a
  bot to run ahead of, and every price is checked against the reference rate.
- **The fee comes on top.** The payee gets the invoiced amount to the cent.
- **No personal data on the chain.** What has to be deleted can be deleted; the hash that stays says nothing without the
  salts.
