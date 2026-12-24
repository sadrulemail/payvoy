// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title The orders a company account understands
/// @notice Each one is an EIP-712 message with plain fields, so a signer's device can show who gets how much instead of
///         a block of hex. The API serves the matching ERC-7730 display file for every account.
///
///         Every order carries `validUntil` and a random `salt` and works once. Orders do not wait for each other: there
///         is no running number that one stuck payment could block.
library Orders {
    struct Approval {
        bytes32 signerId;
        bytes signature;
    }

    // ------------------------------------------------------------------ money

    /// @param fundingToken The coin the money comes from. If it differs from `token`, it is converted on the way.
    /// @param maxSpend The most that may leave the account in `fundingToken`, fee and exchange rate included.
    struct Payment {
        address payee;
        address token;
        uint256 amount;
        address fundingToken;
        uint256 maxSpend;
        bytes32 invoiceId;
        bytes32 memo;
        uint64 notBefore;
        uint64 validUntil;
        uint256 salt;
    }

    struct Budget {
        address token;
        uint256 maxSpend;
    }

    struct Purchase {
        address token;
        uint256 maxAmount;
    }

    /// @param linesRoot Merkle root over every line, so approving the run approves each single payee and amount.
    /// @param budgets The most the whole run may spend, per coin, sorted by coin address.
    /// @param purchases Coins the run may buy out of its budgets for payees who get another one, and how much of each at
    ///        most. Sorted by coin address. Without it a liquidity provider could sell a run more than it needs.
    /// @param newPayees True if the run may pay addresses that are not in the address book. Costs extra approvals.
    struct PayRun {
        bytes32 linesRoot;
        uint32 lineCount;
        Budget[] budgets;
        Purchase[] purchases;
        bool newPayees;
        bytes32 memo;
        uint64 notBefore;
        uint64 validUntil;
        uint256 salt;
    }

    struct PayLine {
        uint32 index;
        address payee;
        address token;
        uint256 amount;
        bytes32 invoiceId;
        bytes32 memo;
    }

    struct Conversion {
        address sellToken;
        address buyToken;
        uint256 sellAmount;
        uint256 minBuyAmount;
        uint64 notBefore;
        uint64 validUntil;
        uint256 salt;
    }

    /// @notice A plain transfer out of the account that needs nothing from Payvoy. The way out if it ever disappears.
    struct Withdrawal {
        address to;
        address token;
        uint256 amount;
        uint64 validUntil;
        uint256 salt;
    }

    // ------------------------------------------------------------------ escrow and invoices

    struct FundEscrow {
        bytes32 dealId;
        uint32 firstMilestone;
        uint32 milestoneCount;
        address token;
        uint256 maxSpend;
        uint64 notBefore;
        uint64 validUntil;
        uint256 salt;
    }

    enum Decision {
        Agree,
        Submit,
        Approve,
        RequestChanges,
        Extend,
        Dispute,
        ProposeSplit,
        AcceptSplit,
        Refund,
        Resolve,
        Close
    }

    /// @param sellerBps Only for ProposeSplit, AcceptSplit and Resolve.
    /// @param dueAt Only for Extend.
    /// @param documentHash Evidence, reasons or the written decision, as a salted hash.
    struct EscrowDecision {
        bytes32 dealId;
        uint32 milestone;
        uint8 decision;
        uint16 sellerBps;
        uint64 dueAt;
        bytes32 documentHash;
        uint64 validUntil;
        uint256 salt;
    }

    struct Invoice {
        address payer;
        address token;
        uint256 amount;
        uint64 dueAt;
        uint64 discountUntil;
        uint16 discountBps;
        bytes32 documentHash;
        uint64 validUntil;
        uint256 salt;
    }

    struct InvoiceCancellation {
        bytes32 invoiceId;
        uint64 validUntil;
        uint256 salt;
    }

    // ------------------------------------------------------------------ settings

    struct SetSigner {
        uint8 kind;
        bytes32 x;
        bytes32 y;
        uint8 roles;
        uint64 validUntil;
        uint256 salt;
    }

    struct Tier {
        uint128 upTo;
        uint8 approvals;
    }

    struct SetPolicy {
        uint8 adminApprovals;
        uint8 newPayeeApprovals;
        uint32 payeeDelay;
        Tier[] tiers;
        uint64 validUntil;
        uint256 salt;
    }

    struct SetPayees {
        address[] payees;
        bool known;
        uint64 validUntil;
        uint256 salt;
    }

    /// @param perPayment Zero ends the agent's mandate.
    struct SetMandate {
        address agent;
        address token;
        uint256 perPayment;
        uint256 perPeriod;
        uint32 period;
        uint64 expiresAt;
        uint64 validUntil;
        uint256 salt;
    }

    /// @param into Zero ends the rule for `token`.
    struct SetAutoConvert {
        address token;
        address into;
        uint256 keep;
        uint16 maxSpreadBps;
        uint64 validUntil;
        uint256 salt;
    }

    struct SetGuardian {
        address guardian;
        uint32 delay;
        uint64 validUntil;
        uint256 salt;
    }

    struct SetFrozen {
        bool frozen;
        uint64 validUntil;
        uint256 salt;
    }

    struct StopOrder {
        bytes32 orderHash;
        uint64 validUntil;
        uint256 salt;
    }

    struct CancelRecovery {
        bytes32 signerId;
        uint64 validUntil;
        uint256 salt;
    }

    bytes32 internal constant PAYMENT = keccak256(
        "Payment(address payee,address token,uint256 amount,address fundingToken,uint256 maxSpend,bytes32 invoiceId,bytes32 memo,uint64 notBefore,uint64 validUntil,uint256 salt)"
    );
    bytes32 internal constant BUDGET = keccak256("Budget(address token,uint256 maxSpend)");
    bytes32 internal constant PURCHASE = keccak256("Purchase(address token,uint256 maxAmount)");
    bytes32 internal constant PAY_RUN = keccak256(
        "PayRun(bytes32 linesRoot,uint32 lineCount,Budget[] budgets,Purchase[] purchases,bool newPayees,bytes32 memo,uint64 notBefore,uint64 validUntil,uint256 salt)Budget(address token,uint256 maxSpend)Purchase(address token,uint256 maxAmount)"
    );
    bytes32 internal constant CONVERSION = keccak256(
        "Conversion(address sellToken,address buyToken,uint256 sellAmount,uint256 minBuyAmount,uint64 notBefore,uint64 validUntil,uint256 salt)"
    );
    bytes32 internal constant WITHDRAWAL =
        keccak256("Withdrawal(address to,address token,uint256 amount,uint64 validUntil,uint256 salt)");
    bytes32 internal constant FUND_ESCROW = keccak256(
        "FundEscrow(bytes32 dealId,uint32 firstMilestone,uint32 milestoneCount,address token,uint256 maxSpend,uint64 notBefore,uint64 validUntil,uint256 salt)"
    );
    bytes32 internal constant ESCROW_DECISION = keccak256(
        "EscrowDecision(bytes32 dealId,uint32 milestone,uint8 decision,uint16 sellerBps,uint64 dueAt,bytes32 documentHash,uint64 validUntil,uint256 salt)"
    );
    bytes32 internal constant INVOICE = keccak256(
        "Invoice(address payer,address token,uint256 amount,uint64 dueAt,uint64 discountUntil,uint16 discountBps,bytes32 documentHash,uint64 validUntil,uint256 salt)"
    );
    bytes32 internal constant INVOICE_CANCELLATION =
        keccak256("InvoiceCancellation(bytes32 invoiceId,uint64 validUntil,uint256 salt)");
    bytes32 internal constant SET_SIGNER =
        keccak256("SetSigner(uint8 kind,bytes32 x,bytes32 y,uint8 roles,uint64 validUntil,uint256 salt)");
    bytes32 internal constant TIER = keccak256("Tier(uint128 upTo,uint8 approvals)");
    bytes32 internal constant SET_POLICY = keccak256(
        "SetPolicy(uint8 adminApprovals,uint8 newPayeeApprovals,uint32 payeeDelay,Tier[] tiers,uint64 validUntil,uint256 salt)Tier(uint128 upTo,uint8 approvals)"
    );
    bytes32 internal constant SET_PAYEES =
        keccak256("SetPayees(address[] payees,bool known,uint64 validUntil,uint256 salt)");
    bytes32 internal constant SET_MANDATE = keccak256(
        "SetMandate(address agent,address token,uint256 perPayment,uint256 perPeriod,uint32 period,uint64 expiresAt,uint64 validUntil,uint256 salt)"
    );
    bytes32 internal constant SET_AUTO_CONVERT = keccak256(
        "SetAutoConvert(address token,address into,uint256 keep,uint16 maxSpreadBps,uint64 validUntil,uint256 salt)"
    );
    bytes32 internal constant SET_GUARDIAN =
        keccak256("SetGuardian(address guardian,uint32 delay,uint64 validUntil,uint256 salt)");
    bytes32 internal constant SET_FROZEN = keccak256("SetFrozen(bool frozen,uint64 validUntil,uint256 salt)");
    bytes32 internal constant STOP_ORDER =
        keccak256("StopOrder(bytes32 orderHash,uint64 validUntil,uint256 salt)");
    bytes32 internal constant CANCEL_RECOVERY =
        keccak256("CancelRecovery(bytes32 signerId,uint64 validUntil,uint256 salt)");

    function hash(PayRun calldata run) internal pure returns (bytes32) {
        bytes32[] memory budgets = new bytes32[](run.budgets.length);
        for (uint256 i; i < budgets.length; ++i) {
            budgets[i] = keccak256(abi.encode(BUDGET, run.budgets[i]));
        }
        bytes32[] memory purchases = new bytes32[](run.purchases.length);
        for (uint256 i; i < purchases.length; ++i) {
            purchases[i] = keccak256(abi.encode(PURCHASE, run.purchases[i]));
        }
        return keccak256(
            abi.encode(
                PAY_RUN,
                run.linesRoot,
                run.lineCount,
                keccak256(abi.encodePacked(budgets)),
                keccak256(abi.encodePacked(purchases)),
                run.newPayees,
                run.memo,
                run.notBefore,
                run.validUntil,
                run.salt
            )
        );
    }

    function hash(SetPolicy calldata order) internal pure returns (bytes32) {
        bytes32[] memory tiers = new bytes32[](order.tiers.length);
        for (uint256 i; i < tiers.length; ++i) {
            tiers[i] = keccak256(abi.encode(TIER, order.tiers[i]));
        }
        return keccak256(
            abi.encode(
                SET_POLICY,
                order.adminApprovals,
                order.newPayeeApprovals,
                order.payeeDelay,
                keccak256(abi.encodePacked(tiers)),
                order.validUntil,
                order.salt
            )
        );
    }

    function hash(SetPayees calldata order) internal pure returns (bytes32) {
        return keccak256(
            abi.encode(
                SET_PAYEES,
                keccak256(abi.encodePacked(order.payees)),
                order.known,
                order.validUntil,
                order.salt
            )
        );
    }

    /// @notice Leaf of the pay-run tree: hashed twice, the same way as OpenZeppelin's StandardMerkleTree.
    function leaf(PayLine calldata line) internal pure returns (bytes32) {
        return keccak256(bytes.concat(keccak256(abi.encode(line))));
    }
}
