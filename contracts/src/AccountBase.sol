// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {FxDesk} from "./FxDesk.sol";
import {MilestoneEscrow} from "./MilestoneEscrow.sol";
import {Settlement} from "./Settlement.sol";
import {ISignatureVerifier} from "./interfaces/ISignatureVerifier.sol";
import {Orders} from "./lib/Orders.sol";

/// @title What both halves of a company account share: storage, and the check that enough people signed
/// @dev `CompanyAccount` moves money and `AccountRules` changes settings. One contract would exceed the 24 KB limit, so
///      the first passes calls it does not know to the second. Both inherit this file and therefore agree on storage.
abstract contract AccountBase is EIP712, ReentrancyGuardTransient {
    struct SignerKey {
        uint8 kind;
        bytes32 x;
        bytes32 y;
        uint8 roles;
    }

    struct Signer {
        uint8 kind;
        uint8 roles;
        bytes32 x;
        bytes32 y;
    }

    /// @param payeeDelay Seconds before an address added to the address book counts as known.
    /// @param tiers How much may leave the account per day (UTC) at each number of approvals, in millionths of a US
    ///        dollar, lowest first. The last tier has no upper end.
    struct Policy {
        uint8 adminApprovals;
        uint8 newPayeeApprovals;
        uint32 payeeDelay;
        Orders.Tier[] tiers;
    }

    struct Setup {
        SignerKey[] signers;
        Policy policy;
        address guardian;
        uint32 guardianDelay;
    }

    struct Mandate {
        address token;
        uint64 expiresAt;
        uint32 period;
        uint128 perPayment;
        uint128 perPeriod;
        uint128 spent;
        uint64 periodStart;
    }

    struct AutoConvertRule {
        address into;
        uint16 maxSpreadBps;
        uint256 keep;
    }

    struct Run {
        bytes32 linesRoot;
        uint32 lineCount;
        uint32 paid;
        uint64 validUntil;
        bool newPayees;
        bool stopped;
    }

    /// @param left What the run may still spend in this coin.
    /// @param mayBuy How much of this coin the run may still buy with the coins the approvers released.
    /// @param funding True for coins the approvers released; only those can be converted into others.
    struct RunBudget {
        uint120 left;
        uint120 mayBuy;
        bool funding;
    }

    struct DayTotal {
        uint64 day;
        uint192 micros;
    }

    struct Recovery {
        uint8 kind;
        uint64 readyAt;
        bytes32 x;
        bytes32 y;
    }

    uint8 internal constant ADMIN = 1;
    uint8 internal constant APPROVER = 2;
    uint8 internal constant OFFICE = 4;

    ISignatureVerifier public immutable VERIFIER;
    Settlement public immutable SETTLEMENT;
    MilestoneEscrow public immutable ESCROW;
    FxDesk public immutable FX;

    bool internal _initialized;
    bool internal _frozen;
    uint16 internal _adminCount;
    uint16 internal _approverCount;
    address internal _guardian;
    uint32 internal _guardianDelay;
    Recovery internal _recovery;
    Policy internal _policy;

    mapping(bytes32 signerId => Signer) internal _signers;
    /// @dev What was released today with a given number of approvals.
    mapping(uint256 approvals => DayTotal) internal _dayTotals;
    /// @dev True once an order was carried out or stopped.
    mapping(bytes32 orderHash => bool) internal _orderUsed;
    /// @dev The time from which an address counts as a known payee, or zero if it is not in the address book.
    mapping(address payee => uint64) internal _knownFrom;
    mapping(address agent => Mandate) internal _mandates;
    mapping(address token => AutoConvertRule) internal _autoConvertRules;
    /// @dev How many rules convert into a coin.
    mapping(address token => uint256) internal _rulesInto;
    mapping(bytes32 runId => Run) internal _runs;
    mapping(bytes32 runId => mapping(address token => RunBudget)) internal _runBudgets;
    mapping(bytes32 runId => mapping(uint256 word => uint256)) internal _linesPaid;

    event SignerSet(bytes32 indexed signerId, uint8 kind, bytes32 x, bytes32 y, uint8 roles);
    event PolicySet(uint8 adminApprovals, uint8 newPayeeApprovals, uint32 payeeDelay, Orders.Tier[] tiers);
    event PayeeSet(address indexed payee, uint64 knownFrom);
    event MandateSet(
        address indexed agent,
        address token,
        uint128 perPayment,
        uint128 perPeriod,
        uint32 period,
        uint64 expiresAt
    );
    event AutoConvertSet(address indexed token, address into, uint256 keep, uint16 maxSpreadBps);
    event GuardianSet(address guardian, uint32 delay);
    event FrozenSet(bool frozen);
    event OrderExecuted(bytes32 indexed orderHash, bytes32[] signerIds);
    event OrderStopped(bytes32 indexed orderHash);
    event PaymentMade(
        bytes32 indexed orderHash, bytes32 indexed receiptId, address fundingToken, uint256 spent
    );
    event AgentPaid(address indexed agent, bytes32 indexed orderHash, uint256 spent, uint256 spentInPeriod);
    event Withdrawn(bytes32 indexed orderHash, address indexed to, address token, uint256 amount);
    event PayRunStarted(bytes32 indexed runId, bytes32 linesRoot, uint32 lineCount);
    event PayLinePaid(bytes32 indexed runId, uint256 indexed index, bytes32 receiptId);
    event PayLineFailed(bytes32 indexed runId, uint256 indexed index, bytes reason);
    event PayRunFinished(bytes32 indexed runId);
    event RecoveryStarted(bytes32 indexed signerId, uint8 kind, bytes32 x, bytes32 y, uint64 readyAt);
    event RecoveryCancelled(bytes32 indexed signerId);
    event RecoveryFinished(bytes32 indexed signerId);

    error AlreadyInitialized();
    error InvalidInput(string field);
    error AccountFrozen();
    error TooEarly(uint64 notBefore);
    error OrderExpired(uint64 validUntil);
    error OrderAlreadyUsed(bytes32 orderHash);
    error ApprovalsMissing(uint256 needed, uint256 given);
    error ApprovalsOutOfOrder();
    error NotASigner(bytes32 signerId);
    error BadSignature(bytes32 signerId);
    error TooFewSigners();
    error OverBudget(address token, uint256 needed, uint256 allowed);
    error QuoteDoesNotFit();
    error NoMandate(address agent);
    error OverMandate(uint256 wanted, uint256 allowed);
    error UnknownPayee(address payee);
    error RunNotOpen(bytes32 runId);
    error BadProof(uint256 index);
    error CircularRule();
    error NoAutoConvertRule();
    error NotAllowed();
    error NotEnoughGas();

    constructor(ISignatureVerifier verifier, Settlement settlement, MilestoneEscrow escrow, FxDesk fx)
        EIP712("Payvoy Account", "1")
    {
        VERIFIER = verifier;
        SETTLEMENT = settlement;
        ESCROW = escrow;
        FX = fx;
        // The original is only a template. Nobody can take it over.
        _initialized = true;
    }

    // ------------------------------------------------------------------ checking signatures

    function _authoriseAdmins(bytes32 structHash, uint64 validUntil, Orders.Approval[] calldata approvals)
        internal
    {
        _authorise(structHash, 0, validUntil, ADMIN, _policy.adminApprovals, approvals);
    }

    /// @dev Approvals must come sorted by signer id. That makes sure nobody counts twice.
    function _authorise(
        bytes32 structHash,
        uint64 notBefore,
        uint64 validUntil,
        uint8 roles,
        uint256 needed,
        Orders.Approval[] calldata approvals
    ) internal returns (bytes32 orderHash) {
        orderHash = _useOrder(structHash, notBefore, validUntil);
        if (approvals.length < needed || approvals.length == 0) {
            revert ApprovalsMissing(needed, approvals.length);
        }
        bytes32[] memory signerIds = new bytes32[](approvals.length);
        bytes32 last;
        for (uint256 i; i < approvals.length; ++i) {
            bytes32 id = approvals[i].signerId;
            if (id <= last) revert ApprovalsOutOfOrder();
            last = id;
            Signer memory signer = _signers[id];
            if (signer.roles & roles == 0) revert NotASigner(id);
            if (!VERIFIER.isValid(signer.kind, signer.x, signer.y, orderHash, approvals[i].signature)) {
                revert BadSignature(id);
            }
            signerIds[i] = id;
        }
        emit OrderExecuted(orderHash, signerIds);
    }

    function _useOrder(bytes32 structHash, uint64 notBefore, uint64 validUntil)
        internal
        returns (bytes32 orderHash)
    {
        if (block.timestamp < notBefore) revert TooEarly(notBefore);
        if (block.timestamp > validUntil) revert OrderExpired(validUntil);
        orderHash = _hashTypedDataV4(structHash);
        if (_orderUsed[orderHash]) revert OrderAlreadyUsed(orderHash);
        _orderUsed[orderHash] = true;
    }

    function _requireNotFrozen() internal view {
        if (_frozen) revert AccountFrozen();
    }

    // ------------------------------------------------------------------ how many approvals

    /// @dev Value in millionths of a US dollar. Without a fresh price an amount counts as unlimited, which takes it to
    ///      the highest tier.
    function _valueOf(address token, uint256 amount) internal view returns (uint256) {
        (uint256 micros, bool fresh) = FX.usdValue(token, amount);
        return fresh ? micros : type(uint256).max;
    }

    /// @dev Says how many approvals an amount takes today and counts it towards the day. Because limits are daily totals,
    ///      cutting one large payment into many small ones does not get by with fewer people.
    function _release(uint256 micros, bool isNewPayee) internal returns (uint256 needed) {
        uint256 level = _levelFor(micros, true);
        uint64 today = uint64(block.timestamp / 1 days);
        DayTotal storage total = _dayTotals[level];
        uint256 released = Math.saturatingAdd(total.day == today ? total.micros : 0, micros);
        _dayTotals[level] = DayTotal({day: today, micros: uint192(Math.min(released, type(uint192).max))});
        return _withNewPayee(level, isNewPayee);
    }

    /// @dev The lowest number of approvals whose limit still has room.
    /// @param countToday False for decisions about money that was already counted when it left the account.
    function _levelFor(uint256 micros, bool countToday) internal view returns (uint256) {
        uint256 last = _policy.tiers.length - 1;
        for (uint256 i; i < last; ++i) {
            Orders.Tier storage tier = _policy.tiers[i];
            uint256 released = countToday ? _releasedToday(tier.approvals) : 0;
            if (Math.saturatingAdd(micros, released) <= tier.upTo) return tier.approvals;
        }
        return _policy.tiers[last].approvals;
    }

    /// @dev Extra approvals stop at "everyone", so a small company can still pay someone new.
    function _withNewPayee(uint256 level, bool isNewPayee) internal view returns (uint256) {
        return isNewPayee ? Math.min(level + _policy.newPayeeApprovals, _approverCount) : level;
    }

    function _releasedToday(uint256 level) internal view returns (uint256) {
        DayTotal storage total = _dayTotals[level];
        return total.day == block.timestamp / 1 days ? total.micros : 0;
    }

    function _isKnownPayee(address payee) internal view returns (bool) {
        uint64 from = _knownFrom[payee];
        return from != 0 && block.timestamp >= from;
    }

    function _isLinePaid(bytes32 runId, uint256 index) internal view returns (bool) {
        return _linesPaid[runId][index / 256] & (1 << (index % 256)) != 0;
    }

    function _signerIdOf(uint8 kind, bytes32 x, bytes32 y) internal pure returns (bytes32) {
        return keccak256(abi.encode(kind, x, y));
    }
}
