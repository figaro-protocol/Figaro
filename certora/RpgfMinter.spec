// SPDX-License-Identifier: MIT
// Certora CVL specification for RpgfMinter, the designers' reserve paid to the
// designers of record of process designs (`src/rewards/RpgfMinter.sol`).
//
// WHAT IS PROVED, for every state the rules start from and every input:
//
//   Finalization (`finalize`, and `claim`, which finalizes up to its period)
//     F1  `finalizedThrough` never falls, and a finalized period's allocation
//         and total score are never written again: each period is finalized
//         at most once.
//     F2  A call that finalizes ends exactly at the period it names, and a
//         period that is not closed is never finalized: periods are finalized
//         in order, closed ones only.
//     F3  For one finalized period, allocated plus carried out equals its own
//         amount plus carried in; summed over every period finalized since
//         deploy, allocated plus the present carry equals the scheduled
//         amounts of those periods (an invariant, through ghost sums).
//     F4  A period allocates at most the maximum release, and at most the
//         ceiling it was finalized under times its total score.
//     F5  The ceiling never rises, falls by at most half per finalized period
//         (the half rounded down),
//         is never zero, and follows the rule
//         r(p+1) = max(r(p)/2, min(r(p), alloc(p)/S(p))), r(p) when S(p) is
//         zero, never below one.
//     F6  Finalizing two periods in one call writes what two one-period calls
//         write.
//
//   Minting
//     M1  Per period, minted is at most allocated, and nothing is minted for a
//         period not yet finalized.
//     M2  Minted per period never falls.
//     M3  A claim mints exactly the share `alloc · score / total` of the
//         process designs it names that are not yet claimed, and, in the
//         period it finalizes first, at most its ceiling times their score.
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
// TOTAL MINTED IS AT MOST THE SCHEDULE. M1 holds for every period p, and F3
// states sum(alloc) + carry = sum of the amounts of the finalized periods, each
// finalized once (F1), with carry >= 0. Summing M1 over the periods gives
// sum(minted) <= sum(alloc) <= sum of the scheduled amounts. That last
// summation over the periods is arithmetic over the proved per-period facts;
// the prover does not carry it out (a sum over every key of a mapping is not
// an inductive statement it can check).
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
//   - The counter's `periodClosed`, `totalScoreIn` and `scoreOf`, and the
//     members registry's `registered`, are ghost reads: the rules hold for
//     every answer they could give. ASSUMPTION: each answers the same value
//     every time it is asked within a rule (a ghost does not move between two
//     calls), which is the counter's own property for a closed period.
//   - The counter's `periodCount` is summarized to 256. ASSUMPTION: it is the
//     counter's constant `PERIOD_COUNT` (`src/rewards/UsageCounter.sol`).
//   - `florin.mint` is NONDET: it is the last statement of `claim`, after both
//     writes these rules watch (checks, effects, interactions), so no outcome
//     of it reaches them. The florin's cap is `FlorinToken.spec`'s.

ghost mapping(bytes32 => mapping(address => bool)) g_isDesigner;
ghost mapping(address => bool) g_isMember;
ghost mapping(uint8 => bool) g_periodClosed;
ghost mapping(uint8 => uint256) g_totalScoreIn;
ghost mapping(bytes32 => mapping(uint8 => uint256)) g_scoreOf;

