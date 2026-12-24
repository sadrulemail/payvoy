// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @title An address that belongs to one invoice
/// @notice Anyone can send a coin here from any wallet or exchange, with no memo to forget. Only the settlement
///         contract can move it on, and it only ever sends it to the invoice's payee.
contract PayAddress {
    using SafeERC20 for IERC20;

    address public immutable SETTLEMENT = msg.sender;

    error OnlySettlement();

    function forward(address token, address to, uint256 amount) external {
        if (msg.sender != SETTLEMENT) revert OnlySettlement();
        IERC20(token).safeTransfer(to, amount);
    }
}
