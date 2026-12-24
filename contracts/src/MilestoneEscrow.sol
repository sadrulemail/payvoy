// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {Settlement} from "./Settlement.sol";
import {IScreening} from "./interfaces/IScreening.sol";
import {TokenPull} from "./lib/TokenPull.sol";

/// @title Money held until the work is done, milestone by milestone
/// @notice Every way a deal can go has an end that nobody can block:
///         - the buyer says nothing about delivered work: after the review period anyone can release it;
///         - the seller misses the date: the buyer takes the money back;
///         - the arbiter stays silent: the split both sides agreed on beforehand applies;
///         - a side cannot receive the coin: its share waits for it and the other side is paid all the same.
///         No administrator can move or redirect money that is locked here. The screening list can hold back the share
///         of a blocked address, never the share of the other side.
contract MilestoneEscrow is AccessControl, Pausable, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    enum Status {
        None,
        Planned,
        Funded,
        Submitted,
        Disputed,
        Settled
    }

    /// @notice How a milestone ended.
    enum Outcome {
        None,
        Approved,
        ReviewExpired,
        Agreed,
        ArbiterDecided,
        ArbiterSilent,
        SellerRefunded,
        DateMissed
    }

    struct MilestoneTerms {
        uint128 amount;
        uint64 dueAt;
    }

    /// @param inspector Optional: may also approve delivered work or ask for changes, for example a surveyor.
    /// @param arbiterFeeBps Share of a disputed milestone the arbiter earns, only for a decision made in time.
    /// @param fallbackSellerBps The seller's share if the arbiter never decides.
    /// @param reviewPeriod Seconds the buyer has to look at delivered work.
    /// @param arbiterPeriod Seconds the arbiter has to decide.
    /// @param documentHash Salted hash of the contract document.
    struct DealTerms {
        address buyer;
        address seller;
        address arbiter;
        address inspector;
        address token;
        uint16 arbiterFeeBps;
        uint16 fallbackSellerBps;
        uint32 reviewPeriod;
        uint32 arbiterPeriod;
        uint64 acceptBy;
        bytes32 documentHash;
        uint256 salt;
        MilestoneTerms[] milestones;
    }

    struct Deal {
        address buyer;
        uint64 acceptBy;
        bool buyerAgreed;
        bool sellerAgreed;
        bool closed;
        address seller;
        uint32 reviewPeriod;
        uint32 arbiterPeriod;
        uint16 arbiterFeeBps;
        uint16 fallbackSellerBps;
        address arbiter;
        uint16 milestoneCount;
        address inspector;
        address token;
        bytes32 documentHash;
    }

    /// @param deadline End of the review while submitted, or of the arbiter's time while disputed.
    /// @param proposer Who offered the split that is on the table, if any. An offer lapses when the milestone moves on.
    struct Milestone {
        uint128 amount;
        uint64 dueAt;
        uint64 deadline;
        Status status;
        Outcome outcome;
        address proposer;
        uint16 proposedSellerBps;
        bytes32 evidenceHash;
    }

    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");
    uint256 public constant MAX_MILESTONES = 24;
    uint32 public constant MIN_PERIOD = 1 hours;
    uint32 public constant MAX_PERIOD = 90 days;
    uint16 public constant ARBITER_FEE_CEILING_BPS = 1000;
    uint256 private constant BPS = 10_000;
    /// @dev Enough for a payout through the settlement contract. Checked up front so that a caller cannot starve that
    ///      payout of gas and push it into `owed` on purpose.
    uint256 private constant PAYOUT_GAS = 400_000;

    Settlement public immutable SETTLEMENT;
    IScreening public immutable SCREENING;

    mapping(bytes32 dealId => Deal) private _deals;
    mapping(bytes32 dealId => mapping(uint256 index => Milestone)) private _milestones;
    /// @notice Money held for milestones that are not settled yet, per coin.
    mapping(address token => uint256) public locked;
    /// @notice Shares that could not be delivered and wait for their owner.
    mapping(address token => mapping(address party => uint256)) public owed;
    mapping(address token => uint256) public totalOwed;

    event DealOpened(bytes32 indexed dealId, address indexed buyer, address indexed seller, DealTerms terms);
    event DealAgreed(bytes32 indexed dealId, address indexed party);
    event DealClosed(bytes32 indexed dealId, address indexed by);
    event MilestoneFunded(bytes32 indexed dealId, uint256 indexed index, uint256 amount, uint256 fee);
    event MilestoneSubmitted(
        bytes32 indexed dealId, uint256 indexed index, bytes32 evidenceHash, uint64 reviewUntil
    );
    event ChangesRequested(
        bytes32 indexed dealId, uint256 indexed index, address by, bytes32 reasonHash, uint64 dueAt
    );
    event MilestoneExtended(bytes32 indexed dealId, uint256 indexed index, uint64 dueAt);
    event MilestoneDisputed(
        bytes32 indexed dealId, uint256 indexed index, address by, bytes32 reasonHash, uint64 decideBy
    );
    event SplitProposed(bytes32 indexed dealId, uint256 indexed index, address by, uint16 sellerBps);
    event MilestoneSettled(
        bytes32 indexed dealId,
        uint256 indexed index,
        Outcome outcome,
        uint256 toSeller,
        uint256 toBuyer,
        uint256 toArbiter,
        bytes32 decisionHash
    );
    event PayoutHeld(address indexed token, address indexed party, uint256 amount);
    event PayoutClaimed(address indexed token, address indexed party, uint256 amount);

    error InvalidInput(string field);
    error DealExists(bytes32 dealId);
    error UnknownDeal(bytes32 dealId);
    error NotAllowed();
    error AcceptanceOver(uint64 acceptBy);
    error NotAgreed();
    error DealIsClosed();
    error WrongStatus(uint256 index, Status status);
    error DateMissed(uint64 dueAt);
    error NotLateYet(uint64 dueAt);
    error ReviewOver(uint64 deadline);
    error StillInReview(uint64 deadline);
    error ArbiterTimeOver(uint64 deadline);
    error ArbiterStillHasTime(uint64 deadline);
    error NoSuchProposal();
    error NothingOwed();
    error Sanctioned(address who);
    error NotEnoughGas();

    constructor(address admin, Settlement settlement) {
        SETTLEMENT = settlement;
        SCREENING = settlement.SCREENING();
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(PAUSER_ROLE, admin);
    }

    // ------------------------------------------------------------------ making the deal

    /// @notice Puts the terms on record. Anyone may do this, because it binds nobody: the id is a hash of the terms and
    ///         the deal only starts once the buyer and the seller have each agreed to that id.
    function open(DealTerms calldata terms) external whenNotPaused returns (bytes32 dealId) {
        _checkTerms(terms);
        dealId = dealIdOf(terms);
        if (_deals[dealId].buyer != address(0)) revert DealExists(dealId);
        _deals[dealId] = Deal({
            buyer: terms.buyer,
            acceptBy: terms.acceptBy,
            buyerAgreed: false,
            sellerAgreed: false,
            closed: false,
            seller: terms.seller,
            reviewPeriod: terms.reviewPeriod,
            arbiterPeriod: terms.arbiterPeriod,
            arbiterFeeBps: terms.arbiterFeeBps,
            fallbackSellerBps: terms.fallbackSellerBps,
            arbiter: terms.arbiter,
            milestoneCount: uint16(terms.milestones.length),
            inspector: terms.inspector,
            token: terms.token,
            documentHash: terms.documentHash
        });
        for (uint256 i; i < terms.milestones.length; ++i) {
            Milestone storage milestone = _milestones[dealId][i];
            milestone.amount = terms.milestones[i].amount;
            milestone.dueAt = terms.milestones[i].dueAt;
            milestone.status = Status.Planned;
        }
        emit DealOpened(dealId, terms.buyer, terms.seller, terms);
    }

    function agree(bytes32 dealId) external whenNotPaused {
        Deal storage deal = _deal(dealId);
        if (block.timestamp > deal.acceptBy) revert AcceptanceOver(deal.acceptBy);
        if (deal.closed) revert DealIsClosed();
        if (msg.sender == deal.buyer) deal.buyerAgreed = true;
        else if (msg.sender == deal.seller) deal.sellerAgreed = true;
        else revert NotAllowed();
        emit DealAgreed(dealId, msg.sender);
    }

    /// @notice Ends the deal for milestones that are not funded yet. Funded ones run their course.
    function close(bytes32 dealId) external {
        Deal storage deal = _deal(dealId);
        _onlyParties(deal);
        if (deal.closed) revert DealIsClosed();
        deal.closed = true;
        emit DealClosed(dealId, msg.sender);
    }

    /// @notice The buyer locks the money for `count` milestones, starting at `first`. The service fee is charged here
    ///         and is not returned if the milestone is refunded later.
    function fund(bytes32 dealId, uint256 first, uint256 count) external nonReentrant whenNotPaused {
        Deal storage deal = _deal(dealId);
        if (msg.sender != deal.buyer) revert NotAllowed();
        if (!deal.buyerAgreed || !deal.sellerAgreed) revert NotAgreed();
        if (deal.closed) revert DealIsClosed();
        if (count == 0 || count > MAX_MILESTONES || first + count > deal.milestoneCount) {
            revert InvalidInput("count");
        }
        _screen(deal.buyer);
        _screen(deal.seller);

        address token = deal.token;
        uint256 total;
        for (uint256 i = first; i < first + count; ++i) {
            Milestone storage milestone = _milestones[dealId][i];
            if (milestone.status != Status.Planned) revert WrongStatus(i, milestone.status);
            if (block.timestamp > milestone.dueAt) revert DateMissed(milestone.dueAt);
            milestone.status = Status.Funded;
            total += milestone.amount;
        }
        uint256 fee = SETTLEMENT.feeFor(token, total);
        TokenPull.requireFunds(token, msg.sender, total + fee);
        locked[token] += total;
        TokenPull.pullExact(token, msg.sender, address(this), total);
        fee = TokenPull.pullFee(token, msg.sender, SETTLEMENT.feeReceiver(), fee);
        for (uint256 i = first; i < first + count; ++i) {
            // The fee belongs to the whole order; it is reported once, on the first milestone.
            emit MilestoneFunded(dealId, i, _milestones[dealId][i].amount, i == first ? fee : 0);
        }
    }

    // ------------------------------------------------------------------ delivering and reviewing

    /// @notice The seller hands in the work. Not possible after the due date: from then on the buyer may take the money
    ///         back, or give more time with `extend`.
    function submit(bytes32 dealId, uint256 index, bytes32 evidenceHash) external {
        Deal storage deal = _deal(dealId);
        if (msg.sender != deal.seller) revert NotAllowed();
        if (evidenceHash == 0) revert InvalidInput("evidenceHash");
        Milestone storage milestone = _milestoneIn(dealId, index, Status.Funded);
        if (block.timestamp > milestone.dueAt) revert DateMissed(milestone.dueAt);
        milestone.status = Status.Submitted;
        milestone.proposer = address(0);
        milestone.evidenceHash = evidenceHash;
        milestone.deadline = uint64(block.timestamp) + deal.reviewPeriod;
        emit MilestoneSubmitted(dealId, index, evidenceHash, milestone.deadline);
    }

    /// @notice Accepts the work and pays the seller. The buyer can do this at any time, even early or during a dispute;
    ///         an inspector only for work that was handed in.
    function approve(bytes32 dealId, uint256 index) external nonReentrant {
        Deal storage deal = _deal(dealId);
        Milestone storage milestone = _milestones[dealId][index];
        if (msg.sender == deal.buyer) {
            _requireActive(milestone, index);
        } else if (msg.sender == deal.inspector) {
            if (milestone.status != Status.Submitted) revert WrongStatus(index, milestone.status);
        } else {
            revert NotAllowed();
        }
        _settle(dealId, index, Outcome.Approved, BPS, 0, 0);
    }

    /// @notice Sends the work back. The seller gets at least one full review period to fix it, so asking for changes
    ///         on the last day cannot be used to take the money back.
    function requestChanges(bytes32 dealId, uint256 index, bytes32 reasonHash) external {
        Deal storage deal = _deal(dealId);
        if (msg.sender != deal.buyer && msg.sender != deal.inspector) revert NotAllowed();
        Milestone storage milestone = _milestoneIn(dealId, index, Status.Submitted);
        if (block.timestamp > milestone.deadline) revert ReviewOver(milestone.deadline);
        milestone.status = Status.Funded;
        milestone.proposer = address(0);
        milestone.deadline = 0;
        milestone.dueAt = uint64(Math.max(milestone.dueAt, block.timestamp + deal.reviewPeriod));
        emit ChangesRequested(dealId, index, msg.sender, reasonHash, milestone.dueAt);
    }

    /// @notice The buyer gives the seller more time.
    function extend(bytes32 dealId, uint256 index, uint64 newDueAt) external {
        if (msg.sender != _deal(dealId).buyer) revert NotAllowed();
        Milestone storage milestone = _milestones[dealId][index];
        if (milestone.status != Status.Planned && milestone.status != Status.Funded) {
            revert WrongStatus(index, milestone.status);
        }
        if (newDueAt <= milestone.dueAt || newDueAt <= block.timestamp) revert InvalidInput("dueAt");
        milestone.dueAt = newDueAt;
        emit MilestoneExtended(dealId, index, newDueAt);
    }

    /// @notice Pays the seller once the review period has passed without a word. Anyone can call it.
    function releaseAfterReview(bytes32 dealId, uint256 index) external nonReentrant {
        Milestone storage milestone = _milestoneIn(dealId, index, Status.Submitted);
        if (block.timestamp <= milestone.deadline) revert StillInReview(milestone.deadline);
        _settle(dealId, index, Outcome.ReviewExpired, BPS, 0, 0);
    }

    // ------------------------------------------------------------------ giving money back

    /// @notice Returns the whole milestone to the buyer: the seller may do this at any time, the buyer once the date
    ///         has passed without work handed in.
    function refund(bytes32 dealId, uint256 index) external nonReentrant {
        Deal storage deal = _deal(dealId);
        Milestone storage milestone = _milestones[dealId][index];
        if (msg.sender == deal.seller) {
            _requireActive(milestone, index);
            _settle(dealId, index, Outcome.SellerRefunded, 0, 0, 0);
        } else if (msg.sender == deal.buyer) {
            if (milestone.status != Status.Funded) revert WrongStatus(index, milestone.status);
            if (block.timestamp <= milestone.dueAt) revert NotLateYet(milestone.dueAt);
            _settle(dealId, index, Outcome.DateMissed, 0, 0, 0);
        } else {
            revert NotAllowed();
        }
    }

    /// @notice Offers the other side a split without an arbiter. A new offer from either side replaces the last one.
    function proposeSplit(bytes32 dealId, uint256 index, uint16 sellerBps) external {
        _onlyParties(_deal(dealId));
        if (sellerBps > BPS) revert InvalidInput("sellerBps");
        Milestone storage milestone = _milestones[dealId][index];
        _requireActive(milestone, index);
        milestone.proposer = msg.sender;
        milestone.proposedSellerBps = sellerBps;
        emit SplitProposed(dealId, index, msg.sender, sellerBps);
    }

    /// @param sellerBps Must repeat the share on offer, so a last-second change of the offer cannot slip through.
    function acceptSplit(bytes32 dealId, uint256 index, uint16 sellerBps) external nonReentrant {
        _onlyParties(_deal(dealId));
        Milestone storage milestone = _milestones[dealId][index];
        _requireActive(milestone, index);
        // Once the review time is over the work counts as accepted, so an old offer for less no longer binds the seller.
        if (milestone.status == Status.Submitted && block.timestamp > milestone.deadline) {
            revert ReviewOver(milestone.deadline);
        }
        address proposer = milestone.proposer;
        if (proposer == address(0) || proposer == msg.sender || milestone.proposedSellerBps != sellerBps) {
            revert NoSuchProposal();
        }
        _settle(dealId, index, Outcome.Agreed, sellerBps, 0, 0);
    }

    // ------------------------------------------------------------------ disputes

    /// @notice Hands the milestone to the arbiter. The buyer can do so while reviewing; the seller after work was handed
    ///         in and sent back. A seller who never delivered cannot, so a dispute cannot be used to block a refund.
    function dispute(bytes32 dealId, uint256 index, bytes32 reasonHash) external {
        Deal storage deal = _deal(dealId);
        Milestone storage milestone = _milestones[dealId][index];
        if (msg.sender == deal.buyer) {
            if (milestone.status != Status.Submitted) revert WrongStatus(index, milestone.status);
            if (block.timestamp > milestone.deadline) revert ReviewOver(milestone.deadline);
        } else if (msg.sender == deal.seller) {
            if (milestone.status != Status.Funded || milestone.evidenceHash == 0) {
                revert WrongStatus(index, milestone.status);
            }
            if (block.timestamp > milestone.dueAt) revert DateMissed(milestone.dueAt);
        } else {
            revert NotAllowed();
        }
        milestone.status = Status.Disputed;
        milestone.proposer = address(0);
        milestone.deadline = uint64(block.timestamp) + deal.arbiterPeriod;
        emit MilestoneDisputed(dealId, index, msg.sender, reasonHash, milestone.deadline);
    }

    /// @notice The arbiter decides. The fee comes out of the milestone first, then the rest is split.
    function resolve(bytes32 dealId, uint256 index, uint16 sellerBps, bytes32 decisionHash)
        external
        nonReentrant
    {
        Deal storage deal = _deal(dealId);
        if (msg.sender != deal.arbiter) revert NotAllowed();
        if (sellerBps > BPS) revert InvalidInput("sellerBps");
        Milestone storage milestone = _milestoneIn(dealId, index, Status.Disputed);
        if (block.timestamp > milestone.deadline) revert ArbiterTimeOver(milestone.deadline);
        _settle(dealId, index, Outcome.ArbiterDecided, sellerBps, deal.arbiterFeeBps, decisionHash);
    }

    /// @notice Applies the split agreed beforehand when the arbiter let the time pass. Anyone can call it.
    function resolveByTimeout(bytes32 dealId, uint256 index) external nonReentrant {
        Milestone storage milestone = _milestoneIn(dealId, index, Status.Disputed);
        if (block.timestamp <= milestone.deadline) revert ArbiterStillHasTime(milestone.deadline);
        _settle(dealId, index, Outcome.ArbiterSilent, _deals[dealId].fallbackSellerBps, 0, 0);
    }

    // ------------------------------------------------------------------ paying out

    function _settle(
        bytes32 dealId,
        uint256 index,
        Outcome outcome,
        uint256 sellerBps,
        uint256 arbiterFeeBps,
        bytes32 decisionHash
    ) private {
        if (gasleft() < PAYOUT_GAS) revert NotEnoughGas();
        Deal storage deal = _deals[dealId];
        Milestone storage milestone = _milestones[dealId][index];
        uint256 amount = milestone.amount;
        uint256 toArbiter = Math.mulDiv(amount, arbiterFeeBps, BPS);
        uint256 toSeller = Math.mulDiv(amount - toArbiter, sellerBps, BPS);
        uint256 toBuyer = amount - toArbiter - toSeller;
        address token = deal.token;

        milestone.status = Status.Settled;
        milestone.outcome = outcome;
        locked[token] -= amount;
        emit MilestoneSettled(dealId, index, outcome, toSeller, toBuyer, toArbiter, decisionHash);

        if (toSeller != 0) _paySeller(deal, dealId, index, token, toSeller);
        if (toBuyer != 0) _send(token, deal.buyer, toBuyer);
        if (toArbiter != 0) _send(token, deal.arbiter, toArbiter);
    }

    /// @dev Through the settlement contract, so the seller gets the same kind of receipt as for any other payment.
    function _paySeller(Deal storage deal, bytes32 dealId, uint256 index, address token, uint256 amount)
        private
    {
        address seller = deal.seller;
        Settlement.PaymentRequest memory request = Settlement.PaymentRequest({
            payee: seller, token: token, amount: amount, invoiceId: 0, memo: milestoneRef(dealId, index)
        });
        IERC20(token).forceApprove(address(SETTLEMENT), amount);
        try SETTLEMENT.payFor(deal.buyer, request) returns (bytes32) {}
        catch {
            IERC20(token).forceApprove(address(SETTLEMENT), 0);
            _hold(token, seller, amount);
        }
    }

    function _send(address token, address to, uint256 amount) private {
        if (_isBlocked(to) || !IERC20(token).trySafeTransfer(to, amount)) _hold(token, to, amount);
    }

    /// @dev If the screening list cannot answer, the share waits instead of stopping the other side's payout.
    function _isBlocked(address who) private view returns (bool) {
        try SCREENING.isSanctioned(who) returns (bool sanctioned) {
            return sanctioned;
        } catch {
            return true;
        }
    }

    function _hold(address token, address party, uint256 amount) private {
        owed[token][party] += amount;
        totalOwed[token] += amount;
        emit PayoutHeld(token, party, amount);
    }

    /// @notice Delivers a share that could not be delivered earlier. Anyone can trigger it; it only goes to its owner.
    function claimOwed(address token, address party) external nonReentrant {
        uint256 amount = owed[token][party];
        if (amount == 0) revert NothingOwed();
        _screen(party);
        owed[token][party] = 0;
        totalOwed[token] -= amount;
        emit PayoutClaimed(token, party, amount);
        IERC20(token).safeTransfer(party, amount);
    }

    // ------------------------------------------------------------------ administration

    /// @notice Stops new deals and new funding. Everything that lets locked money out keeps working.
    function pause() external onlyRole(PAUSER_ROLE) {
        _pause();
    }

    function unpause() external onlyRole(PAUSER_ROLE) {
        _unpause();
    }

    // ------------------------------------------------------------------ views and checks

    function getDeal(bytes32 dealId) external view returns (Deal memory) {
        return _deals[dealId];
    }

    function getMilestone(bytes32 dealId, uint256 index) external view returns (Milestone memory) {
        return _milestones[dealId][index];
    }

    function dealIdOf(DealTerms calldata terms) public view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), terms));
    }

    /// @notice The memo on receipts for a milestone.
    function milestoneRef(bytes32 dealId, uint256 index) public pure returns (bytes32) {
        return keccak256(abi.encode(dealId, index));
    }

    function _checkTerms(DealTerms calldata terms) private view {
        if (terms.buyer == address(0)) revert InvalidInput("buyer");
        if (terms.seller == address(0) || terms.seller == terms.buyer) revert InvalidInput("seller");
        if (terms.arbiter == address(0) || terms.arbiter == terms.buyer || terms.arbiter == terms.seller) {
            revert InvalidInput("arbiter");
        }
        if (terms.inspector != address(0) && terms.inspector == terms.seller) {
            revert InvalidInput("inspector");
        }
        if (terms.token.code.length == 0) revert InvalidInput("token");
        if (terms.arbiterFeeBps > ARBITER_FEE_CEILING_BPS) revert InvalidInput("arbiterFeeBps");
        if (terms.fallbackSellerBps > BPS) revert InvalidInput("fallbackSellerBps");
        if (terms.reviewPeriod < MIN_PERIOD || terms.reviewPeriod > MAX_PERIOD) {
            revert InvalidInput("reviewPeriod");
        }
        if (terms.arbiterPeriod < MIN_PERIOD || terms.arbiterPeriod > MAX_PERIOD) {
            revert InvalidInput("arbiterPeriod");
        }
        if (terms.acceptBy <= block.timestamp) revert InvalidInput("acceptBy");
        if (terms.documentHash == 0) revert InvalidInput("documentHash");
        uint256 count = terms.milestones.length;
        if (count == 0 || count > MAX_MILESTONES) revert InvalidInput("milestones");
        for (uint256 i; i < count; ++i) {
            if (terms.milestones[i].amount == 0) revert InvalidInput("amount");
            if (terms.milestones[i].dueAt <= block.timestamp) revert InvalidInput("dueAt");
        }
    }

    function _deal(bytes32 dealId) private view returns (Deal storage deal) {
        deal = _deals[dealId];
        if (deal.buyer == address(0)) revert UnknownDeal(dealId);
    }

    function _milestoneIn(bytes32 dealId, uint256 index, Status expected)
        private
        view
        returns (Milestone storage milestone)
    {
        milestone = _milestones[dealId][index];
        if (milestone.status != expected) revert WrongStatus(index, milestone.status);
    }

    /// @dev Active means the money is here and not settled yet.
    function _requireActive(Milestone storage milestone, uint256 index) private view {
        Status status = milestone.status;
        if (status != Status.Funded && status != Status.Submitted && status != Status.Disputed) {
            revert WrongStatus(index, status);
        }
    }

    function _onlyParties(Deal storage deal) private view {
        if (msg.sender != deal.buyer && msg.sender != deal.seller) revert NotAllowed();
    }

    function _screen(address who) private view {
        if (SCREENING.isSanctioned(who)) revert Sanctioned(who);
    }
}
