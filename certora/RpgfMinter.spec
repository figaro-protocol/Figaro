// SPDX-License-Identifier: MIT
// Certora CVL specification for RpgfMinter, the designers' reserve paid to the
// designers of record of process designs (`src/rewards/RpgfMinter.sol`).
//
// WHAT IS PROVED, for every state the rules start from and every input:
//
//   Finalization (`finalize`, and `claim`, which finalizes up to its period)
//     F1  `finalizedThrough` never falls, and a finalized period's allocation
//         and total tally are never written again: each period is finalized
//         at most once.
//     F2  A call that finalizes ends exactly at the period it names, and a
//         period that is not closed is never finalized: periods are finalized
//         in order, closed ones only.
//     F3  One period's release: `(reserve − released) / divisor` when its
//         total tally is not zero, zero when it is; `released` rises by
//         exactly that. Summed over every period finalized since deploy, the
//         allocations equal `released` (an invariant, through a ghost sum).
//     F4  `released` never passes the reserve, and never falls.
//     F5  The release reads no amount of use: two runs from one storage
//         that differ only in the counter's total tally for the period, both
//         totals non-zero and different, write the same allocation.
//     F6  Finalizing two periods in one call writes what two one-period calls
//         write.
//
//   Minting
//     M1  Per period, minted is at most allocated, and nothing is minted for a
//         period not yet finalized.
//     M2  Minted per period never falls.
//     M3  A claim mints exactly the share `alloc · tally / total` of the
//         process designs it names that are not yet claimed.
//
//   Claims
//     C1  A claim succeeds only for a caller holding a live member stake and
//         being, for every process design it names, the designer of record
//         with a live stake (`_isDesigner`).
//     C2  A process design is paid at most once per period: a claimed one is
//         never cleared, adds nothing to a later claim, and a claim naming it
//         alone reverts. A list naming one twice reverts.
//     C3  No claim while the period is open.
//     C4  `claimable` quotes what `claim` would: zero for a non-member and for
//         a claimed process design, a revert for a duplicate.
//
//   State
//     S1  No function other than `finalize` and `claim` changes the minter's
//         storage.
//
// TOTAL MINTED IS AT MOST THE RESERVE. M1 holds for every period p, F3 states
// sum(alloc) = released, and F4 states released <= reserve. Summing M1 over
// the periods gives sum(minted) <= sum(alloc) = released <= reserve. That
// last summation over the periods is arithmetic over the proved per-period
// facts; the prover does not carry it out (a sum over every key of a mapping
// is not an inductive statement it can check).
//
// BOUNDS. The conf sets `loop_iter: 3` with `optimistic_loop`: a call that
// finalizes more than three periods at once, and a claim naming more than
// three process designs, are not explored. F6 relates a two-period call to two
// one-period calls; that every longer call equals a chain of one-period calls
// is the same loop body repeated, an induction these rules do not
// machine-check. The rules that fix a list's length say so.
//
// SCOPE AND SUMMARIES. Only `src/rewards/RpgfMinter.sol` is in the scene.
//   - `_isDesigner` (internal to the minter) is summarized to a ghost per
//     (process design, account): the rules here prove what the claim path does
//     with any answer. What `_isDesigner` itself reads is proved where it runs
//     as written, against a registry with arbitrary storage:
//     `certora/RpgfMinterAuthor.spec`.
//   - The counter's `periodClosed`, `totalTallyIn` and `tallyOf`, and the
//     members registry's `registered`, are ghost reads: the rules hold for
//     every answer they could give. ASSUMPTION: each answers the same value
//     every time it is asked within a rule (a ghost does not move between two
//     calls), which is the counter's own property for a closed period.
//   - The counter's `periodCount` is summarized to 256. ASSUMPTION: it is the
//     counter's constant `PERIOD_COUNT` (`src/rewards/UsageCounter.sol`).
//   - `florin.mint` is NONDET: it is the last statement of `claim`, after both
//     writes these rules watch (checks, effects, interactions), so no outcome
//     of it reaches them. The florin's cap is `FlorinToken.spec`'s.
//
// RUN. This specification ran with `scripts/test-certora.sh RpgfMinter`
// (certora-cli 8.8.1), on a tree whose `src/` and `certora/` equal those of
// commit 90710ca72 apart from this file, after F5 was rewritten to write the
// first total back before the second run: all 26 rules SUCCESS, F5 among them
// and not vacuous, "No errors found by Prover!"
// (https://prover.certora.com/output/9512759/aab595d3c7de46a8b2b89fa0fb7da842).

