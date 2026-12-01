// SPDX-License-Identifier: MIT
// Certora CVL specification for RpgfMinter's `_isDesigner`, the gate
// `RpgfMinter.spec` summarizes to a ghost. Here `_isDesigner` runs as written,
// against a process registry whose storage the prover leaves arbitrary
// (certora/harness/AuthorRegistryMocks.sol, `ProcessDesignRegistryMock`, its
// `standing(kind, key)` shaped as `KeyRegistry.standing`, the list of keys),
// linked to the minter's `processDesigns`. The harness (certora/harness/RpgfMinterAuthorHarness.sol)
// adds one view that calls `_isDesigner`.
//
// The conf compiles without via-IR. When the minter read `bindings`, whose
// return carries a string, the prover's pointer analysis under via-IR failed
// on decoding it and left the registry call unresolved. The minter now reads
// `standing`, which returns no string; the conf has not been tried under
// via-IR since.
//
// What the rule proves, for every process design, account and state of the
// list: the answer is true exactly when the list's entry under the process
// design kind names the account as the registrant, that registrant is not the
// zero address, and its stake is not withdrawn: the designer of record with a
// live stake. The right-hand side reads neither the registration time, nor an
// entry of any other kind, nor anything else, so the equivalence also proves
// that nothing else enters the answer: seasoning is the counter's rule, read
// at the count, never at the claim, and the registrant of the same key under
// another kind is no designer of record.
//
// NOT RUN. The mock took the kind with the list's one deployment, and this
// rule has not been run against the prover since; no result stands for it.

using ProcessDesignRegistryMock as processReg;

methods {
    function isDesigner(bytes32, address) external returns (bool) envfree;
    function processReg.registeredByOf(bytes32, bytes32) external returns (address) envfree;
    function processReg.withdrawnOf(bytes32, bytes32) external returns (bool) envfree;
}

// keccak256("figaro:process-design"), the constant of src/rewards/ProcessDesignKind.sol.
definition PROCESS_DESIGN_KIND() returns bytes32 =
    to_bytes32(0xe1e691c201cae3f35548b0c75c754b477c10410859b8ac3e7aba2cb16327d617);

rule isDesignerIsTheLiveRegistrant(bytes32 design, address account) {
    address registeredBy = processReg.registeredByOf(PROCESS_DESIGN_KIND(), design);
    bool withdrawn = processReg.withdrawnOf(PROCESS_DESIGN_KIND(), design);

    bool result = isDesigner(design, account);

    assert result <=> (registeredBy != 0 && registeredBy == account && !withdrawn),
        "the designer of record, its stake live, and no one else";
}
