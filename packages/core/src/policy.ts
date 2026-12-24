import { ORDER_KINDS, UNLIMITED, type OrderKind } from './orders.js';

export interface ApprovalTier {
  /** Millionths of a US dollar a day, or null for "no upper end" (the last tier). */
  upTo: number | null;
  approvals: number;
}
export interface ApprovalPolicy {
  adminApprovals: number;
  newPayeeApprovals: number;
  /** Seconds before an address added to the address book counts as known. */
  payeeDelay: number;
  tiers: ApprovalTier[];
}

export const tierForChain = (tier: ApprovalTier) => ({
  upTo: tier.upTo ?? UNLIMITED,
  approvals: tier.approvals,
});
export const tierFromChain = (tier: { upTo: bigint | number | string; approvals: number }): ApprovalTier => ({
  upTo: String(tier.upTo) === UNLIMITED ? null : Number(tier.upTo),
  approvals: Number(tier.approvals),
});

/**
 * How many people must approve an amount, exactly as `AccountBase` works it out. The limits are totals per calendar day
 * (UTC), so cutting a large payment into small ones does not get by with fewer people.
 * @param micros Value in millionths of a US dollar; null without a fresh price, which asks for the most approvals.
 * @param releasedToday What was already released today at each number of approvals.
 */
export function approvalsForAmount(
  policy: ApprovalPolicy,
  micros: number | null,
  options: { newPayee?: boolean; approvers: number; releasedToday?: (approvals: number) => number },
): number {
  const last = policy.tiers.length - 1;
  let level = policy.tiers[last]!.approvals;
  for (const tier of policy.tiers.slice(0, last)) {
    const released = options.releasedToday?.(tier.approvals) ?? 0;
    if (micros !== null && tier.upTo !== null && micros + released <= tier.upTo) {
      level = tier.approvals;
      break;
    }
  }
  return options.newPayee ? Math.min(level + policy.newPayeeApprovals, options.approvers) : level;
}

/** Why a set of approval rules cannot be used, or null if it can. The contract refuses the same ones. */
export function policyProblem(
  policy: ApprovalPolicy,
  signers: { admins: number; approvers: number },
): string | null {
  const { tiers } = policy;
  if (!tiers.length || tiers.length > 5) return 'Set between one and five limits.';
  if (policy.adminApprovals < 1) return 'Settings need at least one administrator.';
  if (policy.adminApprovals > signers.admins) {
    return `Settings need ${policy.adminApprovals} administrators, but there would be only ${signers.admins}.`;
  }
  for (const [i, tier] of tiers.entries()) {
    const isLast = i === tiers.length - 1;
    if (tier.approvals < 1) return 'Every limit needs at least one approval.';
    if (isLast !== (tier.upTo === null)) return 'Only the last limit is open-ended.';
    const before = tiers[i - 1];
    if (before && tier.upTo !== null && tier.upTo <= before.upTo!)
      return 'Each limit must be higher than the one before.';
    if (before && tier.approvals < before.approvals) return 'A higher amount cannot need fewer approvals.';
  }
  const most = tiers[tiers.length - 1]!.approvals;
  if (most > signers.approvers) {
    const { approvers } = signers;
    return `The largest payments need ${most} approvals, but there would be only ${approvers} approver${approvers === 1 ? '' : 's'}.`;
  }
  return null;
}

/** Which on-chain roles may sign an order of this kind. */
export function rolesFor(
  kind: OrderKind,
  message?: { frozen?: boolean; decision?: number },
): ('admin' | 'approver' | 'office')[] {
  const { group } = ORDER_KINDS[kind];
  if (group === 'money') return ['approver'];
  if (group === 'paperwork') return ['approver', 'office'];
  if (group === 'escrow') return message?.decision === 1 ? ['approver', 'office'] : ['approver'];
  if (kind === 'stop_order' || kind === 'cancel_recovery') return ['admin', 'approver'];
  if (kind === 'set_frozen' && message?.frozen) return ['admin', 'approver'];
  return ['admin'];
}
