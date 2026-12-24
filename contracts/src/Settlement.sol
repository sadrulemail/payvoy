// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {PayAddress} from "./PayAddress.sol";
import {IScreening} from "./interfaces/IScreening.sol";
import {TokenPull} from "./lib/TokenPull.sol";

/// @title Invoices, payments and receipts
/// @notice Money goes straight from the payer to the payee; this contract never holds it. Every payment leaves a
///         receipt whose fields anyone can check against the chain. Names, bank details and line items never appear
///         here, only a salted hash of the invoice document.
contract Settlement is AccessControl, Pausable, ReentrancyGuardTransient {
    enum InvoiceStatus {
        None,
        Open,
        Paid,
        Cancelled
    }

    /// @param payer Who must pay, or zero if anyone may.
    /// @param discountUntil Paying in full by this time earns `discountBps` off.
    /// @param documentHash Salted hash of the full invoice document.
    struct InvoiceTerms {
        address payee;
        address payer;
        address token;
        uint256 amount;
        uint64 dueAt;
        uint64 discountUntil;
        uint16 discountBps;
        bytes32 documentHash;
    }

    struct Invoice {
        address issuer;
        uint64 dueAt;
        InvoiceStatus status;
        address payee;
        uint64 discountUntil;
        uint16 discountBps;
        address payer;
        address token;
        uint128 amount;
        uint128 paid;
        bytes32 documentHash;
    }

    /// @param invoiceId Zero for a payment without an on-chain invoice.
    /// @param memo The payer's reference. Public, so use an opaque code, never a name.
    struct PaymentRequest {
        address payee;
        address token;
        uint256 amount;
        bytes32 invoiceId;
        bytes32 memo;
    }

    /// @param amount What reached the payee.
    /// @param fee What the payer paid on top.
    struct Receipt {
        address payer;
        address payee;
        address token;
        uint256 amount;
        uint256 fee;
        bytes32 invoiceId;
        bytes32 memo;
        uint64 paidAt;
        uint64 number;
    }

    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");
    bytes32 public constant FEE_ROLE = keccak256("FEE_ROLE");
    /// @notice The fee can never be set above 1%.
    uint16 public constant FEE_CEILING_BPS = 100;
    uint16 public constant DISCOUNT_CEILING_BPS = 5000;
    uint256 private constant BPS = 10_000;

    IScreening public immutable SCREENING;
    address public immutable PAY_ADDRESS;

    /// @notice The only contract that may record a payment on someone else's behalf. Set once, then fixed.
    address public escrow;
    address public feeReceiver;
    uint16 public feeBps;
    uint64 public receiptCount;
    /// @notice The most a single payment can cost in fees, per coin. Zero means no cap.
    mapping(address token => uint256) public feeCap;
    /// @notice Block in which a receipt was issued, or zero if no such receipt exists.
    mapping(bytes32 receiptId => uint64) public receiptBlock;
    mapping(bytes32 invoiceId => Invoice) private _invoices;

    event InvoiceIssued(
        bytes32 indexed invoiceId, address indexed issuer, address indexed payer, InvoiceTerms terms
    );
    event InvoiceCancelled(bytes32 indexed invoiceId, uint256 paid);
    event InvoicePaid(bytes32 indexed invoiceId, uint256 paid);
    event ReceiptIssued(
        address indexed payer,
        address indexed payee,
        bytes32 indexed invoiceId,
        bytes32 receiptId,
        Receipt receipt
    );
    event FeesSet(uint16 feeBps, address feeReceiver);
    event FeeCapSet(address indexed token, uint256 cap);
    event EscrowSet(address escrow);

    error InvalidInput(string field);
    error InvoiceExists(bytes32 invoiceId);
    error InvoiceNotOpen(bytes32 invoiceId, InvoiceStatus status);
    error InvoiceMismatch(string field);
    error NotAllowed();
    error NothingToCollect();
    error Sanctioned(address who);

    constructor(address admin, IScreening screening, address feeReceiver_, uint16 feeBps_) {
        SCREENING = screening;
        PAY_ADDRESS = address(new PayAddress());
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(PAUSER_ROLE, admin);
        _grantRole(FEE_ROLE, admin);
        _setFees(feeReceiver_, feeBps_);
    }

    // ------------------------------------------------------------------ invoices

    /// @notice Puts an invoice on record. Its id is a hash of the terms, so the terms cannot be changed later.
    function issue(InvoiceTerms calldata terms) external whenNotPaused returns (bytes32 invoiceId) {
        if (terms.payee == address(0)) revert InvalidInput("payee");
        if (terms.payee == terms.payer) revert InvalidInput("payer");
        if (terms.token.code.length == 0) revert InvalidInput("token");
        if (terms.amount == 0 || terms.amount > type(uint128).max) revert InvalidInput("amount");
        if (terms.documentHash == 0) revert InvalidInput("documentHash");
        if (
            terms.discountBps > DISCOUNT_CEILING_BPS || (terms.discountBps == 0) != (terms.discountUntil == 0)
        ) {
            revert InvalidInput("discountBps");
        }
        invoiceId = invoiceIdOf(msg.sender, terms);
        if (_invoices[invoiceId].status != InvoiceStatus.None) revert InvoiceExists(invoiceId);
        _invoices[invoiceId] = Invoice({
            issuer: msg.sender,
            dueAt: terms.dueAt,
            status: InvoiceStatus.Open,
            payee: terms.payee,
            discountUntil: terms.discountUntil,
            discountBps: terms.discountBps,
            payer: terms.payer,
            token: terms.token,
            amount: uint128(terms.amount),
            paid: 0,
            documentHash: terms.documentHash
        });
        emit InvoiceIssued(invoiceId, msg.sender, terms.payer, terms);
    }

    /// @notice Withdraws an open invoice. Parts already paid stay paid and keep their receipts.
    function cancel(bytes32 invoiceId) external {
        Invoice storage invoice = _invoices[invoiceId];
        if (msg.sender != invoice.issuer) revert NotAllowed();
        if (invoice.status != InvoiceStatus.Open) revert InvoiceNotOpen(invoiceId, invoice.status);
        invoice.status = InvoiceStatus.Cancelled;
        emit InvoiceCancelled(invoiceId, invoice.paid);
    }

    // ------------------------------------------------------------------ payments

    /// @notice Pays someone, with or without an invoice. For an invoice it never takes more than what is still due.
    ///         The caller needs an allowance for the amount plus `feeFor` it.
    /// @return receiptId The receipt of the payment.
    /// @return paid What reached the payee.
    /// @return fee What the caller paid on top.
    function pay(PaymentRequest calldata request)
        external
        nonReentrant
        whenNotPaused
        returns (bytes32 receiptId, uint256 paid, uint256 fee)
    {
        paid = request.invoiceId == 0
            ? request.amount
            : Math.min(request.amount, amountDue(request.invoiceId));
        fee = feeFor(request.token, paid);
        TokenPull.requireFunds(request.token, msg.sender, paid + fee);
        fee = TokenPull.pullFee(request.token, msg.sender, feeReceiver, fee);
        receiptId = _pay(msg.sender, msg.sender, request, paid, fee);
    }

    /// @notice Lets the escrow contract pay a seller out of money the buyer had locked, with the buyer as the payer
    ///         on the receipt. Never paused: locked money must always be able to leave.
    function payFor(address payer, PaymentRequest calldata request)
        external
        nonReentrant
        returns (bytes32 receiptId)
    {
        if (msg.sender != escrow) revert NotAllowed();
        if (request.invoiceId != 0) revert InvalidInput("invoiceId");
        return _pay(payer, msg.sender, request, request.amount, 0);
    }

    /// @notice Passes on whatever arrived at an invoice's own address. Anyone may trigger it, because the money can only
    ///         go to the payee. What exceeds the invoice, comes late or comes in another coin is passed on as well and
    ///         gets its own receipt, so nothing is ever stuck.
    function collect(bytes32 invoiceId, address token) external nonReentrant returns (uint256 collected) {
        Invoice storage invoice = _invoices[invoiceId];
        if (invoice.status == InvoiceStatus.None) revert InvoiceNotOpen(invoiceId, InvoiceStatus.None);
        address payee = invoice.payee;
        _screen(payee);
        address source = payAddressOf(invoiceId);
        collected = IERC20(token).balanceOf(source);
        if (collected == 0) revert NothingToCollect();
        if (source.code.length == 0) Clones.cloneDeterministic(PAY_ADDRESS, invoiceId);

        uint256 applied = token == invoice.token ? Math.min(collected, amountDue(invoiceId)) : 0;
        if (applied != 0) {
            _apply(invoiceId, invoice, applied);
            _issueReceipt(source, payee, token, applied, 0, invoiceId, 0);
        }
        // Money beyond the invoice names it in the memo only, so receipts for an invoice always add up to what it got.
        if (collected != applied) _issueReceipt(source, payee, token, collected - applied, 0, 0, invoiceId);

        uint256 before = IERC20(token).balanceOf(payee);
        PayAddress(source).forward(token, payee, collected);
        uint256 arrived = IERC20(token).balanceOf(payee) - before;
        if (arrived != collected) revert TokenPull.ShortTransfer(token, collected, arrived);
    }

    function _pay(address payer, address source, PaymentRequest calldata request, uint256 amount, uint256 fee)
        private
        returns (bytes32 receiptId)
    {
        if (request.payee == address(0) || request.payee == payer) revert InvalidInput("payee");
        _screen(payer);
        _screen(request.payee);
        if (request.invoiceId != 0) {
            Invoice storage invoice = _invoices[request.invoiceId];
            if (invoice.status != InvoiceStatus.Open) {
                revert InvoiceNotOpen(request.invoiceId, invoice.status);
            }
            if (invoice.payee != request.payee) revert InvoiceMismatch("payee");
            if (invoice.token != request.token) revert InvoiceMismatch("token");
            if (invoice.payer != address(0) && invoice.payer != payer) revert InvoiceMismatch("payer");
            _apply(request.invoiceId, invoice, amount);
        }
        if (amount == 0) revert InvalidInput("amount");
        receiptId =
            _issueReceipt(payer, request.payee, request.token, amount, fee, request.invoiceId, request.memo);
        TokenPull.pullExact(request.token, source, request.payee, amount);
    }

    function _apply(bytes32 invoiceId, Invoice storage invoice, uint256 amount) private {
        uint256 total = _total(invoice);
        uint256 paid = invoice.paid + amount;
        invoice.paid = uint128(paid);
        if (paid >= total) {
            invoice.status = InvoiceStatus.Paid;
            emit InvoicePaid(invoiceId, paid);
        }
    }

    function _issueReceipt(
        address payer,
        address payee,
        address token,
        uint256 amount,
        uint256 fee,
        bytes32 invoiceId,
        bytes32 memo
    ) private returns (bytes32 receiptId) {
        Receipt memory receipt = Receipt({
            payer: payer,
            payee: payee,
            token: token,
            amount: amount,
            fee: fee,
            invoiceId: invoiceId,
            memo: memo,
            paidAt: uint64(block.timestamp),
            number: ++receiptCount
        });
        receiptId = receiptIdOf(receipt);
        receiptBlock[receiptId] = uint64(block.number);
        emit ReceiptIssued(payer, payee, invoiceId, receiptId, receipt);
    }

    function _screen(address who) private view {
        if (SCREENING.isSanctioned(who)) revert Sanctioned(who);
    }

    // ------------------------------------------------------------------ settings

    /// @notice Names the escrow contract. Possible once only, so no later administrator can write receipts for others.
    function setEscrow(address escrow_) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (escrow != address(0)) revert NotAllowed();
        if (escrow_.code.length == 0) revert InvalidInput("escrow");
        escrow = escrow_;
        emit EscrowSet(escrow_);
    }

    function setFees(address feeReceiver_, uint16 feeBps_) external onlyRole(FEE_ROLE) {
        _setFees(feeReceiver_, feeBps_);
    }

    function setFeeCap(address token, uint256 cap) external onlyRole(FEE_ROLE) {
        feeCap[token] = cap;
        emit FeeCapSet(token, cap);
    }

    /// @notice Stops new invoices and new payments. Collecting, escrow payouts and withdrawing straight from a company
    ///         account keep working.
    function pause() external onlyRole(PAUSER_ROLE) {
        _pause();
    }

    function unpause() external onlyRole(PAUSER_ROLE) {
        _unpause();
    }

    function _setFees(address feeReceiver_, uint16 feeBps_) private {
        if (feeReceiver_ == address(0)) revert InvalidInput("feeReceiver");
        if (feeBps_ > FEE_CEILING_BPS) revert InvalidInput("feeBps");
        feeReceiver = feeReceiver_;
        feeBps = feeBps_;
        emit FeesSet(feeBps_, feeReceiver_);
    }

    // ------------------------------------------------------------------ views

    /// @notice The fee the payer adds for paying `amount` of `token`.
    function feeFor(address token, uint256 amount) public view returns (uint256 fee) {
        fee = Math.mulDiv(amount, feeBps, BPS);
        uint256 cap = feeCap[token];
        if (cap != 0 && fee > cap) fee = cap;
    }

    /// @notice What settles the invoice right now, after any early-payment discount and parts already paid.
    function amountDue(bytes32 invoiceId) public view returns (uint256) {
        Invoice storage invoice = _invoices[invoiceId];
        if (invoice.status != InvoiceStatus.Open) return 0;
        uint256 total = _total(invoice);
        return total > invoice.paid ? total - invoice.paid : 0;
    }

    function _total(Invoice storage invoice) private view returns (uint256 total) {
        total = invoice.amount;
        if (invoice.discountBps != 0 && block.timestamp <= invoice.discountUntil) {
            total -= Math.mulDiv(total, invoice.discountBps, BPS);
        }
    }

    function getInvoice(bytes32 invoiceId) external view returns (Invoice memory) {
        return _invoices[invoiceId];
    }

    function invoiceIdOf(address issuer, InvoiceTerms calldata terms) public view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), issuer, terms));
    }

    /// @notice The invoice's own address. Known from the moment the terms are known; no transaction is needed first.
    function payAddressOf(bytes32 invoiceId) public view returns (address) {
        return Clones.predictDeterministicAddress(PAY_ADDRESS, invoiceId);
    }

    function receiptIdOf(Receipt memory receipt) public view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), receipt));
    }

    /// @notice Checks a receipt someone shows you. Every field counts: change one and it no longer matches.
    /// @return blockNumber The block it was issued in, or zero if this contract never issued it.
    function verifyReceipt(Receipt calldata receipt) external view returns (uint64 blockNumber) {
        return receiptBlock[receiptIdOf(receipt)];
    }
}
