// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {P256} from "@openzeppelin/contracts/utils/cryptography/P256.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {WebAuthn} from "@openzeppelin/contracts/utils/cryptography/WebAuthn.sol";
import {ISignatureVerifier} from "./interfaces/ISignatureVerifier.sol";

/// @title Checks approvals signed with a wallet or a passkey
/// @notice A passkey signs on the P-256 curve inside the phone or laptop. Chains with EIP-7951 or RIP-7212 check that
///         curve natively; elsewhere the same check runs in Solidity and only costs more gas.
/// @dev A separate contract so that company accounts stay under the 24 KB code limit.
contract SignatureVerifier is ISignatureVerifier {
    uint8 public constant WALLET = 0;
    uint8 public constant PASSKEY = 1;

    /// @notice A wallet key is its address in `x` and zero in `y`; a passkey is a point on the curve.
    function isValidKey(uint8 kind, bytes32 x, bytes32 y) external pure returns (bool) {
        if (kind == WALLET) return y == 0 && x != 0 && uint256(x) <= type(uint160).max;
        if (kind == PASSKEY) return P256.isValidPublicKey(x, y);
        return false;
    }

    function isValid(uint8 kind, bytes32 x, bytes32 y, bytes32 digest, bytes calldata signature)
        external
        view
        returns (bool)
    {
        if (kind == WALLET) {
            return
                SignatureChecker.isValidSignatureNowCalldata(address(uint160(uint256(x))), digest, signature);
        }
        if (kind == PASSKEY) {
            (bool decoded, WebAuthn.WebAuthnAuth calldata auth) = WebAuthn.tryDecodeAuth(signature);
            // Requires the fingerprint, face or PIN check, not just a touch.
            return decoded && WebAuthn.verify(abi.encodePacked(digest), auth, x, y);
        }
        return false;
    }
}
