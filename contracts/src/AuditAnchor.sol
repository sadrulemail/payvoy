// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";

/// @title Fixes the platform's activity history on-chain
/// @notice Stores one hash for a whole range of history entries. Afterwards nobody, Payvoy included, can change, add
///         or drop an entry without it showing. The entries themselves stay off-chain.
contract AuditAnchor is AccessControl {
    struct Anchor {
        uint64 anchoredAt;
        uint64 firstSeq;
        uint64 lastSeq;
    }

    bytes32 public constant ANCHOR_ROLE = keccak256("ANCHOR_ROLE");

    uint64 public lastAnchoredSeq;
    mapping(bytes32 root => Anchor) private _anchors;

    event HistoryAnchored(bytes32 indexed root, uint64 eventCount, uint64 firstSeq, uint64 lastSeq);

    error InvalidInput(string field);
    error AlreadyAnchored(bytes32 root);
    error AnchorGap(uint64 expectedFirstSeq);

    constructor(address admin) {
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(ANCHOR_ROLE, admin);
    }

    /// @notice Anchors a Merkle root over entries `firstSeq` to `lastSeq`. Ranges follow each other without a gap, so
    ///         no entry can be left out afterwards.
    function anchorHistory(bytes32 root, uint64 firstSeq, uint64 lastSeq) external onlyRole(ANCHOR_ROLE) {
        if (root == 0) revert InvalidInput("root");
        if (_anchors[root].anchoredAt != 0) revert AlreadyAnchored(root);
        if (firstSeq != lastAnchoredSeq + 1) revert AnchorGap(lastAnchoredSeq + 1);
        if (lastSeq < firstSeq) revert InvalidInput("lastSeq");
        lastAnchoredSeq = lastSeq;
        _anchors[root] = Anchor({anchoredAt: uint64(block.timestamp), firstSeq: firstSeq, lastSeq: lastSeq});
        emit HistoryAnchored(root, lastSeq - firstSeq + 1, firstSeq, lastSeq);
    }

    function verifyHistoryEvent(bytes32 root, bytes32 eventHash, bytes32[] calldata proof)
        external
        view
        returns (bool)
    {
        if (_anchors[root].anchoredAt == 0) return false;
        return MerkleProof.verifyCalldata(proof, root, keccak256(abi.encodePacked(eventHash)));
    }

    function getAnchor(bytes32 root) external view returns (Anchor memory) {
        return _anchors[root];
    }
}