ghost mapping(bytes32 => mapping(address => bool)) g_isDesigner;
ghost mapping(address => bool) g_isMember;
ghost mapping(uint8 => bool) g_periodClosed;
ghost mapping(uint8 => uint256) g_totalTallyIn;
ghost mapping(bytes32 => mapping(uint8 => uint256)) g_tallyOf;

methods {
    // The minter's own getters read no msg.sender and no block field.
    function reserve() external returns (uint256) envfree;
    function divisor() external returns (uint256) envfree;
    function released() external returns (uint256) envfree;
    function finalizedThrough() external returns (uint256) envfree;
    function alloc(uint8) external returns (uint256) envfree;
    function total(uint8) external returns (uint256) envfree;
    function minted(uint8) external returns (uint256) envfree;
    function claimed(uint8, bytes32) external returns (bool) envfree;
    function claimable(uint8, address, bytes32[]) external returns (uint256) envfree;
    function finalize(uint8) external envfree;

    // The designer-of-record gate: an internal summary on the verified
    // contract itself. See the header.
    function _isDesigner(bytes32 design, address account) internal returns (bool) => summarizeIsDesigner(design, account);

    // The counter and the members registry, out of the scene: ghost reads.
    function _.periodClosed(uint8 period) external => summarizePeriodClosed(period) expect (bool);
    function _.totalTallyIn(uint8 period) external => summarizeTotalTallyIn(period) expect (uint256);
    function _.tallyOf(bytes32 design, uint8 period) external => summarizeTallyOf(design, period) expect (uint256);
    function _.periodCount() external => summarizePeriodCount() expect (uint256);
    function _.registered(address member) external => summarizeIsMember(member) expect (bool);

    // FlorinToken.mint: see the header.
    function _.mint(address, uint256) external => NONDET;
}

function summarizeIsDesigner(bytes32 design, address account) returns bool {
    return g_isDesigner[design][account];
}

function summarizePeriodClosed(uint8 period) returns bool {
    return g_periodClosed[period];
}

function summarizeTotalTallyIn(uint8 period) returns uint256 {
    return g_totalTallyIn[period];
}

function summarizeTallyOf(bytes32 design, uint8 period) returns uint256 {
    return g_tallyOf[design][period];
}

function summarizePeriodCount() returns uint256 {
    return 256;
}

function summarizeIsMember(address member) returns bool {
    return g_isMember[member];
}

// The release rule, written once.
function releaseOf(mathint reserveLeft, mathint d, mathint totalTally) returns mathint {
    return totalTally == 0 ? 0 : reserveLeft / d;
}

// ── Ghost sum for F3 ─────────────────────────────────────────────────

ghost mathint g_allocWritten {
    init_state axiom g_allocWritten == 0;
}

hook Sstore currentContract.alloc[KEY uint8 p] uint256 v {
    g_allocWritten = g_allocWritten + v;
}

// ═══════════════════════════════════════════════════════════════════
// F1 — each period is finalized at most once
// ═══════════════════════════════════════════════════════════════════

rule finalizedThroughNeverFalls(method f) {
    uint256 before = finalizedThrough();

    env e;
    calldataarg args;
    f(e, args);

    assert finalizedThrough() >= before, "finalizedThrough never falls";
}

rule aFinalizedPeriodIsNeverWrittenAgain(uint8 p, method f) {
    require to_mathint(p) < to_mathint(finalizedThrough());
    uint256 allocBefore = alloc(p);
    uint256 totalBefore = total(p);

    env e;
    calldataarg args;
    f(e, args);

    assert alloc(p) == allocBefore, "a finalized period's allocation is written once";
    assert total(p) == totalBefore, "a finalized period's total tally is written once";
}

