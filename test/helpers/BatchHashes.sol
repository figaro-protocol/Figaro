// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "src/core/verifier/FigaroBatchVerifier.sol";

/// @dev The program key the suites that verify under `MockSP1Verifier` pin.
bytes32 constant VKEY = bytes32(uint256(0xF16A20));

/// @notice Two of the three calldata hashes `FigaroBatchVerifier.settleBatch`
///         checks, against public values 4 and 5 (the third, the operation
///         stream's, is a plain keccak256 of the stream's bytes), packed the way the guest's
///         `compute_*_hash` functions pack them (`prover/lib/src/kernel.rs`).
///         Built from `abi.encodePacked`, never from the contract's assembly,
///         so a slip in the contract's hand-rolled packing (a wrong offset, a
///         missing length prefix) shows up as a mismatch instead of being
///         mirrored. The byte-exact cross-language lock is
///         `FigaroBatchVerifierTest.test_packerHashes_matchTheRustVectors`.
library BatchHashes {
    /// @dev A batch that moves no token.
    function noPositions() internal pure returns (FigaroBatchVerifier.NetPosition[] memory) {
        return new FigaroBatchVerifier.NetPosition[](0);
    }

    /// @dev A batch that re-emits no attestation.
    function noEvents() internal pure returns (FigaroBatchVerifier.BatchEventData memory) {
        return FigaroBatchVerifier.BatchEventData(new FigaroBatchVerifier.AttestationData[](0));
    }

    /// @dev The public values of a batch that moves no token and re-emits no
    ///      attestation, proven at this block's time, publishing `operations`.
    function emptyBatchValues(address verifier, bytes32 prevRoot, bytes32 newRoot, bytes memory operations)
        internal
        view
        returns (bytes memory)
    {
        return publicValues(
            verifier, prevRoot, newRoot, noPositions(), noEvents().attestations, uint64(block.timestamp), operations
        );
    }

    /// @dev The `settleBatch` calldata of that batch, under an empty proof.
    function emptyBatchCalldata(address verifier, bytes32 prevRoot, bytes32 newRoot, bytes memory operations)
        internal
        view
        returns (bytes memory)
    {
        return abi.encodeCall(
            FigaroBatchVerifier.settleBatch,
            (hex"", emptyBatchValues(verifier, prevRoot, newRoot, operations), noPositions(), noEvents(), operations)
        );
    }

    /// @dev token(20) ‖ user(20) ‖ deposit(32) ‖ payout(32) per position.
    function positions(FigaroBatchVerifier.NetPosition[] memory ps) internal pure returns (bytes32) {
        bytes memory packed;
        for (uint256 i = 0; i < ps.length; i++) {
            packed = bytes.concat(packed, abi.encodePacked(ps[i].token, ps[i].user, ps[i].deposit, ps[i].payout));
        }
        return keccak256(packed);
    }

    /// @dev The eight words a proof of one batch commits, as `settleBatch`
    ///      decodes them: the root before and the root after, the chain, the
    ///      verifier, the hashes of the positions, of the attestations and (the
    ///      eighth) of the operation stream, and, seventh, the time the proof
    ///      program was given.
    function publicValues(
        address verifier,
        bytes32 prevRoot,
        bytes32 newRoot,
        FigaroBatchVerifier.NetPosition[] memory ps,
        FigaroBatchVerifier.AttestationData[] memory atts,
        uint64 clock,
        bytes memory operations
    ) internal view returns (bytes memory) {
        return abi.encode(
            prevRoot,
            newRoot,
            uint64(block.chainid),
            verifier,
            positions(ps),
            attestations(atts),
            clock,
            keccak256(operations)
        );
    }

    /// @dev orderHash(32) ‖ processId(32) ‖ attester(20) ‖ clauseId(32) ‖ stage(1) ‖ contentRef(32).
    function attestations(FigaroBatchVerifier.AttestationData[] memory atts) internal pure returns (bytes32) {
        bytes memory packed;
        for (uint256 i = 0; i < atts.length; i++) {
            packed = bytes.concat(
                packed,
                abi.encodePacked(
                    atts[i].orderHash,
                    atts[i].processId,
                    atts[i].attester,
                    atts[i].clauseId,
                    atts[i].stage,
                    atts[i].contentRef
                )
            );
        }
        return keccak256(packed);
    }
}
