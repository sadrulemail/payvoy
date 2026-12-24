// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {IAggregatorV3} from "./interfaces/IAggregatorV3.sol";
import {IScreening} from "./interfaces/IScreening.sol";
import {TokenPull} from "./lib/TokenPull.sol";

/// @title Converts one stablecoin into another at a firm price, both sides in the same transaction
/// @notice A liquidity provider signs a quote for one named taker. Settling it moves both currencies at once or
///         neither, so nobody pays first and hopes. A quote that is worse than the public reference rate by more than
///         the allowed spread cannot settle, whoever signed it.
contract FxDesk is EIP712, AccessControl, Pausable, ReentrancyGuardTransient {
    struct Currency {
        address feed;
        uint32 maxAge;
        uint8 tokenDecimals;
        uint8 feedDecimals;
        bool enabled;
    }

    struct Quote {
        address maker;
        address taker;
        address sellToken;
        address buyToken;
        uint256 sellAmount;
        uint256 buyAmount;
        uint64 validUntil;
        uint256 quoteId;
    }

    bytes32 public constant MAKER_ROLE = keccak256("MAKER_ROLE");
    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");
    bytes32 public constant QUOTE_TYPEHASH = keccak256(
        "Quote(address maker,address taker,address sellToken,address buyToken,uint256 sellAmount,uint256 buyAmount,uint64 validUntil,uint256 quoteId)"
    );
    /// @notice The administrator can tighten the spread limit but never raise it above 5%.
    uint16 public constant SPREAD_CEILING_BPS = 500;
    uint256 private constant BPS = 10_000;

    IScreening public immutable SCREENING;

    uint16 public maxSpreadBps;
    mapping(address token => Currency) public currencies;
    mapping(address maker => mapping(uint256 quoteId => bool)) public quoteUsed;

    event CurrencySet(address indexed token, address feed, uint32 maxAge, bool enabled);
    event MaxSpreadSet(uint16 maxSpreadBps);
    event QuoteCancelled(address indexed maker, uint256 indexed quoteId);
    event Converted(
        address indexed taker,
        address indexed maker,
        uint256 indexed quoteId,
        address sellToken,
        address buyToken,
        uint256 sellAmount,
        uint256 buyAmount,
        uint256 referenceAmount,
        address recipient
    );

    error InvalidInput(string field);
    error NotYourQuote(address taker);
    error UnknownMaker(address maker);
    error QuoteExpired(uint64 validUntil);
    error QuoteAlreadyUsed(uint256 quoteId);
    error BadQuoteSignature();
    error StalePrice(address sellToken, address buyToken);
    error SpreadTooWide(uint256 referenceAmount, uint256 quotedAmount);
    error Sanctioned(address who);

    constructor(address admin, IScreening screening, uint16 maxSpreadBps_) EIP712("Payvoy FX", "1") {
        SCREENING = screening;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(PAUSER_ROLE, admin);
        _setMaxSpread(maxSpreadBps_);
    }

    // ------------------------------------------------------------------ settings

    function setCurrency(address token, address feed, uint32 maxAge, bool enabled)
        external
        onlyRole(DEFAULT_ADMIN_ROLE)
    {
        if (token == address(0)) revert InvalidInput("token");
        if (maxAge == 0) revert InvalidInput("maxAge");
        currencies[token] = Currency({
            feed: feed,
            maxAge: maxAge,
            tokenDecimals: IERC20Metadata(token).decimals(),
            feedDecimals: IAggregatorV3(feed).decimals(),
            enabled: enabled
        });
        emit CurrencySet(token, feed, maxAge, enabled);
    }

    function setMaxSpread(uint16 maxSpreadBps_) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _setMaxSpread(maxSpreadBps_);
    }

    function pause() external onlyRole(PAUSER_ROLE) {
        _pause();
    }

    function unpause() external onlyRole(PAUSER_ROLE) {
        _unpause();
    }

    function _setMaxSpread(uint16 maxSpreadBps_) private {
        if (maxSpreadBps_ > SPREAD_CEILING_BPS) revert InvalidInput("maxSpreadBps");
        maxSpreadBps = maxSpreadBps_;
        emit MaxSpreadSet(maxSpreadBps_);
    }

    // ------------------------------------------------------------------ quotes

    /// @notice A liquidity provider can take back a quote that has not settled yet.
    function cancelQuote(uint256 quoteId) external {
        if (quoteUsed[msg.sender][quoteId]) revert QuoteAlreadyUsed(quoteId);
        quoteUsed[msg.sender][quoteId] = true;
        emit QuoteCancelled(msg.sender, quoteId);
    }

    /// @notice Settles a quote for the caller. Works once, only for the taker it was written for, and only in time.
    function settle(Quote calldata quote, bytes calldata signature, address recipient)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 bought)
    {
        if (msg.sender != quote.taker) revert NotYourQuote(quote.taker);
        if (recipient == address(0)) revert InvalidInput("recipient");
        if (quote.sellToken == quote.buyToken) revert InvalidInput("buyToken");
        if (quote.sellAmount == 0 || quote.buyAmount == 0) revert InvalidInput("amount");
        if (block.timestamp > quote.validUntil) revert QuoteExpired(quote.validUntil);
        if (quoteUsed[quote.maker][quote.quoteId]) revert QuoteAlreadyUsed(quote.quoteId);
        if (!hasRole(MAKER_ROLE, quote.maker)) revert UnknownMaker(quote.maker);
        if (!SignatureChecker.isValidSignatureNowCalldata(quote.maker, hashQuote(quote), signature)) {
            revert BadQuoteSignature();
        }
        if (SCREENING.isSanctioned(quote.taker)) revert Sanctioned(quote.taker);
        if (SCREENING.isSanctioned(recipient)) revert Sanctioned(recipient);

        (uint256 fair, bool fresh) = referenceAmount(quote.sellToken, quote.buyToken, quote.sellAmount);
        if (!fresh) revert StalePrice(quote.sellToken, quote.buyToken);
        if (quote.buyAmount * BPS < fair * (BPS - maxSpreadBps)) revert SpreadTooWide(fair, quote.buyAmount);

        quoteUsed[quote.maker][quote.quoteId] = true;
        bought = quote.buyAmount;
        emit Converted(
            quote.taker,
            quote.maker,
            quote.quoteId,
            quote.sellToken,
            quote.buyToken,
            quote.sellAmount,
            bought,
            fair,
            recipient
        );
        TokenPull.pullExact(quote.sellToken, quote.taker, quote.maker, quote.sellAmount);
        TokenPull.pullExact(quote.buyToken, quote.maker, recipient, bought);
    }

    function hashQuote(Quote calldata quote) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(QUOTE_TYPEHASH, quote)));
    }

    // ------------------------------------------------------------------ reference prices

    /// @notice What `sellAmount` buys at the reference rate, rounded up so that rounding never favours the provider.
    /// @return amount The amount in units of `buyToken`, or zero when either price is missing.
    /// @return fresh False when either price is missing or older than allowed.
    function referenceAmount(address sellToken, address buyToken, uint256 sellAmount)
        public
        view
        returns (uint256 amount, bool fresh)
    {
        (uint256 sellPrice, uint256 sellScale, bool sellFresh) = _price(sellToken);
        (uint256 buyPrice, uint256 buyScale, bool buyFresh) = _price(buyToken);
        if (sellPrice == 0 || buyPrice == 0) return (0, false);
        amount = Math.mulDiv(sellAmount, sellPrice * buyScale, buyPrice * sellScale, Math.Rounding.Ceil);
        fresh = sellFresh && buyFresh;
    }

    /// @notice The value of an amount in millionths of a US dollar, rounded up.
    /// @return micros The value, or zero when there is no price.
    /// @return fresh False when the price is missing or older than allowed. Callers must then assume the worst.
    function usdValue(address token, uint256 amount) external view returns (uint256 micros, bool fresh) {
        (uint256 price, uint256 scale, bool isFresh) = _price(token);
        if (price == 0) return (0, false);
        return (Math.mulDiv(amount, price * 1e6, scale, Math.Rounding.Ceil), isFresh);
    }

    /// @dev `scale` turns `amount * price` into whole dollars: ten to the power of both decimals.
    function _price(address token) private view returns (uint256 price, uint256 scale, bool fresh) {
        Currency memory currency = currencies[token];
        if (!currency.enabled) return (0, 0, false);
        (, int256 answer,, uint256 updatedAt,) = IAggregatorV3(currency.feed).latestRoundData();
        if (answer <= 0) return (0, 0, false);
        price = uint256(answer);
        scale = 10 ** (uint256(currency.tokenDecimals) + currency.feedDecimals);
        fresh = updatedAt <= block.timestamp && block.timestamp - updatedAt <= currency.maxAge;
    }
}