// ═══════════════════════════════════════════════════════════════════
// F2 — in order, closed periods only
// ═══════════════════════════════════════════════════════════════════

// A call naming a period not yet finalized ends with every period up to it
// finalized; a call naming one already finalized changes nothing.
rule finalizeEndsAtThePeriodItNames(uint8 upTo) {
    uint256 ft = finalizedThrough();
    uint256 rel = released();

    finalize(upTo);

    assert to_mathint(upTo) >= to_mathint(ft) => to_mathint(finalizedThrough()) == upTo + 1,
        "finalize(upTo) leaves periods 0 .. upTo finalized";
    assert to_mathint(upTo) < to_mathint(ft) => (finalizedThrough() == ft && released() == rel),
        "finalize of a period already finalized changes nothing";
}

// Any period the call would finalize that is not closed makes the call revert,
// whether it is the period named or one before it.
rule finalizeRefusesAnOpenPeriod(uint8 upTo, uint8 q) {
    require to_mathint(finalizedThrough()) <= to_mathint(q) && q <= upTo;
    require !g_periodClosed[q];

    finalize@withrevert(upTo);

    assert lastReverted, "no period is finalized before it closes";
}

rule claimRefusesAnOpenPeriodBeforeIt(uint8 periodId, uint8 q, bytes32[] designs) {
    require to_mathint(finalizedThrough()) <= to_mathint(q) && q <= periodId;
    require !g_periodClosed[q];

    env e;
    claim@withrevert(e, periodId, designs);

    assert lastReverted, "a claim finalizes no period before it closes";
}

// ═══════════════════════════════════════════════════════════════════
// F3 — one period's release, and the sum
// ═══════════════════════════════════════════════════════════════════

rule finalizingOnePeriodReleasesItsShareOfTheReserveLeft(uint8 upTo) {
    require to_mathint(finalizedThrough()) == to_mathint(upTo);
    require released() <= reserve();
    mathint left = reserve() - released();
    mathint before = released();

    finalize(upTo);

    assert to_mathint(alloc(upTo)) == releaseOf(left, divisor(), g_totalTallyIn[upTo]),
        "a period with use releases (reserve - released) / divisor; one with none releases nothing";
    assert to_mathint(released()) == before + alloc(upTo), "released rises by exactly the allocation";
    assert total(upTo) == g_totalTallyIn[upTo], "the stored total is the counter's total for the period";
}

// Summed over every period finalized since deploy: the allocations are what
// has been released.
invariant allocatedIsReleased()
    g_allocWritten == to_mathint(released());

// ═══════════════════════════════════════════════════════════════════
// F4 — never past the reserve
// ═══════════════════════════════════════════════════════════════════

invariant releasedAtMostReserve()
    released() <= reserve();

rule releasedNeverFalls(method f) {
    uint256 before = released();

    env e;
    calldataarg args;
    f(e, args);

    assert released() >= before, "released never falls";
}

// ═══════════════════════════════════════════════════════════════════
// F5 — the release reads no amount of use
// ═══════════════════════════════════════════════════════════════════

