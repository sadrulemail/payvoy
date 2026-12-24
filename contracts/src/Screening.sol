// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IScreening} from "./interfaces/IScreening.sol";

/// @title Which addresses must not send or receive money
/// @notice Payvoy's own block list, plus an optional outside oracle such as the Chainalysis one.
contract Screening is IScreening, AccessControl {
    bytes32 public constant SCREENER_ROLE = keccak256("SCREENER_ROLE");

    IScreening public upstream;
    mapping(address who => bool) public blocked;

    event BlockedSet(address indexed who, bool blocked);
    event UpstreamSet(address upstream);

    constructor(address admin) {
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(SCREENER_ROLE, admin);
    }

    function setBlocked(address[] calldata list, bool isBlocked) external onlyRole(SCREENER_ROLE) {
        for (uint256 i; i < list.length; ++i) {
            blocked[list[i]] = isBlocked;
            emit BlockedSet(list[i], isBlocked);
        }
    }

    function setUpstream(IScreening upstream_) external onlyRole(DEFAULT_ADMIN_ROLE) {
        upstream = upstream_;
        emit UpstreamSet(address(upstream_));
    }

    function isSanctioned(address who) external view returns (bool) {
        if (blocked[who]) return true;
        return address(upstream) != address(0) && upstream.isSanctioned(who);
    }
}
