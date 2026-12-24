// SPDX-License-Identifier: MIT
// Certora CVL — the summaries the two FigaroBatchVerifier specs share. It holds
// no rule: `BatchVerifierStateRoot.spec` and `BatchVerifierTokenOps.spec` take
// it by `import`, and each says in its own header why the summaries are sound
// for its rules.
//
// None of these writes the verifier's storage or moves a token:
//   verifyProof        — the SP1 verifier; NONDET: any proof is accepted
//   the hash helpers and `_emitAttestations` — pure or event-only
//   _walkOperations    — the operation stream's walk: it emits and makes
//                        static calls

methods {
    function _.verifyProof(bytes32, bytes, bytes) external => NONDET;
    function FigaroBatchVerifier._hashPositions(FigaroBatchVerifier.NetPosition[] calldata) internal returns (bytes32) => NONDET;
    function FigaroBatchVerifier._hashAttestations(FigaroBatchVerifier.AttestationData[] calldata) internal returns (bytes32) => NONDET;
    function FigaroBatchVerifier._emitAttestations(FigaroBatchVerifier.AttestationData[] calldata) internal => NONDET;
    function FigaroBatchVerifier._walkOperations(bytes calldata, bool) internal => NONDET;
}