methods {
    // The minter's own getters read no msg.sender and no block field.
    function periodAmount(uint256) external returns (uint256) envfree;
    function amountOf(uint8) external returns (uint256) envfree;
    function maxRelease() external returns (uint256) envfree;
    function ceiling() external returns (uint256) envfree;
    function carry() external returns (uint256) envfree;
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
    function _.totalScoreIn(uint8 period) external => summarizeTotalScoreIn(period) expect (uint256);
    function _.scoreOf(bytes32 design, uint8 period) external => summarizeScoreOf(design, period) expect (uint256);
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

function summarizeTotalScoreIn(uint8 period) returns uint256 {
    return g_totalScoreIn[period];
}

function summarizeScoreOf(bytes32 design, uint8 period) returns uint256 {
    return g_scoreOf[design][period];
}

function summarizePeriodCount() returns uint256 {
    return 256;
}

function summarizeIsMember(address member) returns bool {
    return g_isMember[member];
}

// The ceiling rule, written once: max(r/2, min(r, realized)), never below one.
function stepped(mathint r, mathint realized) returns mathint {
    mathint m = realized < r ? realized : r;
    mathint half = r / 2;
    mathint n = m < half ? half : m;
    return n == 0 ? 1 : n;
}

// ── Ghost sums for F3 ────────────────────────────────────────────────
//
// `amountOf(p)` reads `periodAmount.length` and, when p is inside the
// schedule, `periodAmount[p]`; `_finalizeThrough` calls it for a period and
// then writes that period's `alloc`, with no other read of `periodAmount`
// between. So the last value read is the period's own amount at the moment its
// allocation is written: zero when the length read was the last (p past the
// schedule), the element otherwise.

ghost mathint g_amountRead;

ghost mathint g_allocWritten {
    init_state axiom g_allocWritten == 0;
}

ghost mathint g_scheduledFinalized {
    init_state axiom g_scheduledFinalized == 0;
}

hook Sload uint256 len currentContract.periodAmount.length {
    g_amountRead = 0;
}

hook Sload uint256 v currentContract.periodAmount[INDEX uint256 i] {
    g_amountRead = v;
}

hook Sstore currentContract.alloc[KEY uint8 p] uint256 v {
    g_allocWritten = g_allocWritten + v;
    g_scheduledFinalized = g_scheduledFinalized + g_amountRead;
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
    assert total(p) == totalBefore, "a finalized period's total score is written once";
}

// ═══════════════════════════════════════════════════════════════════
// F2 — in order, closed periods only
// ═══════════════════════════════════════════════════════════════════

// A call naming a period not yet finalized ends with every period up to it
// finalized; a call naming one already finalized changes nothing.
rule finalizeEndsAtThePeriodItNames(uint8 upTo) {
    uint256 ft = finalizedThrough();
    uint256 c = carry();
    uint256 r = ceiling();

    finalize(upTo);

    assert to_mathint(upTo) >= to_mathint(ft) => to_mathint(finalizedThrough()) == upTo + 1,
        "finalize(upTo) leaves periods 0 .. upTo finalized";
    assert to_mathint(upTo) < to_mathint(ft) => (finalizedThrough() == ft && carry() == c && ceiling() == r),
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
// F3 — conservation
// ═══════════════════════════════════════════════════════════════════

rule finalizingOnePeriodConserves(uint8 upTo) {
    require to_mathint(finalizedThrough()) == to_mathint(upTo);
    mathint carriedIn = carry();
    mathint amount = amountOf(upTo);

    finalize(upTo);

    assert alloc(upTo) + carry() == amount + carriedIn,
        "allocated plus carried out equals the period's amount plus carried in";
    assert total(upTo) == g_totalScoreIn[upTo],
        "the stored total is the counter's total for the period";
}

// Summed over every period finalized since deploy: allocated plus the present
// carry equals the amounts of those periods.
invariant allocatedPlusCarryIsTheScheduleFinalized()
    g_allocWritten + carry() == g_scheduledFinalized;

// ═══════════════════════════════════════════════════════════════════
// F4 — what a period may allocate
// ═══════════════════════════════════════════════════════════════════

invariant allocAtMostMaxRelease(uint8 p)
    to_mathint(p) < to_mathint(finalizedThrough()) => alloc(p) <= maxRelease();

// The first period a call finalizes is allocated under the present ceiling,
// so it allocates at most that ceiling times its total score. Holds for
// `finalize` and for `claim`.
rule allocAtMostCeilingTimesScore(uint8 p, method f) {
    require to_mathint(finalizedThrough()) == to_mathint(p);
    mathint r = ceiling();

    env e;
    calldataarg args;
    f(e, args);

    assert to_mathint(finalizedThrough()) > to_mathint(p) => alloc(p) <= r * total(p),
        "a period allocates at most its ceiling times its total score";
}

// ═══════════════════════════════════════════════════════════════════
// F5 — the ceiling
// ═══════════════════════════════════════════════════════════════════

invariant ceilingIsNeverZero()
    ceiling() > 0;

rule ceilingNeverRises(method f) {
    requireInvariant ceilingIsNeverZero();
    uint256 before = ceiling();

    env e;
    calldataarg args;
    f(e, args);

    assert ceiling() <= before, "the ceiling never rises";
}

// One finalized period halves it at most, the half rounded down as the
// contract divides (`present / CEILING_STEP_DIVISOR`): from 3 the ceiling may
// fall to 1. With the loop bound, a call finalizes at most three periods, and
// each may halve it once.
rule ceilingFallsAtMostHalfPerPeriod(method f) {
    requireInvariant ceilingIsNeverZero();
    mathint ft = finalizedThrough();
    mathint r = ceiling();

    env e;
    calldataarg args;
    f(e, args);

    mathint n = to_mathint(finalizedThrough()) - ft;
    assert n == 0 => to_mathint(ceiling()) == r, "no period finalized, no change to the ceiling";
    assert n == 1 => to_mathint(ceiling()) >= r / 2, "one period lowers the ceiling by at most half";
    assert n == 2 => to_mathint(ceiling()) >= r / 4, "two periods lower it by at most half each";
    assert n == 3 => to_mathint(ceiling()) >= r / 8, "three periods lower it by at most half each";
}

// The rule itself, for one period.
rule ceilingFollowsItsRule(uint8 upTo) {
    requireInvariant ceilingIsNeverZero();
    require to_mathint(finalizedThrough()) == to_mathint(upTo);
    mathint r = ceiling();

    finalize(upTo);

    mathint s = total(upTo);
    mathint a = alloc(upTo);
    assert s == 0 => to_mathint(ceiling()) == r, "a period with no score leaves the ceiling as it is";
    assert s != 0 => to_mathint(ceiling()) == stepped(r, a / s),
        "the next ceiling is max(r/2, min(r, alloc/S)), never below one";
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
    uint256 carryAtOnce = carry();
    uint256 ceilingAtOnce = ceiling();
    uint256 ftAtOnce = finalizedThrough();
    uint256 allocAAtOnce = alloc(a);
    uint256 allocBAtOnce = alloc(b);
    uint256 totalBAtOnce = total(b);

    finalize(a) at init;
    finalize(b);

    assert carry() == carryAtOnce && ceiling() == ceilingAtOnce && finalizedThrough() == ftAtOnce,
        "the same carry, ceiling and progress";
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

    mathint share = (alloc(periodId) * g_scoreOf[designs[0]][periodId]) / total(periodId);
    assert minted(periodId) - before == share, "a claim mints alloc * score / total";
}

// In the period a claim finalizes first, the share is at most the ceiling
// times the score.
rule claimPaysAtMostCeilingTimesScore(uint8 periodId, bytes32[] designs) {
    env e;
    requireInvariant ceilingIsNeverZero();
    require designs.length == 1;
    require to_mathint(finalizedThrough()) == to_mathint(periodId);
    mathint r = ceiling();
    mathint before = minted(periodId);

    claim(e, periodId, designs);

    assert minted(periodId) - before <= r * g_scoreOf[designs[0]][periodId],
        "a claim pays at most the ceiling times its score";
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

    mathint share = (alloc(periodId) * g_scoreOf[designs[1]][periodId]) / total(periodId);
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

// For a member, in a period whose total score is not zero (otherwise
// `_entitlement` returns before its duplicate check, and `claim` reverts one
// step later with `NothingToClaim`), the quote rejects a duplicate as the
// claim does. The total read is the counter's present one for a period not
// yet finalized, and the stored one for a finalized period.
rule claimableRejectsDuplicatesToo(uint8 periodId, address account, bytes32[] designs, uint256 i, uint256 j) {
    require g_isMember[account];
    require to_mathint(periodId) < to_mathint(finalizedThrough()) => total(periodId) != 0;
    require to_mathint(periodId) >= to_mathint(finalizedThrough()) => g_totalScoreIn[periodId] != 0;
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
