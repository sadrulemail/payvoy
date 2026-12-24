// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Base} from "./Base.t.sol";
import {CompanyAccount} from "../src/CompanyAccount.sol";
import {MilestoneEscrow} from "../src/MilestoneEscrow.sol";
import {Orders} from "../src/lib/Orders.sol";

/// @dev Runs random steps of several deals at once, valid or not, with people and coins being blocked in between.
contract EscrowHandler is Base {
    address[2] private buyers = [makeAddr("buyer 1"), makeAddr("buyer 2")];
    address[2] private sellers = [makeAddr("seller 1"), makeAddr("seller 2")];
    bytes32[] public deals;
    uint256 public paidIn;

    function setUp() public override {
        super.setUp();
        for (uint256 i; i < 2; ++i) {
            mint(usd, buyers[i], 1e15);
            vm.prank(buyers[i]);
            usd.approve(address(escrow), type(uint256).max);
        }
        for (uint256 i; i < 4; ++i) {
            addDeal(i);
        }
    }

    function coin() external view returns (uint256 held, uint256 locked, uint256 owed) {
        return (usd.balanceOf(address(escrow)), escrow.locked(address(usd)), escrow.totalOwed(address(usd)));
    }

    /// @dev Money still locked, added up deal by deal.
    function lockedByDeal() external view returns (uint256 sum) {
        for (uint256 i; i < deals.length; ++i) {
            for (uint256 m; m < 3; ++m) {
                MilestoneEscrow.Milestone memory milestone = escrow.getMilestone(deals[i], m);
                if (
                    milestone.status == MilestoneEscrow.Status.Funded
                        || milestone.status == MilestoneEscrow.Status.Submitted
                        || milestone.status == MilestoneEscrow.Status.Disputed
                ) sum += milestone.amount;
            }
        }
    }

    function owedByParty() external view returns (uint256 sum) {
        for (uint256 i; i < 2; ++i) {
            sum += escrow.owed(address(usd), buyers[i]) + escrow.owed(address(usd), sellers[i]);
        }
        sum += escrow.owed(address(usd), arbiter);
    }

    function addDeal(uint256 seed) private {
        MilestoneEscrow.DealTerms memory t;
        t.buyer = buyers[seed % 2];
        t.seller = sellers[(seed / 2) % 2];
        t.arbiter = arbiter;
        t.token = address(usd);
        t.arbiterFeeBps = uint16(seed * 137 % 1_001);
        t.fallbackSellerBps = uint16(seed * 2_311 % 10_001);
        t.reviewPeriod = 3 days;
        t.arbiterPeriod = 5 days;
        t.acceptBy = uint64(block.timestamp + 1 days);
        t.documentHash = "doc";
        t.salt = seed;
        t.milestones = new MilestoneEscrow.MilestoneTerms[](3);
        for (uint256 i; i < 3; ++i) {
            t.milestones[i] = MilestoneEscrow.MilestoneTerms(
                uint128((seed + 1) * (i + 1) * 1_234_567), uint64(block.timestamp + (i + 1) * 20 days)
            );
        }
        bytes32 id = escrow.open(t);
        deals.push(id);
        vm.prank(t.buyer);
        escrow.agree(id);
        vm.prank(t.seller);
        escrow.agree(id);
    }

    function step(uint256 who, uint256 which, uint256 index, uint256 action, uint16 bps) external {
        bytes32 id = deals[which % deals.length];
        MilestoneEscrow.Deal memory d = escrow.getDeal(id);
        index %= 3;
        address[3] memory actors = [d.buyer, d.seller, arbiter];
        address actor = actors[who % 3];
        action %= 13;
        uint256 before = usd.balanceOf(address(escrow));
        vm.startPrank(actor);
        if (action == 0 || action == 12) {
            try escrow.fund(id, index, 1) {} catch {}
        } else if (action == 1) {
            try escrow.submit(id, index, "work") {} catch {}
        } else if (action == 2) {
            try escrow.approve(id, index) {} catch {}
        } else if (action == 3) {
            try escrow.requestChanges(id, index, "no") {} catch {}
        } else if (action == 4) {
            try escrow.dispute(id, index, "no") {} catch {}
        } else if (action == 5) {
            try escrow.resolve(id, index, bps % 10_001, "ok") {} catch {}
        } else if (action == 6) {
            try escrow.resolveByTimeout(id, index) {} catch {}
        } else if (action == 7) {
            try escrow.releaseAfterReview(id, index) {} catch {}
        } else if (action == 8) {
            try escrow.refund(id, index) {} catch {}
        } else if (action == 9) {
            try escrow.proposeSplit(id, index, bps % 10_001) {} catch {}
        } else if (action == 10) {
            uint16 offered = escrow.getMilestone(id, index).proposedSellerBps;
            try escrow.acceptSplit(id, index, offered) {} catch {}
        } else if (action == 11) {
            try escrow.claimOwed(address(usd), actor) {} catch {}
        }
        vm.stopPrank();
        uint256 afterwards = usd.balanceOf(address(escrow));
        if (afterwards > before) paidIn += afterwards - before;
    }

    function wait_(uint256 time) external {
        skip(time % 4 days);
    }

    function block_(uint256 who, bool isBlocked) external {
        address[4] memory all = [buyers[0], buyers[1], sellers[0], sellers[1]];
        vm.prank(operator);
        usd.setFrozen(all[who % 4], isBlocked);
    }
}

