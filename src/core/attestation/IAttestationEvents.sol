// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

/// @title IAttestationEvents — the event of an attestation
/// @custom:security-contact figarosecurity@gmail.com
/// @notice The one declaration of the event `AttestationCoordinator` emits for an
///         attestation sent to it and `FigaroBatchVerifier` emits for one that
///         lands in a batch.
interface IAttestationEvents {
    /// @notice A role-gated, merkle-checked attestation against a signed clause.
    /// @dev `contentRef` is the `keccak256(content)` the attester supplies — content is
    ///      bound to its hash, but the preimage lives off-chain, never in calldata.
    ///      WARNING: both contracts emit this event under one topic hash. Indexers
    ///      MUST filter by contract address to distinguish batch from direct events.
    /// @param orderHash  The order attested about.
    /// @param processId  The process it belongs to.
    /// @param attester   The order's seller or buyer, who attests.
    /// @param clauseId   The key of the clause attested against.
    /// @param stage      The clause's stage the attestation belongs to.
    /// @param contentRef The fingerprint of the attestation's content.
    event Attestation(
        bytes32 indexed orderHash,
        bytes32 indexed processId,
        address indexed attester,
        bytes32 clauseId,
        uint8 stage,
        bytes32 contentRef
    );
}
