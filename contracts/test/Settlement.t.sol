// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {Base} from "./Base.t.sol";
import {DemoStablecoin} from "../src/DemoStablecoin.sol";
import {PayAddress} from "../src/PayAddress.sol";
import {Settlement} from "../src/Settlement.sol";
import {TokenPull} from "../src/lib/TokenPull.sol";

contract SettlementTest is Base {
    address private payer = makeAddr("payer");
    address private seller = makeAddr("seller");

    function setUp() public override {
        super.setUp();
        mint(usd, payer, 1_000_000 * ONE);
        vm.prank(payer);
        usd.approve(address(settlement), type(uint256).max);
    }

    function terms(uint256 amount) private view returns (Settlement.InvoiceTerms memory) {
        return Settlement.InvoiceTerms({
            payee: seller,
            payer: address(0),
            token: address(usd),
            amount: amount,
            dueAt: uint64(block.timestamp + 30 days),
            discountUntil: 0,
            discountBps: 0,
            documentHash: keccak256("document")
        });
    }

    function issue(Settlement.InvoiceTerms memory t) private returns (bytes32) {
        vm.prank(seller);
        return settlement.issue(t);
    }

    function request(uint256 amount, bytes32 invoiceId)
        private
        view
        returns (Settlement.PaymentRequest memory)
    {
        return Settlement.PaymentRequest({
            payee: seller, token: address(usd), amount: amount, invoiceId: invoiceId, memo: "PV-1"
        });
    }

    function status(bytes32 id) private view returns (Settlement.InvoiceStatus) {
        return settlement.getInvoice(id).status;
    }

    // ------------------------------------------------------------------ plain payments

    function test_pay_goesStraightToThePayeeAndLeavesACheckableReceipt() public {
        vm.prank(payer);
        (bytes32 id, uint256 paid, uint256 fee) = settlement.pay(request(2_000 * ONE, 0));
        assertEq(paid, 2_000 * ONE);
        assertEq(fee, 2 * ONE);
        assertEq(usd.balanceOf(seller), 2_000 * ONE);
        assertEq(usd.balanceOf(treasury), 2 * ONE);
        assertEq(usd.balanceOf(address(settlement)), 0);

        Settlement.Receipt memory receipt = Settlement.Receipt({
            payer: payer,
            payee: seller,
            token: address(usd),
            amount: 2_000 * ONE,
            fee: 2 * ONE,
            invoiceId: 0,
            memo: "PV-1",
            paidAt: uint64(block.timestamp),
            number: 1
        });
        assertEq(settlement.receiptIdOf(receipt), id);
        assertEq(settlement.verifyReceipt(receipt), block.number);
        receipt.amount += 1;
        assertEq(settlement.verifyReceipt(receipt), 0);
    }

    function test_pay_feeIsCappedAndCannotBeDodged() public {
        assertEq(settlement.feeFor(address(usd), 1_000_000 * ONE), FEE_CAP);
        assertEq(settlement.feeFor(makeAddr("other coin"), 1_000_000 * ONE), 1_000 * ONE);
        vm.startPrank(payer);
        usd.approve(address(settlement), 1_000 * ONE);
        vm.expectRevert(
            abi.encodeWithSelector(
                TokenPull.NotEnoughFunds.selector,
                address(usd),
                1_001 * ONE,
                usd.balanceOf(payer),
                1_000 * ONE
            )
        );
        settlement.pay(request(1_000 * ONE, 0));
        vm.stopPrank();
    }

    function test_pay_goesThroughEvenIfTheFeeReceiverIsBlocked() public {
        vm.prank(operator);
        usd.setFrozen(treasury, true);
        vm.prank(payer);
        (,, uint256 fee) = settlement.pay(request(1_000 * ONE, 0));
        assertEq(fee, 0);
        assertEq(usd.balanceOf(seller), 1_000 * ONE);
    }

    function test_pay_refusesSelfZeroAndSanctioned() public {
        Settlement.PaymentRequest memory r = request(ONE, 0);
        vm.startPrank(payer);
        r.payee = payer;
        vm.expectRevert(abi.encodeWithSelector(Settlement.InvalidInput.selector, "payee"));
        settlement.pay(r);
        r.payee = address(0);
        vm.expectRevert(abi.encodeWithSelector(Settlement.InvalidInput.selector, "payee"));
        settlement.pay(r);
        vm.expectRevert(abi.encodeWithSelector(Settlement.InvalidInput.selector, "amount"));
        settlement.pay(request(0, 0));
        vm.stopPrank();

        address[] memory list = new address[](1);
        list[0] = seller;
        vm.prank(operator);
        screening.setBlocked(list, true);
        vm.prank(payer);
        vm.expectRevert(abi.encodeWithSelector(Settlement.Sanctioned.selector, seller));
        settlement.pay(request(ONE, 0));
    }

    function test_pay_refusesACoinThatKeepsACut() public {
        CutCoin coin = new CutCoin();
        coin.transfer(payer, 100 * ONE);
        Settlement.PaymentRequest memory r = request(10 * ONE, 0);
        r.token = address(coin);
        vm.startPrank(payer);
        coin.approve(address(settlement), type(uint256).max);
        vm.expectRevert(
            abi.encodeWithSelector(
                TokenPull.ShortTransfer.selector, address(coin), 10 * ONE, 10 * ONE - 10 * ONE / 100
            )
        );
        settlement.pay(r);
        vm.stopPrank();
    }

    function test_pay_cannotBeReentered() public {
        ReenteringCoin coin = new ReenteringCoin(settlement);
        coin.transfer(payer, 100 * ONE);
        Settlement.PaymentRequest memory r = request(10 * ONE, 0);
        r.token = address(coin);
        vm.startPrank(payer);
        coin.approve(address(settlement), type(uint256).max);
        settlement.pay(r);
        vm.stopPrank();
        assertTrue(coin.wasRefused());
        assertEq(settlement.receiptCount(), 1);
    }

    // ------------------------------------------------------------------ invoices

    function test_invoice_paidInFullAndInParts() public {
        bytes32 id = issue(terms(900 * ONE));
        assertEq(settlement.amountDue(id), 900 * ONE);
        vm.startPrank(payer);
        settlement.pay(request(400 * ONE, id));
        assertEq(settlement.amountDue(id), 500 * ONE);
        assertEq(uint8(status(id)), uint8(Settlement.InvoiceStatus.Open));
        // Asks for more than what is left: only the rest is taken.
        (, uint256 paid,) = settlement.pay(request(900 * ONE, id));
        assertEq(paid, 500 * ONE);
        assertEq(uint8(status(id)), uint8(Settlement.InvoiceStatus.Paid));
        vm.expectRevert(
            abi.encodeWithSelector(Settlement.InvoiceNotOpen.selector, id, Settlement.InvoiceStatus.Paid)
        );
        settlement.pay(request(ONE, id));
        vm.stopPrank();
        assertEq(usd.balanceOf(seller), 900 * ONE);
    }

    function test_invoice_earlyPaymentDiscount() public {
        Settlement.InvoiceTerms memory t = terms(1_000 * ONE);
        t.discountUntil = uint64(block.timestamp + 10 days);
        t.discountBps = 200;
        bytes32 early = issue(t);
        t.documentHash = keccak256("another");
        bytes32 late = issue(t);

        vm.prank(payer);
        (, uint256 paid,) = settlement.pay(request(1_000 * ONE, early));
        assertEq(paid, 980 * ONE);
        assertEq(uint8(status(early)), uint8(Settlement.InvoiceStatus.Paid));

        skip(10 days + 1);
        vm.prank(payer);
        (, paid,) = settlement.pay(request(980 * ONE, late));
        assertEq(paid, 980 * ONE);
        assertEq(settlement.amountDue(late), 20 * ONE);
        assertEq(uint8(status(late)), uint8(Settlement.InvoiceStatus.Open));
    }

    function test_invoice_checksPayeeCoinAndPayer() public {
        Settlement.InvoiceTerms memory t = terms(10 * ONE);
        t.payer = stranger;
        bytes32 id = issue(t);
        Settlement.PaymentRequest memory r = request(10 * ONE, id);
        vm.startPrank(payer);
        vm.expectRevert(abi.encodeWithSelector(Settlement.InvoiceMismatch.selector, "payer"));
        settlement.pay(r);
        r.payee = treasury;
        vm.expectRevert(abi.encodeWithSelector(Settlement.InvoiceMismatch.selector, "payee"));
        settlement.pay(r);
        r.payee = seller;
        r.token = address(eur);
        eur.approve(address(settlement), type(uint256).max);
        vm.stopPrank();
        mint(eur, payer, 100 * ONE);
        vm.prank(payer);
        vm.expectRevert(abi.encodeWithSelector(Settlement.InvoiceMismatch.selector, "token"));
        settlement.pay(r);
    }

    function test_invoice_refusesBadTerms() public {
        Settlement.InvoiceTerms memory t = terms(10 * ONE);
        bytes32 id = issue(t);
        vm.expectRevert(abi.encodeWithSelector(Settlement.InvoiceExists.selector, id));
        issue(t);

        t.payer = seller;
        expectInvalid("payer", t);
        t = terms(0);
        expectInvalid("amount", t);
        t = terms(uint256(type(uint128).max) + 1);
        expectInvalid("amount", t);
        t = terms(ONE);
        t.payee = address(0);
        expectInvalid("payee", t);
        t = terms(ONE);
        t.token = stranger;
        expectInvalid("token", t);
        t = terms(ONE);
        t.documentHash = 0;
        expectInvalid("documentHash", t);
        t = terms(ONE);
        t.discountBps = 100;
        expectInvalid("discountBps", t);
        t.discountUntil = 1;
        t.discountBps = 5_001;
        expectInvalid("discountBps", t);
    }

    function expectInvalid(string memory field, Settlement.InvoiceTerms memory t) private {
        vm.expectRevert(abi.encodeWithSelector(Settlement.InvalidInput.selector, field));
        issue(t);
    }

    function test_invoice_cancel() public {
        bytes32 id = issue(terms(10 * ONE));
        vm.expectRevert(Settlement.NotAllowed.selector);
        settlement.cancel(id);
        vm.prank(seller);
        settlement.cancel(id);
        assertEq(settlement.amountDue(id), 0);
        vm.prank(payer);
        vm.expectRevert(
            abi.encodeWithSelector(Settlement.InvoiceNotOpen.selector, id, Settlement.InvoiceStatus.Cancelled)
        );
        settlement.pay(request(ONE, id));
    }

    // ------------------------------------------------------------------ pay addresses

    function test_collect_paysTheInvoiceFromItsOwnAddress() public {
        bytes32 id = issue(terms(250 * ONE));
        address where = settlement.payAddressOf(id);
        vm.prank(payer);
        usd.transfer(where, 250 * ONE);
        vm.prank(stranger);
        assertEq(settlement.collect(id, address(usd)), 250 * ONE);
        assertEq(usd.balanceOf(seller), 250 * ONE);
        assertEq(uint8(status(id)), uint8(Settlement.InvoiceStatus.Paid));
        vm.expectRevert(Settlement.NothingToCollect.selector);
        settlement.collect(id, address(usd));

        // The address keeps working: a late or double payment still reaches the payee.
        vm.prank(payer);
        usd.transfer(where, 5 * ONE);
        settlement.collect(id, address(usd));
        assertEq(usd.balanceOf(seller), 255 * ONE);
        assertEq(settlement.getInvoice(id).paid, 250 * ONE);
    }

    function test_collect_splitsWhatExceedsTheInvoice() public {
        bytes32 id = issue(terms(100 * ONE));
        address where = settlement.payAddressOf(id);
        vm.prank(payer);
        usd.transfer(where, 130 * ONE);
        vm.recordLogs();
        settlement.collect(id, address(usd));
        assertEq(settlement.receiptCount(), 2);
        assertEq(settlement.getInvoice(id).paid, 100 * ONE);
        Settlement.Receipt memory extra = Settlement.Receipt({
            payer: where,
            payee: seller,
            token: address(usd),
            amount: 30 * ONE,
            fee: 0,
            invoiceId: 0,
            memo: id,
            paidAt: uint64(block.timestamp),
            number: 2
        });
        assertEq(settlement.verifyReceipt(extra), block.number);
    }

    function test_collect_forwardsTheWrongCoinWithoutCountingIt() public {
        bytes32 id = issue(terms(100 * ONE));
        mint(eur, settlement.payAddressOf(id), 100 * ONE);
        settlement.collect(id, address(eur));
        assertEq(eur.balanceOf(seller), 100 * ONE);
        assertEq(settlement.amountDue(id), 100 * ONE);
    }

    function test_collect_onlyForKnownInvoicesAndUnblockedPayees() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                Settlement.InvoiceNotOpen.selector, bytes32("nope"), Settlement.InvoiceStatus.None
            )
        );
        settlement.collect("nope", address(usd));
        bytes32 id = issue(terms(100 * ONE));
        address where = settlement.payAddressOf(id);
        mint(usd, where, ONE);
        address[] memory list = new address[](1);
        list[0] = seller;
        vm.prank(operator);
        screening.setBlocked(list, true);
        vm.expectRevert(abi.encodeWithSelector(Settlement.Sanctioned.selector, seller));
        settlement.collect(id, address(usd));
        vm.prank(operator);
        screening.setBlocked(list, false);
        settlement.collect(id, address(usd));

        vm.expectRevert(PayAddress.OnlySettlement.selector);
        PayAddress(where).forward(address(usd), stranger, 0);
    }

    // ------------------------------------------------------------------ settings

    function test_settings() public {
        vm.startPrank(operator);
        vm.expectRevert(Settlement.NotAllowed.selector);
        settlement.setEscrow(address(fx));
        vm.expectRevert(abi.encodeWithSelector(Settlement.InvalidInput.selector, "feeBps"));
        settlement.setFees(treasury, 101);
        vm.expectRevert(abi.encodeWithSelector(Settlement.InvalidInput.selector, "feeReceiver"));
        settlement.setFees(address(0), 1);
        settlement.setFees(operator, 0);
        settlement.pause();
        vm.stopPrank();
        vm.prank(payer);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        settlement.pay(request(ONE, 0));
        vm.prank(operator);
        settlement.unpause();
        vm.prank(payer);
        (,, uint256 fee) = settlement.pay(request(1_000 * ONE, 0));
        assertEq(fee, 0);
        vm.prank(payer);
        vm.expectRevert(Settlement.NotAllowed.selector);
        settlement.payFor(stranger, request(ONE, 0));
    }

    // ------------------------------------------------------------------ fuzz

    /// @dev However an invoice is paid, its receipts add up to what it got and it never gets more than it asked for.
    function testFuzz_invoice_neverOverpaid(uint128 amount, uint256[6] memory parts, uint16 discount) public {
        amount = uint128(bound(amount, 1, 500_000 * ONE));
        Settlement.InvoiceTerms memory t = terms(amount);
        t.discountBps = uint16(bound(discount, 0, 5_000));
        t.discountUntil = t.discountBps == 0 ? 0 : uint64(block.timestamp + 3 days);
        bytes32 id = issue(t);
        address where = settlement.payAddressOf(id);
        uint256 sum;
        for (uint256 i; i < parts.length; ++i) {
            skip(1 days);
            uint256 due = settlement.amountDue(id);
            if (due == 0) break;
            uint256 part = bound(parts[i], 1, 2 * uint256(amount));
            if (i % 2 == 0) {
                mint(usd, payer, 2 * part);
                vm.prank(payer);
                (, uint256 paid,) = settlement.pay(request(part, id));
                sum += paid;
                assertEq(paid, part < due ? part : due);
            } else {
                mint(usd, where, part);
                settlement.collect(id, address(usd));
                sum += part < due ? part : due;
            }
            assertEq(settlement.getInvoice(id).paid, sum);
            assertLe(sum, amount);
        }
        assertEq(usd.balanceOf(where), 0);
        assertEq(usd.balanceOf(address(settlement)), 0);
    }
}

/// @dev Keeps 1% of every transfer.
contract CutCoin is ERC20("Cut", "CUT") {
    constructor() {
        _mint(msg.sender, 1e30);
    }

    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0)) {
            super._update(from, address(this), value / 100);
            value -= value / 100;
        }
        super._update(from, to, value);
    }
}

/// @dev Tries to pay again from inside a payment.
contract ReenteringCoin is ERC20("Again", "AGN") {
    Settlement private immutable _SETTLEMENT;
    bool public wasRefused;

    constructor(Settlement settlement) {
        _SETTLEMENT = settlement;
        _mint(msg.sender, 1e30);
    }

    function _update(address from, address to, uint256 value) internal override {
        super._update(from, to, value);
        if (msg.sender == address(_SETTLEMENT)) {
            try _SETTLEMENT.pay(
                Settlement.PaymentRequest({payee: to, token: address(this), amount: 1, invoiceId: 0, memo: 0})
            ) {}
            catch {
                wasRefused = true;
            }
        }
    }
}
