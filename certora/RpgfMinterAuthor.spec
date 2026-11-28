// SPDX-License-Identifier: MIT
// Certora CVL specification for RpgfMinter's `_isDesigner`, the gate
// `RpgfMinter.spec` summarizes to a ghost. Here `_isDesigner` runs as written,
// against a process registry whose storage the prover leaves arbitrary
// (certora/harness/AuthorRegistryMocks.sol, `ProcessDesignRegistryMock`, its
// `bindings` shaped as `ProcessRegistry.bindings`), linked to the minter's
// `processDesigns`. The harness (certora/harness/RpgfMinterAuthorHarness.sol)
// adds one view that calls `_isDesigner`.
//
// The conf compiles without via-IR. Under via-IR the prover's pointer analysis
// fails on the decoding of the `bindings` string return, leaves the registry
// call unresolved and answers it with arbitrary values, so the rule below
// would read no registry at all.
//
// What the rule proves, for every process design, account and registry state:
// the answer is true exactly when the registry names the account as the
// process design's registrant, that registrant is not the zero address, and
// its stake is not withdrawn: the designer of record with a live stake. The
// right-hand side reads neither the registration time nor anything else, so
// the equivalence also proves that nothing else enters the answer: seasoning
// is the counter's rule, read at the count, never at the claim.

using ProcessDesignRegistryMock as processReg;

methods {
    function isDesigner(bytes32, address) external returns (bool) envfree;
    function processReg.registeredByOf(bytes32) external returns (address) envfree;
    function processReg.withdrawnOf(bytes32) external returns (bool) envfree;
}

rule isDesignerIsTheLiveRegistrant(bytes32 design, address account) {
    address registeredBy = processReg.registeredByOf(design);
    bool withdrawn = processReg.withdrawnOf(design);

    bool result = isDesigner(design, account);

    assert result <=> (registeredBy != 0 && registeredBy == account && !withdrawn),
        "the designer of record, its stake live, and no one else";
}