// Two runs from one storage that differ only in the counter's total tally for
// the period, both totals non-zero and different: the same reserve, the same
// `released`, the same `finalizedThrough`, the same closed periods. Both runs
// write the same allocation. The first total is read from the ghost before the
// snapshot `init`; the second is written to the ghost before the first run.
// Before the second run the rule writes the first total back. Whether `at init`
// restores a ghost or leaves it as the first run left it, the second run then
// reads the first total: the construction does not rest on either reading of
// the snapshot. (The rule as first written relied on `at init` restoring the
// ghost alone, and the prover found the second run reading the second total.)
// The rule asserts that each run read the total meant for it, so it never
// compares a run with itself. `_finalizeThrough` reads the counter's
// `periodClosed` and `totalTallyIn` alone, so the per-design tallies
// (`tallyOf`) cannot reach the allocation; the rule fixes them too.
rule theReleaseReadsNoAmountOfUse(uint8 upTo, uint256 otherTotal) {
    require to_mathint(finalizedThrough()) == to_mathint(upTo);
    uint256 firstTotal = g_totalTallyIn[upTo];
    require firstTotal != 0 && otherTotal != 0 && otherTotal != firstTotal;
    storage init = lastStorage;

    g_totalTallyIn[upTo] = otherTotal;
    finalize(upTo);
    uint256 allocOther = alloc(upTo);
    assert total(upTo) == otherTotal, "the first run read the second total";

    g_totalTallyIn[upTo] = firstTotal;
    finalize(upTo) at init;
    assert total(upTo) == firstTotal, "the second run read the first total";

    assert alloc(upTo) == allocOther, "the same release whatever the amount of use";
}

// ═══════════════════════════════════════════════════════════════════
// F6 — chunking changes nothing
// ═══════════════════════════════════════════════════════════════════

rule finalizingTwoPeriodsAtOnceEqualsOneByOne(uint8 a) {
    require to_mathint(finalizedThrough()) == to_mathint(a);
    require a < 255;
    uint8 b = assert_uint8(a + 1);
    storage init = lastStorage;

    finalize(b);
    uint256 releasedAtOnce = released();
    uint256 ftAtOnce = finalizedThrough();
    uint256 allocAAtOnce = alloc(a);
    uint256 allocBAtOnce = alloc(b);
    uint256 totalBAtOnce = total(b);

    finalize(a) at init;
    finalize(b);

    assert released() == releasedAtOnce && finalizedThrough() == ftAtOnce, "the same release and progress";
    assert alloc(a) == allocAAtOnce && alloc(b) == allocBAtOnce && total(b) == totalBAtOnce,
        "the same allocations";
}

// ═══════════════════════════════════════════════════════════════════
// M1, M2, M3 — minting
// ═══════════════════════════════════════════════════════════════════

invariant mintedAtMostAllocated(uint8 p)
    minted(p) <= alloc(p) && (to_mathint(p) >= to_mathint(finalizedThrough()) => minted(p) == 0);

rule mintedNeverFalls(uint8 periodId, method f) {
    uint256 before = minted(periodId);

    env e;
    calldataarg args;
    f(e, args);

    assert minted(periodId) >= before, "minted per period never falls";
}

// One process design not yet claimed: the claim mints exactly its share.
rule claimMintsItsShare(uint8 periodId, bytes32[] designs) {
    env e;
    require designs.length == 1;
    require !claimed(periodId, designs[0]);
    mathint before = minted(periodId);

    claim(e, periodId, designs);

    mathint share = (alloc(periodId) * g_tallyOf[designs[0]][periodId]) / total(periodId);
    assert minted(periodId) - before == share, "a claim mints alloc * tally / total";
}

// ═══════════════════════════════════════════════════════════════════
// C1 — who is paid
// ═══════════════════════════════════════════════════════════════════

rule aClaimPaysOnlyAMemberWhoIsDesignerOfEveryDesignNamed(uint8 periodId, bytes32[] designs, uint256 i) {
    env e;
    require i < designs.length;

    claim(e, periodId, designs);

    assert g_isMember[e.msg.sender], "the claimant holds a live member stake";
    assert g_isDesigner[designs[i]][e.msg.sender],
        "the claimant is the designer of record, its stake live, of every design named";
}

rule nonMemberCannotBePaid(uint8 periodId, bytes32[] designs) {
    env e;
    require !g_isMember[e.msg.sender];
    uint256 before = minted(periodId);

    claim@withrevert(e, periodId, designs);

    assert lastReverted, "a non-member's claim reverts";
    assert minted(periodId) == before, "a non-member's claim mints nothing";
}

// ═══════════════════════════════════════════════════════════════════
// C2 — once per process design per period
// ═══════════════════════════════════════════════════════════════════

