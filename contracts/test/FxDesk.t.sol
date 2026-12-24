// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {Base} from "./Base.t.sol";
import {DemoPriceFeed} from "../src/DemoPriceFeed.sol";
import {DemoStablecoin} from "../src/DemoStablecoin.sol";
import {FxDesk} from "../src/FxDesk.sol";

contract FxDeskTest is Base {
    address private taker = makeAddr("taker");

    function setUp() public override {
        super.setUp();
        mint(usd, taker, 1_000_000 * ONE);
        vm.prank(taker);
        usd.approve(address(fx), type(uint256).max);
    }

    function test_settle_movesBothSidesAtOnce() public {
        (FxDesk.Quote memory quote, bytes memory signature) = quoteFor(taker, usd, eur, 11_700 * ONE, 20);
        uint256 makerUsd = usd.balanceOf(maker);
        vm.prank(taker);
        uint256 bought = fx.settle(quote, signature, stranger);
        assertEq(bought, 9_980 * ONE);
        assertEq(eur.balanceOf(stranger), 9_980 * ONE);
        assertEq(usd.balanceOf(maker) - makerUsd, 11_700 * ONE);
        assertTrue(fx.quoteUsed(maker, quote.quoteId));
        assertEq(usd.balanceOf(address(fx)) + eur.balanceOf(address(fx)), 0);
    }

    function test_settle_isAllOrNothing() public {
        (FxDesk.Quote memory quote, bytes memory signature) = quoteFor(taker, usd, eur, 11_700 * ONE, 20);
        vm.prank(maker);
        eur.approve(address(fx), 0);
        uint256 before = usd.balanceOf(taker);
        vm.prank(taker);
        vm.expectRevert();
        fx.settle(quote, signature, taker);
        assertEq(usd.balanceOf(taker), before);
        assertFalse(fx.quoteUsed(maker, quote.quoteId));
    }

    function test_settle_onlyOnceOnlyInTimeOnlyForTheTaker() public {
        (FxDesk.Quote memory quote, bytes memory signature) = quoteFor(taker, usd, eur, 100 * ONE, 20);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(FxDesk.NotYourQuote.selector, taker));
        fx.settle(quote, signature, stranger);
        vm.startPrank(taker);
        fx.settle(quote, signature, taker);
        vm.expectRevert(abi.encodeWithSelector(FxDesk.QuoteAlreadyUsed.selector, quote.quoteId));
        fx.settle(quote, signature, taker);
        vm.stopPrank();

        (quote, signature) = quoteFor(taker, usd, eur, 100 * ONE, 20);
        skip(6 minutes);
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(FxDesk.QuoteExpired.selector, quote.validUntil));
        fx.settle(quote, signature, taker);
    }

    function test_settle_checksWhoSigned() public {
        (FxDesk.Quote memory quote, bytes memory signature) = quoteFor(taker, usd, eur, 100 * ONE, 20);
        quote.buyAmount += 1;
        vm.startPrank(taker);
        vm.expectRevert(FxDesk.BadQuoteSignature.selector);
        fx.settle(quote, signature, taker);
        quote.maker = stranger;
        vm.expectRevert(abi.encodeWithSelector(FxDesk.UnknownMaker.selector, stranger));
        fx.settle(quote, signature, taker);
        vm.stopPrank();
    }

    function test_settle_refusesARateFarFromTheReference() public {
        (FxDesk.Quote memory quote, bytes memory signature) = quoteFor(taker, usd, eur, 11_700 * ONE, 101);
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(FxDesk.SpreadTooWide.selector, 10_000 * ONE, quote.buyAmount));
        fx.settle(quote, signature, taker);

        (quote, signature) = quoteFor(taker, usd, eur, 11_700 * ONE, 100);
        vm.prank(taker);
        fx.settle(quote, signature, taker);
    }

    function test_settle_needsFreshPrices() public {
        skip(31 hours);
        (FxDesk.Quote memory quote, bytes memory signature) = quoteFor(taker, usd, eur, 100 * ONE, 20);
        vm.startPrank(taker);
        vm.expectRevert(abi.encodeWithSelector(FxDesk.StalePrice.selector, address(usd), address(eur)));
        fx.settle(quote, signature, taker);
        vm.stopPrank();
        refreshPrices();
        vm.prank(taker);
        fx.settle(quote, signature, taker);
    }

    function test_settle_refusesSanctionedSides() public {
        address[] memory list = new address[](1);
        list[0] = stranger;
        vm.prank(operator);
        screening.setBlocked(list, true);
        (FxDesk.Quote memory quote, bytes memory signature) = quoteFor(taker, usd, eur, 100 * ONE, 20);
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(FxDesk.Sanctioned.selector, stranger));
        fx.settle(quote, signature, stranger);
    }

    function test_cancelQuote_andPause() public {
        (FxDesk.Quote memory quote, bytes memory signature) = quoteFor(taker, usd, eur, 100 * ONE, 20);
        vm.prank(maker);
        fx.cancelQuote(quote.quoteId);
        vm.prank(maker);
        vm.expectRevert(abi.encodeWithSelector(FxDesk.QuoteAlreadyUsed.selector, quote.quoteId));
        fx.cancelQuote(quote.quoteId);
        vm.prank(taker);
        vm.expectRevert(abi.encodeWithSelector(FxDesk.QuoteAlreadyUsed.selector, quote.quoteId));
        fx.settle(quote, signature, taker);

        vm.prank(operator);
        fx.pause();
        (quote, signature) = quoteFor(taker, usd, eur, 100 * ONE, 20);
        vm.prank(taker);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        fx.settle(quote, signature, taker);
        vm.prank(operator);
        fx.unpause();
        vm.prank(taker);
        fx.settle(quote, signature, taker);
    }

    function test_settings_haveCeilings() public {
        vm.startPrank(operator);
        vm.expectRevert(abi.encodeWithSelector(FxDesk.InvalidInput.selector, "maxSpreadBps"));
        fx.setMaxSpread(501);
        vm.expectRevert(abi.encodeWithSelector(FxDesk.InvalidInput.selector, "maxAge"));
        fx.setCurrency(address(usd), address(usdFeed), 0, true);
        vm.expectRevert(abi.encodeWithSelector(FxDesk.InvalidInput.selector, "token"));
        fx.setCurrency(address(0), address(usdFeed), 1, true);
        fx.setCurrency(address(eur), address(eurFeed), 1 hours, false);
        vm.stopPrank();
        (uint256 value, bool fresh) = fx.usdValue(address(eur), ONE);
        assertEq(value, 0);
        assertFalse(fresh);
    }

    function test_values_useTheCoinsOwnDecimals() public {
        EighteenDecimals odd = new EighteenDecimals();
        DemoPriceFeed feed = new DemoPriceFeed("ODD / USD", 2e8, address(this));
        vm.prank(operator);
        fx.setCurrency(address(odd), address(feed), 1 days, true);
        (uint256 value,) = fx.usdValue(address(odd), 3e18);
        assertEq(value, 6e6);
        (uint256 amount,) = fx.referenceAmount(address(odd), address(eur), 1.17e18);
        assertEq(amount, 2e6);
    }

    /// @dev Any quote within the spread settles and gives the taker at least the promised share of the fair amount.
    function testFuzz_settle_neverBelowTheSpreadLimit(uint256 sellAmount, uint256 price, uint256 spread)
        public
    {
        sellAmount = bound(sellAmount, 1_000, 100_000 * ONE);
        price = bound(price, 0.01e8, 100e8);
        spread = bound(spread, 0, 300);
        vm.prank(operator);
        eurFeed.update(int256(price));
        (FxDesk.Quote memory quote, bytes memory signature) = quoteFor(taker, usd, eur, sellAmount, spread);
        vm.assume(quote.buyAmount != 0);
        mint(eur, maker, quote.buyAmount);
        (uint256 fair,) = fx.referenceAmount(address(usd), address(eur), sellAmount);
        bool fits = quote.buyAmount * 10_000 >= fair * 9_900;
        vm.prank(taker);
        if (!fits) {
            vm.expectRevert(abi.encodeWithSelector(FxDesk.SpreadTooWide.selector, fair, quote.buyAmount));
        }
        fx.settle(quote, signature, taker);
        if (fits) assertEq(eur.balanceOf(taker), quote.buyAmount);
    }
}

contract EighteenDecimals {
    uint8 public constant decimals = 18;
}
