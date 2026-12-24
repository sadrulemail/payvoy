// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {Base} from "./Base.t.sol";
import {MilestoneEscrow} from "../src/MilestoneEscrow.sol";
import {Settlement} from "../src/Settlement.sol";
import {IScreening} from "../src/interfaces/IScreening.sol";
import {TokenPull} from "../src/lib/TokenPull.sol";

contract EscrowTest is Base {
    address private buyer = makeAddr("buyer");
    address private seller = makeAddr("seller");
    address private inspector = makeAddr("inspector");
    bytes32 private dealId;

    function setUp() public override {
        super.setUp();
        mint(usd, buyer, 1_000_000 * ONE);
        vm.prank(buyer);
        usd.approve(address(escrow), type(uint256).max);
        dealId = openAndAgree(terms());
    }

    /// @dev $10,000 in three milestones; a week to review, two weeks to decide, 60% to the seller if nobody decides.
    function terms() private returns (MilestoneEscrow.DealTerms memory t) {
        t.buyer = buyer;
        t.seller = seller;
        t.arbiter = arbiter;
        t.inspector = inspector;
        t.token = address(usd);
        t.arbiterFeeBps = 200;
        t.fallbackSellerBps = 6_000;
        t.reviewPeriod = 7 days;
        t.arbiterPeriod = 14 days;
        t.acceptBy = uint64(block.timestamp + 5 days);
        t.documentHash = keccak256("contract");
        t.salt = salt();
        t.milestones = new MilestoneEscrow.MilestoneTerms[](3);
        t.milestones[0] =
            MilestoneEscrow.MilestoneTerms(uint128(3_000 * ONE), uint64(block.timestamp + 30 days));
        t.milestones[1] =
            MilestoneEscrow.MilestoneTerms(uint128(5_000 * ONE), uint64(block.timestamp + 60 days));
        t.milestones[2] =
            MilestoneEscrow.MilestoneTerms(uint128(2_000 * ONE), uint64(block.timestamp + 90 days));
    }

    function openAndAgree(MilestoneEscrow.DealTerms memory t) private returns (bytes32 id) {
        id = escrow.open(t);
        vm.prank(buyer);
        escrow.agree(id);
        vm.prank(seller);
        escrow.agree(id);
    }

    function fund(uint256 first, uint256 count) private {
        vm.prank(buyer);
        escrow.fund(dealId, first, count);
    }

    function deliver(uint256 index) private {
        vm.prank(seller);
        escrow.submit(dealId, index, keccak256("evidence"));
    }

    function milestone(uint256 index) private view returns (MilestoneEscrow.Milestone memory) {
        return escrow.getMilestone(dealId, index);
    }

    function expectOutcome(uint256 index, MilestoneEscrow.Outcome outcome) private view {
        assertEq(uint8(milestone(index).status), uint8(MilestoneEscrow.Status.Settled));
        assertEq(uint8(milestone(index).outcome), uint8(outcome));
    }

    function wrongStatus(uint256 index, MilestoneEscrow.Status status) private pure returns (bytes memory) {
        return abi.encodeWithSelector(MilestoneEscrow.WrongStatus.selector, index, status);
    }

    // ------------------------------------------------------------------ the normal way

    function test_fundDeliverApprove_paysTheSellerWithAReceiptFromTheBuyer() public {
        uint256 before = usd.balanceOf(buyer);
        fund(0, 1);
        assertEq(before - usd.balanceOf(buyer), 3_003 * ONE);
        assertEq(escrow.locked(address(usd)), 3_000 * ONE);
        deliver(0);
        vm.prank(buyer);
        escrow.approve(dealId, 0);
        assertEq(usd.balanceOf(seller), 3_000 * ONE);
        assertEq(escrow.locked(address(usd)), 0);
        expectOutcome(0, MilestoneEscrow.Outcome.Approved);

        Settlement.Receipt memory receipt = Settlement.Receipt({
            payer: buyer,
            payee: seller,
            token: address(usd),
            amount: 3_000 * ONE,
            fee: 0,
            invoiceId: 0,
            memo: escrow.milestoneRef(dealId, 0),
            paidAt: uint64(block.timestamp),
            number: 1
        });
        assertEq(settlement.verifyReceipt(receipt), block.number);
    }

    function test_silenceCountsAsAcceptance() public {
        fund(0, 3);
        deliver(0);
        vm.expectRevert(
            abi.encodeWithSelector(MilestoneEscrow.StillInReview.selector, block.timestamp + 7 days)
        );
        escrow.releaseAfterReview(dealId, 0);
        skip(7 days + 1);
        vm.startPrank(buyer);
        vm.expectRevert();
        escrow.requestChanges(dealId, 0, "late");
        vm.expectRevert();
        escrow.dispute(dealId, 0, "late");
        vm.stopPrank();
        vm.prank(stranger);
        escrow.releaseAfterReview(dealId, 0);
        assertEq(usd.balanceOf(seller), 3_000 * ONE);
        expectOutcome(0, MilestoneEscrow.Outcome.ReviewExpired);
    }

    function test_inspectorCanApproveDeliveredWorkOnly() public {
        fund(0, 1);
        vm.startPrank(inspector);
        vm.expectRevert(wrongStatus(0, MilestoneEscrow.Status.Funded));
        escrow.approve(dealId, 0);
        vm.stopPrank();
        deliver(0);
        vm.prank(inspector);
        escrow.requestChanges(dealId, 0, "crack");
        deliver(0);
        vm.prank(inspector);
        escrow.approve(dealId, 0);
        assertEq(usd.balanceOf(seller), 3_000 * ONE);
    }

    function test_buyerCanReleaseEarly() public {
        fund(0, 1);
        vm.prank(buyer);
        escrow.approve(dealId, 0);
        assertEq(usd.balanceOf(seller), 3_000 * ONE);
    }

    // ------------------------------------------------------------------ making the deal

    function test_bothSidesMustAgreeBeforeMoneyMoves() public {
        bytes32 id = escrow.open(terms());
        vm.startPrank(buyer);
        escrow.agree(id);
        vm.expectRevert(MilestoneEscrow.NotAgreed.selector);
        escrow.fund(id, 0, 1);
        vm.stopPrank();
        vm.prank(stranger);
        vm.expectRevert(MilestoneEscrow.NotAllowed.selector);
        escrow.agree(id);
        skip(5 days + 1);
        vm.prank(seller);
        vm.expectRevert(abi.encodeWithSelector(MilestoneEscrow.AcceptanceOver.selector, block.timestamp - 1));
        escrow.agree(id);
    }

    function test_open_isContentAddressedAndChecksTerms() public {
        MilestoneEscrow.DealTerms memory t = terms();
        bytes32 id = escrow.open(t);
        assertEq(id, escrow.dealIdOf(t));
        vm.expectRevert(abi.encodeWithSelector(MilestoneEscrow.DealExists.selector, id));
        escrow.open(t);

        t = terms();
        t.seller = buyer;
        expectInvalid("seller", t);
        t = terms();
        t.arbiter = seller;
        expectInvalid("arbiter", t);
        t = terms();
        t.inspector = seller;
        expectInvalid("inspector", t);
        t = terms();
        t.token = stranger;
        expectInvalid("token", t);
        t = terms();
        t.arbiterFeeBps = 1_001;
        expectInvalid("arbiterFeeBps", t);
        t = terms();
        t.fallbackSellerBps = 10_001;
        expectInvalid("fallbackSellerBps", t);
        t = terms();
        t.reviewPeriod = 1;
        expectInvalid("reviewPeriod", t);
        t = terms();
        t.arbiterPeriod = 91 days;
        expectInvalid("arbiterPeriod", t);
        t = terms();
        t.acceptBy = uint64(block.timestamp);
        expectInvalid("acceptBy", t);
        t = terms();
        t.documentHash = 0;
        expectInvalid("documentHash", t);
        t = terms();
        t.milestones = new MilestoneEscrow.MilestoneTerms[](0);
        expectInvalid("milestones", t);
        t.milestones = new MilestoneEscrow.MilestoneTerms[](25);
        expectInvalid("milestones", t);
        t = terms();
        t.milestones[1].amount = 0;
        expectInvalid("amount", t);
        t = terms();
        t.milestones[1].dueAt = uint64(block.timestamp);
        expectInvalid("dueAt", t);
    }

    function expectInvalid(string memory field, MilestoneEscrow.DealTerms memory t) private {
        vm.expectRevert(abi.encodeWithSelector(MilestoneEscrow.InvalidInput.selector, field));
        escrow.open(t);
    }

    function test_fund_onlyOnceInRangeOnTimeByTheBuyer() public {
        vm.prank(seller);
        vm.expectRevert(MilestoneEscrow.NotAllowed.selector);
        escrow.fund(dealId, 0, 1);
        vm.startPrank(buyer);
        vm.expectRevert(abi.encodeWithSelector(MilestoneEscrow.InvalidInput.selector, "count"));
        escrow.fund(dealId, 2, 2);
        vm.expectRevert(abi.encodeWithSelector(MilestoneEscrow.InvalidInput.selector, "count"));
        escrow.fund(dealId, 0, 0);
        escrow.fund(dealId, 0, 1);
        vm.expectRevert(wrongStatus(0, MilestoneEscrow.Status.Funded));
        escrow.fund(dealId, 0, 1);
        skip(61 days);
        vm.expectRevert();
        escrow.fund(dealId, 1, 1);
        escrow.extend(dealId, 1, uint64(block.timestamp + 10 days));
        escrow.fund(dealId, 1, 1);
        vm.stopPrank();
    }

    function test_fund_cannotDodgeTheFee() public {
        vm.startPrank(buyer);
        usd.approve(address(escrow), 3_000 * ONE);
        vm.expectRevert(
            abi.encodeWithSelector(
                TokenPull.NotEnoughFunds.selector,
                address(usd),
                3_003 * ONE,
                usd.balanceOf(buyer),
                3_000 * ONE
            )
        );
        escrow.fund(dealId, 0, 1);
        vm.stopPrank();
    }

    function test_close_stopsNewFundingButNotFundedWork() public {
        fund(0, 1);
        vm.prank(stranger);
        vm.expectRevert(MilestoneEscrow.NotAllowed.selector);
        escrow.close(dealId);
        vm.prank(seller);
        escrow.close(dealId);
        vm.startPrank(buyer);
        vm.expectRevert(MilestoneEscrow.DealIsClosed.selector);
        escrow.fund(dealId, 1, 1);
        escrow.approve(dealId, 0);
        vm.stopPrank();
        assertEq(usd.balanceOf(seller), 3_000 * ONE);
    }

    // ------------------------------------------------------------------ late and sent back

    function test_missedDate_letsTheBuyerTakeTheMoneyBack() public {
        fund(0, 1);
        uint256 before = usd.balanceOf(buyer);
        vm.prank(buyer);
        vm.expectRevert();
        escrow.refund(dealId, 0);
        skip(30 days + 1);
        vm.prank(seller);
        vm.expectRevert();
        escrow.submit(dealId, 0, "too late");
        vm.prank(seller);
        vm.expectRevert();
        escrow.dispute(dealId, 0, "blocking the refund");
        vm.prank(buyer);
        escrow.refund(dealId, 0);
        assertEq(usd.balanceOf(buyer) - before, 3_000 * ONE);
        expectOutcome(0, MilestoneEscrow.Outcome.DateMissed);
    }

    function test_requestingChangesOnTheLastDayGivesTimeToFixThem() public {
        fund(0, 1);
        skip(29 days);
        deliver(0);
        skip(7 days);
        vm.prank(buyer);
        escrow.requestChanges(dealId, 0, "scratches");
        assertEq(milestone(0).dueAt, block.timestamp + 7 days);
        vm.prank(buyer);
        vm.expectRevert();
        escrow.refund(dealId, 0);
        deliver(0);
        vm.prank(buyer);
        escrow.approve(dealId, 0);
        assertEq(usd.balanceOf(seller), 3_000 * ONE);
    }

    function test_sellerCanGiveTheMoneyBackAnyTime() public {
        fund(0, 2);
        uint256 before = usd.balanceOf(buyer);
        vm.prank(seller);
        escrow.refund(dealId, 1);
        assertEq(usd.balanceOf(buyer) - before, 5_000 * ONE);
        expectOutcome(1, MilestoneEscrow.Outcome.SellerRefunded);
        vm.prank(stranger);
        vm.expectRevert(MilestoneEscrow.NotAllowed.selector);
        escrow.refund(dealId, 0);
    }

    // ------------------------------------------------------------------ disputes

    function test_arbiterSplitsAndEarnsAFee() public {
        fund(1, 1);
        deliver(1);
        vm.prank(buyer);
        escrow.dispute(dealId, 1, "half is missing");
        uint256 before = usd.balanceOf(buyer);
        vm.prank(stranger);
        vm.expectRevert(MilestoneEscrow.NotAllowed.selector);
        escrow.resolve(dealId, 1, 10_000, "mine");
        vm.prank(arbiter);
        escrow.resolve(dealId, 1, 5_000, "decision");
        assertEq(usd.balanceOf(arbiter), 100 * ONE);
        assertEq(usd.balanceOf(seller), 2_450 * ONE);
        assertEq(usd.balanceOf(buyer) - before, 2_450 * ONE);
        expectOutcome(1, MilestoneEscrow.Outcome.ArbiterDecided);
    }

    function test_silentArbiterCannotLockTheMoney() public {
        fund(1, 1);
        deliver(1);
        vm.prank(buyer);
        escrow.dispute(dealId, 1, "half is missing");
        vm.expectRevert();
        escrow.resolveByTimeout(dealId, 1);
        skip(14 days + 1);
        vm.prank(arbiter);
        vm.expectRevert();
        escrow.resolve(dealId, 1, 0, "too late");
        uint256 before = usd.balanceOf(buyer);
        escrow.resolveByTimeout(dealId, 1);
        assertEq(usd.balanceOf(arbiter), 0);
        assertEq(usd.balanceOf(seller), 3_000 * ONE);
        assertEq(usd.balanceOf(buyer) - before, 2_000 * ONE);
        expectOutcome(1, MilestoneEscrow.Outcome.ArbiterSilent);
    }

    function test_sellerCanDisputeOnlyAfterDelivering() public {
        fund(0, 1);
        vm.prank(seller);
        vm.expectRevert(wrongStatus(0, MilestoneEscrow.Status.Funded));
        escrow.dispute(dealId, 0, "pay me anyway");
        deliver(0);
        vm.prank(buyer);
        escrow.requestChanges(dealId, 0, "never good enough");
        vm.prank(seller);
        escrow.dispute(dealId, 0, "it was fine");
        assertEq(uint8(milestone(0).status), uint8(MilestoneEscrow.Status.Disputed));
        vm.prank(stranger);
        vm.expectRevert(MilestoneEscrow.NotAllowed.selector);
        escrow.dispute(dealId, 0, "me too");
    }

    function test_sidesCanSettleBetweenThemselves() public {
        fund(1, 1);
        deliver(1);
        vm.prank(buyer);
        escrow.dispute(dealId, 1, "half is missing");
        vm.prank(seller);
        escrow.proposeSplit(dealId, 1, 8_000);
        vm.startPrank(buyer);
        vm.expectRevert(MilestoneEscrow.NoSuchProposal.selector);
        escrow.acceptSplit(dealId, 1, 7_000);
        escrow.proposeSplit(dealId, 1, 7_000);
        vm.expectRevert(MilestoneEscrow.NoSuchProposal.selector);
        escrow.acceptSplit(dealId, 1, 7_000);
        vm.stopPrank();
        vm.prank(seller);
        escrow.acceptSplit(dealId, 1, 7_000);
        assertEq(usd.balanceOf(seller), 3_500 * ONE);
        expectOutcome(1, MilestoneEscrow.Outcome.Agreed);
    }

    function test_oldOffersLapse() public {
        fund(0, 2);
        vm.prank(seller);
        escrow.proposeSplit(dealId, 0, 5_000);
        deliver(0);
        vm.prank(buyer);
        vm.expectRevert(MilestoneEscrow.NoSuchProposal.selector);
        escrow.acceptSplit(dealId, 0, 5_000);

        // An offer made during the review no longer binds the seller once the work counts as accepted.
        vm.prank(seller);
        escrow.proposeSplit(dealId, 0, 5_000);
        skip(7 days + 1);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(MilestoneEscrow.ReviewOver.selector, block.timestamp - 1));
        escrow.acceptSplit(dealId, 0, 5_000);
    }

    // ------------------------------------------------------------------ parties who cannot be paid

    function test_frozenSellerDoesNotBlockTheBuyersShare() public {
        fund(1, 1);
        deliver(1);
        vm.prank(buyer);
        escrow.dispute(dealId, 1, "half is missing");
        vm.prank(operator);
        usd.setFrozen(seller, true);
        uint256 before = usd.balanceOf(buyer);
        vm.prank(arbiter);
        escrow.resolve(dealId, 1, 5_000, "decision");
        assertEq(usd.balanceOf(buyer) - before, 2_450 * ONE);
        assertEq(escrow.owed(address(usd), seller), 2_450 * ONE);
        assertEq(escrow.totalOwed(address(usd)), 2_450 * ONE);

        vm.prank(operator);
        usd.setFrozen(seller, false);
        vm.prank(stranger);
        escrow.claimOwed(address(usd), seller);
        assertEq(usd.balanceOf(seller), 2_450 * ONE);
        vm.expectRevert(MilestoneEscrow.NothingOwed.selector);
        escrow.claimOwed(address(usd), seller);
    }

    function test_sanctionedBuyerDoesNotBlockTheSeller() public {
        fund(1, 1);
        deliver(1);
        vm.prank(buyer);
        escrow.dispute(dealId, 1, "half is missing");
        address[] memory list = new address[](1);
        list[0] = buyer;
        vm.prank(operator);
        screening.setBlocked(list, true);
        vm.prank(arbiter);
        escrow.resolve(dealId, 1, 0, "decision");
        assertEq(escrow.owed(address(usd), buyer), 4_900 * ONE);
        vm.expectRevert(abi.encodeWithSelector(MilestoneEscrow.Sanctioned.selector, buyer));
        escrow.claimOwed(address(usd), buyer);
    }

    function test_brokenScreeningOracleHoldsSharesInsteadOfLockingTheDeal() public {
        fund(0, 1);
        deliver(0);
        IScreening broken = new BrokenOracle();
        vm.prank(operator);
        screening.setUpstream(broken);
        vm.prank(buyer);
        escrow.approve(dealId, 0);
        assertEq(escrow.owed(address(usd), seller), 3_000 * ONE);
        vm.prank(operator);
        screening.setUpstream(IScreening(address(0)));
        escrow.claimOwed(address(usd), seller);
        assertEq(usd.balanceOf(seller), 3_000 * ONE);
    }

    function test_callerCannotStarveThePayoutOfGas() public {
        fund(0, 1);
        deliver(0);
        skip(7 days + 1);
        vm.expectRevert(MilestoneEscrow.NotEnoughGas.selector);
        escrow.releaseAfterReview{gas: 300_000}(dealId, 0);
        escrow.releaseAfterReview{gas: 600_000}(dealId, 0);
        assertEq(usd.balanceOf(seller), 3_000 * ONE);
        assertEq(escrow.totalOwed(address(usd)), 0);
    }

    function test_pauseStopsNewDealsButNeverAPayout() public {
        fund(0, 1);
        deliver(0);
        vm.startPrank(operator);
        escrow.pause();
        settlement.pause();
        vm.stopPrank();
        MilestoneEscrow.DealTerms memory t = terms();
        vm.expectRevert(Pausable.EnforcedPause.selector);
        escrow.open(t);
        vm.startPrank(buyer);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        escrow.fund(dealId, 1, 1);
        escrow.approve(dealId, 0);
        vm.stopPrank();
        assertEq(usd.balanceOf(seller), 3_000 * ONE);
        assertEq(settlement.receiptCount(), 1);
        vm.prank(operator);
        escrow.unpause();
    }

    // ------------------------------------------------------------------ fuzz

    /// @dev Whatever the split and the fee, nothing is lost and nothing is made up.
    function testFuzz_resolve_addsUp(uint128 amount, uint16 sellerBps, uint16 feeBps) public {
        amount = uint128(bound(amount, 1, 900_000 * ONE));
        sellerBps = uint16(bound(sellerBps, 0, 10_000));
        MilestoneEscrow.DealTerms memory t = terms();
        t.arbiterFeeBps = uint16(bound(feeBps, 0, 1_000));
        t.milestones[0].amount = amount;
        dealId = openAndAgree(t);
        fund(0, 1);
        deliver(0);
        vm.prank(buyer);
        escrow.dispute(dealId, 0, "?");
        uint256 before = usd.balanceOf(buyer);
        vm.prank(arbiter);
        escrow.resolve(dealId, 0, sellerBps, "!");
        uint256 toBuyer = usd.balanceOf(buyer) - before;
        assertEq(toBuyer + usd.balanceOf(seller) + usd.balanceOf(arbiter), amount);
        assertLe(usd.balanceOf(arbiter), uint256(amount) * t.arbiterFeeBps / 10_000);
        assertEq(usd.balanceOf(address(escrow)), 0);
    }
}

contract BrokenOracle is IScreening {
    function isSanctioned(address) external pure returns (bool) {
        revert("offline");
    }
}
