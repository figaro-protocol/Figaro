// SPDX-License-Identifier: MIT
// Certora CVL — token-operation surface verification for FigaroCore.
//
// Goal: universal (quantified-over-all-inputs) proof that FigaroCore's
// token movements obey their specification, covering both root and
// sub-order cases that Halmos's bounded root-only harness cannot reach.
//
// Modeling approach: ghost-based balance tracking.
// We summarize OpenZeppelin's SafeERC20 internal helpers to update a CVL
// ghost mapping. This bypasses two otherwise fatal Certora obstacles:
//   1. OpenZeppelin's `_safeTransfer` / `_safeTransferFrom` use inline
//      assembly with `call(gas(), token, ...)` — a low-level CALL opcode
//      that CVL's pointer analysis cannot resolve. Wildcard `_.transfer`
//      summaries never fire because there's no typed invocation.
//   2. Linking a concrete MockERC20 into the scene exposes that same
//      pointer-analysis failure — the transfer still goes through the
//      assembly call.
// Summarizing `SafeERC20.safeTransfer` / `safeTransferFrom` at the
// internal-function level short-circuits the entire SafeERC20 machinery
// before it reaches the assembly, letting us model balance flow purely
// through the ghost.
//
// The balanceOf reads in `_pullExact`'s fee-on-transfer check are
// redirected through the ghost as well, so the post-transfer balance
// equals pre-transfer + amount exactly — matching a well-behaved ERC20.
//
// Complements:
//   - Halmos (test/core/kernel/HalmosFigaroCore.t.sol): symbolic checks of the
//     bonds and payouts on root orders. These rules generalize to arbitrary
//     sub-orders.
//   - FigaroCore.spec: state-machine invariants (status, running total, buyer
//     dominance). No balance-flow coverage there.
//
// ═══════════════════════════════════════════════════════════════════
// Inductive generalization — why single-order proofs cover resolveProcess
// with arbitrary commitment arrays.
// ═══════════════════════════════════════════════════════════════════
//
// BOUNDS OF THESE RULES, as stated in docs/VERIFICATION_MAP.md: one ghost
// balance per account for every token (the token is not a variable here; the
// per-token sums are `FigaroCoreSums.spec`'s), amounts below 2^200, and a
// resolve of ONE order. Rules 1 to 7 take buyer and seller as two wallets;
// rules 8 and 9 take one wallet as both.
//
// The rules below prove balance invariants for the single-order case
// (`resolveSingleOrderConservation`, `resolveSingleOrderPayout`). Production
// `resolveProcess` iterates over a commitment array of length N — potentially
// thousands of sub-orders. No CVL rule in this spec quantifies over N.
//
// The invariants nonetheless hold for every N ≥ 1 by induction on the loop:
//
//   Base case (N = 1): proved by the rules below. One `safeTransfer` to the
//     seller + one `safeTransfer` to the rootBuyer per order. Both routed
//     through the ghost-balance summaries, which are *balance-neutral by
//     construction* — each summary debits `currentContract` exactly the
//     amount it credits a named recipient.
//
//   Inductive step: assume the invariant holds after k iterations. The
//     (k+1)th iteration executes exactly the same summarized transfers as
//     iteration 1. Since every summary preserves total balance (one credit =
//     one debit, no creation / destruction of tokens) and the loop performs
//     no other balance-touching operations, the invariant holds after k+1.
//
// This induction is an argument, not a checked rule: no rule of this spec
// proves a resolve of two or more orders (the bounded multi-order sums are
// `FigaroCoreSums.spec`'s). It is NOT written as a CVL rule because:
//   (a) The prover would have to re-derive it symbolically per iteration,
//       burning search time on a claim the summary already makes mechanical.
//   (b) Token conservation under the summary is a *definitional* property of
//       the summary, not an emergent property requiring SMT. Restating it in
//       CVL would add prover noise without producing new assurance.
//
// An external auditor reviewing this spec can confirm the induction directly:
//   1. Read the `summarizeSafeTransfer` / `summarizeSafeTransferFrom` bodies
//      above — each debits and credits equal amounts.
//   2. Read `FigaroCore.resolveProcess` — the only balance-touching calls in
//      its loop are those summarized transfers.
//   3. Conclude: loop iteration is balance-neutral; multi-order resolve is
//      balance-neutral.
//
// The same reasoning covers `commit` (single-order call site) — each commit
// debits buyer + seller and credits `currentContract` by matching amounts.
// Token-supply conservation follows from summary definition, not from
// iteration count.

// Ghost balance model — uint256-range per address, mathint-typed for
// overflow-safe arithmetic in the summary functions.
ghost mapping(address => mathint) balance;

