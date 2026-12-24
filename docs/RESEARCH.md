# What the market looks like, and what follows from it

Researched on 22 and 23 December 2026, before any code was written. Figures come from the linked pages. Pages written by
somebody who sells into this market are marked _(vendor)_.

## The short version

1. **Business payments are where stablecoins are growing.** Between January and August 2026, payments in stablecoins came
   to 401–527 billion USD, depending on what is counted, and 137–153 billion of that was between businesses. 43% of the
   business payments crossed a border.
2. **Sending coins is solved. The office around it is not.** What holds companies back is accounting and tax, gaps in
   turning coins into bank money, no way to get a payment back, and regulation; what they ask for is audit trails and links
   to their systems ([Spark](https://www.spark.money/research/stablecoin-b2b-payment-dominance-shift) _(vendor)_). A
   payment product has to be a payables, payroll and bookkeeping product.
3. **The money should not sit with the payment company.** Since the MiCA transition ended on 1 July 2026, holding or
   moving customers' coins in the EU needs a licence, and possibly a second one. A company account that is a contract of its
   own avoids the question for the company and removes the largest risk for the customer.
4. **Fraud moved to the address field.** Two transfers to look-alike addresses cost about 50 and 12 million USD in
   December 2025 and January 2026. Checking the payee matters more than checking the amount.
5. **Programs have started to pay.** The standards exist (x402, MCP, ERC-8004). Real volume is still small, and the open
   question is how to limit an agent.

## Size

| Figure                                            | Value                                            | Source                                                                                                                      |
| ------------------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| Stablecoins in circulation, August 2026           | 303 billion USD                                  | [Allium](https://www.allium.so/reports/state-of-stablecoins-and-payments-september-2026)                                    |
| Payments, January to August 2026                  | 401–527 billion USD, up 42–63%                   | Allium                                                                                                                      |
| … of these between businesses                     | 137–153 billion USD                              | Allium                                                                                                                      |
| … payroll / service fees / suppliers              | 43 / 56 / 28 billion USD                         | Allium                                                                                                                      |
| Growth of cross-border payments in 2025           | stablecoins 64%, banks 9%                        | Allium                                                                                                                      |
| Share of all retail cross-border payments         | 0.31% of 44.3 trillion USD                       | [BlindPay](https://blindpay.com/resources/more/stablecoin-payments-statistics-2026) _(vendor)_                              |
| Business payments, yearly rate at the end of 2025 | about 226 billion USD, up 733%                   | McKinsey and Artemis, quoted by [Spark](https://www.spark.money/research/stablecoin-b2b-payment-dominance-shift) _(vendor)_ |
| Market forecast                                   | 0.62 trillion USD in 2026, 2.25 trillion in 2032 | [Mordor Intelligence](https://www.mordorintelligence.com/industry-reports/stablecoin-payments-market)                       |

Definitions differ a lot between these sources: whether transfers between a company's own wallets or on exchanges count
changes the total several times over. Use the ranges, not one number.

## What businesses miss, and what Payvoy does about it

| What is missing                         | Evidence                                                                                                                                                                                                                                              | In Payvoy                                                                                   |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Approvals that hold                     | [Tempo](https://tempo.com/learn/what-is-tempo/) sells keys with spending limits as a feature of the chain                                                                                                                                             | Rules are in the account's own contract, count signatures and work on any EVM chain         |
| Links to accounting                     | A named blocker                                                                                                                                                                                                                                       | camt.053 statement, spreadsheet, API, webhooks, each line with its reference                |
| A reference that arrives with the money | [Tempo](https://tempo.com/docs/concepts/payments/transfers-and-memos/) and others built memo transfers; they are public                                                                                                                               | The chain gets a random number only, both parties see the text                              |
| Knowing who paid which invoice          | [Virtual deposit addresses](https://tempo.com/developers/docs/protocol/tip20/virtual-addresses) became a feature of payment chains                                                                                                                    | Each invoice has its own address; money sent there from anywhere settles the invoice        |
| A way back                              | "No recourse" is a named blocker                                                                                                                                                                                                                      | Escrow per milestone, with an arbiter and a plan for silence                                |
| Paying in the supplier's currency       | Coins in other currencies are 0.24–0.5% of supply, most of it euro ([Forbes](https://www.forbes.com/sites/boazsobrado/2026/03/30/non-dollar-stablecoins-hit-12-billion-as-local-currencies-go-on-chain/), [Dune](https://dune.com/stablecoin-report)) | Six currencies, offers from several providers, both sides of an exchange in one transaction |
| Receipts for auditors                   | Audit trail is a named need                                                                                                                                                                                                                           | A numbered receipt from the contract that anybody can check without an account              |

## Trends that made it into the product

- **Payment chains.** Tempo (main network since 18 March 2026, [overview](https://tempo.com/learn/what-is-tempo/)) and
  Circle's Arc ([since 16 September 2026](https://www.circle.com/pressroom/circle-launches-arc-mainnet-an-economic-operating-system-for-the-internet))
  take their fees in stablecoins. Payvoy uses plain EVM contracts, so it can run there, and its
  customers never need a coin for fees on any chain: Payvoy sends the transactions.
- **Passkeys instead of seed phrases.** Since [EIP-7951](https://eips.ethereum.org/EIPS/eip-7951), Ethereum checks the
  signature of a phone or laptop natively. An approval by fingerprint is checked by the contract, not by a server.
- **Clear signing.** The registry of [ERC-7730](https://blog.ethereum.org/2026/05/12/clear-signing-announcement) moved to
  the Ethereum Foundation on 12 May 2026. Payvoy publishes descriptors, so a hardware wallet can show "Amount: 2,150.00
  EUR" and the address of the payee in lines with labels, and not one hexadecimal number.
- **Exchange by quote.** Circle's [StableFX](https://developers.circle.com/stablefx) asks several providers and settles
  payment against payment. Payvoy's exchange follows the same idea with an own, much smaller contract. Circle's contract
  itself could not be inspected.
- **Agents.** [x402](https://github.com/coinbase/x402) lets a program pay an invoice over HTTP, the
  [Model Context Protocol](https://modelcontextprotocol.io/specification/2026-07-28/) lets an assistant use the books. The
  [overview by QuickNode](https://erc-8004.quicknode.com/learn/agent-protocols-overview) _(vendor)_ shows how the parts fit
  together. In Payvoy an agent gets a mandate, and the contract keeps its limits.
- **Structured e-invoices.** Belgium requires them since 1 January 2026, Poland since 1 February and 1 April, France since
  1 September; EU rules for cross-border sales follow on 1 July 2030
  ([overview](https://bprglobal.co/resources/compliance-guides/eu-e-invoicing-mandates/),
  [second overview](https://financica.app/blog/e-invoicing-mandates-in-europe)). Payvoy reads and writes the European
  standard (EN 16931, UBL).
- **Bank formats.** Circle Mint delivers daily camt.053 statements since April 2026
  ([guide](https://protofire.io/guides/stablecoin-reconciliation/) _(vendor)_). Payvoy writes camt.053 and reads payment
  files in pain.001.

## Rules

- **USA.** The OCC's rule for the GENIUS Act is final since 21 October 2026 and applies from 18 January 2027
  ([Skadden](https://www.skadden.com/insights/publications/2026/10/occ-finalizes-genius-act-rule)); the FDIC's followed on
  10 December 2026 ([FDIC](https://www.fdic.gov/news/press-releases/2026/fdic-board-approves-final-rule-implementing-genius-act)).
- **EU.** The MiCA transition ended on 1 July 2026. Payments in e-money tokens may need an authorisation under PSD2 as well
  ([Lexology](https://www.lexology.com/library/detail.aspx?g=91eb75ab-ad25-4954-9d3b-e2cef1043e60),
  [Omnilaw](https://omnilaw.ai/journal/casp-dual-licensing-psd2-mica)).
- **Travel Rule.** Names of sender and recipient have to go with a payment, in the EU without a lower limit. Payvoy keeps
  these records off the chain in the usual format (IVMS 101).

Whoever runs Payvoy for real needs advice from a lawyer in their country. That the money stays in the customers' own
contracts helps, but nobody has assessed this product.

## What others offer

|                                                                                                                                                                                                   | Strong at                                                                                                                                   | What Payvoy does differently                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| [Request Network](https://docs.request.network/request-network-api/fees)                                                                                                                          | Invoices, batches of [100–200 payments](https://docs.request.network/request-network-api/batch-payments), 5 basis points up to about 25 USD | Approval rules in the account, exchange, escrow, payslips, receipts                    |
| Rise, Deel with MoonPay, Toku ([overview](https://stablecoininsider.org/best-stablecoin-payroll-platforms/), [Toku](https://www.toku.com/resources/best-stablecoin-payroll-platforms) _(vendor)_) | Payroll with employment law and tax in many countries                                                                                       | Payroll next to bills and invoices, each person can prove their own pay. No tax engine |
| Mural Pay, Conduit ([overview](https://stablecoininsider.org/top-stablecoin-payment-startups-in-june-2026/))                                                                                      | Bank connections on both ends                                                                                                               | No bank connection, but also no custody                                                |
| [Base commerce payments](https://github.com/base/commerce-payments)                                                                                                                               | Authorise and capture for shops                                                                                                             | Milestones, disputes, arbiter                                                          |
| [ERC-8183](https://eips.ethereum.org/EIPS/eip-8183), draft                                                                                                                                        | A common interface for escrow                                                                                                               | The draft has no process for disputes; Payvoy has one                                  |

### What went wrong in other escrow contracts

Public issue lists were more useful here than any market report:

- An arbiter who never answers locks the money for good
  ([example 1](https://github.com/AbdElRahmanLotfy/freelance-escrow/issues/1),
  [example 2](https://github.com/goldentree831120-ui/ESCROW_Platform/issues/1)). In Payvoy both sides agree beforehand how
  to share if the arbiter stays silent, and after the deadline anybody can carry that out. The idea of a fixed fallback
  comes from [safedeal-arc](https://github.com/Minkhanov/safedeal-arc).
- A buyer who never answers blocks the seller. In Payvoy silence counts as acceptance after the agreed time.
- A party on a block list blocks the other one. In Payvoy each side is paid by itself.

### Fraud

[Address poisoning](https://invezz.com/news/2026/02/09/why-address-poisoning-is-becoming-one-of-cryptos-costliest-scams/)
works because people compare the first and last characters. Payvoy compares each new address with those it knows, warns
about look-alikes and shows a small flag made from all characters. A new payee needs one more approval for a while, and the
contract enforces that.

## Left out on purpose

|                                                                                                           | Why                                                                                                                    |
| --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Payouts to a bank account                                                                                 | A named blocker, and the most important next step. It needs a licensed partner in each country, not code               |
| Other chains ([CCTP](https://developers.circle.com/cctp), Gateway)                                        | A second chain doubles what has to be tested and explained. The contracts are ready for it: receipts carry their chain |
| Hidden amounts ([ERC-7984](https://www.zama.org/post/erc-7984-the-confidential-token-standard-explained)) | Needs special coins that business users do not hold yet. Arc's privacy features are still being built                  |
| Pay by the second                                                                                         | Popular in demos, rare in payroll departments                                                                          |
| Lending against invoices                                                                                  | A credit business with its own licence                                                                                 |
| Tax calculation and employment law                                                                        | Payvoy suggests a VAT treatment and says so. It is not tax advice                                                      |

## Sources that only search results confirmed

The mandates in the EU e-invoicing overview, the payroll providers and the startups list were checked against search
results and one overview page each, not against the primary source.
