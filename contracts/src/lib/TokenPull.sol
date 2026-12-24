// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @notice Token movements shared by the settlement, escrow and FX contracts.
library TokenPull {
    using SafeERC20 for IERC20;

    error ShortTransfer(address token, uint256 expected, uint256 arrived);
    error NotEnoughFunds(address token, uint256 needed, uint256 balance, uint256 allowance);

    /// @notice Moves exactly `amount`. A coin that keeps a cut on the way is refused, because the receipt would then
    ///         claim more than what arrived.
    function pullExact(address token, address from, address to, uint256 amount) internal {
        uint256 before = IERC20(token).balanceOf(to);
        IERC20(token).safeTransferFrom(from, to, amount);
        uint256 arrived = IERC20(token).balanceOf(to) - before;
        if (arrived != amount) revert ShortTransfer(token, amount, arrived);
    }

    /// @notice Refuses early when the payer cannot cover the amount and the fee. Without this check a payer could
    ///         dodge the fee by allowing the bare amount only, since fees are taken on a best-effort basis.
    function requireFunds(address token, address from, uint256 needed) internal view {
        uint256 balance = IERC20(token).balanceOf(from);
        uint256 allowance = IERC20(token).allowance(from, address(this));
        if (balance < needed || allowance < needed) revert NotEnoughFunds(token, needed, balance, allowance);
    }

    /// @notice Takes a fee if it can. A fee receiver blocked by the coin's issuer must never stop a payment.
    /// @return taken The fee that really moved.
    function pullFee(address token, address from, address receiver, uint256 fee)
        internal
        returns (uint256 taken)
    {
        if (fee == 0 || !IERC20(token).trySafeTransferFrom(from, receiver, fee)) return 0;
        return fee;
    }
}