methods {
    // FigaroCore view accessors used to read the process's rootBuyer
    // during resolve rules — the buyer-side payout recipient is
    // ps.rootBuyer, not the commitment's c.buyer.
    function processes(bytes32) external returns (address, address, uint256, uint256) envfree;

    // Internal-function summaries for OpenZeppelin's SafeERC20 helpers.
    // These replace the low-level assembly-call path that CVL's pointer
    // analysis fails on.
    function SafeERC20.safeTransfer(address token, address to, uint256 value) internal
        => summarizeSafeTransfer(to, value);
    function SafeERC20.safeTransferFrom(address token, address from, address to, uint256 value) internal
        => summarizeSafeTransferFrom(from, to, value);

    // Wildcard balanceOf summary — FigaroCore's `_pullExact` reads balance
    // before and after the transfer to detect fee-on-transfer tokens.
    // Routing through the ghost makes the post-transfer delta exact.
    function _.balanceOf(address a) external => ghostBalanceOf(a) expect (uint256);
}

// FigaroCoreSums.spec and BatchVerifierTokenOps.spec model the same transfers;
// change how a transfer moves a balance in all three. CVL can import a spec,
// but the models differ: this one keeps one balance per account, those two one
// per token, with bond sums in the first and a shortfall flag in the second.
function summarizeSafeTransfer(address to, uint256 value) {
    // Caller of SafeERC20.safeTransfer is FigaroCore (currentContract) — the
    // internal library function is inlined into it.
    require balance[currentContract] >= to_mathint(value);
    balance[currentContract] = balance[currentContract] - to_mathint(value);
    balance[to] = balance[to] + to_mathint(value);
}

function summarizeSafeTransferFrom(address from, address to, uint256 value) {
    require balance[from] >= to_mathint(value);
    balance[from] = balance[from] - to_mathint(value);
    balance[to] = balance[to] + to_mathint(value);
}

function ghostBalanceOf(address a) returns uint256 {
    // Cast mathint → uint256. Non-negative by construction (every write goes
    // through a require check); overflow-safe because mathint.
    require balance[a] >= 0 && balance[a] <= max_uint256;
    return assert_uint256(balance[a]);
}

// ═══════════════════════════════════════════════════════════════════
// Preconditions common to every commit-flow rule.
// ═══════════════════════════════════════════════════════════════════

definition MAX_VALUE() returns uint256 = 2^200;

// The amounts and the deadline every rule assumes. The bound 2^200 keeps the
// ghost arithmetic clear of uint256 overflow; it is a bound of these rules.
function validAmounts(env e, CommitmentTypes.Commitment c) returns bool {
    return
        c.payment > 0 &&
        c.payment < MAX_VALUE() &&
        c.runningTotal >= c.payment &&
        c.runningTotal < MAX_VALUE() &&
        c.commitDeadline >= e.block.timestamp;
}

// Rules 1 to 7 take a buyer and a seller that are two wallets. The Core lets
// one wallet be both (`docs/DESIGN_DECISIONS.md`); rules 8 and 9 take that case.
function validCommitInputs(env e, CommitmentTypes.Commitment c) returns bool {
    return
        c.buyer   != c.seller &&
        c.buyer   != currentContract &&
        c.seller  != currentContract &&
        c.buyer   != 0 &&
        c.seller  != 0 &&
        validAmounts(e, c);
}

// Rules 6 and 7 take a process whose root buyer is a wallet, and neither the
// order's seller nor the Core: the three balances they read are three accounts.
function rootBuyerApartFrom(bytes32 processId, address seller) returns address {
    address rootBuyer; address curr; uint256 cumVal; uint256 cnt;
    (rootBuyer, curr, cumVal, cnt) = processes(processId);
    require rootBuyer != 0;
    require rootBuyer != seller;
    require rootBuyer != currentContract;
    return rootBuyer;
}

// ═══════════════════════════════════════════════════════════════════
// RULE 1: Buyer pays exactly 2× payment on successful commit
// ═══════════════════════════════════════════════════════════════════

rule commitBuyerExactDelta(
    CommitmentTypes.Commitment c,
    bytes buyerSig,
    bytes sellerSig
) {
    env e;
    require validCommitInputs(e, c);

    mathint before = balance[c.buyer];
    commit@withrevert(e, c, buyerSig, sellerSig);
    bool reverted = lastReverted;
    mathint after_ = balance[c.buyer];

    assert !reverted
        => before - after_ == 2 * to_mathint(c.payment),
        "on successful commit, buyer balance must decrease by exactly 2 * c.payment";
}

// ═══════════════════════════════════════════════════════════════════
// RULE 2: Seller bonds exactly 2× runningTotal on commit
// ═══════════════════════════════════════════════════════════════════

