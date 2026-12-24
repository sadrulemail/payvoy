import { bytes32ToText, formatAmount, fromSeconds, shortAddress } from '@payvoy/core';

/** What OpenZeppelin's contracts say when the sender does not hold the role a function asks for. */
export const MISSING_ROLE = 'AccessControlUnauthorizedAccount';

/** The contract refused a transaction. Sending it again gives the same answer. */
export class ChainRejection extends Error {
  constructor(
    readonly reason: string,
    readonly args: readonly unknown[],
  ) {
    super(explainRejection(reason, args));
  }
}

const amount = (value: unknown) => formatAmount(Number(value));
const when = (value: unknown) => fromSeconds(Number(value)).slice(0, 16).replace('T', ' ') + ' UTC';
const who = (value: unknown) => shortAddress(String(value));
const fieldName = (value: unknown) => {
  const text = String(value);
  return /^0x[0-9a-f]{64}$/i.test(text) ? bytes32ToText(text) : text;
};

/** What each contract error means for the person who caused it. */
export function explainRejection(reason: string, args: readonly unknown[]): string {
  switch (reason) {
    case 'ApprovalsMissing':
      return `This needs ${args[0]} approvals; ${args[1]} ${args[1] === 1n ? 'was' : 'were'} given.`;
    case 'NotASigner':
      return 'One of the people who approved this no longer has the right to do so.';
    case 'BadSignature':
      return 'One of the approvals does not match what is being sent.';
    case 'AccountFrozen':
      return 'The account is frozen. An administrator has to unfreeze it first.';
    case 'TooEarly':
      return `This may not run before ${when(args[0])}.`;
    case 'OrderExpired':
      return `The approval ran out on ${when(args[0])}. Prepare it again.`;
    case 'OrderAlreadyUsed':
      return 'This was already carried out or stopped.';
    case 'TooFewSigners':
      return 'After this change the account could no longer approve its largest payments or its own settings.';
    case 'NotEnoughFunds':
      return `The account does not hold enough: ${amount(args[1])} needed, ${amount(args[2])} available.`;
    case 'ERC20InsufficientBalance':
      return `The account does not hold enough: ${amount(args[2])} needed, ${amount(args[1])} available.`;
    case 'OverBudget':
      return `The cost is now ${amount(args[1])}, more than the ${amount(args[2])} that was approved. Prepare it again.`;
    case 'QuoteDoesNotFit':
      return 'The exchange rate moved outside what was approved. Prepare it again to get the current rate.';
    case 'QuoteExpired':
      return 'The exchange quote ran out before it settled. Try again.';
    case 'QuoteAlreadyUsed':
      return 'This exchange quote was already used.';
    case 'StalePrice':
      return 'There is no fresh reference rate for this currency pair at the moment. Try again later.';
    case 'SpreadTooWide':
      return 'The offered rate is too far from the reference rate, so the exchange was refused.';
    case 'UnknownMaker':
      return 'The liquidity provider is not approved any more.';
    case 'NoMandate':
      return 'This agent has no valid mandate for that coin.';
    case 'OverMandate':
      return `The agent wanted to spend ${amount(args[0])}, but its mandate allows ${amount(args[1])}.`;
    case 'UnknownPayee':
      return `${who(args[0])} is not in the address book yet, or was added too recently.`;
    case 'RunNotOpen':
      return 'This pay run was stopped or never started.';
    case 'CircularRule':
      return 'These conversion rules would send money in a circle.';
    case 'Sanctioned':
      return `${who(args[0])} is blocked by the screening list, so nothing can be sent to or from it.`;
    case 'InvoiceExists':
      return 'An invoice with exactly these terms already exists.';
    case 'InvoiceNotOpen':
      return 'This invoice is already paid or cancelled.';
    case 'InvoiceMismatch':
      return `The payment does not fit the invoice (${fieldName(args[0])}).`;
    case 'NothingToCollect':
      return 'There is no money at the pay address.';
    case 'NothingOwed':
      return 'There is nothing to hand over.';
    case 'AcceptanceOver':
      return `The time to agree to this deal ended on ${when(args[0])}.`;
    case 'NotAgreed':
      return 'Both sides have to agree to the deal first.';
    case 'DealIsClosed':
      return 'This deal is closed.';
    case 'WrongStatus':
      return 'The milestone has moved on in the meantime. Reload to see where it stands.';
    case 'DateMissed':
      return `The due date (${when(args[0])}) has passed. The buyer can give more time.`;
    case 'NotLateYet':
      return `The seller still has time until ${when(args[0])}.`;
    case 'ReviewOver':
      return `The review time ended on ${when(args[0])}. The seller is paid.`;
    case 'StillInReview':
      return `The buyer can still review the work until ${when(args[0])}.`;
    case 'ArbiterTimeOver':
      return `The time for a decision ended on ${when(args[0])}.`;
    case 'ArbiterStillHasTime':
      return `The arbiter can still decide until ${when(args[0])}.`;
    case 'NoSuchProposal':
      return 'That offer is no longer on the table.';
    case 'NotAllowed':
      return 'This account may not do that.';
    case 'EnforcedPause':
      return 'This part of Payvoy is paused at the moment.';
    case 'HolderFrozen':
      return `The issuer of the coin has frozen ${who(args[0])}.`;
    case 'AuthorizationExpired':
      return 'The transfer authorisation ran out. Sign a new one.';
    case 'AuthorizationAlreadyUsed':
      return 'This transfer authorisation was already used.';
    case 'InvalidAuthorization':
      return 'The signature on the transfer authorisation is not valid.';
    case MISSING_ROLE:
      return 'Payvoy does not hold the role this takes on the contract. Whoever administers the contracts can grant it.';
    case 'InvalidInput':
      return `The contract refused the value of "${fieldName(args[0])}".`;
    default:
      return `The contract refused this (${reason}).`;
  }
}
