# A tour in pictures

Every picture here was taken from the demo that `docker compose up --build` starts. The companies, the people and the
coins are made up, the payments really ran on the demo chain. Your dates and numbers will differ, because the demo's
history always ends on the day you start it.

To open a page yourself, choose the person named above its picture on the sign-in page.

- [Without an account](#without-an-account)
- [Paying: Aldermoor Instruments in Ireland](#paying-aldermoor-instruments-in-ireland)
- [Rules and safety](#rules-and-safety)
- [Getting paid: a supplier and a contractor](#getting-paid-a-supplier-and-a-contractor)
- [Deciding a dispute](#deciding-a-dispute)
- [Behind the counter](#behind-the-counter)
- [On a phone](#on-a-phone)

## Without an account

The home page sends a real payment on the demo chain. An invoice is registered, the buyer's account checks the approval,
euros go out and pesos arrive. The postmark appears when the block is there, not before.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="screenshots/home-dark.png" />
  <img src="screenshots/home.png" alt="Home page after a payment: euros left an account in Dublin, pesos arrived in Oaxaca, and the receipt carries a violet postmark with date and block number" />
</picture>

<table>
  <tr valign="top">
    <td width="50%"><img src="screenshots/receipt.png" alt="Page that checks a receipt: amount, both accounts and two green ticks" /><br /><sub><b>Checking a receipt.</b> The browser works out the number from what the receipt says, and the contract confirms that it issued it.</sub></td>
    <td width="50%"><img src="screenshots/payslip-proof.png" alt="Page that checks a payslip file: net pay, line and receipt all confirmed" /><br /><sub><b>Checking a payslip.</b> The file proves one line of the payroll. It says nothing about the other four.</sub></td>
  </tr>
  <tr valign="top">
    <td><img src="screenshots/payment-page.png" alt="Payment page of an invoice with QR code, amount, pay address and four ways to pay" /><br /><sub><b>Paying an invoice.</b> The customer pays from Payvoy, by transfer from anywhere, with a wallet in the browser, or lets a program do it.</sub></td>
    <td><img src="screenshots/public-record.png" alt="Dialog of the public record with three green ticks above the text of one entry" /><br /><sub><b>The public record.</b> Any entry can be proven against the fingerprint on the chain. Customers have no names in it.</sub></td>
  </tr>
</table>

## Paying: Aldermoor Instruments in Ireland

_Maeve Corrigan_ is the administrator, _Tobias Renn_ prepares, _Inés Duarte_ approves.

<table>
  <tr valign="top">
    <td width="50%"><img src="screenshots/overview.png" alt="Home page of a company with a to-do list on the left and balances in three currencies on the right" /><br /><sub><b>The day begins with a list.</b> Approvals, bills and escrow steps that wait for Maeve, with the balances beside them.</sub></td>
    <td width="50%"><img src="screenshots/new-payment.png" alt="Form for a new payment beside a preview of rate, fee, the most that may leave and the approvals it takes" /><br /><sub><b>A new payment</b>, as Tobias. Singapore dollars out of a euro balance: rate, fee, the most it can cost and the approvals it takes are known before it is sent off.</sub></td>
  </tr>
  <tr valign="top">
    <td><img src="screenshots/approve.png" alt="Order to approve with a yellow warning and the words the browser read out of the order" /><br /><sub><b>What you sign.</b> The browser reads the order itself. The address is new, so there is a warning, and it takes one approval more.</sub></td>
    <td><img src="screenshots/changed-address.png" alt="Bill from a known supplier with a warning that the payment address has changed" /><br /><sub><b>A bill that looks wrong.</b> The supplier is known, the address is not. That is the classic sign of invoice fraud.</sub></td>
  </tr>
  <tr valign="top">
    <td><img src="screenshots/payroll-order.png" alt="Payroll for December waiting for two approvals, with amounts in four currencies" /><br /><sub><b>Payroll before.</b> Five people, four currencies, one order. The budget for each coin is part of what is signed.</sub></td>
    <td><img src="screenshots/pay-run.png" alt="Payroll for November, five of five payments stamped, each with a receipt" /><br /><sub><b>Payroll after.</b> Everybody was paid in their own currency, and every line has its receipt.</sub></td>
  </tr>
  <tr valign="top">
    <td><img src="screenshots/escrow.png" alt="Escrow deal with a bar that shows half of the money paid out, and two settled milestones, the first with its postmark" /><br /><sub><b>Escrow.</b> A test bench in four milestones. Two are paid and stamped, the money for the other two waits in the contract.</sub></td>
    <td><img src="screenshots/escrow-dark.png" alt="The same escrow deal in the dark theme" /><br /><sub><b>The same page after dark.</b> The theme follows the device, or the switch at the bottom left.</sub></td>
  </tr>
  <tr valign="top">
    <td><img src="screenshots/convert.png" alt="Exchange of 25,000 euros into Singapore dollars with two offers and a chart of the rate" /><br /><sub><b>Exchange.</b> Two providers make an offer and the better one is taken. The contract refuses anything too far from the reference rate.</sub></td>
    <td><img src="screenshots/statement.png" alt="Statement in euros for a month with the note that the books match the chain" /><br /><sub><b>The books.</b> A statement for each currency and month, compared with what the coin contract says the account holds.</sub></td>
  </tr>
</table>

## Rules and safety

Maeve again, under _Settings_ and _Records_. The approval rules, the emergency stop, the recovery contact and the limits of
agents are kept by the account's contract, so nobody gets around them by going past the app.

<table>
  <tr valign="top">
    <td width="50%"><img src="screenshots/rules.png" alt="Approval rules: one approval up to 5,000 dollars a day, two above that, one more for new payees" /><br /><sub><b>Approval rules.</b> The limits are totals for a day, so cutting a payment into pieces does not help.</sub></td>
    <td width="50%"><img src="screenshots/safety.png" alt="Emergency stop, recovery contact and the way out of Payvoy" /><br /><sub><b>For bad days.</b> One person can freeze the account, a recovery contact can bring in a new key after a delay, and the money can leave without Payvoy.</sub></td>
  </tr>
  <tr valign="top">
    <td><img src="screenshots/agents.png" alt="An agent called Freight desk with a weekly limit, what is left of it, and its payments" /><br /><sub><b>An agent on a leash.</b> The freight desk pays courier bills: 600 euros at a time, 1,800 a week, known payees only.</sub></td>
    <td><img src="screenshots/travel-rule.png" alt="List of payments with sender, recipient and whether the names were handed over" /><br /><sub><b>Travel Rule.</b> Names of sender and recipient are kept in the common format and never go on the chain.</sub></td>
  </tr>
</table>

## Getting paid: a supplier and a contractor

_Tan Wei Ling_ runs Kestrel Bay Precision in Singapore. _Ana Beatriz Moura_ works from Brazil.

<table>
  <tr valign="top">
    <td width="50%"><img src="screenshots/invoice.png" alt="Invoice with lines on the left, and payment link, QR code and its own address on the right" /><br /><sub><b>An invoice</b> with an address of its own. Money that arrives there belongs to this invoice, from wherever it was sent.</sub></td>
    <td width="50%"><img src="screenshots/payslips.png" alt="Two payslips with postmarks, amounts in Brazilian real and a button to save each with its proof" /><br /><sub><b>Payslips.</b> Each can be saved with its proof, for a landlord or a bank.</sub></td>
  </tr>
</table>

## Deciding a dispute

_Judith Amankwah_ is an arbiter at Quayside Arbitration Chambers. Buyer and seller agreed on them when they made the deal.

<table>
  <tr valign="top">
    <td width="50%"><img src="screenshots/dispute.png" alt="Deal for an exhibition stand, the second milestone in dispute, with the date by which to decide" /><br /><sub><b>Both sides on one page:</b> what was agreed, what was handed in, what each of them says, and what happens if the arbiter does not answer in time.</sub></td>
    <td width="50%"><img src="screenshots/dispute-decide.png" alt="Dialog with the seller's share in percent, the three resulting amounts and a field for the reasons" /><br /><sub><b>The decision</b> is a share in percent, with reasons. The contract pays it out at once.</sub></td>
  </tr>
</table>

## Behind the counter

_Oskar Lind_ provides currencies at Meridian Liquidity, _Farida Noor_ runs the platform. The last page is for whoever
connects their own software, and needs no account.

<table>
  <tr valign="top">
    <td width="50%"><img src="screenshots/desk.png" alt="Desk of a liquidity provider with holdings in six currencies, margins and trades" /><br /><sub><b>A liquidity provider's desk:</b> holdings, margins, the largest trade, and what was earned against the reference rate.</sub></td>
    <td width="50%"><img src="screenshots/operator.png" alt="Operator's overview with volume per week, open cases and the state of the system" /><br /><sub><b>The operator</b> sees amounts and countries, not what customers pay for, and whether the books keep up with the chain.</sub></td>
  </tr>
  <tr valign="top">
    <td><img src="screenshots/screening.png" alt="Three names that resemble entries on a sanctions list, two of them still open" /><br /><sub><b>Screening.</b> A name that resembles one on a list waits until somebody has looked at it.</sub></td>
    <td><img src="screenshots/developers.png" alt="Developer page with a command that prepares a payment through the API" /><br /><sub><b>For programs:</b> the API, MCP for assistants, x402 for paying over HTTP, and signed webhooks.</sub></td>
  </tr>
</table>

## On a phone

<table>
  <tr valign="top">
    <td width="25%"><img src="screenshots/phone-home.png" alt="To-do list of an approver on a phone" /><br /><sub><b>The list</b> of an approver, Inés</sub></td>
    <td width="25%"><img src="screenshots/phone-approve.png" alt="Order to approve on a phone, with the warning about a new address" /><br /><sub><b>Approving,</b> with the same words and warnings</sub></td>
    <td width="25%"><img src="screenshots/phone-pay.png" alt="Payment page of an invoice on a phone with a QR code" /><br /><sub><b>Paying</b> an invoice from its link</sub></td>
    <td width="25%"><img src="screenshots/phone-payslips.png" alt="Payslip on a phone with a postmark" /><br /><sub><b>A payslip,</b> stamped by the chain</sub></td>
  </tr>
</table>

How these pages work underneath is drawn in [ARCHITECTURE.md](ARCHITECTURE.md).
