// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {P256} from "@openzeppelin/contracts/utils/cryptography/P256.sol";
import {AccountBase} from "../src/AccountBase.sol";
import {AccountFactory} from "../src/AccountFactory.sol";
import {AccountRules} from "../src/AccountRules.sol";
import {CompanyAccount} from "../src/CompanyAccount.sol";
import {DemoPriceFeed} from "../src/DemoPriceFeed.sol";
import {DemoStablecoin} from "../src/DemoStablecoin.sol";
import {FxDesk} from "../src/FxDesk.sol";
import {MilestoneEscrow} from "../src/MilestoneEscrow.sol";
import {Screening} from "../src/Screening.sol";
import {Settlement} from "../src/Settlement.sol";
import {SignatureVerifier} from "../src/SignatureVerifier.sol";
import {Orders} from "../src/lib/Orders.sol";

/// @dev The whole system as the API deploys it, with two companies:
///      - Northwind, the buyer: Alice and Carol run it, Bob approves, the office key does paperwork. Carol uses a passkey.
///      - Kaito, the supplier: one person, Dan.
abstract contract Base is Test {
    uint256 internal constant ONE = 1e6;
    uint8 internal constant ADMIN = 1;
    uint8 internal constant APPROVER = 2;
    uint8 internal constant OFFICE = 4;
    uint16 internal constant FEE_BPS = 10;
    uint256 internal constant FEE_CAP = 25e6;
    uint128 internal constant NO_LIMIT = type(uint128).max;

    /// @dev A person who can sign, with a wallet or a passkey.
    struct Person {
        uint8 kind;
        uint256 key;
        bytes32 x;
        bytes32 y;
        bytes32 id;
    }

    DemoStablecoin internal usd;
    DemoStablecoin internal eur;
    DemoPriceFeed internal usdFeed;
    DemoPriceFeed internal eurFeed;
    Screening internal screening;
    FxDesk internal fx;
    Settlement internal settlement;
    MilestoneEscrow internal escrow;
    SignatureVerifier internal verifier;
    AccountFactory internal factory;
    CompanyAccount internal template;

    address internal operator = makeAddr("operator");
    address internal treasury = makeAddr("treasury");
    address internal arbiter = makeAddr("arbiter");
    address internal stranger = makeAddr("stranger");
    uint256 internal makerKey = 0xF00D;
    address internal maker;

    Person internal alice;
    Person internal bob;
    Person internal carol;
    Person internal office;
    Person internal dan;

    CompanyAccount internal northwind;
    CompanyAccount internal kaito;

    uint256 internal nextSalt = 1;
    uint256 internal nextQuoteId = 1;

    function setUp() public virtual {
        vm.warp(1_798_000_000);
        maker = vm.addr(makerKey);
        alice = walletPerson(0xA11CE);
        bob = walletPerson(0xB0B);
        carol = passkeyPerson(0xCA201);
        office = walletPerson(0x0FF1CE);
        dan = walletPerson(0xDA4);

        vm.startPrank(operator);
        usd = new DemoStablecoin("Demo Dollar", "dUSD", "USD", operator);
        eur = new DemoStablecoin("Demo Euro", "dEUR", "EUR", operator);
        usdFeed = new DemoPriceFeed("USD / USD", 1e8, operator);
        eurFeed = new DemoPriceFeed("EUR / USD", 1.17e8, operator);
        screening = new Screening(operator);
        fx = new FxDesk(operator, screening, 100);
        fx.setCurrency(address(usd), address(usdFeed), 30 hours, true);
        fx.setCurrency(address(eur), address(eurFeed), 30 hours, true);
        fx.grantRole(fx.MAKER_ROLE(), maker);
        settlement = new Settlement(operator, screening, treasury, FEE_BPS);
        settlement.setFeeCap(address(usd), FEE_CAP);
        settlement.setFeeCap(address(eur), FEE_CAP);
        escrow = new MilestoneEscrow(operator, settlement);
        settlement.setEscrow(address(escrow));
        verifier = new SignatureVerifier();
        template = new CompanyAccount(new AccountRules(verifier, settlement, escrow, fx));
        factory = new AccountFactory(template);
        usd.mint(maker, 10_000_000 * ONE);
        eur.mint(maker, 10_000_000 * ONE);
        vm.stopPrank();

        vm.startPrank(maker);
        usd.approve(address(fx), type(uint256).max);
        eur.approve(address(fx), type(uint256).max);
        vm.stopPrank();

        northwind = open(northwindSetup(), "northwind");
        kaito = open(soloSetup(dan), "kaito");
        mint(usd, address(northwind), 1_000_000 * ONE);
        mint(eur, address(northwind), 100_000 * ONE);
    }

    // ------------------------------------------------------------------ people and companies

    function walletPerson(uint256 key) internal pure returns (Person memory person) {
        person.kind = 0;
        person.key = key;
        person.x = bytes32(uint256(uint160(vm.addr(key))));
        person.id = keccak256(abi.encode(uint8(0), person.x, person.y));
    }

    function passkeyPerson(uint256 key) internal pure returns (Person memory person) {
        person.kind = 1;
        person.key = key;
        (uint256 x, uint256 y) = vm.publicKeyP256(key);
        (person.x, person.y) = (bytes32(x), bytes32(y));
        person.id = keccak256(abi.encode(uint8(1), person.x, person.y));
    }

    function signerKey(Person memory person, uint8 roles)
        internal
        pure
        returns (AccountBase.SignerKey memory)
    {
        return AccountBase.SignerKey({kind: person.kind, x: person.x, y: person.y, roles: roles});
    }

    /// @dev One approval up to $1,000 a day, two up to $50,000, three above. New payees cost one more for a day.
    function northwindSetup() internal view returns (AccountBase.Setup memory setup) {
        setup.signers = new AccountBase.SignerKey[](4);
        setup.signers[0] = signerKey(alice, ADMIN | APPROVER);
        setup.signers[1] = signerKey(bob, APPROVER);
        setup.signers[2] = signerKey(carol, ADMIN | APPROVER);
        setup.signers[3] = signerKey(office, OFFICE);
        setup.policy = AccountBase.Policy({
            adminApprovals: 2, newPayeeApprovals: 1, payeeDelay: 1 days, tiers: new Orders.Tier[](3)
        });
        setup.policy.tiers[0] = Orders.Tier({upTo: 1_000 * 1e6, approvals: 1});
        setup.policy.tiers[1] = Orders.Tier({upTo: 50_000 * 1e6, approvals: 2});
        setup.policy.tiers[2] = Orders.Tier({upTo: NO_LIMIT, approvals: 3});
    }

    function soloSetup(Person memory person) internal pure returns (AccountBase.Setup memory setup) {
        setup.signers = new AccountBase.SignerKey[](1);
        setup.signers[0] = signerKey(person, ADMIN | APPROVER);
        setup.policy = AccountBase.Policy({
            adminApprovals: 1, newPayeeApprovals: 0, payeeDelay: 0, tiers: new Orders.Tier[](1)
        });
        setup.policy.tiers[0] = Orders.Tier({upTo: NO_LIMIT, approvals: 1});
    }

    function open(AccountBase.Setup memory setup, bytes32 accountSalt) internal returns (CompanyAccount) {
        return CompanyAccount(payable(factory.create(setup, accountSalt)));
    }

    function rules(CompanyAccount account) internal pure returns (AccountRules) {
        return AccountRules(address(account));
    }

    function mint(DemoStablecoin coin, address to, uint256 amount) internal {
        vm.prank(operator);
        coin.mint(to, amount);
    }

    // ------------------------------------------------------------------ signing

    function people(Person memory a) internal pure returns (Person[] memory list) {
        list = new Person[](1);
        list[0] = a;
    }

    function people(Person memory a, Person memory b) internal pure returns (Person[] memory list) {
        list = new Person[](2);
        (list[0], list[1]) = (a, b);
    }

    function people(Person memory a, Person memory b, Person memory c)
        internal
        pure
        returns (Person[] memory list)
    {
        list = new Person[](3);
        (list[0], list[1], list[2]) = (a, b, c);
    }

    function nobody() internal pure returns (Orders.Approval[] memory) {
        return new Orders.Approval[](0);
    }

    function orderHash(address account, bytes32 structHash) internal view returns (bytes32) {
        bytes32 domain = keccak256(
            abi.encode(
                keccak256(
                    "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
                ),
                keccak256("Payvoy Account"),
                keccak256("1"),
                block.chainid,
                account
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", domain, structHash));
    }

    function sign(Person memory person, bytes32 digest) internal pure returns (bytes memory) {
        if (person.kind == 0) {
            (uint8 v, bytes32 r, bytes32 s) = vm.sign(person.key, digest);
            return abi.encodePacked(r, s, v);
        }
        return passkeySignature(person.key, digest, 0x05, "webauthn.get");
    }

    /// @dev What a browser returns from `navigator.credentials.get`, packed for the contract.
    function passkeySignature(uint256 key, bytes32 digest, uint8 flags, string memory kind)
        internal
        pure
        returns (bytes memory)
    {
        string memory clientData = string.concat(
            '{"type":"',
            kind,
            '","challenge":"',
            Base64.encodeURL(abi.encodePacked(digest)),
            '","origin":"http://localhost:8880","crossOrigin":false}'
        );
        bytes memory authenticatorData = abi.encodePacked(sha256("localhost"), flags, uint32(7));
        (bytes32 r, bytes32 s) =
            vm.signP256(key, sha256(abi.encodePacked(authenticatorData, sha256(bytes(clientData)))));
        if (uint256(s) > P256.N / 2) s = bytes32(P256.N - uint256(s));
        return abi.encode(r, s, uint256(23), uint256(1), authenticatorData, clientData);
    }

    /// @dev Everyone in `who` signs, sorted the way the contract wants it.
    function approvals(CompanyAccount account, bytes32 structHash, Person[] memory who)
        internal
        view
        returns (Orders.Approval[] memory list)
    {
        bytes32 digest = orderHash(address(account), structHash);
        list = new Orders.Approval[](who.length);
        for (uint256 i; i < who.length; ++i) {
            list[i] = Orders.Approval({signerId: who[i].id, signature: sign(who[i], digest)});
        }
        for (uint256 i = 1; i < list.length; ++i) {
            for (uint256 j = i; j > 0 && list[j].signerId < list[j - 1].signerId; --j) {
                (list[j], list[j - 1]) = (list[j - 1], list[j]);
            }
        }
    }

    // ------------------------------------------------------------------ orders

    function salt() internal returns (uint256) {
        return nextSalt++;
    }

    function soon() internal view returns (uint64) {
        return uint64(block.timestamp + 7 days);
    }

    function payment(address payee, DemoStablecoin coin, uint256 amount)
        internal
        returns (Orders.Payment memory)
    {
        return Orders.Payment({
            payee: payee,
            token: address(coin),
            amount: amount,
            fundingToken: address(coin),
            maxSpend: amount + settlement.feeFor(address(coin), amount),
            invoiceId: 0,
            memo: "PV-0001",
            notBefore: 0,
            validUntil: soon(),
            salt: salt()
        });
    }

    function hashOf(Orders.Payment memory order) internal pure returns (bytes32) {
        return keccak256(abi.encode(Orders.PAYMENT, order));
    }

    function noQuote() internal pure returns (FxDesk.Quote memory quote) {}

    function send(CompanyAccount account, Orders.Payment memory order, Person[] memory who)
        internal
        returns (bytes32)
    {
        return account.pay(order, approvals(account, hashOf(order), who), noQuote(), "");
    }

    /// @dev A quote signed by the liquidity provider, `spreadBps` worse than the reference rate.
    function quoteFor(
        address taker,
        DemoStablecoin sell,
        DemoStablecoin buy,
        uint256 sellAmount,
        uint256 spreadBps
    ) internal returns (FxDesk.Quote memory quote, bytes memory signature) {
        (uint256 fair,) = fx.referenceAmount(address(sell), address(buy), sellAmount);
        quote = FxDesk.Quote({
            maker: maker,
            taker: taker,
            sellToken: address(sell),
            buyToken: address(buy),
            sellAmount: sellAmount,
            buyAmount: (fair * (10_000 - spreadBps) + 9_999) / 10_000,
            validUntil: uint64(block.timestamp + 5 minutes),
            quoteId: nextQuoteId++
        });
        signature = signQuote(quote, makerKey);
    }

    function signQuote(FxDesk.Quote memory quote, uint256 key) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, fx.hashQuote(quote));
        return abi.encodePacked(r, s, v);
    }

    // ------------------------------------------------------------------ settings

    function setPayee(CompanyAccount account, address payee, bool known, Person[] memory who) internal {
        Orders.SetPayees memory order =
            Orders.SetPayees({payees: new address[](1), known: known, validUntil: soon(), salt: salt()});
        order.payees[0] = payee;
        bytes32 structHash = keccak256(
            abi.encode(
                Orders.SET_PAYEES,
                keccak256(abi.encodePacked(order.payees)),
                order.known,
                order.validUntil,
                order.salt
            )
        );
        rules(account).setPayees(order, approvals(account, structHash, who));
    }

    /// @dev Adds a payee to Northwind's address book and lets the waiting time pass.
    function know(address payee) internal {
        setPayee(northwind, payee, true, people(alice, carol));
        skip(1 days);
        refreshPrices();
    }

    function refreshPrices() internal {
        vm.startPrank(operator);
        usdFeed.update(1e8);
        eurFeed.update(1.17e8);
        vm.stopPrank();
    }

    function invalid(string memory field) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(AccountBase.InvalidInput.selector, field);
    }
}
