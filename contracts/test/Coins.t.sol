// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {Base} from "./Base.t.sol";
import {AuditAnchor} from "../src/AuditAnchor.sol";
import {DemoPriceFeed} from "../src/DemoPriceFeed.sol";
import {DemoStablecoin} from "../src/DemoStablecoin.sol";
import {Screening} from "../src/Screening.sol";
import {IScreening} from "../src/interfaces/IScreening.sol";

contract CoinsTest is Base {
    uint256 private payerKey = 0xBEEF;
    address private payer;
    bytes32 private constant NONCE = "invoice-1";

    function setUp() public override {
        super.setUp();
        payer = vm.addr(payerKey);
        mint(usd, payer, 1_000 * ONE);
    }

    function authorise(bytes32 typeHash, address to, uint256 value, uint256 from, uint256 until)
        private
        view
        returns (uint8 v, bytes32 r, bytes32 s)
    {
        bytes32 structHash = keccak256(abi.encode(typeHash, payer, to, value, from, until, NONCE));
        return vm.sign(payerKey, keccak256(abi.encodePacked("\x19\x01", usd.DOMAIN_SEPARATOR(), structHash)));
    }

    function test_transferWithAuthorization_movesMoneyWithoutAFeeForThePayer() public {
        uint256 until = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) =
            authorise(usd.TRANSFER_WITH_AUTHORIZATION_TYPEHASH(), stranger, 40 * ONE, 0, until);
        usd.transferWithAuthorization(payer, stranger, 40 * ONE, 0, until, NONCE, abi.encodePacked(r, s, v));
        assertEq(usd.balanceOf(stranger), 40 * ONE);
        assertTrue(usd.authorizationState(payer, NONCE));

        vm.expectRevert(
            abi.encodeWithSelector(DemoStablecoin.AuthorizationAlreadyUsed.selector, payer, NONCE)
        );
        usd.transferWithAuthorization(payer, stranger, 40 * ONE, 0, until, NONCE, v, r, s);
    }

    function test_transferWithAuthorization_checksTimeAndSignature() public {
        uint256 until = block.timestamp + 1 hours;
        bytes32 typeHash = usd.TRANSFER_WITH_AUTHORIZATION_TYPEHASH();
        (uint8 v, bytes32 r, bytes32 s) = authorise(typeHash, stranger, ONE, block.timestamp + 10, until);
        vm.expectRevert(
            abi.encodeWithSelector(DemoStablecoin.AuthorizationNotYetValid.selector, block.timestamp + 10)
        );
        usd.transferWithAuthorization(payer, stranger, ONE, block.timestamp + 10, until, NONCE, v, r, s);

        (v, r, s) = authorise(typeHash, stranger, ONE, 0, until);
        vm.expectRevert(DemoStablecoin.InvalidAuthorization.selector);
        usd.transferWithAuthorization(payer, stranger, 2 * ONE, 0, until, NONCE, v, r, s);

        vm.warp(until);
        vm.expectRevert(abi.encodeWithSelector(DemoStablecoin.AuthorizationExpired.selector, until));
        usd.transferWithAuthorization(payer, stranger, ONE, 0, until, NONCE, v, r, s);
    }

    function test_receiveWithAuthorization_onlyThePayeeCanSubmit() public {
        uint256 until = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) =
            authorise(usd.RECEIVE_WITH_AUTHORIZATION_TYPEHASH(), stranger, ONE, 0, until);
        vm.expectRevert(DemoStablecoin.CallerMustBePayee.selector);
        usd.receiveWithAuthorization(payer, stranger, ONE, 0, until, NONCE, v, r, s);
        vm.prank(stranger);
        usd.receiveWithAuthorization(payer, stranger, ONE, 0, until, NONCE, v, r, s);
        assertEq(usd.balanceOf(stranger), ONE);
    }

    function test_cancelAuthorization_stopsALaterTransfer() public {
        bytes32 structHash = keccak256(abi.encode(usd.CANCEL_AUTHORIZATION_TYPEHASH(), payer, NONCE));
        (uint8 v, bytes32 r, bytes32 s) =
            vm.sign(payerKey, keccak256(abi.encodePacked("\x19\x01", usd.DOMAIN_SEPARATOR(), structHash)));
        vm.expectRevert(DemoStablecoin.InvalidAuthorization.selector);
        usd.cancelAuthorization(stranger, NONCE, v, r, s);
        usd.cancelAuthorization(payer, NONCE, v, r, s);
        uint256 until = block.timestamp + 1 hours;
        (v, r, s) = authorise(usd.TRANSFER_WITH_AUTHORIZATION_TYPEHASH(), stranger, ONE, 0, until);
        vm.expectRevert(
            abi.encodeWithSelector(DemoStablecoin.AuthorizationAlreadyUsed.selector, payer, NONCE)
        );
        usd.transferWithAuthorization(payer, stranger, ONE, 0, until, NONCE, v, r, s);
    }

    function test_issuerCanFreezeAndPause() public {
        vm.startPrank(operator);
        usd.setFrozen(payer, true);
        vm.stopPrank();
        vm.prank(payer);
        vm.expectRevert(abi.encodeWithSelector(DemoStablecoin.HolderFrozen.selector, payer));
        usd.transfer(stranger, ONE);

        vm.startPrank(operator);
        usd.setFrozen(payer, false);
        usd.pause();
        vm.stopPrank();
        vm.prank(payer);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        usd.transfer(stranger, ONE);
        vm.prank(operator);
        usd.unpause();
        vm.prank(payer);
        usd.transfer(stranger, ONE);

        vm.prank(stranger);
        vm.expectRevert();
        usd.mint(stranger, ONE);
        assertEq(usd.decimals(), 6);
        assertEq(usd.version(), "1");
        assertEq(usd.currency(), "USD");
    }

    function test_feed_keepsItsHistoryAndRefusesNonsense() public {
        vm.prank(operator);
        eurFeed.update(1.2e8);
        (uint80 id, int256 answer,, uint256 updatedAt,) = eurFeed.latestRoundData();
        assertEq(id, 2);
        assertEq(answer, 1.2e8);
        assertEq(updatedAt, block.timestamp);
        (, answer,,,) = eurFeed.getRoundData(1);
        assertEq(answer, 1.17e8);
        vm.expectRevert(DemoPriceFeed.NoData.selector);
        eurFeed.getRoundData(9);
        vm.startPrank(operator);
        vm.expectRevert(DemoPriceFeed.InvalidAnswer.selector);
        eurFeed.update(0);
        vm.stopPrank();
        vm.prank(stranger);
        vm.expectRevert();
        eurFeed.update(1);
    }

    function test_screening_combinesOwnListAndOutsideOracle() public {
        Screening outside = new Screening(address(this));
        address[] memory list = new address[](1);
        list[0] = stranger;
        outside.setBlocked(list, true);
        assertFalse(screening.isSanctioned(stranger));
        vm.prank(operator);
        screening.setUpstream(IScreening(address(outside)));
        assertTrue(screening.isSanctioned(stranger));
        list[0] = payer;
        vm.prank(operator);
        screening.setBlocked(list, true);
        assertTrue(screening.isSanctioned(payer));
        vm.prank(stranger);
        vm.expectRevert();
        screening.setBlocked(list, false);
    }

    function test_anchor_rangesFollowEachOtherAndProofsCheck() public {
        AuditAnchor anchor = new AuditAnchor(address(this));
        bytes32 first = keccak256("one");
        bytes32 second = keccak256("two");
        bytes32 leafA = keccak256(abi.encodePacked(first));
        bytes32 leafB = keccak256(abi.encodePacked(second));
        bytes32 root = leafA < leafB
            ? keccak256(abi.encodePacked(leafA, leafB))
            : keccak256(abi.encodePacked(leafB, leafA));
        bytes32[] memory proof = new bytes32[](1);
        proof[0] = leafB;
        assertFalse(anchor.verifyHistoryEvent(root, first, proof));
        anchor.anchorHistory(root, 1, 2);
        assertTrue(anchor.verifyHistoryEvent(root, first, proof));
        assertFalse(anchor.verifyHistoryEvent(root, second, proof));
        assertEq(anchor.getAnchor(root).lastSeq, 2);

        vm.expectRevert(abi.encodeWithSelector(AuditAnchor.AlreadyAnchored.selector, root));
        anchor.anchorHistory(root, 3, 4);
        vm.expectRevert(abi.encodeWithSelector(AuditAnchor.AnchorGap.selector, 3));
        anchor.anchorHistory(keccak256("x"), 4, 5);
        vm.expectRevert(abi.encodeWithSelector(AuditAnchor.InvalidInput.selector, "lastSeq"));
        anchor.anchorHistory(keccak256("x"), 3, 2);
        vm.expectRevert(abi.encodeWithSelector(AuditAnchor.InvalidInput.selector, "root"));
        anchor.anchorHistory(0, 3, 3);
        vm.prank(stranger);
        vm.expectRevert();
        anchor.anchorHistory(keccak256("x"), 3, 3);
    }
}