rule commitSellerExactDelta(
    CommitmentTypes.Commitment c,
    bytes buyerSig,
    bytes sellerSig
) {
    env e;
    require validCommitInputs(e, c);

    mathint before = balance[c.seller];
    commit@withrevert(e, c, buyerSig, sellerSig);
    bool reverted = lastReverted;
    mathint after_ = balance[c.seller];

    assert !reverted
        => before - after_ == 2 * to_mathint(c.runningTotal),
        "on successful commit, seller balance must decrease by exactly 2 * c.runningTotal";
}

// ═══════════════════════════════════════════════════════════════════
// RULE 3: FigaroCore receives exactly both bonds on commit
// ═══════════════════════════════════════════════════════════════════

rule commitContractExactDelta(
    CommitmentTypes.Commitment c,
    bytes buyerSig,
    bytes sellerSig
) {
    env e;
    require validCommitInputs(e, c);

    mathint before = balance[currentContract];
    commit@withrevert(e, c, buyerSig, sellerSig);
    bool reverted = lastReverted;
    mathint after_ = balance[currentContract];

    assert !reverted
        => after_ - before == 2 * to_mathint(c.payment) + 2 * to_mathint(c.runningTotal),
        "on successful commit, FigaroCore balance must increase by exactly 2*payment + 2*runningTotal";
}

// ═══════════════════════════════════════════════════════════════════
// RULE 4: Allowance-drain safety on commit
// ═══════════════════════════════════════════════════════════════════

rule commitAllowanceDrainSafety(
    CommitmentTypes.Commitment c,
    bytes buyerSig,
    bytes sellerSig,
    address a
) {
    env e;
    require validCommitInputs(e, c);
    require a != c.buyer && a != c.seller && a != currentContract;

    mathint before = balance[a];
    commit@withrevert(e, c, buyerSig, sellerSig);
    bool reverted = lastReverted;
    mathint after_ = balance[a];

    assert !reverted => after_ == before,
        "on successful commit, no balance outside of {buyer, seller, FigaroCore} may change";
}

// ═══════════════════════════════════════════════════════════════════
// RULE 5: Token conservation on commit
// ═══════════════════════════════════════════════════════════════════

rule commitTokenConservation(
    CommitmentTypes.Commitment c,
    bytes buyerSig,
    bytes sellerSig
) {
    env e;
    require validCommitInputs(e, c);

    mathint totalBefore =
        balance[c.buyer] + balance[c.seller] + balance[currentContract];

    commit@withrevert(e, c, buyerSig, sellerSig);
    bool reverted = lastReverted;

    mathint totalAfter =
        balance[c.buyer] + balance[c.seller] + balance[currentContract];

    assert !reverted => totalBefore == totalAfter,
        "on successful commit, sum of (buyer + seller + FigaroCore) balances is preserved";
}

// `resolvePaysEachAccountItsShare` (FigaroCoreSums.spec) also covers what rules
// 6, 7 and 9 assert; a change to the payouts changes both files. These rules
// stay: they state resolve beside commit on FigaroCore itself, without that
// spec's harness, and token-ops.inventory names rules 6 and 7.

// ═══════════════════════════════════════════════════════════════════
// RULE 6: Single-order resolveProcess pays exactly per the spec
// ═══════════════════════════════════════════════════════════════════

rule resolveSingleOrderPayout(
    bytes32 processId,
    CommitmentTypes.Commitment[] commitments
) {
    env e;
    require commitments.length == 1;

    CommitmentTypes.Commitment c = commitments[0];
    require validCommitInputs(e, c);

    // The buyer portion of the payout goes to ps.rootBuyer, not c.buyer.
    // They're equal for any commitment that successfully commits (commit
    // enforces the match), but we reason via rootBuyer directly so the
    // rule is robust to prover-chosen inputs where c.buyer != rootBuyer.
    address rootBuyer = rootBuyerApartFrom(processId, c.seller);

    mathint sellerBefore = balance[c.seller];
    mathint buyerBefore  = balance[rootBuyer];
    mathint coreBefore   = balance[currentContract];

    resolveProcess@withrevert(e, processId, commitments);
    bool reverted = lastReverted;

    mathint sellerAfter = balance[c.seller];
    mathint buyerAfter  = balance[rootBuyer];
    mathint coreAfter   = balance[currentContract];

    assert !reverted
        => sellerAfter - sellerBefore
           == 2 * to_mathint(c.runningTotal) + to_mathint(c.payment),
        "on successful resolve, seller payout = 2*runningTotal + payment";

    assert !reverted
        => buyerAfter - buyerBefore == to_mathint(c.payment),
        "on successful resolve, rootBuyer payout = payment";

    assert !reverted
        => coreBefore - coreAfter
           == 2 * to_mathint(c.runningTotal) + 2 * to_mathint(c.payment),
        "on successful resolve, FigaroCore payout = 2*runningTotal + 2*payment";
}

