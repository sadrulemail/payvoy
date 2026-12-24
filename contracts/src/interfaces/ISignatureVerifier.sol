// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice Checks the two kinds of key a person can approve with: a wallet or a passkey.
interface ISignatureVerifier {
    function isValidKey(uint8 kind, bytes32 x, bytes32 y) external view returns (bool);
    function isValid(uint8 kind, bytes32 x, bytes32 y, bytes32 digest, bytes calldata signature)
        external
        view
        returns (bool);
}
