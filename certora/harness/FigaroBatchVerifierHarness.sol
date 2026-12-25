// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {VerifierSteps} from "test/helpers/VerifierSteps.sol";

/// @notice FigaroBatchVerifier as Certora reads it: `VerifierSteps`, the
///         contract unchanged with its internal steps callable as they are
///         written, plus `decodedRoots`, which decodes the two roots from a
///         batch's public values with the contract's own decoder, so
///         `BatchVerifierStateRoot.spec` can name what `settleBatch` read.
///         `BatchVerifierTokenOps.spec` proves `executePositions` alone: the
///         contract's own `_executePositions`, the one step of `settleBatch`
///         that moves tokens.
contract FigaroBatchVerifierHarness is VerifierSteps {
    constructor(address _verifier, bytes32 _programVKey) VerifierSteps(_verifier, _programVKey) {}

    function decodedRoots(bytes calldata publicValues) external pure returns (bytes32 prevRoot, bytes32 newRoot) {
        DecodedPV memory pv = _decodePV(publicValues);
        return (pv.prevRoot, pv.newRoot);
    }
}
