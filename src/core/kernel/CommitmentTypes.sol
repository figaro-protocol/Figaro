// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";

/// @title CommitmentTypes — Enforcement-only commitment struct
/// @notice Defines the typed-data structure that both parties sign off-chain,
///         the ids an order and its process are known by (`rootProcessId`,
///         `orderHashOf`), an order's payouts and the agreement format's one merkle leaf (`clauseLeaf`).
///         Fixed-size struct with 9 fields. No dynamic arrays.
library CommitmentTypes {
    /// @notice Parameters both parties agree to off-chain.
    ///
    /// @dev Root orders:
    ///      - processId = bytes32(0)
    ///      - runningTotal = payment
    ///      FigaroCore derives processId as the EIP-712 digest.
    ///
    /// @dev Sub-orders:
    ///      - processId = target process
    ///      - runningTotal = previousCumulative + payment
    ///        (contract-verified against the live accumulator)
    struct Commitment {
        bytes32 processId;
        address buyer;
        address seller;
        address token;
        uint256 payment;
        uint256 runningTotal;
        bytes32 checkoutHash;
        uint256 salt;
        uint256 commitDeadline;
    }

    bytes32 internal constant COMMITMENT_TYPEHASH = keccak256(
        "Commitment(bytes32 processId,address buyer,address seller,address token,uint256 payment,uint256 runningTotal,bytes32 checkoutHash,uint256 salt,uint256 commitDeadline)"
    );

    /// @notice The agreement format's leaf — one clause of the agreement a
    ///         commitment's `checkoutHash` is the merkle root over:
    ///         `keccak256(keccak256(key ‖ dataHash))`, the key a clause key or the
    ///         format's reserved provenance key, `dataHash` the keccak256 of the
    ///         clause's committed bytes. Double-hashed so a leaf (a 32-byte outer
    ///         preimage) never collides with an internal node (64 bytes). The one
    ///         definition `AttestationCoordinator` opens proofs against, and
    ///         the SDK's `computeClauseLeaf` builds. A process design's
    ///         tree uses its own shape, with a domain, which the Core never builds.
    function clauseLeaf(bytes32 key, bytes32 dataHash) internal pure returns (bytes32) {
        return keccak256(bytes.concat(keccak256(abi.encodePacked(key, dataHash))));
    }

    /// @notice Compute the EIP-712 struct hash for a Commitment.
    /// @dev Fixed-size struct — no dynamic array encoding needed.
    function hashStruct(Commitment memory c) internal pure returns (bytes32) {
        return keccak256(
            abi.encode(
                COMMITMENT_TYPEHASH,
                c.processId,
                c.buyer,
                c.seller,
                c.token,
                c.payment,
                c.runningTotal,
                c.checkoutHash,
                c.salt,
                c.commitDeadline
            )
        );
    }

    /// @notice The process id a root order opens: the EIP-712 digest both parties
    ///         signed, so the chain and the settling contract are part of it.
    ///         A sub-order names its process in `processId` instead.
    /// @param domainSeparator The EIP-712 domain of the contract that settles the order.
    /// @param structHash      The root commitment's `hashStruct`.
    function rootProcessId(bytes32 domainSeparator, bytes32 structHash) internal pure returns (bytes32) {
        return MessageHashUtils.toTypedDataHash(domainSeparator, structHash);
    }

    /// @notice An order's identity: `keccak256(processId ‖ structHash)`. Each contract
    ///         that is handed a commitment derives it again, because the Core stores a
    ///         status under this hash and none of the order's fields: a commitment whose
    ///         fields differ from the signed ones derives a hash the Core never stored.
    /// @param processId  The process the order belongs to, never zero.
    /// @param structHash The commitment's `hashStruct`.
    function orderHashOf(bytes32 processId, bytes32 structHash) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(processId, structHash));
    }

    /// @notice What one order pays out at resolution. Checked arithmetic: it
    ///         reverts where the seller's payout passes the largest uint256.
    /// @param payment      The order's payment.
    /// @param runningTotal The process's running total through the order.
    /// @return sellerPayout The seller's bond and the payment: `runningTotal * 2 + payment`.
    /// @return buyerPayout  The buyer's bond less the payment: `payment`.
    function payoutsOf(uint256 payment, uint256 runningTotal)
        internal
        pure
        returns (uint256 sellerPayout, uint256 buyerPayout)
    {
        sellerPayout = runningTotal * 2 + payment;
        buyerPayout = payment;
    }
}

/// @title OrderIds — the ids of an order, from its commitment
/// @custom:security-contact figarosecurity@gmail.com
/// @notice The one derivation of both ids from a commitment alone.
///         `AttestationCoordinator` and `FigaroBatchVerifier` inherit it, and each
///         names the domain its orders were signed under. `FigaroCore.commit` holds
///         the digest already, from checking the signatures, and takes the ids from
///         it. No state, no external function.
abstract contract OrderIds {
    /// @dev The EIP-712 domain the orders were signed under.
    function _orderDomainSeparator() internal view virtual returns (bytes32);

    /// @dev The ids FigaroCore derives at commit: a root order's processId is its
    ///      EIP-712 digest, a sub-order names its process. The domain is read for
    ///      a root order alone.
    function _idsOf(CommitmentTypes.Commitment memory c) internal view returns (bytes32 processId, bytes32 orderHash) {
        bytes32 structHash = CommitmentTypes.hashStruct(c);
        processId = c.processId == bytes32(0)
            ? CommitmentTypes.rootProcessId(_orderDomainSeparator(), structHash)
            : c.processId;
        orderHash = CommitmentTypes.orderHashOf(processId, structHash);
    }
}
