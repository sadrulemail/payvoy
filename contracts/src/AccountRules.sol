// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AccountBase} from "./AccountBase.sol";
import {FxDesk} from "./FxDesk.sol";
import {MilestoneEscrow} from "./MilestoneEscrow.sol";
import {Settlement} from "./Settlement.sol";
import {ISignatureVerifier} from "./interfaces/ISignatureVerifier.sol";
import {Orders} from "./lib/Orders.sol";

/// @title The rules of a company account: who may sign, how many must, and who counts as known
/// @notice Runs inside each company account; this address itself holds nothing. Also issues the account's invoices.
contract AccountRules is AccountBase {
    uint256 private constant BPS = 10_000;
    uint256 private constant MAX_TIERS = 5;
    uint32 private constant MAX_DELAY = 90 days;

    constructor(ISignatureVerifier verifier, Settlement settlement, MilestoneEscrow escrow, FxDesk fx)
        AccountBase(verifier, settlement, escrow, fx)
    {}

    /// @notice Called by the factory in the same transaction that creates the account.
    function initialize(Setup calldata setup) external {
        if (_initialized) revert AlreadyInitialized();
        _initialized = true;
        for (uint256 i; i < setup.signers.length; ++i) {
            SignerKey calldata key = setup.signers[i];
            _setSigner(key.kind, key.x, key.y, key.roles);
        }
        _setPolicy(
            setup.policy.adminApprovals,
            setup.policy.newPayeeApprovals,
            setup.policy.payeeDelay,
            setup.policy.tiers
        );
        if (setup.guardian != address(0)) _setGuardian(setup.guardian, setup.guardianDelay);
    }

    // ------------------------------------------------------------------ settings

    /// @notice Adds a key, changes its roles, or removes it with `roles` zero.
    function setSigner(Orders.SetSigner calldata order, Orders.Approval[] calldata approvals)
        external
        nonReentrant
    {
        _authoriseAdmins(keccak256(abi.encode(Orders.SET_SIGNER, order)), order.validUntil, approvals);
        _setSigner(order.kind, order.x, order.y, order.roles);
        _requireEnoughSigners();
    }

    function setPolicy(Orders.SetPolicy calldata order, Orders.Approval[] calldata approvals)
        external
        nonReentrant
    {
        _authoriseAdmins(Orders.hash(order), order.validUntil, approvals);
        _setPolicy(order.adminApprovals, order.newPayeeApprovals, order.payeeDelay, order.tiers);
    }

    /// @notice Adds addresses to the address book or removes them. A new address counts as known after the delay.
    function setPayees(Orders.SetPayees calldata order, Orders.Approval[] calldata approvals)
        external
        nonReentrant
    {
        _authoriseAdmins(Orders.hash(order), order.validUntil, approvals);
        for (uint256 i; i < order.payees.length; ++i) {
            address payee = order.payees[i];
            if (payee == address(0) || payee == address(this)) revert InvalidInput("payees");
            uint64 from = order.known ? uint64(block.timestamp) + _policy.payeeDelay : 0;
            // Adding an address again does not restart its waiting time.
            if (order.known && _knownFrom[payee] != 0) continue;
            _knownFrom[payee] = from;
            emit PayeeSet(payee, from);
        }
    }

    /// @notice Gives a software agent a spending limit. Taking a mandate away needs just one administrator.
    function setMandate(Orders.SetMandate calldata order, Orders.Approval[] calldata approvals)
        external
        nonReentrant
    {
        bytes32 structHash = keccak256(abi.encode(Orders.SET_MANDATE, order));
        if (order.perPayment == 0) {
            _authorise(structHash, 0, order.validUntil, ADMIN, 1, approvals);
            delete _mandates[order.agent];
            emit MandateSet(order.agent, order.token, 0, 0, 0, 0);
            return;
        }
        _authoriseAdmins(structHash, order.validUntil, approvals);
        if (order.agent == address(0)) revert InvalidInput("agent");
        if (order.perPeriod > type(uint128).max || order.perPayment > order.perPeriod) {
            revert InvalidInput("perPayment");
        }
        if (order.period == 0) revert InvalidInput("period");
        _mandates[order.agent] = Mandate({
            token: order.token,
            expiresAt: order.expiresAt,
            period: order.period,
            perPayment: uint128(order.perPayment),
            perPeriod: uint128(order.perPeriod),
            spent: 0,
            periodStart: uint64(block.timestamp)
        });
        emit MandateSet(
            order.agent,
            order.token,
            uint128(order.perPayment),
            uint128(order.perPeriod),
            order.period,
            order.expiresAt
        );
    }

    /// @notice Sets a standing rule to convert incoming money. A coin that is the target of a rule cannot have a rule of
    ///         its own, so money never travels in circles paying the spread each time.
    function setAutoConvert(Orders.SetAutoConvert calldata order, Orders.Approval[] calldata approvals)
        external
        nonReentrant
    {
        _authoriseAdmins(keccak256(abi.encode(Orders.SET_AUTO_CONVERT, order)), order.validUntil, approvals);
        address previous = _autoConvertRules[order.token].into;
        if (previous != address(0)) --_rulesInto[previous];
        delete _autoConvertRules[order.token];
        if (order.into != address(0)) {
            if (
                order.into == order.token || _autoConvertRules[order.into].into != address(0)
                    || _rulesInto[order.token] != 0
            ) revert CircularRule();
            if (order.maxSpreadBps > BPS) revert InvalidInput("maxSpreadBps");
            ++_rulesInto[order.into];
            _autoConvertRules[order.token] =
                AutoConvertRule({into: order.into, maxSpreadBps: order.maxSpreadBps, keep: order.keep});
        }
        emit AutoConvertSet(order.token, order.into, order.keep, order.maxSpreadBps);
    }

    /// @notice Freezing takes one administrator or approver, so whoever spots trouble can act at once. Lifting it takes
    ///         the same approvals as any other setting.
    function setFrozen(Orders.SetFrozen calldata order, Orders.Approval[] calldata approvals)
        external
        nonReentrant
    {
        bytes32 structHash = keccak256(abi.encode(Orders.SET_FROZEN, order));
        if (order.frozen) _authorise(structHash, 0, order.validUntil, ADMIN | APPROVER, 1, approvals);
        else _authoriseAdmins(structHash, order.validUntil, approvals);
        _frozen = order.frozen;
        emit FrozenSet(order.frozen);
    }

    /// @notice Kills a signed order before it runs, or the rest of a pay run that is under way.
    function stopOrder(Orders.StopOrder calldata order, Orders.Approval[] calldata approvals)
        external
        nonReentrant
    {
        _authorise(
            keccak256(abi.encode(Orders.STOP_ORDER, order)),
            0,
            order.validUntil,
            ADMIN | APPROVER,
            1,
            approvals
        );
        _orderUsed[order.orderHash] = true;
        if (_runs[order.orderHash].lineCount != 0) _runs[order.orderHash].stopped = true;
        emit OrderStopped(order.orderHash);
    }

    // ------------------------------------------------------------------ recovery

    /// @notice Names someone who can bring in a new administrator if the company loses its keys, such as its law firm.
    ///         Optional. The new key only works after the delay, and any signer can stop it until then.
    function setGuardian(Orders.SetGuardian calldata order, Orders.Approval[] calldata approvals)
        external
        nonReentrant
    {
        _authoriseAdmins(keccak256(abi.encode(Orders.SET_GUARDIAN, order)), order.validUntil, approvals);
        _setGuardian(order.guardian, order.delay);
    }

    function startRecovery(uint8 kind, bytes32 x, bytes32 y) external {
        if (_guardian == address(0) || msg.sender != _guardian) revert NotAllowed();
        if (!VERIFIER.isValidKey(kind, x, y)) revert InvalidInput("key");
        uint64 readyAt = uint64(block.timestamp) + _guardianDelay;
        _recovery = Recovery({kind: kind, readyAt: readyAt, x: x, y: y});
        emit RecoveryStarted(_signerIdOf(kind, x, y), kind, x, y, readyAt);
    }

    function cancelRecovery(Orders.CancelRecovery calldata order, Orders.Approval[] calldata approvals)
        external
        nonReentrant
    {
        _authorise(
            keccak256(abi.encode(Orders.CANCEL_RECOVERY, order)),
            0,
            order.validUntil,
            ADMIN | APPROVER,
            1,
            approvals
        );
        Recovery memory pending = _recovery;
        if (pending.readyAt == 0 || _signerIdOf(pending.kind, pending.x, pending.y) != order.signerId) {
            revert InvalidInput("signerId");
        }
        delete _recovery;
        emit RecoveryCancelled(order.signerId);
    }

    function finishRecovery() external nonReentrant {
        Recovery memory pending = _recovery;
        if (pending.readyAt == 0) revert NotAllowed();
        if (block.timestamp < pending.readyAt) revert TooEarly(pending.readyAt);
        delete _recovery;
        _setSigner(pending.kind, pending.x, pending.y, ADMIN | APPROVER);
        emit RecoveryFinished(_signerIdOf(pending.kind, pending.x, pending.y));
    }

    // ------------------------------------------------------------------ invoices

    /// @notice Issues an invoice. The payee is always this account, so an office key can never point an invoice at an
    ///         outsider.
    function issueInvoice(Orders.Invoice calldata order, Orders.Approval[] calldata approvals)
        external
        nonReentrant
        returns (bytes32 invoiceId)
    {
        _authorise(
            keccak256(abi.encode(Orders.INVOICE, order)), 0, order.validUntil, APPROVER | OFFICE, 1, approvals
        );
        return SETTLEMENT.issue(
            Settlement.InvoiceTerms({
                payee: address(this),
                payer: order.payer,
                token: order.token,
                amount: order.amount,
                dueAt: order.dueAt,
                discountUntil: order.discountUntil,
                discountBps: order.discountBps,
                documentHash: order.documentHash
            })
        );
    }

    function cancelInvoice(Orders.InvoiceCancellation calldata order, Orders.Approval[] calldata approvals)
        external
        nonReentrant
    {
        _authorise(
            keccak256(abi.encode(Orders.INVOICE_CANCELLATION, order)),
            0,
            order.validUntil,
            APPROVER | OFFICE,
            1,
            approvals
        );
        SETTLEMENT.cancel(order.invoiceId);
    }

    // ------------------------------------------------------------------ writing settings

    function _setSigner(uint8 kind, bytes32 x, bytes32 y, uint8 roles) private {
        if (roles > (ADMIN | APPROVER | OFFICE)) revert InvalidInput("roles");
        if (!VERIFIER.isValidKey(kind, x, y)) revert InvalidInput("key");
        bytes32 id = _signerIdOf(kind, x, y);
        uint8 before = _signers[id].roles;
        if (before & ADMIN != 0) --_adminCount;
        if (before & APPROVER != 0) --_approverCount;
        if (roles & ADMIN != 0) ++_adminCount;
        if (roles & APPROVER != 0) ++_approverCount;
        if (roles == 0) delete _signers[id];
        else _signers[id] = Signer({kind: kind, roles: roles, x: x, y: y});
        emit SignerSet(id, kind, x, y, roles);
    }

    function _setPolicy(
        uint8 adminApprovals,
        uint8 newPayeeApprovals,
        uint32 payeeDelay,
        Orders.Tier[] calldata tiers
    ) private {
        if (adminApprovals == 0) revert InvalidInput("adminApprovals");
        if (payeeDelay > MAX_DELAY) revert InvalidInput("payeeDelay");
        if (tiers.length == 0 || tiers.length > MAX_TIERS) revert InvalidInput("tiers");
        delete _policy.tiers;
        for (uint256 i; i < tiers.length; ++i) {
            bool rises = i == 0
                ? tiers[0].approvals != 0
                : tiers[i].upTo > tiers[i - 1].upTo && tiers[i].approvals >= tiers[i - 1].approvals;
            if (!rises || (i == tiers.length - 1 && tiers[i].upTo != type(uint128).max)) {
                revert InvalidInput("tiers");
            }
            _policy.tiers.push(tiers[i]);
        }
        _policy.adminApprovals = adminApprovals;
        _policy.newPayeeApprovals = newPayeeApprovals;
        _policy.payeeDelay = payeeDelay;
        _requireEnoughSigners();
        emit PolicySet(adminApprovals, newPayeeApprovals, payeeDelay, tiers);
    }

    function _setGuardian(address guardian_, uint32 delay) private {
        if (guardian_ != address(0) && (delay < 1 days || delay > MAX_DELAY)) revert InvalidInput("delay");
        _guardian = guardian_;
        _guardianDelay = delay;
        delete _recovery;
        emit GuardianSet(guardian_, delay);
    }

    /// @dev Refuses any change after which the largest payment or the next setting could no longer be approved.
    function _requireEnoughSigners() private view {
        if (
            _adminCount < _policy.adminApprovals
                || _approverCount < _policy.tiers[_policy.tiers.length - 1].approvals
        ) revert TooFewSigners();
    }

    // ------------------------------------------------------------------ views

    /// @notice How many approvals it takes right now to let `amount` of `token` go to `payee`, with what was released
    ///         today taken into account. Zero as payee leaves out the extra approvals for new addresses.
    function approvalsFor(address token, uint256 amount, address payee) external view returns (uint256) {
        return
            _withNewPayee(
                _levelFor(_valueOf(token, amount), true), payee != address(0) && !_isKnownPayee(payee)
            );
    }

    /// @notice How many approvals it takes to decide about `amount` of `token` that already sits in escrow.
    function approvalsForDecision(address token, uint256 amount) external view returns (uint256) {
        return _levelFor(_valueOf(token, amount), false);
    }

    /// @notice What left the account today (UTC) with exactly this many approvals, in millionths of a US dollar.
    function releasedToday(uint256 approvals) external view returns (uint256) {
        return _releasedToday(approvals);
    }

    function isKnownPayee(address payee) external view returns (bool) {
        return _isKnownPayee(payee);
    }

    function knownFrom(address payee) external view returns (uint64) {
        return _knownFrom[payee];
    }

    function getPolicy() external view returns (Policy memory) {
        return _policy;
    }

    function getSigner(bytes32 signerId) external view returns (Signer memory) {
        return _signers[signerId];
    }

    function signerCounts() external view returns (uint256 admins, uint256 approvers) {
        return (_adminCount, _approverCount);
    }

    function isFrozen() external view returns (bool) {
        return _frozen;
    }

    function isOrderUsed(bytes32 orderHash) external view returns (bool) {
        return _orderUsed[orderHash];
    }

    function getMandate(address agent) external view returns (Mandate memory) {
        return _mandates[agent];
    }

    function getAutoConvertRule(address token) external view returns (AutoConvertRule memory) {
        return _autoConvertRules[token];
    }

    function getGuardian() external view returns (address guardian, uint32 delay, Recovery memory pending) {
        return (_guardian, _guardianDelay, _recovery);
    }

    function getRun(bytes32 runId) external view returns (Run memory) {
        return _runs[runId];
    }

    function getRunBudget(bytes32 runId, address token) external view returns (RunBudget memory) {
        return _runBudgets[runId][token];
    }

    function isLinePaid(bytes32 runId, uint256 index) external view returns (bool) {
        return _isLinePaid(runId, index);
    }

    function signerIdOf(uint8 kind, bytes32 x, bytes32 y) external pure returns (bytes32) {
        return _signerIdOf(kind, x, y);
    }
}
