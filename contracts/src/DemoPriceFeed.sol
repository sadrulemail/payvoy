// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IAggregatorV3} from "./interfaces/IAggregatorV3.sol";

/// @title A stand-in for a Chainlink price feed, for demos and tests only
/// @notice Answers in US dollars with eight decimals, like the real currency feeds.
contract DemoPriceFeed is IAggregatorV3, AccessControl {
    struct Round {
        int192 answer;
        uint64 updatedAt;
    }

    bytes32 public constant UPDATER_ROLE = keccak256("UPDATER_ROLE");
    uint8 public constant decimals = 8;
    uint256 public constant version = 1;

    string public description;
    uint80 public latestRound;
    mapping(uint80 id => Round) private _rounds;

    event AnswerUpdated(int256 indexed current, uint256 indexed roundId, uint256 updatedAt);

    error InvalidAnswer();
    error NoData();

    constructor(string memory description_, int256 firstAnswer, address admin) {
        description = description_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(UPDATER_ROLE, admin);
        _setAnswer(firstAnswer);
    }

    function update(int256 answer) external onlyRole(UPDATER_ROLE) {
        _setAnswer(answer);
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return getRoundData(latestRound);
    }

    function getRoundData(uint80 roundId) public view returns (uint80, int256, uint256, uint256, uint80) {
        Round memory round = _rounds[roundId];
        if (round.updatedAt == 0) revert NoData();
        return (roundId, round.answer, round.updatedAt, round.updatedAt, roundId);
    }

    function _setAnswer(int256 answer) private {
        if (answer <= 0 || answer > type(int192).max) revert InvalidAnswer();
        uint80 id = ++latestRound;
        _rounds[id] = Round({answer: int192(answer), updatedAt: uint64(block.timestamp)});
        emit AnswerUpdated(answer, id, block.timestamp);
    }
}
