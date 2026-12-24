// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {AccountBase} from "./AccountBase.sol";
import {AccountRules} from "./AccountRules.sol";
import {CompanyAccount} from "./CompanyAccount.sol";

/// @title Opens company accounts
/// @notice An account's address depends on its first signers and rules. It can be shown and even paid before the
///         account exists, and nobody can open a different account at that address.
contract AccountFactory {
    address public immutable IMPLEMENTATION;

    mapping(address account => bool) public isAccount;

    event AccountCreated(address indexed account, bytes32 indexed salt);

    constructor(CompanyAccount implementation) {
        IMPLEMENTATION = address(implementation);
    }

    function create(AccountBase.Setup calldata setup, bytes32 salt) external returns (address account) {
        account = Clones.cloneDeterministic(IMPLEMENTATION, _fullSalt(setup, salt));
        isAccount[account] = true;
        emit AccountCreated(account, salt);
        AccountRules(account).initialize(setup);
    }

    function addressOf(AccountBase.Setup calldata setup, bytes32 salt) external view returns (address) {
        return Clones.predictDeterministicAddress(IMPLEMENTATION, _fullSalt(setup, salt));
    }

    function _fullSalt(AccountBase.Setup calldata setup, bytes32 salt) private pure returns (bytes32) {
        return keccak256(abi.encode(salt, setup));
    }
}
