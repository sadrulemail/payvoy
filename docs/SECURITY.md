# Security

## Going live

1. **Secrets.** Run `pnpm env:init`. Keep `KEY_ENCRYPTION_KEY` in a safe place away from the database backups: with both,
   somebody can sign with every key Payvoy keeps; without it, those keys and the encrypted papers are lost.
2. **Demo off.** `SEED_DEMO_DATA=false` and `DEMO_MODE=false` before the first start. The demo password is public, and demo
   mode lets sign-ups in without a look and hands out demo money.
3. **No approval keys on the server.** `HOSTED_KEYS=false`. People then approve with a passkey or a wallet.
4. **Your own chain.** Replace `CHAIN_PRIVATE_KEY`: the default is Anvil's public test key, and the API refuses it on any
   other chain. In `docker-compose.yml`, drop the `anvil` service and set the chain settings, `CHAIN_START_BLOCK` and
   `CHAIN_CONFIRMATIONS`. Choose a chain with the P-256 precompile (EIP-7951), or approvals by passkey cost much more.
5. **Real coins and prices.** `COINS` names them with their price feeds. Coins need six decimals. The approval limits are
   counted with these prices, and one that is older than 26 hours counts as missing.
6. **Separate the roles.** After the first start one key administers all contracts. Give `DEFAULT_ADMIN_ROLE` and
   `FEE_ROLE` to a multisig, and leave the server only `SCREENER_ROLE` and `ANCHOR_ROLE`. The multisig then admits
   liquidity providers (`grantRole` with `MAKER_ROLE`); the app says which address needs it.
7. **Real sanctions data.** Replace the made-up list in `packages/core/src/screening.ts` with the official ones, refresh it
   daily, and point `Screening.setUpstream` to a list on the chain.
8. **TLS.** Put a TLS proxy in front, set `STACK_PUBLIC_URL` to the `https://` address before the first start (links and
   passkeys belong to it), and set `STACK_PROXY_HOPS=2`. With a wrong number, request limits count the wrong address.
9. **Open the port.** Compose listens on this computer only. `WEB_HOST_BIND=0.0.0.0` opens it to the network.
10. **One API process.** Transactions leave one after the other from a queue in memory. Two processes would get in each
    other's way.
11. **Back up** PostgreSQL and rehearse a restore. Use an encrypted disk: names, invoices and payslips can be read in the
    database. Turn on two-step sign-in for everybody who prepares or approves.
12. **An audit** of the contracts by an outside firm, and advice from a lawyer about licences.

## What protects what

| Area                     | Measure                                                                                                                                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Money in an account      | Leaves only with the approvals the contract asks for. Limits are totals per day. An order works once and expires                                                                                              |
| What is signed           | The browser works out hash and words by itself and refuses if the server wants something else. ERC-7730 files for hardware wallets                                                                            |
| Changed payment details  | A new address costs one more approval and a waiting time, enforced by the contract. Warnings: a known name at another address, look-alike addresses, bills entered twice, a payee renamed in the last 30 days |
| The name on a payment    | Comes from the address book, not from whoever prepares it. Only administrators rename a payee                                                                                                                 |
| Insiders                 | Nobody approves what they prepared, as long as enough others can. Turning down, clearing a sanctions match and every setting is recorded                                                                      |
| A stolen key             | Any administrator or approver can freeze the account or stop an order alone. A recovery contact can bring in a new administrator after a delay                                                                |
| Exchange                 | Firm offers for one named customer, usable once, never further from the reference price than the contract allows, never worse than what the approvers signed                                                  |
| Pay runs                 | A budget per coin; each line is paid once; changes against the last payroll are shown to whoever approves                                                                                                     |
| Escrow                   | No administrator can move locked money. Every silence has an end that anybody can trigger. A blocked side does not block the other                                                                            |
| Agents                   | Limits per payment and period in the contract, known payees only. Anything that would make a person look twice is left to people                                                                              |
| Repeated requests        | `Idempotency-Key` on every call that programs use to prepare or pay                                                                                                                                           |
| Sanctions                | Names are compared at sign-up, for every payee and for payments without one. The contracts refuse blocked addresses                                                                                           |
| Copycats                 | A sign-up that resembles a customer waits for the operator                                                                                                                                                    |
| Sign-in                  | scrypt hashes, request limits, TOTP with recovery codes and a lockout. A password somebody else chose must be changed first                                                                                   |
| API keys                 | Stored as keyed hashes, limited to scopes, revocable. They can prepare, never approve                                                                                                                         |
| Webhooks                 | Signed with a time stamp, HTTPS only, no redirects. Internal addresses are refused                                                                                                                            |
| Data at rest             | AES-256-GCM for keys, salts, escrow papers and files, Travel Rule records and two-step secrets                                                                                                                |
| Public data              | Salted hashes and random references on the chain, no customer names in the public record. Logs leave out payment links and searches                                                                           |
| Web page                 | Strict content security policy, no third-party scripts, no framing                                                                                                                                            |
| Requests                 | Every input is validated, unknown fields are refused, SQL is parameterised, limits per address                                                                                                                |
| Containers               | Unprivileged users and no capabilities for API and web; the database cannot be reached from outside                                                                                                           |
| Lost or rewritten blocks | Payvoy stops everything as soon as the block it read last is not there any more                                                                                                                               |

