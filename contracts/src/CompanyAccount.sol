// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Proxy} from "@openzeppelin/contracts/proxy/Proxy.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {AccountBase} from "./AccountBase.sol";
import {AccountRules} from "./AccountRules.sol";
import {FxDesk} from "./FxDesk.sol";
import {MilestoneEscrow} from "./MilestoneEscrow.sol";
import {Settlement} from "./Settlement.sol";
import {Orders} from "./lib/Orders.sol";

/// @title A company's own account for stablecoins
/// @notice Holds the company's money and moves it only on orders signed by enough of the company's people, with their
///         passkeys or wallets. Who submits a signed order does not matter: Payvoy normally does and pays the network
///         fee, but anyone can, so the company never depends on Payvoy to reach its money. Payvoy has no key here.
///
///         The more money leaves in a day, the more approvals it takes. Addresses that are new cost extra approvals until
///         they have been in the address book for a while. Software agents get a mandate with hard limits instead of a role.
/// @dev Deployed once and cloned per company. The address of `AccountRules` is fixed in the code, so there is no upgrade
///      path anyone could abuse. There is deliberately no ERC-1271 `isValidSignature`: with it a single signature could
///      authorise token permits and bypass the rules.
contract CompanyAccount is AccountBase, Proxy {
    using SafeERC20 for IERC20;

    uint256 private constant BPS = 10_000;
    uint256 private constant MAX_COINS = 8;
    /// @dev Needed before each line of a pay run. Without this check a caller could supply so little gas that a good
    ///      line fails while the run carries on, and it would look as if the payee could not be paid.
    uint256 private constant LINE_GAS = 350_000;

    address public immutable RULES;

    constructor(AccountRules rules)
        AccountBase(rules.VERIFIER(), rules.SETTLEMENT(), rules.ESCROW(), rules.FX())
    {
        RULES = address(rules);
    }

    /// @notice The network's own currency has no use here. Refusing it keeps it from getting stuck.
    receive() external payable {
        revert NotAllowed();
    }

    /// @dev Calls this contract does not know are about settings and run in `AccountRules`, on this account's storage.
    function _implementation() internal view override returns (address) {
        return RULES;
    }

    // ------------------------------------------------------------------ payments

    /// @notice Pays someone. If the money sits in another coin, `quote` converts it in the same transaction.
    /// @param quote Ignored when no conversion is needed. The approvers did not sign it, they signed the most it may cost.
    function pay(
        Orders.Payment calldata order,
        Orders.Approval[] calldata approvals,
        FxDesk.Quote calldata quote,
        bytes calldata quoteSignature
    ) external nonReentrant returns (bytes32 receiptId) {
        _requireNotFrozen();
        bytes32 orderHash = _authorise(
            keccak256(abi.encode(Orders.PAYMENT, order)),
            order.notBefore,
            order.validUntil,
            APPROVER,
            _release(_valueOf(order.fundingToken, order.maxSpend), !_isKnownPayee(order.payee)),
            approvals
        );
        (receiptId,) = _makePayment(orderHash, order, quote, quoteSignature);
    }

    /// @notice Lets a software agent pay within its mandate: one coin, a limit per payment and per period, and only
    ///         payees the company already knows.
    function payWithMandate(
        Orders.Payment calldata order,
        bytes calldata agentSignature,
        FxDesk.Quote calldata quote,
        bytes calldata quoteSignature
    ) external nonReentrant returns (bytes32 receiptId) {
        _requireNotFrozen();
        bytes32 orderHash =
            _useOrder(keccak256(abi.encode(Orders.PAYMENT, order)), order.notBefore, order.validUntil);
        address agent = ECDSA.recoverCalldata(orderHash, agentSignature);
        Mandate storage mandate = _mandates[agent];
        if (
            mandate.perPayment == 0 || block.timestamp > mandate.expiresAt
                || mandate.token != order.fundingToken
        ) {
            revert NoMandate(agent);
        }
        if (!_isKnownPayee(order.payee)) revert UnknownPayee(order.payee);
        uint256 spent;
        (receiptId, spent) = _makePayment(orderHash, order, quote, quoteSignature);
        if (spent > mandate.perPayment) revert OverMandate(spent, mandate.perPayment);
        if (block.timestamp >= uint256(mandate.periodStart) + mandate.period) {
            mandate.periodStart = uint64(block.timestamp);
            mandate.spent = 0;
        }
        uint256 inPeriod = mandate.spent + spent;
        if (inPeriod > mandate.perPeriod) revert OverMandate(inPeriod, mandate.perPeriod);
        mandate.spent = uint128(inPeriod);
        emit AgentPaid(agent, orderHash, spent, inPeriod);
    }

    /// @notice Sends money out without using any Payvoy service. Takes as many approvals as the largest payment.
    function withdraw(Orders.Withdrawal calldata order, Orders.Approval[] calldata approvals)
        external
        nonReentrant
    {
        _requireNotFrozen();
        if (order.to == address(0) || order.to == address(this)) revert InvalidInput("to");
        bytes32 orderHash = _authorise(
            keccak256(abi.encode(Orders.WITHDRAWAL, order)),
            0,
            order.validUntil,
            APPROVER,
            _release(type(uint256).max, !_isKnownPayee(order.to)),
            approvals
        );
        emit Withdrawn(orderHash, order.to, order.token, order.amount);
        IERC20(order.token).safeTransfer(order.to, order.amount);
    }

    function _makePayment(
        bytes32 orderHash,
        Orders.Payment calldata order,
        FxDesk.Quote calldata quote,
        bytes calldata quoteSignature
    ) private returns (bytes32 receiptId, uint256 spent) {
        uint256 amount = order.invoiceId == 0
            ? order.amount
            : Math.min(order.amount, SETTLEMENT.amountDue(order.invoiceId));
        uint256 total = amount + SETTLEMENT.feeFor(order.token, amount);
        bool converts = order.fundingToken != order.token;
        if (converts) {
            if (
                quote.sellToken != order.fundingToken || quote.buyToken != order.token
                    || quote.buyAmount < total
            ) revert QuoteDoesNotFit();
            spent = quote.sellAmount;
        } else {
            spent = total;
        }
        if (spent > order.maxSpend) revert OverBudget(order.fundingToken, spent, order.maxSpend);
        if (converts) _settleQuote(quote, quoteSignature);

        IERC20(order.token).forceApprove(address(SETTLEMENT), total);
        (receiptId,,) = SETTLEMENT.pay(
            Settlement.PaymentRequest({
                payee: order.payee,
                token: order.token,
                amount: amount,
                invoiceId: order.invoiceId,
                memo: order.memo
            })
        );
        emit PaymentMade(orderHash, receiptId, order.fundingToken, spent);
    }

    // ------------------------------------------------------------------ pay runs

    /// @notice Releases a list of payments that was approved as a whole. The lines follow in as many transactions as
    ///         they need.
    function startPayRun(Orders.PayRun calldata order, Orders.Approval[] calldata approvals)
        external
        nonReentrant
        returns (bytes32 runId)
    {
        _requireNotFrozen();
        if (order.lineCount == 0 || order.linesRoot == 0) revert InvalidInput("lines");
        if (order.budgets.length == 0 || order.budgets.length > MAX_COINS) revert InvalidInput("budgets");
        if (order.purchases.length > MAX_COINS) revert InvalidInput("purchases");
        uint256 micros;
        for (uint256 i; i < order.budgets.length; ++i) {
            if (i != 0 && order.budgets[i].token <= order.budgets[i - 1].token) {
                revert InvalidInput("budgets");
            }
            micros = Math.saturatingAdd(micros, _valueOf(order.budgets[i].token, order.budgets[i].maxSpend));
        }
        runId = _authorise(
            Orders.hash(order),
            order.notBefore,
            order.validUntil,
            APPROVER,
            _release(micros, order.newPayees),
            approvals
        );
        _runs[runId] = Run({
            linesRoot: order.linesRoot,
            lineCount: order.lineCount,
            paid: 0,
            validUntil: order.validUntil,
            newPayees: order.newPayees,
            stopped: false
        });
        for (uint256 i; i < order.budgets.length; ++i) {
            uint256 maxSpend = order.budgets[i].maxSpend;
            if (maxSpend > type(uint120).max) revert InvalidInput("budgets");
            _runBudgets[runId][order.budgets[i].token] =
                RunBudget({left: uint120(maxSpend), mayBuy: 0, funding: true});
        }
        for (uint256 i; i < order.purchases.length; ++i) {
            uint256 maxAmount = order.purchases[i].maxAmount;
            RunBudget storage budget = _runBudgets[runId][order.purchases[i].token];
            if (maxAmount == 0 || maxAmount > type(uint120).max || budget.funding || budget.mayBuy != 0) {
                revert InvalidInput("purchases");
            }
            budget.mayBuy = uint120(maxAmount);
        }
        emit PayRunStarted(runId, order.linesRoot, order.lineCount);
    }

    /// @notice Turns part of a run's budget into a coin some of its payees get: only from a released coin, only into one
    ///         the approvers named, and never more than they allowed. Anyone may bring a quote, so a liquidity provider
    ///         could otherwise sell a run whatever it likes and earn the spread.
    function convertForPayRun(bytes32 runId, FxDesk.Quote calldata quote, bytes calldata quoteSignature)
        external
        nonReentrant
    {
        _requireNotFrozen();
        Run storage run = _openRun(runId);
        if (run.paid == run.lineCount) revert RunNotOpen(runId);
        RunBudget storage from = _runBudgets[runId][quote.sellToken];
        RunBudget storage to = _runBudgets[runId][quote.buyToken];
        if (!from.funding) revert QuoteDoesNotFit();
        if (from.left < quote.sellAmount) revert OverBudget(quote.sellToken, quote.sellAmount, from.left);
        if (to.mayBuy < quote.buyAmount) revert OverBudget(quote.buyToken, quote.buyAmount, to.mayBuy);
        from.left -= uint120(quote.sellAmount);
        to.mayBuy -= uint120(quote.buyAmount);
        to.left += uint120(quote.buyAmount);
        _settleQuote(quote, quoteSignature);
    }

    /// @notice Pays some lines of a run. A line that fails does not stop the others and can be tried again; a line that
    ///         was paid can never be paid twice.
    function payLines(bytes32 runId, Orders.PayLine[] calldata lines, bytes32[][] calldata proofs)
        external
        nonReentrant
    {
        _requireNotFrozen();
        Run storage run = _openRun(runId);
        if (lines.length != proofs.length) revert InvalidInput("proofs");
        for (uint256 i; i < lines.length; ++i) {
            if (gasleft() < LINE_GAS) revert NotEnoughGas();
            uint256 index = lines[i].index;
            if (
                index >= run.lineCount
                    || !MerkleProof.verifyCalldata(proofs[i], run.linesRoot, Orders.leaf(lines[i]))
            ) revert BadProof(index);
            if (!_isLinePaid(runId, index)) _payLine(runId, run, lines[i]);
        }
    }

    function _payLine(bytes32 runId, Run storage run, Orders.PayLine calldata line) private {
        if (!run.newPayees && !_isKnownPayee(line.payee)) {
            emit PayLineFailed(runId, line.index, abi.encodeWithSelector(UnknownPayee.selector, line.payee));
            return;
        }
        RunBudget storage budget = _runBudgets[runId][line.token];
        uint256 total = line.amount + SETTLEMENT.feeFor(line.token, line.amount);
        uint256 left = budget.left;
        if (total > left) {
            emit PayLineFailed(
                runId, line.index, abi.encodeWithSelector(OverBudget.selector, line.token, total, left)
            );
            return;
        }
        uint256 bit = 1 << (line.index % 256);
        _linesPaid[runId][line.index / 256] |= bit;
        IERC20(line.token).forceApprove(address(SETTLEMENT), total);
        try SETTLEMENT.pay(
            Settlement.PaymentRequest({
                payee: line.payee,
                token: line.token,
                amount: line.amount,
                invoiceId: line.invoiceId,
                memo: line.memo
            })
        ) returns (
            bytes32 receiptId, uint256 paid, uint256 fee
        ) {
            // An invoice line can cost less than planned, when part of the invoice was paid or a discount applies.
            budget.left = uint120(left - paid - fee);
            emit PayLinePaid(runId, line.index, receiptId);
            if (++run.paid == run.lineCount) emit PayRunFinished(runId);
        } catch (bytes memory reason) {
            _linesPaid[runId][line.index / 256] &= ~bit;
            IERC20(line.token).forceApprove(address(SETTLEMENT), 0);
            emit PayLineFailed(runId, line.index, reason);
        }
    }

    function _openRun(bytes32 runId) private view returns (Run storage run) {
        run = _runs[runId];
        if (run.lineCount == 0 || run.stopped) revert RunNotOpen(runId);
        if (block.timestamp > run.validUntil) revert OrderExpired(run.validUntil);
    }

    // ------------------------------------------------------------------ conversions

    /// @notice Converts money that stays in the account. It counts towards the daily limits like a payment. Otherwise one
    ///         approver and a dishonest liquidity provider could convert back and forth and drain the spread.
    function convert(
        Orders.Conversion calldata order,
        Orders.Approval[] calldata approvals,
        FxDesk.Quote calldata quote,
        bytes calldata quoteSignature
    ) external nonReentrant {
        _requireNotFrozen();
        _authorise(
            keccak256(abi.encode(Orders.CONVERSION, order)),
            order.notBefore,
            order.validUntil,
            APPROVER,
            _release(_valueOf(order.sellToken, order.sellAmount), false),
            approvals
        );
        if (
            quote.sellToken != order.sellToken || quote.buyToken != order.buyToken
                || quote.sellAmount != order.sellAmount || quote.buyAmount < order.minBuyAmount
        ) revert QuoteDoesNotFit();
        _settleQuote(quote, quoteSignature);
    }

    /// @notice Carries out a standing rule: whatever is above the amount to keep is converted into the chosen coin.
    ///         Anyone may trigger it; the rule itself sets every limit.
    function autoConvert(FxDesk.Quote calldata quote, bytes calldata quoteSignature) external nonReentrant {
        _requireNotFrozen();
        AutoConvertRule memory rule = _autoConvertRules[quote.sellToken];
        if (rule.into == address(0) || rule.into != quote.buyToken) revert NoAutoConvertRule();
        uint256 balance = IERC20(quote.sellToken).balanceOf(address(this));
        if (balance < rule.keep || balance - rule.keep < quote.sellAmount) {
            revert OverBudget(
                quote.sellToken, quote.sellAmount, balance > rule.keep ? balance - rule.keep : 0
            );
        }
        (uint256 fair,) = FX.referenceAmount(quote.sellToken, quote.buyToken, quote.sellAmount);
        if (quote.buyAmount * BPS < fair * (BPS - rule.maxSpreadBps)) revert QuoteDoesNotFit();
        _settleQuote(quote, quoteSignature);
    }

    function _settleQuote(FxDesk.Quote calldata quote, bytes calldata quoteSignature) private {
        IERC20(quote.sellToken).forceApprove(address(FX), quote.sellAmount);
        FX.settle(quote, quoteSignature, address(this));
    }

    // ------------------------------------------------------------------ escrow

    /// @notice Locks money for milestones of a deal. Counts as a payment to the seller, because the seller gets it if
    ///         nobody objects to the work in time.
    function fundEscrow(Orders.FundEscrow calldata order, Orders.Approval[] calldata approvals)
        external
        nonReentrant
    {
        _requireNotFrozen();
        MilestoneEscrow.Deal memory deal = ESCROW.getDeal(order.dealId);
        if (deal.token != order.token) revert InvalidInput("token");
        _authorise(
            keccak256(abi.encode(Orders.FUND_ESCROW, order)),
            order.notBefore,
            order.validUntil,
            APPROVER,
            _release(_valueOf(order.token, order.maxSpend), !_isKnownPayee(deal.seller)),
            approvals
        );
        IERC20(order.token).forceApprove(address(ESCROW), order.maxSpend);
        ESCROW.fund(order.dealId, order.firstMilestone, order.milestoneCount);
        IERC20(order.token).forceApprove(address(ESCROW), 0);
    }

    /// @notice Every other step of a deal, as buyer, seller, inspector or arbiter. Steps that decide who gets money take
    ///         as many approvals as a payment of the same size. The rest take one, and handing in work can be done by the
    ///         office. A frozen account can still ask for changes or open a dispute, so its deadlines are not lost.
    function decideEscrow(Orders.EscrowDecision calldata order, Orders.Approval[] calldata approvals)
        external
        nonReentrant
    {
        if (order.decision > uint8(type(Orders.Decision).max)) revert InvalidInput("decision");
        Orders.Decision decision = Orders.Decision(order.decision);
        uint256 needed = 1;
        if (
            decision == Orders.Decision.Approve || decision == Orders.Decision.ProposeSplit
                || decision == Orders.Decision.AcceptSplit || decision == Orders.Decision.Refund
                || decision == Orders.Decision.Resolve
        ) {
            _requireNotFrozen();
            needed = _levelFor(
                _valueOf(
                    ESCROW.getDeal(order.dealId).token,
                    ESCROW.getMilestone(order.dealId, order.milestone).amount
                ),
                false
            );
        }
        _authorise(
            keccak256(abi.encode(Orders.ESCROW_DECISION, order)),
            0,
            order.validUntil,
            decision == Orders.Decision.Submit ? APPROVER | OFFICE : APPROVER,
            needed,
            approvals
        );
        bytes32 dealId = order.dealId;
        uint256 milestone = order.milestone;
        if (decision == Orders.Decision.Agree) {
            ESCROW.agree(dealId);
        } else if (decision == Orders.Decision.Submit) {
            ESCROW.submit(dealId, milestone, order.documentHash);
        } else if (decision == Orders.Decision.Approve) {
            ESCROW.approve(dealId, milestone);
        } else if (decision == Orders.Decision.RequestChanges) {
            ESCROW.requestChanges(dealId, milestone, order.documentHash);
        } else if (decision == Orders.Decision.Extend) {
            ESCROW.extend(dealId, milestone, order.dueAt);
        } else if (decision == Orders.Decision.Dispute) {
            ESCROW.dispute(dealId, milestone, order.documentHash);
        } else if (decision == Orders.Decision.ProposeSplit) {
            ESCROW.proposeSplit(dealId, milestone, order.sellerBps);
        } else if (decision == Orders.Decision.AcceptSplit) {
            ESCROW.acceptSplit(dealId, milestone, order.sellerBps);
        } else if (decision == Orders.Decision.Refund) {
            ESCROW.refund(dealId, milestone);
        } else if (decision == Orders.Decision.Resolve) {
            ESCROW.resolve(dealId, milestone, order.sellerBps, order.documentHash);
        } else {
            ESCROW.close(dealId);
        }
    }
}