contract EscrowInvariants is Base {
    EscrowHandler private handler;

    function setUp() public override {
        handler = new EscrowHandler();
        handler.setUp();
        targetContract(address(handler));
        bytes4[] memory selectors = new bytes4[](3);
        selectors[0] = EscrowHandler.step.selector;
        selectors[1] = EscrowHandler.wait_.selector;
        selectors[2] = EscrowHandler.block_.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    /// @dev The escrow holds exactly what it owes: locked milestones plus shares waiting for their owners.
    function invariant_escrowHoldsExactlyWhatItOwes() public view {
        (uint256 held, uint256 locked, uint256 owed) = handler.coin();
        assertEq(held, locked + owed);
        assertEq(locked, handler.lockedByDeal());
        assertEq(owed, handler.owedByParty());
    }
}

/// @dev Bob alone, an agent, and people without any role try everything they can to get money out of Northwind.
contract AccountHandler is Base {
    uint256 private constant AGENT = 0xA6E47;
    uint256 public tookToday;
    uint256 public mostInADay;
    uint256 private today;

    function setUp() public override {
        super.setUp();
        know(address(kaito));
        Orders.SetMandate memory order = Orders.SetMandate({
            agent: vm.addr(AGENT),
            token: address(usd),
            perPayment: 50 * ONE,
            perPeriod: 200 * ONE,
            period: 1 days,
            expiresAt: uint64(block.timestamp + 3650 days),
            validUntil: soon(),
            salt: salt()
        });
        rules(northwind)
            .setMandate(
                order,
                approvals(northwind, keccak256(abi.encode(Orders.SET_MANDATE, order)), people(alice, carol))
            );
        today = block.timestamp / 1 days;
    }

    function idle() external view returns (uint256) {
        return usd.balanceOf(address(settlement)) + usd.balanceOf(address(fx))
            + eur.balanceOf(address(settlement)) + eur.balanceOf(address(fx));
    }

    function take(uint256 amount, uint256 who, uint256 how) external {
        amount = bound(amount, 1, 3_000 * ONE);
        address to = who % 3 == 0 ? stranger : address(kaito);
        uint256 before = usd.balanceOf(address(northwind));
        Orders.Payment memory order = payment(to, usd, amount);
        bytes32 hash = hashOf(order);
        Person[4] memory thieves = [bob, office, dan, walletPerson(AGENT)];
        Person memory thief = thieves[who % 4];
        if (how % 3 == 0) {
            bytes memory signature = sign(thief, orderHash(address(northwind), hash));
            try northwind.payWithMandate(order, signature, noQuote(), "") {} catch {}
        } else if (how % 3 == 1) {
            Orders.Approval[] memory list = approvals(northwind, hash, people(thief));
            try northwind.pay(order, list, noQuote(), "") {} catch {}
        } else {
            Orders.Withdrawal memory leave = Orders.Withdrawal({
                to: to, token: address(usd), amount: amount, validUntil: soon(), salt: salt()
            });
            Orders.Approval[] memory list =
                approvals(northwind, keccak256(abi.encode(Orders.WITHDRAWAL, leave)), people(thief));
            try northwind.withdraw(leave, list) {} catch {}
        }
        if (block.timestamp / 1 days != today) {
            today = block.timestamp / 1 days;
            tookToday = 0;
        }
        tookToday += before - usd.balanceOf(address(northwind));
        if (tookToday > mostInADay) mostInADay = tookToday;
    }

    function wait_(uint256 time) external {
        skip(time % 8 hours);
        refreshPrices();
    }
}

contract AccountInvariants is Base {
    AccountHandler private handler;

    function setUp() public override {
        handler = new AccountHandler();
        handler.setUp();
        targetContract(address(handler));
        bytes4[] memory selectors = new bytes4[](2);
        selectors[0] = AccountHandler.take.selector;
        selectors[1] = AccountHandler.wait_.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    /// @dev One approver may release $1,000 a day. The agent has $200 per 24 hours, and because its window does not
    ///      start at midnight, at most twice that can fall into one calendar day.
    function invariant_nobodyGetsMoreThanTheRulesAllow() public view {
        assertLe(handler.mostInADay(), 1_000 * ONE + 2 * 200 * ONE);
    }

    function invariant_sharedContractsNeverKeepMoney() public view {
        assertEq(handler.idle(), 0);
    }
}