// ═══════════════════════════════════════════════════════════════════
// RULE 7: Single-order resolveProcess conserves tokens
// ═══════════════════════════════════════════════════════════════════

rule resolveSingleOrderConservation(
    bytes32 processId,
    CommitmentTypes.Commitment[] commitments
) {
    env e;
    require commitments.length == 1;

    CommitmentTypes.Commitment c = commitments[0];
    require validCommitInputs(e, c);

    // See rule 6 — sum over {rootBuyer, seller, FigaroCore}, not c.buyer.
    address rootBuyer = rootBuyerApartFrom(processId, c.seller);

    mathint totalBefore =
        balance[rootBuyer] + balance[c.seller] + balance[currentContract];

    resolveProcess@withrevert(e, processId, commitments);
    bool reverted = lastReverted;

    mathint totalAfter =
        balance[rootBuyer] + balance[c.seller] + balance[currentContract];

    assert !reverted => totalBefore == totalAfter,
        "on successful resolve, sum of (rootBuyer + seller + FigaroCore) balances is preserved";
}

// ═══════════════════════════════════════════════════════════════════
// RULE 8: One wallet as buyer and seller pays both bonds on commit
// ═══════════════════════════════════════════════════════════════════

rule commitBuyerIsSellerExactDelta(
    CommitmentTypes.Commitment c,
    bytes buyerSig,
    bytes sellerSig
) {
    env e;
    require validAmounts(e, c);
    require c.buyer == c.seller;
    require c.buyer != currentContract && c.buyer != 0;

    mathint before     = balance[c.buyer];
    mathint coreBefore = balance[currentContract];
    commit@withrevert(e, c, buyerSig, sellerSig);
    bool reverted = lastReverted;

    assert !reverted
        => before - balance[c.buyer] == 2 * to_mathint(c.payment) + 2 * to_mathint(c.runningTotal),
        "a wallet that is buyer and seller bonds 2*payment + 2*runningTotal";
    assert !reverted
        => balance[currentContract] - coreBefore == 2 * to_mathint(c.payment) + 2 * to_mathint(c.runningTotal),
        "FigaroCore receives both bonds from the one wallet";
}

// ═══════════════════════════════════════════════════════════════════
// RULE 9: One wallet as buyer and seller is paid both shares on resolve
// ═══════════════════════════════════════════════════════════════════

rule resolveSingleOrderPayoutBuyerIsSeller(
    bytes32 processId,
    CommitmentTypes.Commitment[] commitments
) {
    env e;
    require commitments.length == 1;

    CommitmentTypes.Commitment c = commitments[0];
    require validAmounts(e, c);

    address rootBuyer; address curr; uint256 cumVal; uint256 cnt;
    (rootBuyer, curr, cumVal, cnt) = processes(processId);
    require rootBuyer != 0;
    require rootBuyer == c.seller;
    require rootBuyer != currentContract;

    mathint walletBefore = balance[rootBuyer];
    mathint coreBefore   = balance[currentContract];

    resolveProcess@withrevert(e, processId, commitments);
    bool reverted = lastReverted;

    assert !reverted
        => balance[rootBuyer] - walletBefore == 2 * to_mathint(c.runningTotal) + 2 * to_mathint(c.payment),
        "the one wallet receives the seller's 2*runningTotal + payment and the buyer's payment";
    assert !reverted
        => coreBefore - balance[currentContract] == 2 * to_mathint(c.runningTotal) + 2 * to_mathint(c.payment),
        "FigaroCore pays out both bonds";
}

// ═══════════════════════════════════════════════════════════════════
// Regression guard for "no untracked token moves": not a CVL rule.
//
// A parametric rule over all non-commit/non-resolve FigaroCore methods was
// attempted but did not survive the CVL toolchain: the only remaining
// non-mover externals are `DOMAIN_SEPARATOR()` and `eip712Domain()` (both
// view, inherited from OpenZeppelin's EIP712), and both trigger a
// ShortStrings.toString pointer-analysis failure that blocks analysis
// entirely. Excluding them by selector empties the filter and Certora
// errors on an unmatched parametric.
//
// The same regression-guard intent — "every ERC20 transfer call site and
// every Permit2 pull (`permitTransferFrom` / `permitWitnessTransferFrom`, as
// `WitnessSwapAndCommitCoordinator._fund` makes) in src/ is accounted for" —
// is enforced at a *finer* granularity by
// `lint-token-ops.sh` (run automatically as the prelude of
// `./test-certora.sh`), which compares the actual call-site set in src/
// against `certora/token-ops.inventory` and fails on any mismatch. A new
// external method that moves tokens cannot merge without appearing in the
// inventory, with or without a Certora sub-rule.
// ═══════════════════════════════════════════════════════════════════
