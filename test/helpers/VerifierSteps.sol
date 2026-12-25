// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {FigaroBatchVerifier} from "src/core/verifier/FigaroBatchVerifier.sol";

/// @notice `FigaroBatchVerifier` with three internal steps of `settleBatch`
///         callable as they are written: the public values' reader, the
///         operation stream's walk (step 4 with `publish` false, the wallet
///         code asked about every `0x04` and `0x05` entry; step 6 with
///         `publish` true, the Core's events) and the token step.
contract VerifierSteps is FigaroBatchVerifier {
    constructor(address _verifier, bytes32 _programVKey) FigaroBatchVerifier(_verifier, _programVKey) {}

    function decode(bytes calldata publicValues) external pure returns (DecodedPV memory) {
        return _decodePV(publicValues);
    }

    function walk(bytes calldata operations, bool publish) external {
        _walkOperations(operations, publish);
    }

    function executePositions(NetPosition[] calldata positions) external {
        _executePositions(positions);
    }
}