Two of these measures, as people see them:

<table>
  <tr valign="top">
    <td width="50%"><img src="screenshots/approve.png" alt="Order to approve with a yellow warning, the words the browser read out of the order, and 0 of 2 approvals" /><br /><sub><b>What is signed.</b> The words and the fingerprint were worked out by the browser. The address is new, so there is a warning, and it takes two approvals and not one.</sub></td>
    <td width="50%"><img src="screenshots/changed-address.png" alt="Bill from a known supplier with a warning that the payment address has changed" /><br /><sub><b>Changed payment details.</b> The name is in the address book with another address. The warning says so before anybody can pay.</sub></td>
  </tr>
</table>

## Checks done so far

- **Contracts:** 104 Foundry tests, with fuzzing (512 runs) and three invariants (64 runs of 60 calls): escrow holds
  exactly what it owes, nobody gets more than the rules allow, the shared contracts keep no money.
- **Rules and API:** more than 200 tests. The API tests run against a real local chain.
- **Every route** of the API was called without a sign-in, as a colleague who may only read, with a read-only key, and with
  the ids of another company.
- **Slither 0.11** reports 107 notes. None needed a change:
  - _Balance compared before and after a transfer_ (`Settlement.collect`): that comparison is the check that the money
    arrived.
  - _State never initialised, could be constant_ (`AccountBase`): `AccountRules` writes it through `delegatecall`.
  - _State written after a call_ (`MilestoneEscrow._settle`, `CompanyAccount._payLine`): both sit behind a reentrancy lock.
  - _Comparisons with zero_, _unused return values_, _variables that start at zero_: intended, looked at one by one.
  - _Calls in loops_, _time stamps_, naming, event indexing: pay runs and deadlines are made of these.
- **Dependencies:** `pnpm audit` knew no vulnerability on 24 December 2026.
- **Clear signing:** the ERC-7730 file fits the official schema for all 17 messages.

There has been **no outside audit and no penetration test**.

## What you have to trust

- **The server, for the keys it keeps.** Those are approval keys of people without a passkey or wallet, the office key of
  each company (it can issue and cancel invoices and hand in work, never move money), and the keys of agents, liquidity
  providers and arbiters. Somebody with the server and the encryption key could use them, including to decide a dispute.
- **The administrator of the contracts.** It names the price feeds. A false price makes a large payment look small, which
  then takes fewer approvals, though never none. It can also raise the fee to 1% at most, pause new payments and block
  addresses. It cannot touch money in accounts or in escrow, and `withdraw` works in spite of a pause or a block.
- **Your own administrators.** By default one approval by an administrator changes the rules, so that person alone can add
  approvers. Set it to two as soon as there are two.
- **Keys, not people.** The contract counts keys. Somebody with two of them counts twice. If a colleague loses a right, the
  app reacts at once, but the key keeps it on the chain until that change is approved. The team page shows such keys.
- **The recovery contact.** It can bring in one administrator after the delay. If your rules ask for two, that takes two
  rounds.
- **Liquidity providers.** They can always fill an order at the worst price its limits allow. The operator picks them.
- **The arbiter.** A decision in time is final for its milestone. It is recorded with its reasons, but no contract can
  check whether it is right.
- **The issuer of the coin.** It can freeze an address or stop the coin altogether.
- **Fixed windows.** Limits per day and mandates start again at a set time. Shortly before and after it, twice the amount
  can go out.
- **What a receipt says.** It proves that a payment happened, not that the coin was worth something: the contracts accept
  any coin. The check page therefore only shows receipts in coins this installation knows, and the API answers
  `currency: null` for any other.
- **Tokens in the browser.** The session token is in local storage. The content security policy is what stands between it
  and an injected script.
- **This website, for passkeys.** They are tied to its domain, and keys kept by Payvoy need its server. If both were gone,
  only wallets could still sign.

## Leaving without Payvoy

`pnpm leave` takes money out of an account with nothing but the chain and the approvers' wallets: no server and no
database. It writes the order to a file, every approver signs that file with their own wallet, and anybody can send the
result.

```sh
pnpm leave prepare --rpc https://node.example --account 0x… --to 0x… --token 0x… --amount all
cast wallet sign --data --from-file withdrawal.json --ledger
pnpm leave send --rpc https://node.example --signature 0x… --signature 0x…
```

If every key is lost, the recovery contact brings in a new wallet from their own. After the waiting time anybody can finish
it, and the new wallet has all rights:

```sh
cast send 0x<account> "startRecovery(uint8,bytes32,bytes32)" 0 $(cast to-uint256 0x<new wallet>) $(cast to-uint256 0) \
  --rpc-url https://node.example --ledger
cast send 0x<account> "finishRecovery()" --rpc-url https://node.example --ledger
```

A company that wants to be able to do this needs a copy of this repository, and enough approvers with a wallet or a recovery
contact. If you run Payvoy for others, publish the code or give it to them.

## Report a problem

Please report security problems privately to the maintainer, not in a public issue.
