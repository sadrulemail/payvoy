// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice Same function as the Chainalysis sanctions oracle, so that one can be plugged in directly.
interface IScreening {
    function isSanctioned(address who) external view returns (bool);
}