rule claimedIsNeverCleared(uint8 periodId, bytes32 design, method f) {
    require claimed(periodId, design);

    env e;
    calldataarg args;
    f(e, args);

    assert claimed(periodId, design), "a claimed process design stays claimed";
}

// BOUND: a list of one.
rule aClaimedDesignAloneReverts(uint8 periodId, bytes32[] designs) {
    env e;
    require designs.length == 1;
    require claimed(periodId, designs[0]);

    claim@withrevert(e, periodId, designs);

    assert lastReverted, "a claim naming only a claimed process design reverts";
}

// BOUND: a list of two, the claimed entry first. The call mints the share of
// the other alone and marks it.
rule aClaimedDesignAddsNothing(uint8 periodId, bytes32[] designs) {
    env e;
    require designs.length == 2;
    require claimed(periodId, designs[0]);
    require !claimed(periodId, designs[1]);
    mathint before = minted(periodId);

    claim(e, periodId, designs);

    mathint share = (alloc(periodId) * g_tallyOf[designs[1]][periodId]) / total(periodId);
    assert minted(periodId) - before == share, "a claimed process design adds nothing";
    assert claimed(periodId, designs[1]), "a successful claim marks every design named";
}

rule aDuplicateReverts(uint8 periodId, bytes32[] designs, uint256 i, uint256 j) {
    require i < designs.length && j < i && designs[i] == designs[j];

    env e;
    claim@withrevert(e, periodId, designs);

    assert lastReverted, "a list naming a process design twice reverts";
}

// ═══════════════════════════════════════════════════════════════════
// C3 — no claim while the period is open
// ═══════════════════════════════════════════════════════════════════

rule cannotClaimWhilePeriodOpen(uint8 periodId, bytes32[] designs) {
    require !g_periodClosed[periodId];

    env e;
    claim@withrevert(e, periodId, designs);

    assert lastReverted, "claim reverts while the period is open";
}

// ═══════════════════════════════════════════════════════════════════
// C4 — the quote
// ═══════════════════════════════════════════════════════════════════

rule nonMemberIsQuotedZero(uint8 periodId, address account, bytes32[] designs) {
    require !g_isMember[account];

    uint256 quoted = claimable@withrevert(periodId, account, designs);

    assert !lastReverted => quoted == 0, "a non-member is quoted zero";
}

// For a member, in a period whose total tally is not zero (otherwise
// `_entitlement` returns before its duplicate check, and `claim` reverts one
// step later with `NothingToClaim`), the quote rejects a duplicate as the
// claim does. The total read is the counter's present one for a period not
// yet finalized, and the stored one for a finalized period.
rule claimableRejectsDuplicatesToo(uint8 periodId, address account, bytes32[] designs, uint256 i, uint256 j) {
    require g_isMember[account];
    require to_mathint(periodId) < to_mathint(finalizedThrough()) => total(periodId) != 0;
    require to_mathint(periodId) >= to_mathint(finalizedThrough()) => g_totalTallyIn[periodId] != 0;
    require i < designs.length && j < i && designs[i] == designs[j];

    claimable@withrevert(periodId, account, designs);

    assert lastReverted, "the quote rejects a duplicate as the claim does";
}

// BOUND: a list of one.
rule claimableQuotesZeroForAClaimedDesign(uint8 periodId, address account, bytes32[] designs) {
    require designs.length == 1;
    require claimed(periodId, designs[0]);

    uint256 quoted = claimable@withrevert(periodId, account, designs);

    assert !lastReverted => quoted == 0, "a claimed process design is quoted zero";
}

// ═══════════════════════════════════════════════════════════════════
// S1 — only finalize and claim write
// ═══════════════════════════════════════════════════════════════════

rule onlyFinalizeAndClaimWrite(method f)
    filtered {
        f -> f.selector != sig:finalize(uint8).selector
            && f.selector != sig:claim(uint8, bytes32[]).selector
    }
{
    storage before = lastStorage;

    env e;
    calldataarg args;
    f(e, args);

    storage after = lastStorage;
    assert before[currentContract] == after[currentContract],
        "no function other than finalize and claim writes the minter's storage";
}
