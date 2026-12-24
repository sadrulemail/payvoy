// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Base} from "./Base.t.sol";
import {AccountBase} from "../src/AccountBase.sol";
import {AccountRules} from "../src/AccountRules.sol";
import {CompanyAccount} from "../src/CompanyAccount.sol";
import {FxDesk} from "../src/FxDesk.sol";
import {Settlement} from "../src/Settlement.sol";
import {Orders} from "../src/lib/Orders.sol";

contract AccountTest is Base {
    address private supplier;

    function setUp() public override {
        super.setUp();
        supplier = address(kaito);
        know(supplier);
    }

    function missing(uint256 needed, uint256 given) private pure returns (bytes memory) {
        return abi.encodeWithSelector(AccountBase.ApprovalsMissing.selector, needed, given);
    }

    // ------------------------------------------------------------------ opening

    function test_factory_addressIsKnownBeforehandAndCannotBeTaken() public {
        AccountBase.Setup memory setup = soloSetup(bob);
        address expected = factory.addressOf(setup, "new");
        AccountBase.Setup memory other = soloSetup(alice);
        assertTrue(factory.addressOf(other, "new") != expected);
        assertEq(address(open(setup, "new")), expected);
        assertTrue(factory.isAccount(expected));
        vm.expectRevert();
        factory.create(setup, "new");
        vm.expectRevert(AccountBase.AlreadyInitialized.selector);
        AccountRules(expected).initialize(other);
    }

    function test_templatesBelongToNobody() public {
        AccountBase.Setup memory setup = soloSetup(bob);
        AccountRules implementation = AccountRules(template.RULES());
        vm.expectRevert(AccountBase.AlreadyInitialized.selector);
        implementation.initialize(setup);
        vm.expectRevert(AccountBase.AlreadyInitialized.selector);
        AccountRules(address(template)).initialize(setup);
    }

    function test_opening_refusesARuleNobodyCouldMeet() public {
        AccountBase.Setup memory setup = soloSetup(bob);
        setup.policy.adminApprovals = 2;
        vm.expectRevert(AccountBase.TooFewSigners.selector);
        factory.create(setup, "x");
        setup = soloSetup(bob);
        setup.policy.tiers[0].approvals = 2;
        vm.expectRevert(AccountBase.TooFewSigners.selector);
        factory.create(setup, "x");
        setup = soloSetup(bob);
        setup.policy.adminApprovals = 0;
        vm.expectRevert(invalid("adminApprovals"));
        factory.create(setup, "x");
        setup = soloSetup(bob);
        setup.policy.tiers[0].approvals = 0;
        vm.expectRevert(invalid("tiers"));
        factory.create(setup, "x");
        setup = soloSetup(bob);
        setup.policy.tiers[0].upTo = 5;
        vm.expectRevert(invalid("tiers"));
        factory.create(setup, "x");
        setup = soloSetup(bob);
        setup.signers[0].kind = 7;
        vm.expectRevert(invalid("key"));
        factory.create(setup, "x");
        setup = soloSetup(carol);
        setup.signers[0].y = bytes32(uint256(1));
        vm.expectRevert(invalid("key"));
        factory.create(setup, "x");
    }

    function test_refusesTheNetworksOwnCurrency() public {
        vm.deal(address(this), 1 ether);
        (bool sent,) = address(northwind).call{value: 1}("");
        assertFalse(sent);
        (sent,) = address(northwind).call{value: 1}(hex"12345678");
        assertFalse(sent);
    }

    // ------------------------------------------------------------------ approvals

    function test_pay_theMoreMoneyTheMoreApprovals() public {
        Orders.Payment memory order = payment(supplier, usd, 900 * ONE);
        send(northwind, order, people(bob));
        assertEq(usd.balanceOf(supplier), 900 * ONE);

        order = payment(supplier, usd, 20_000 * ONE);
        Orders.Approval[] memory one = approvals(northwind, hashOf(order), people(bob));
        vm.expectRevert(missing(2, 1));
        northwind.pay(order, one, noQuote(), "");
        send(northwind, order, people(alice, bob));

        order = payment(supplier, usd, 60_000 * ONE);
        Orders.Approval[] memory two = approvals(northwind, hashOf(order), people(alice, bob));
        vm.expectRevert(missing(3, 2));
        northwind.pay(order, two, noQuote(), "");
        send(northwind, order, people(alice, bob, carol));
        assertEq(usd.balanceOf(supplier), 80_900 * ONE);
    }

    function test_pay_splittingDoesNotLowerTheApprovals() public {
        send(northwind, payment(supplier, usd, 600 * ONE), people(bob));
        assertEq(rules(northwind).releasedToday(1), 600.6e6);
        assertEq(rules(northwind).approvalsFor(address(usd), 300 * ONE, supplier), 1);
        assertEq(rules(northwind).approvalsFor(address(usd), 600 * ONE, supplier), 2);
        Orders.Payment memory second = payment(supplier, usd, 600 * ONE);
        Orders.Approval[] memory one = approvals(northwind, hashOf(second), people(bob));
        vm.expectRevert(missing(2, 1));
        northwind.pay(second, one, noQuote(), "");
        // Two people can still do it, and that does not use up what one person may do.
        send(northwind, second, people(alice, bob));
        send(northwind, payment(supplier, usd, 300 * ONE), people(bob));

        // The count starts again the next day (UTC).
        vm.warp((block.timestamp / 1 days + 1) * 1 days);
        refreshPrices();
        assertEq(rules(northwind).releasedToday(1), 0);
        send(northwind, payment(supplier, usd, 600 * ONE), people(bob));
    }

    function test_pay_newPayeeNeedsOneMoreUntilTheWaitIsOver() public {
        address fresh = makeAddr("fresh");
        assertEq(rules(northwind).approvalsFor(address(usd), 100 * ONE, fresh), 2);
        Orders.Payment memory order = payment(fresh, usd, 100 * ONE);
        Orders.Approval[] memory one = approvals(northwind, hashOf(order), people(bob));
        vm.expectRevert(missing(2, 1));
        northwind.pay(order, one, noQuote(), "");
        send(northwind, order, people(alice, bob));

        setPayee(northwind, fresh, true, people(alice, carol));
        assertEq(rules(northwind).approvalsFor(address(usd), 100 * ONE, fresh), 2);
        skip(12 hours);
        setPayee(northwind, fresh, true, people(alice, carol));
        skip(12 hours);
        refreshPrices();
        assertTrue(rules(northwind).isKnownPayee(fresh));
        assertEq(rules(northwind).approvalsFor(address(usd), 100 * ONE, fresh), 1);
        setPayee(northwind, fresh, false, people(alice, carol));
        assertFalse(rules(northwind).isKnownPayee(fresh));
        // Extra approvals never go beyond everyone there is.
        assertEq(rules(northwind).approvalsFor(address(usd), 90_000 * ONE, fresh), 3);
    }

    function test_pay_withoutAFreshPriceTakesTheHighestTier() public {
        skip(31 hours);
        assertEq(rules(northwind).approvalsFor(address(usd), ONE, supplier), 3);
        Orders.Payment memory order = payment(supplier, usd, ONE);
        Orders.Approval[] memory two = approvals(northwind, hashOf(order), people(alice, bob));
        vm.expectRevert(missing(3, 2));
        northwind.pay(order, two, noQuote(), "");
        send(northwind, order, people(alice, bob, carol));
    }

    function test_pay_refusesBadApprovals() public {
        Orders.Payment memory order = payment(supplier, usd, 5_000 * ONE);
        bytes32 structHash = hashOf(order);
        vm.expectRevert(missing(2, 0));
        northwind.pay(order, nobody(), noQuote(), "");

        Orders.Approval[] memory list = approvals(northwind, structHash, people(alice, bob));
        (list[0], list[1]) = (list[1], list[0]);
        vm.expectRevert(AccountBase.ApprovalsOutOfOrder.selector);
        northwind.pay(order, list, noQuote(), "");
        list[0] = list[1];
        vm.expectRevert(AccountBase.ApprovalsOutOfOrder.selector);
        northwind.pay(order, list, noQuote(), "");

        list = approvals(northwind, structHash, people(alice, office));
        vm.expectRevert(abi.encodeWithSelector(AccountBase.NotASigner.selector, office.id));
        northwind.pay(order, list, noQuote(), "");
        list = approvals(northwind, structHash, people(alice, dan));
        vm.expectRevert(abi.encodeWithSelector(AccountBase.NotASigner.selector, dan.id));
        northwind.pay(order, list, noQuote(), "");

        list = approvals(northwind, structHash, people(alice, bob));
        order.amount += 1;
        vm.expectRevert();
        northwind.pay(order, list, noQuote(), "");
    }

    function test_pay_approvalsForOneAccountDoNotWorkOnAnother() public {
        CompanyAccount twin = open(northwindSetup(), "twin");
        mint(usd, address(twin), 1_000 * ONE);
        Orders.Payment memory order = payment(supplier, usd, 100 * ONE);
        Orders.Approval[] memory list = approvals(northwind, hashOf(order), people(alice, bob));
        vm.expectRevert();
        twin.pay(order, list, noQuote(), "");
        northwind.pay(order, list, noQuote(), "");
    }

    function test_pay_worksOnceAndOnlyInItsTime() public {
        Orders.Payment memory order = payment(supplier, usd, 100 * ONE);
        send(northwind, order, people(bob));
        Orders.Approval[] memory list = approvals(northwind, hashOf(order), people(bob));
        vm.expectRevert(
            abi.encodeWithSelector(
                AccountBase.OrderAlreadyUsed.selector, orderHash(address(northwind), hashOf(order))
            )
        );
        northwind.pay(order, list, noQuote(), "");

        order = payment(supplier, usd, 100 * ONE);
        order.notBefore = uint64(block.timestamp + 1 hours);
        list = approvals(northwind, hashOf(order), people(bob));
        vm.expectRevert(abi.encodeWithSelector(AccountBase.TooEarly.selector, order.notBefore));
        northwind.pay(order, list, noQuote(), "");
        skip(1 hours);
        northwind.pay(order, list, noQuote(), "");

        order = payment(supplier, usd, 100 * ONE);
        list = approvals(northwind, hashOf(order), people(bob));
        skip(8 days);
        refreshPrices();
        vm.expectRevert(abi.encodeWithSelector(AccountBase.OrderExpired.selector, order.validUntil));
        northwind.pay(order, list, noQuote(), "");
    }

    // ------------------------------------------------------------------ passkeys

    function test_passkey_approvesLikeAWallet() public {
        send(northwind, payment(supplier, usd, 100 * ONE), people(carol));
        assertEq(usd.balanceOf(supplier), 100 * ONE);
    }

    function test_passkey_needsTheRightChallengeKindAndUserCheck() public {
        Orders.Payment memory order = payment(supplier, usd, 100 * ONE);
        bytes32 digest = orderHash(address(northwind), hashOf(order));
        Orders.Approval[] memory list = new Orders.Approval[](1);
        list[0].signerId = carol.id;
        bytes memory wrong = abi.encodeWithSelector(AccountBase.BadSignature.selector, carol.id);

        list[0].signature = passkeySignature(carol.key, keccak256("other order"), 0x05, "webauthn.get");
        vm.expectRevert(wrong);
        northwind.pay(order, list, noQuote(), "");
        // Touched, but no fingerprint, face or PIN.
        list[0].signature = passkeySignature(carol.key, digest, 0x01, "webauthn.get");
        vm.expectRevert(wrong);
        northwind.pay(order, list, noQuote(), "");
        list[0].signature = passkeySignature(carol.key, digest, 0x05, "webauthn.create");
        vm.expectRevert(wrong);
        northwind.pay(order, list, noQuote(), "");
        list[0].signature = passkeySignature(0xBAD, digest, 0x05, "webauthn.get");
        vm.expectRevert(wrong);
        northwind.pay(order, list, noQuote(), "");
        list[0].signature = hex"1234";
        vm.expectRevert(wrong);
        northwind.pay(order, list, noQuote(), "");

        list[0].signature = passkeySignature(carol.key, digest, 0x05, "webauthn.get");
        northwind.pay(order, list, noQuote(), "");
    }

    // ------------------------------------------------------------------ paying in another coin

    function test_pay_convertsOnTheWay() public {
        Orders.Payment memory order = payment(supplier, eur, 10_000 * ONE);
        order.fundingToken = address(usd);
        order.maxSpend = 11_800 * ONE;
        (FxDesk.Quote memory quote, bytes memory signature) =
            quoteFor(address(northwind), usd, eur, 11_740 * ONE, 20);
        uint256 usdBefore = usd.balanceOf(address(northwind));
        uint256 eurBefore = eur.balanceOf(address(northwind));
        northwind.pay(order, approvals(northwind, hashOf(order), people(alice, bob)), quote, signature);
        assertEq(eur.balanceOf(supplier), 10_000 * ONE);
        assertEq(usdBefore - usd.balanceOf(address(northwind)), 11_740 * ONE);
        assertGe(eur.balanceOf(address(northwind)), eurBefore);
    }

    function test_pay_neverSpendsMoreThanWasApproved() public {
        Orders.Payment memory order = payment(supplier, eur, 10_000 * ONE);
        order.fundingToken = address(usd);
        order.maxSpend = 11_700 * ONE;
        Orders.Approval[] memory list = approvals(northwind, hashOf(order), people(alice, bob));
        (FxDesk.Quote memory quote, bytes memory signature) =
            quoteFor(address(northwind), usd, eur, 11_740 * ONE, 20);
        vm.expectRevert(
            abi.encodeWithSelector(AccountBase.OverBudget.selector, address(usd), 11_740 * ONE, 11_700 * ONE)
        );
        northwind.pay(order, list, quote, signature);
        (quote, signature) = quoteFor(address(northwind), usd, eur, 11_000 * ONE, 20);
        vm.expectRevert(AccountBase.QuoteDoesNotFit.selector);
        northwind.pay(order, list, quote, signature);
        (quote, signature) = quoteFor(address(northwind), eur, usd, 9_000 * ONE, 20);
        vm.expectRevert(AccountBase.QuoteDoesNotFit.selector);
        northwind.pay(order, list, quote, signature);

        // A higher service fee than the approvers expected cannot be charged either.
        order = payment(supplier, usd, 900 * ONE);
        list = approvals(northwind, hashOf(order), people(bob));
        vm.prank(operator);
        settlement.setFees(treasury, 100);
        vm.expectRevert(
            abi.encodeWithSelector(AccountBase.OverBudget.selector, address(usd), 909 * ONE, 900.9e6)
        );
        northwind.pay(order, list, noQuote(), "");
    }

    function test_convert_countsTowardsTheDailyLimit() public {
        Orders.Conversion memory order = Orders.Conversion({
            sellToken: address(usd),
            buyToken: address(eur),
            sellAmount: 1_000 * ONE,
            minBuyAmount: 850 * ONE,
            notBefore: 0,
            validUntil: soon(),
            salt: salt()
        });
        bytes32 structHash = keccak256(abi.encode(Orders.CONVERSION, order));
        (FxDesk.Quote memory quote, bytes memory signature) =
            quoteFor(address(northwind), usd, eur, 999 * ONE, 20);
        Orders.Approval[] memory list = approvals(northwind, structHash, people(bob));
        vm.expectRevert(AccountBase.QuoteDoesNotFit.selector);
        northwind.convert(order, list, quote, signature);
        (quote, signature) = quoteFor(address(northwind), usd, eur, 1_000 * ONE, 20);
        northwind.convert(order, list, quote, signature);
        assertEq(eur.balanceOf(address(northwind)), 100_000 * ONE + quote.buyAmount);

        order.salt = salt();
        structHash = keccak256(abi.encode(Orders.CONVERSION, order));
        list = approvals(northwind, structHash, people(bob));
        (quote, signature) = quoteFor(address(northwind), usd, eur, 1_000 * ONE, 20);
        vm.expectRevert(missing(2, 1));
        northwind.convert(order, list, quote, signature);
    }

    // ------------------------------------------------------------------ invoices

    function issueAs(CompanyAccount account, Person memory who, uint256 amount) private returns (bytes32) {
        Orders.Invoice memory order = Orders.Invoice({
            payer: address(0),
            token: address(usd),
            amount: amount,
            dueAt: uint64(block.timestamp + 30 days),
            discountUntil: 0,
            discountBps: 0,
            documentHash: keccak256(abi.encode(salt())),
            validUntil: soon(),
            salt: salt()
        });
        return rules(account)
            .issueInvoice(
                order, approvals(account, keccak256(abi.encode(Orders.INVOICE, order)), people(who))
            );
    }

    function test_invoice_issuedPaidAndCancelledByCompanies() public {
        bytes32 id = issueAs(kaito, dan, 800 * ONE);
        assertEq(settlement.getInvoice(id).payee, address(kaito));
        Orders.Payment memory order = payment(supplier, usd, 800 * ONE);
        order.invoiceId = id;
        send(northwind, order, people(bob));
        assertEq(uint8(settlement.getInvoice(id).status), uint8(Settlement.InvoiceStatus.Paid));

        id = issueAs(kaito, dan, 800 * ONE);
        Orders.InvoiceCancellation memory cancel =
            Orders.InvoiceCancellation({invoiceId: id, validUntil: soon(), salt: salt()});
        rules(kaito)
            .cancelInvoice(
                cancel,
                approvals(kaito, keccak256(abi.encode(Orders.INVOICE_CANCELLATION, cancel)), people(dan))
            );
        assertEq(uint8(settlement.getInvoice(id).status), uint8(Settlement.InvoiceStatus.Cancelled));
    }

    function test_office_doesPaperworkButCannotPay() public {
        issueAs(northwind, office, 10 * ONE);
        Orders.Payment memory order = payment(supplier, usd, ONE);
        Orders.Approval[] memory list = approvals(northwind, hashOf(order), people(office));
        vm.expectRevert(abi.encodeWithSelector(AccountBase.NotASigner.selector, office.id));
        northwind.pay(order, list, noQuote(), "");
    }

    // ------------------------------------------------------------------ agents

    function mandate(address agent, uint256 perPayment, uint256 perPeriod)
        private
        returns (Orders.SetMandate memory order)
    {
        order = Orders.SetMandate({
            agent: agent,
            token: address(usd),
            perPayment: perPayment,
            perPeriod: perPeriod,
            period: 1 days,
            expiresAt: uint64(block.timestamp + 30 days),
            validUntil: soon(),
            salt: salt()
        });
        Person[] memory who = perPayment == 0 ? people(carol) : people(alice, carol);
        rules(northwind)
            .setMandate(order, approvals(northwind, keccak256(abi.encode(Orders.SET_MANDATE, order)), who));
    }

    function agentPays(uint256 key, address payee, uint256 amount) private returns (bytes32) {
        Orders.Payment memory order = payment(payee, usd, amount);
        bytes memory signature = sign(walletPerson(key), orderHash(address(northwind), hashOf(order)));
        return northwind.payWithMandate(order, signature, noQuote(), "");
    }

    function test_agent_staysWithinItsMandate() public {
        uint256 key = 0xA6E47;
        address agent = vm.addr(key);
        vm.expectRevert(abi.encodeWithSelector(AccountBase.NoMandate.selector, agent));
        this.agentPaysExternal(key, supplier, ONE);

        mandate(agent, 100 * ONE, 250 * ONE);
        agentPays(key, supplier, 90 * ONE);
        assertEq(usd.balanceOf(supplier), 90 * ONE);
        vm.expectRevert(abi.encodeWithSelector(AccountBase.OverMandate.selector, 100.1e6, 100 * ONE));
        this.agentPaysExternal(key, supplier, 100 * ONE);
        vm.expectRevert(abi.encodeWithSelector(AccountBase.UnknownPayee.selector, stranger));
        this.agentPaysExternal(key, stranger, ONE);

        agentPays(key, supplier, 90 * ONE);
        vm.expectRevert(abi.encodeWithSelector(AccountBase.OverMandate.selector, 270.27e6, 250 * ONE));
        this.agentPaysExternal(key, supplier, 90 * ONE);
        skip(1 days);
        agentPays(key, supplier, 90 * ONE);

        mandate(agent, 0, 0);
        vm.expectRevert(abi.encodeWithSelector(AccountBase.NoMandate.selector, agent));
        this.agentPaysExternal(key, supplier, ONE);
    }

    function test_agent_mandateEnds() public {
        uint256 key = 0xA6E47;
        mandate(vm.addr(key), 100 * ONE, 250 * ONE);
        skip(31 days);
        vm.expectRevert(abi.encodeWithSelector(AccountBase.NoMandate.selector, vm.addr(key)));
        this.agentPaysExternal(key, supplier, ONE);
    }

    function agentPaysExternal(uint256 key, address payee, uint256 amount) external returns (bytes32) {
        return agentPays(key, payee, amount);
    }

    // ------------------------------------------------------------------ automatic conversion

    function autoConvertRule(address from, address into, uint256 keep, uint16 maxSpreadBps) private {
        Orders.SetAutoConvert memory order = Orders.SetAutoConvert({
            token: from, into: into, keep: keep, maxSpreadBps: maxSpreadBps, validUntil: soon(), salt: salt()
        });
        rules(northwind)
            .setAutoConvert(
                order,
                approvals(
                    northwind, keccak256(abi.encode(Orders.SET_AUTO_CONVERT, order)), people(alice, carol)
                )
            );
    }

    function autoConvertExternal(address from, address into, uint256 keep, uint16 spread) external {
        autoConvertRule(from, into, keep, spread);
    }

    function test_autoConvert_convertsWhatIsAboveTheReserve() public {
        autoConvertRule(address(eur), address(usd), 20_000 * ONE, 30);
        (FxDesk.Quote memory quote, bytes memory signature) =
            quoteFor(address(northwind), eur, usd, 80_001 * ONE, 20);
        vm.expectRevert(
            abi.encodeWithSelector(AccountBase.OverBudget.selector, address(eur), 80_001 * ONE, 80_000 * ONE)
        );
        northwind.autoConvert(quote, signature);
        (quote, signature) = quoteFor(address(northwind), eur, usd, 80_000 * ONE, 31);
        vm.expectRevert(AccountBase.QuoteDoesNotFit.selector);
        northwind.autoConvert(quote, signature);
        (quote, signature) = quoteFor(address(northwind), eur, usd, 80_000 * ONE, 30);
        vm.prank(stranger);
        northwind.autoConvert(quote, signature);
        assertEq(eur.balanceOf(address(northwind)), 20_000 * ONE);

        (quote, signature) = quoteFor(address(northwind), usd, eur, ONE, 0);
        vm.expectRevert(AccountBase.NoAutoConvertRule.selector);
        northwind.autoConvert(quote, signature);
    }

    function test_autoConvert_rulesCannotFormACircle() public {
        autoConvertRule(address(eur), address(usd), 0, 30);
        vm.expectRevert(AccountBase.CircularRule.selector);
        this.autoConvertExternal(address(usd), address(eur), 0, 30);
        vm.expectRevert(AccountBase.CircularRule.selector);
        this.autoConvertExternal(address(eur), address(eur), 0, 30);
        autoConvertRule(address(eur), address(0), 0, 0);
        autoConvertRule(address(usd), address(eur), 0, 30);
        assertEq(rules(northwind).getAutoConvertRule(address(usd)).into, address(eur));
    }

    // ------------------------------------------------------------------ settings

    function signerOrder(Person memory person, uint8 roles) private returns (Orders.SetSigner memory) {
        return Orders.SetSigner({
            kind: person.kind, x: person.x, y: person.y, roles: roles, validUntil: soon(), salt: salt()
        });
    }

    function changeSigner(Person memory person, uint8 roles, Person[] memory who) public {
        Orders.SetSigner memory order = signerOrder(person, roles);
        rules(northwind)
            .setSigner(order, approvals(northwind, keccak256(abi.encode(Orders.SET_SIGNER, order)), who));
    }

    function test_signers_changeOnlyWithEnoughAdministrators() public {
        vm.expectRevert(missing(2, 1));
        this.changeSigner(dan, APPROVER, people(alice));
        vm.expectRevert(abi.encodeWithSelector(AccountBase.NotASigner.selector, bob.id));
        this.changeSigner(dan, APPROVER, people(alice, bob));
        changeSigner(dan, APPROVER, people(alice, carol));
        assertEq(rules(northwind).getSigner(dan.id).roles, APPROVER);

        // With Dan in, Bob can go. After that nobody else can, or large payments would be stuck for good.
        changeSigner(bob, 0, people(alice, carol));
        Orders.Payment memory order = payment(supplier, usd, ONE);
        Orders.Approval[] memory list = approvals(northwind, hashOf(order), people(bob));
        vm.expectRevert(abi.encodeWithSelector(AccountBase.NotASigner.selector, bob.id));
        northwind.pay(order, list, noQuote(), "");
        vm.expectRevert(AccountBase.TooFewSigners.selector);
        this.changeSigner(dan, 0, people(alice, carol));
        vm.expectRevert(AccountBase.TooFewSigners.selector);
        this.changeSigner(alice, APPROVER, people(alice, carol));
        vm.expectRevert(invalid("roles"));
        this.changeSigner(dan, 8, people(alice, carol));
    }

    function changePolicy(Orders.SetPolicy memory order, Person[] memory who) public {
        bytes32[] memory tiers = new bytes32[](order.tiers.length);
        for (uint256 i; i < tiers.length; ++i) {
            tiers[i] = keccak256(abi.encode(Orders.TIER, order.tiers[i]));
        }
        bytes32 structHash = keccak256(
            abi.encode(
                Orders.SET_POLICY,
                order.adminApprovals,
                order.newPayeeApprovals,
                order.payeeDelay,
                keccak256(abi.encodePacked(tiers)),
                order.validUntil,
                order.salt
            )
        );
        rules(northwind).setPolicy(order, approvals(northwind, structHash, who));
    }

    function test_policy_changesAndIsChecked() public {
        Orders.SetPolicy memory order = Orders.SetPolicy({
            adminApprovals: 1,
            newPayeeApprovals: 0,
            payeeDelay: 0,
            tiers: new Orders.Tier[](2),
            validUntil: soon(),
            salt: salt()
        });
        order.tiers[0] = Orders.Tier({upTo: 10_000 * 1e6, approvals: 1});
        order.tiers[1] = Orders.Tier({upTo: NO_LIMIT, approvals: 2});
        changePolicy(order, people(alice, carol));
        AccountBase.Policy memory policy = rules(northwind).getPolicy();
        assertEq(policy.tiers.length, 2);
        assertEq(policy.adminApprovals, 1);
        send(northwind, payment(stranger, usd, 9_000 * ONE), people(bob));

        order.salt = salt();
        order.tiers[1].approvals = 4;
        vm.expectRevert(AccountBase.TooFewSigners.selector);
        this.changePolicy(order, people(alice));
        order.tiers[1].approvals = 0;
        vm.expectRevert(invalid("tiers"));
        this.changePolicy(order, people(alice));
        order.tiers[0].upTo = NO_LIMIT;
        order.tiers[1].approvals = 2;
        vm.expectRevert(invalid("tiers"));
        this.changePolicy(order, people(alice));
        order.payeeDelay = 91 days;
        vm.expectRevert(invalid("payeeDelay"));
        this.changePolicy(order, people(alice));
    }

    function freeze(bool frozen, Person[] memory who) public {
        Orders.SetFrozen memory order = Orders.SetFrozen({frozen: frozen, validUntil: soon(), salt: salt()});
        rules(northwind)
            .setFrozen(order, approvals(northwind, keccak256(abi.encode(Orders.SET_FROZEN, order)), who));
    }

    function test_freeze_onePersonCanStopTheMoneyTwoCanRestartIt() public {
        freeze(true, people(bob));
        assertTrue(rules(northwind).isFrozen());
        Orders.Payment memory order = payment(supplier, usd, ONE);
        Orders.Approval[] memory list = approvals(northwind, hashOf(order), people(bob));
        vm.expectRevert(AccountBase.AccountFrozen.selector);
        northwind.pay(order, list, noQuote(), "");
        vm.expectRevert(missing(2, 1));
        this.freeze(false, people(alice));
        vm.expectRevert(abi.encodeWithSelector(AccountBase.NotASigner.selector, office.id));
        this.freeze(true, people(office));
        freeze(false, people(alice, carol));
        northwind.pay(order, list, noQuote(), "");
    }

    function test_stopOrder_killsAnApprovedPayment() public {
        Orders.Payment memory order = payment(supplier, usd, 100 * ONE);
        Orders.Approval[] memory list = approvals(northwind, hashOf(order), people(bob));
        bytes32 hash = orderHash(address(northwind), hashOf(order));
        Orders.StopOrder memory stop = Orders.StopOrder({orderHash: hash, validUntil: soon(), salt: salt()});
        rules(northwind)
            .stopOrder(
                stop, approvals(northwind, keccak256(abi.encode(Orders.STOP_ORDER, stop)), people(alice))
            );
        vm.expectRevert(abi.encodeWithSelector(AccountBase.OrderAlreadyUsed.selector, hash));
        northwind.pay(order, list, noQuote(), "");
    }

    // ------------------------------------------------------------------ leaving

    function withdrawExternal(address to, uint256 amount, Person[] memory who) external {
        Orders.Withdrawal memory order = Orders.Withdrawal({
            to: to, token: address(usd), amount: amount, validUntil: soon(), salt: salt()
        });
        northwind.withdraw(order, approvals(northwind, keccak256(abi.encode(Orders.WITHDRAWAL, order)), who));
    }

    function test_withdraw_worksWithEveryPayvoyContractSwitchedOff() public {
        vm.startPrank(operator);
        settlement.pause();
        fx.pause();
        escrow.pause();
        vm.stopPrank();
        skip(365 days);
        vm.expectRevert(missing(3, 2));
        this.withdrawExternal(stranger, ONE, people(alice, bob));
        uint256 all = usd.balanceOf(address(northwind));
        vm.prank(stranger);
        this.withdrawExternal(stranger, all, people(alice, bob, carol));
        assertEq(usd.balanceOf(stranger), all);
        vm.expectRevert(invalid("to"));
        this.withdrawExternal(address(northwind), 0, people(alice, bob, carol));
    }

    // ------------------------------------------------------------------ recovery

    function test_recovery_bringsInANewAdministratorAfterTheDelay() public {
        address firm = makeAddr("law firm");
        vm.prank(firm);
        vm.expectRevert(AccountBase.NotAllowed.selector);
        rules(northwind).startRecovery(dan.kind, dan.x, dan.y);

        Orders.SetGuardian memory order =
            Orders.SetGuardian({guardian: firm, delay: 7 days, validUntil: soon(), salt: salt()});
        rules(northwind)
            .setGuardian(
                order,
                approvals(northwind, keccak256(abi.encode(Orders.SET_GUARDIAN, order)), people(alice, carol))
            );
        vm.prank(stranger);
        vm.expectRevert(AccountBase.NotAllowed.selector);
        rules(northwind).startRecovery(dan.kind, dan.x, dan.y);
        vm.prank(firm);
        rules(northwind).startRecovery(dan.kind, dan.x, dan.y);
        vm.expectRevert(abi.encodeWithSelector(AccountBase.TooEarly.selector, block.timestamp + 7 days));
        rules(northwind).finishRecovery();

        // Whoever still has a key can stop it.
        Orders.CancelRecovery memory cancel =
            Orders.CancelRecovery({signerId: dan.id, validUntil: soon(), salt: salt()});
        rules(northwind)
            .cancelRecovery(
                cancel,
                approvals(northwind, keccak256(abi.encode(Orders.CANCEL_RECOVERY, cancel)), people(bob))
            );
        vm.expectRevert(AccountBase.NotAllowed.selector);
        rules(northwind).finishRecovery();

        vm.prank(firm);
        rules(northwind).startRecovery(dan.kind, dan.x, dan.y);
        skip(7 days);
        rules(northwind).finishRecovery();
        assertEq(rules(northwind).getSigner(dan.id).roles, ADMIN | APPROVER);
        (uint256 admins, uint256 approvers) = rules(northwind).signerCounts();
        assertEq(admins, 3);
        assertEq(approvers, 4);
    }

    function test_guardian_delayHasAFloor() public {
        Orders.SetGuardian memory order =
            Orders.SetGuardian({guardian: stranger, delay: 1 hours, validUntil: soon(), salt: salt()});
        Orders.Approval[] memory list =
            approvals(northwind, keccak256(abi.encode(Orders.SET_GUARDIAN, order)), people(alice, carol));
        vm.expectRevert(invalid("delay"));
        rules(northwind).setGuardian(order, list);
    }

    // ------------------------------------------------------------------ fuzz

    /// @dev However one approver cuts it up, no more than the first tier leaves in a day on their word alone.
    function testFuzz_oneApprover_cannotPassTheFirstTierInADay(uint256[8] memory amounts) public {
        vm.warp((block.timestamp / 1 days + 1) * 1 days);
        refreshPrices();
        uint256 before = usd.balanceOf(address(northwind));
        for (uint256 i; i < amounts.length; ++i) {
            skip(1 hours);
            Orders.Payment memory order = payment(supplier, usd, bound(amounts[i], 1, 1_500 * ONE));
            Orders.Approval[] memory list = approvals(northwind, hashOf(order), people(bob));
            try northwind.pay(order, list, noQuote(), "") {} catch {}
        }
        assertLe(before - usd.balanceOf(address(northwind)), 1_000 * ONE);
    }
}
