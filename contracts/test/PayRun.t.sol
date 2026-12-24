// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Base} from "./Base.t.sol";
import {AccountBase} from "../src/AccountBase.sol";
import {DemoStablecoin} from "../src/DemoStablecoin.sol";
import {FxDesk} from "../src/FxDesk.sol";
import {Orders} from "../src/lib/Orders.sol";

contract PayRunTest is Base {
    Orders.PayLine[] private lines;
    Orders.Purchase[] private purchases;
    bytes32[][] private layers;
    address private ana = makeAddr("ana");
    address private ben = makeAddr("ben");
    address private cho = makeAddr("cho");

    function setUp() public override {
        super.setUp();
        know(ana);
        know(ben);
        know(cho);
    }

    function add(address payee, DemoStablecoin coin, uint256 amount) private {
        lines.push(
            Orders.PayLine({
                index: uint32(lines.length),
                payee: payee,
                token: address(coin),
                amount: amount,
                invoiceId: 0,
                memo: bytes32(lines.length + 1)
            })
        );
    }

    function allowBuying(DemoStablecoin coin, uint256 maxAmount) private {
        purchases.push(Orders.Purchase({token: address(coin), maxAmount: maxAmount}));
    }

    /// @dev Same tree as `packages/core`: sorted pairs, an odd node moves up unchanged.
    function buildTree() private returns (bytes32 root) {
        delete layers;
        bytes32[] memory level = new bytes32[](lines.length);
        for (uint256 i; i < level.length; ++i) {
            level[i] = keccak256(bytes.concat(keccak256(abi.encode(lines[i]))));
        }
        layers.push(level);
        while (level.length > 1) {
            bytes32[] memory next = new bytes32[]((level.length + 1) / 2);
            for (uint256 i; i < level.length; i += 2) {
                next[i / 2] = i + 1 == level.length ? level[i] : pair(level[i], level[i + 1]);
            }
            level = next;
            layers.push(level);
        }
        return level[0];
    }

    function pair(bytes32 a, bytes32 b) private pure returns (bytes32) {
        return a < b ? keccak256(abi.encodePacked(a, b)) : keccak256(abi.encodePacked(b, a));
    }

    function proofOf(uint256 index) private view returns (bytes32[] memory proof) {
        bytes32[] memory found = new bytes32[](layers.length);
        uint256 count;
        for (uint256 l; l + 1 < layers.length; ++l) {
            uint256 sibling = index ^ 1;
            if (sibling < layers[l].length) found[count++] = layers[l][sibling];
            index >>= 1;
        }
        proof = new bytes32[](count);
        for (uint256 i; i < count; ++i) {
            proof[i] = found[i];
        }
    }

    function start(Orders.Budget[] memory budgets, bool newPayees, Person[] memory who)
        private
        returns (bytes32)
    {
        Orders.PayRun memory run = Orders.PayRun({
            linesRoot: buildTree(),
            lineCount: uint32(lines.length),
            budgets: budgets,
            purchases: purchases,
            newPayees: newPayees,
            memo: "2026-12",
            notBefore: 0,
            validUntil: soon(),
            salt: salt()
        });
        bytes32[] memory hashes = new bytes32[](budgets.length);
        for (uint256 i; i < hashes.length; ++i) {
            hashes[i] = keccak256(abi.encode(Orders.BUDGET, budgets[i]));
        }
        bytes32[] memory bought = new bytes32[](purchases.length);
        for (uint256 i; i < bought.length; ++i) {
            bought[i] = keccak256(abi.encode(Orders.PURCHASE, purchases[i]));
        }
        bytes32 structHash = keccak256(
            abi.encode(
                Orders.PAY_RUN,
                run.linesRoot,
                run.lineCount,
                keccak256(abi.encodePacked(hashes)),
                keccak256(abi.encodePacked(bought)),
                run.newPayees,
                run.memo,
                run.notBefore,
                run.validUntil,
                run.salt
            )
        );
        return northwind.startPayRun(run, approvals(northwind, structHash, who));
    }

    function budget(DemoStablecoin coin, uint256 amount) private pure returns (Orders.Budget[] memory list) {
        list = new Orders.Budget[](1);
        list[0] = Orders.Budget({token: address(coin), maxSpend: amount});
    }

    function payRange(bytes32 runId, uint256 from, uint256 count) public {
        Orders.PayLine[] memory part = new Orders.PayLine[](count);
        bytes32[][] memory proofs = new bytes32[][](count);
        for (uint256 i; i < count; ++i) {
            part[i] = lines[from + i];
            proofs[i] = proofOf(from + i);
        }
        northwind.payLines(runId, part, proofs);
    }

    function test_run_paysEveryLineInAsManyStepsAsItTakes() public {
        for (uint256 i; i < 30; ++i) {
            add([ana, ben, cho][i % 3], usd, (i + 1) * 100 * ONE);
        }
        bytes32 runId = start(budget(usd, 46_546.5e6), false, people(alice, bob));
        payRange(runId, 0, 12);
        payRange(runId, 12, 12);
        payRange(runId, 20, 10); // four lines a second time: skipped
        AccountBase.Run memory run = rules(northwind).getRun(runId);
        assertEq(run.paid, 30);
        assertEq(usd.balanceOf(ana) + usd.balanceOf(ben) + usd.balanceOf(cho), 46_500 * ONE);
        assertEq(rules(northwind).getRunBudget(runId, address(usd)).left, 0);
    }

    function test_run_convertsForPayeesInOtherCoins() public {
        add(ana, usd, 5_000 * ONE);
        add(ben, eur, 4_000 * ONE);
        allowBuying(eur, 5_000 * ONE);
        bytes32 runId = start(budget(usd, 9_800 * ONE), false, people(alice, bob));
        payRange(runId, 0, 1);
        // Nothing has been converted yet, so the euro line waits.
        vm.expectEmit(true, true, false, false, address(northwind));
        emit AccountBase.PayLineFailed(runId, 1, "");
        payRange(runId, 1, 1);
        (FxDesk.Quote memory quote, bytes memory signature) =
            quoteFor(address(northwind), usd, eur, 4_700 * ONE, 20);
        northwind.convertForPayRun(runId, quote, signature);
        payRange(runId, 1, 1);
        assertEq(eur.balanceOf(ben), 4_000 * ONE);

        // Everybody has been paid, so there is nothing left to buy for.
        (quote, signature) = quoteFor(address(northwind), usd, eur, ONE, 20);
        vm.expectRevert(abi.encodeWithSelector(AccountBase.RunNotOpen.selector, runId));
        northwind.convertForPayRun(runId, quote, signature);
    }

    /// @dev Anyone may bring a quote. A dishonest liquidity provider must not be able to earn the spread on more than
    ///      the run needs, on coins it does not need, or by sending money back and forth.
    function test_run_buysOnlyWhatTheApproversNamed() public {
        add(ana, usd, 5_000 * ONE);
        add(ben, eur, 4_000 * ONE);
        allowBuying(eur, 4_004 * ONE);
        bytes32 runId = start(budget(usd, 9_800 * ONE), false, people(alice, bob));

        (FxDesk.Quote memory quote, bytes memory signature) =
            quoteFor(address(northwind), usd, eur, 4_700 * ONE, 20);
        assertGt(quote.buyAmount, 4_004 * ONE);
        vm.expectRevert(
            abi.encodeWithSelector(
                AccountBase.OverBudget.selector, address(eur), quote.buyAmount, 4_004 * ONE
            )
        );
        northwind.convertForPayRun(runId, quote, signature);

        quote.buyToken = makeAddr("a coin nobody asked for");
        vm.expectRevert(
            abi.encodeWithSelector(AccountBase.OverBudget.selector, quote.buyToken, quote.buyAmount, 0)
        );
        northwind.convertForPayRun(runId, quote, signature);

        (quote, signature) = quoteFor(address(northwind), usd, eur, 2_000 * ONE, 20);
        northwind.convertForPayRun(runId, quote, signature);
        AccountBase.RunBudget memory bought = rules(northwind).getRunBudget(runId, address(eur));
        assertEq(bought.left, quote.buyAmount);
        assertEq(bought.mayBuy, 4_004 * ONE - quote.buyAmount);
        assertFalse(bought.funding);

        // The euros came out of a conversion, so they cannot be turned back to wear the budget down.
        (quote, signature) = quoteFor(address(northwind), eur, usd, ONE, 20);
        vm.expectRevert(AccountBase.QuoteDoesNotFit.selector);
        northwind.convertForPayRun(runId, quote, signature);
    }

    function test_run_neverGoesOverItsBudget() public {
        add(ana, usd, 1_000 * ONE);
        add(ben, usd, 1_000 * ONE);
        bytes32 runId = start(budget(usd, 1_500 * ONE), false, people(alice, bob));
        payRange(runId, 0, 2);
        assertEq(usd.balanceOf(ana), 1_000 * ONE);
        assertEq(usd.balanceOf(ben), 0);
        assertFalse(rules(northwind).isLinePaid(runId, 1));
    }

    function test_run_oneBlockedPayeeDoesNotStopTheRest() public {
        add(ana, usd, 100 * ONE);
        add(ben, usd, 100 * ONE);
        add(cho, usd, 100 * ONE);
        bytes32 runId = start(budget(usd, 301 * ONE), false, people(bob));
        vm.prank(operator);
        usd.setFrozen(ben, true);
        payRange(runId, 0, 3);
        assertEq(usd.balanceOf(ana) + usd.balanceOf(cho), 200 * ONE);
        assertEq(rules(northwind).getRun(runId).paid, 2);
        assertEq(usd.allowance(address(northwind), address(settlement)), 0);
        vm.prank(operator);
        usd.setFrozen(ben, false);
        payRange(runId, 1, 1);
        assertEq(rules(northwind).getRun(runId).paid, 3);
    }

    function test_run_newPayeesMustBeAnnouncedAndCostMore() public {
        add(ana, usd, 100 * ONE);
        add(stranger, usd, 100 * ONE);
        bytes32 runId = start(budget(usd, 201 * ONE), false, people(bob));
        payRange(runId, 0, 2);
        assertEq(usd.balanceOf(stranger), 0);
        Orders.Budget[] memory money = budget(usd, 201 * ONE);
        vm.expectRevert(abi.encodeWithSelector(AccountBase.ApprovalsMissing.selector, 2, 1));
        this.startExternal(money, true, people(bob));
        runId = start(money, true, people(alice, bob));
        payRange(runId, 1, 1);
        assertEq(usd.balanceOf(stranger), 100 * ONE);
    }

    function startExternal(Orders.Budget[] memory budgets, bool newPayees, Person[] memory who) external {
        start(budgets, newPayees, who);
    }

    function test_run_onlyPaysWhatWasApproved() public {
        add(ana, usd, 100 * ONE);
        add(ben, usd, 100 * ONE);
        bytes32 runId = start(budget(usd, 201 * ONE), false, people(bob));
        lines[1].amount = 101 * ONE;
        vm.expectRevert(abi.encodeWithSelector(AccountBase.BadProof.selector, 1));
        this.payRange(runId, 1, 1);
        lines[1].amount = 100 * ONE;
        lines[1].payee = stranger;
        vm.expectRevert(abi.encodeWithSelector(AccountBase.BadProof.selector, 1));
        this.payRange(runId, 1, 1);
        vm.expectRevert(abi.encodeWithSelector(AccountBase.RunNotOpen.selector, bytes32("other")));
        this.payRange("other", 0, 1);
    }

    function test_run_canBeStoppedAndExpires() public {
        add(ana, usd, 100 * ONE);
        add(ben, usd, 100 * ONE);
        bytes32 runId = start(budget(usd, 201 * ONE), false, people(bob));
        payRange(runId, 0, 1);
        Orders.StopOrder memory stop = Orders.StopOrder({orderHash: runId, validUntil: soon(), salt: salt()});
        rules(northwind)
            .stopOrder(
                stop, approvals(northwind, keccak256(abi.encode(Orders.STOP_ORDER, stop)), people(bob))
            );
        vm.expectRevert(abi.encodeWithSelector(AccountBase.RunNotOpen.selector, runId));
        this.payRange(runId, 1, 1);

        runId = start(budget(usd, 201 * ONE), false, people(bob));
        skip(8 days);
        vm.expectRevert();
        this.payRange(runId, 1, 1);
    }

    function test_run_callerCannotMakeLinesFailWithTooLittleGas() public {
        add(ana, usd, 100 * ONE);
        add(ben, usd, 100 * ONE);
        bytes32 runId = start(budget(usd, 201 * ONE), false, people(bob));
        for (uint256 gas_ = 100_000; gas_ < 900_000; gas_ += 40_000) {
            uint256 state = vm.snapshotState();
            try this.payRange{gas: gas_}(runId, 0, 2) {
                assertEq(rules(northwind).getRun(runId).paid, 2, "a line failed for lack of gas");
            } catch {
                assertEq(rules(northwind).getRun(runId).paid, 0);
            }
            vm.revertToState(state);
        }
    }

    function test_run_refusesBadInput() public {
        add(ana, usd, 100 * ONE);
        Orders.Budget[] memory money = new Orders.Budget[](0);
        vm.expectRevert(invalid("budgets"));
        this.startExternal(money, false, people(alice, bob, carol));
        money = new Orders.Budget[](2);
        money[0] = Orders.Budget({token: address(usd), maxSpend: 1});
        money[1] = Orders.Budget({token: address(usd), maxSpend: 1});
        vm.expectRevert(invalid("budgets"));
        this.startExternal(money, false, people(alice, bob, carol));

        money = budget(usd, ONE);
        allowBuying(usd, ONE); // already in the budget
        vm.expectRevert(invalid("purchases"));
        this.startExternal(money, false, people(alice, bob, carol));
        delete purchases;
        allowBuying(eur, ONE);
        allowBuying(eur, ONE); // named twice
        vm.expectRevert(invalid("purchases"));
        this.startExternal(money, false, people(alice, bob, carol));
        delete purchases;
        allowBuying(eur, 0);
        vm.expectRevert(invalid("purchases"));
        this.startExternal(money, false, people(alice, bob, carol));
    }

    function test_run_settlesInvoicesAndKeepsWhatADiscountSaves() public {
        Orders.Invoice memory invoice = Orders.Invoice({
            payer: address(northwind),
            token: address(usd),
            amount: 1_000 * ONE,
            dueAt: uint64(block.timestamp + 30 days),
            discountUntil: uint64(block.timestamp + 10 days),
            discountBps: 200,
            documentHash: keccak256("doc"),
            validUntil: soon(),
            salt: salt()
        });
        bytes32 id = rules(kaito)
            .issueInvoice(
                invoice, approvals(kaito, keccak256(abi.encode(Orders.INVOICE, invoice)), people(dan))
            );
        know(address(kaito));
        add(address(kaito), usd, 1_000 * ONE);
        lines[0].invoiceId = id;
        bytes32 runId = start(budget(usd, 1_001 * ONE), false, people(alice, bob));
        payRange(runId, 0, 1);
        assertEq(usd.balanceOf(address(kaito)), 980 * ONE);
        assertEq(rules(northwind).getRunBudget(runId, address(usd)).left, 20.02e6);
    }

    /// @dev Whatever the amounts and the order of steps, a run spends at most its budget.
    function testFuzz_run_staysWithinBudget(uint256[7] memory amounts, uint256 money, uint256 seed) public {
        address[3] memory payees = [ana, ben, cho];
        for (uint256 i; i < amounts.length; ++i) {
            add(payees[i % 3], usd, bound(amounts[i], 1, 9_000 * ONE));
        }
        money = bound(money, 1, 45_000 * ONE);
        bytes32 runId = start(budget(usd, money), false, people(alice, bob, carol));
        uint256 before = usd.balanceOf(address(northwind));
        for (uint256 i; i < 9; ++i) {
            uint256 from = uint256(keccak256(abi.encode(seed, i))) % 7;
            payRange(runId, from, 1);
        }
        uint256 spent = before - usd.balanceOf(address(northwind));
        assertLe(spent, money);
        assertEq(rules(northwind).getRunBudget(runId, address(usd)).left, money - spent);
    }
}
