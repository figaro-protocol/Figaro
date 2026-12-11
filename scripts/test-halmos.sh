#!/bin/bash
# test-halmos.sh — Reproducible Halmos symbolic proofs for Figaro.
#
# Halmos symbolically executes the harnesses against the Z3 SMT solver and
# proves 39 properties hold for ALL possible inputs: 10 HalmosFigaroCore +
# 9 HalmosMembersRegistry + 10 HalmosUsageCounter + 2 HalmosRpgfMinter +
# 8 HalmosKeyRegistry (the one list the clause, agreement and process design
# kinds are registered in). Each harness carries one check_reach_* property,
# which fails when the commit, withdrawal, count or release its other
# properties rely on is unreachable: a reverting path is no counterexample.
#
#   HalmosFigaroCore (10 properties):
#     check_tokenConservation_afterCommit
#     check_contractSolvency_afterCommit
#     check_correctBondAmounts
#     check_resolutionPayouts             (run in isolation, see note below)
#     check_orderStatusTransition
#     check_buyerDominance_revert
#     check_runningTotalMonotonic
#     check_reach_aCommitSucceeds
#     check_aHighSSignatureIsRefused
#     check_aBondAboveTheBalanceIsRefused
#
# The run is split into two halmos processes:
#
#   Pass 1 (9 FigaroCore properties): batched in a single halmos process.
#   Pass 2 (1 FigaroCore property, check_resolutionPayouts): fresh process.
#
# Why the split: check_resolutionPayouts exercises the full commit + resolve
# lifecycle (2 ECDSA signature recoveries, multiple keccak256 hashes, 4 ERC-20
# transfers symbolically). In isolation it proves in ~75 seconds. Batched with
# the other 6 properties in one halmos process, Z3's search path degrades
# enough that even a 10-minute per-assertion timeout can time out. Running it
# in a fresh process reliably passes under the default budget.
#
# Prerequisites (one-time):
#   brew install z3           # Z3 SMT solver (macOS)
#   pipx install halmos       # Halmos CLI (Python)
#
# Verify your environment before running:
#   which z3 halmos
#
# Usage:
#   ./scripts/test-halmos.sh
#   HALMOS_SOLVER_TIMEOUT_MS=900000 ./scripts/test-halmos.sh   # raise per-assertion timeout (ms)
#
# Exit codes:
#   0  — all 39 properties proved
#   >0 — at least one property failed or the environment is misconfigured

set -e
bash "$(dirname "$0")/bench-stamp.sh" "$0"

# ── A pass that proved nothing is a failure ────────────────────────────────
# Halmos exits 0 and prints "No tests" when its artifacts lack the compiler AST
# (nothing matched or nothing loaded). Every pass goes through run_halmos, which
# fails on that line whatever the exit code. A manual `forge build` between
# runs overwrites the AST artifact and brings "No tests" back.
: "${HALMOS_BIN:=halmos}"
run_halmos() {
    local log status
    log=$(mktemp)
    FOUNDRY_PROFILE=halmos "$HALMOS_BIN" "$@" 2>&1 | tee "$log"
    status=${PIPESTATUS[0]}
    if [ "$status" -eq 0 ] && grep -q 'No tests' "$log"; then
        echo "❌ halmos printed \"No tests\": the pass proved nothing (artifacts without the compiler AST? run: FOUNDRY_PROFILE=halmos forge build --force)."
        status=1
    fi
    rm -f "$log"
    return "$status"
}

# ── Every pass runs, whatever an earlier one found ─────────────────────────
# A failing pass is recorded, not fatal: one harness's counterexample never
# hides the others' results. The script exits non-zero at the end, naming
# every pass that failed.
FAILED_PASSES=()
run_pass() {
    local name=$1
    shift
    if ! run_halmos "$@"; then
        FAILED_PASSES+=("$name")
    fi
}

if [ "${1:-}" = "--self-test" ]; then
    tmp=$(mktemp -d)
    printf '#!/bin/sh\necho "No tests found"\nexit 0\n' > "$tmp/fake-empty"
    printf '#!/bin/sh\necho "[PASS] check_x"\nexit 0\n' > "$tmp/fake-ok"
    chmod +x "$tmp/fake-empty" "$tmp/fake-ok"
    if HALMOS_BIN="$tmp/fake-empty" run_halmos >/dev/null 2>&1; then
        echo "[test-halmos] self-test: a pass printing \"No tests\" exited 0 — FAIL"; rm -rf "$tmp"; exit 1
    fi
    if ! HALMOS_BIN="$tmp/fake-ok" run_halmos >/dev/null 2>&1; then
        echo "[test-halmos] self-test: a passing run failed — FAIL"; rm -rf "$tmp"; exit 1
    fi
    rm -rf "$tmp"
    echo "[test-halmos] self-test: \"No tests\" fails the pass, a real pass stands — ok"
    exit 0
fi

# ── Environment checks ─────────────────────────────────────────────────────

if ! command -v halmos >/dev/null 2>&1; then
    echo "❌ halmos not found on PATH."
    echo "   Install with: pipx install halmos"
    exit 127
fi

if ! command -v z3 >/dev/null 2>&1; then
    echo "❌ z3 not found on PATH."
    echo "   Install with: brew install z3  (macOS)"
    exit 127
fi

echo "🔎 Using:"
echo "   $(command -v halmos) — $(halmos --version 2>&1 | head -1)"
echo "   $(command -v z3)     — $(z3 --version 2>&1 | head -1)"
echo ""

# ── Configuration ──────────────────────────────────────────────────────────
# Per-assertion timeout in ms. 600000 = 10 minutes.
: "${HALMOS_SOLVER_TIMEOUT_MS:=600000}"

CORE_ARGS=(
    --contract HalmosFigaroCore
    --solver z3
    --solver-timeout-assertion "$HALMOS_SOLVER_TIMEOUT_MS"
)

# ── Pass 1: nine fast properties, batched ───────────────────────────────────

echo "▶ Pass 1/6 — 9 batched FigaroCore properties (fast)"
echo ""

run_pass "Pass 1 (FigaroCore, batched)" \
    "${CORE_ARGS[@]}" \
    --match-test '(tokenConservation|contractSolvency|correctBondAmounts|orderStatusTransition|buyerDominance|runningTotal|reach_aCommitSucceeds|aHighSSignatureIsRefused|aBondAboveTheBalanceIsRefused)' \
    "$@"

echo ""
echo "▶ Pass 2/6 — check_resolutionPayouts (run in isolation)"
echo ""

# ── Pass 2: the one heavy property, in a fresh halmos process ──────────────

run_pass "Pass 2 (FigaroCore, check_resolutionPayouts)" \
    "${CORE_ARGS[@]}" \
    --function check_resolutionPayouts \
    "$@"

echo ""
echo "▶ Pass 3/6 — MembersRegistry: the state machine the designer-rewards Sybil bound rests on"
echo ""

# ── Pass 3: the stake mechanics the economic bound assumes ────────────────
#
# The Sybil price `deposit · N · T / P` is a PAPER claim. These prove it is a
# claim about THIS contract: solvency (the deposit is a stake, not a fee),
# no deposit recycling (or the `N` term vanishes), de-surfacing at request
# time (or the `T` term does), and that the counter reads exactly that gate
# (an unread gate prices nothing). What they do NOT prove is that the deposit
# is big enough — that stays paper work.

run_pass "Pass 3 (MembersRegistry)" \
    --contract HalmosMembersRegistry \
    --solver z3 \
    --solver-timeout-assertion "$HALMOS_SOLVER_TIMEOUT_MS" \
    "$@"

echo ""
echo "▶ Pass 4/6 — UsageCounter: the accrual ARITHMETIC on top of the (already proved) stake gate"
echo ""

# ── Pass 4: the route-blind accounting ────────────────────────
#
# Direct-path accrual never regresses; two uses leave the same state whichever
# route brought each (one tally, one counted set of sellers of processes); each
# seller of a process is one count; the period total is the sum of the tallies;
# every timestamp buckets into exactly its period
# window; a process's attribution is written once and never changes; seasoning is
# read at the count.
# The stake GATE itself is Pass 3's job (E-5) — not re-proved here.

run_pass "Pass 4 (UsageCounter)" \
    --contract HalmosUsageCounter \
    --solver z3 \
    --solver-timeout-assertion "$HALMOS_SOLVER_TIMEOUT_MS" \
    "$@"

echo ""
echo "▶ Pass 5/6 — RpgfMinter: the release rule"
echo ""

# ── Pass 5: the release rule ──────────────────────────────────────────────
#
# A release never exceeds what is left of the reserve, a period with no use
# releases nothing, and the release is the same for every non-zero total
# tally. The walk over 256 periods is held by the Foundry suite
# (test/rewards/RpgfMinterTest.t.sol), as the check says.

run_pass "Pass 5 (RpgfMinter)" \
    --contract HalmosRpgfMinter \
    --solver z3 \
    --solver-timeout-assertion "$HALMOS_SOLVER_TIMEOUT_MS" \
    "$@"

echo ""
echo "▶ Pass 6/6 — KeyRegistry: the stake machine designer-of-record eligibility reads"
echo ""

# ── Pass 6: the key registry's stake machine ──
#
# One source, deployed for clauses, registered agreements and process designs,
# so proved once. MembersRegistry's sibling on a key, returning its stake in
# one call: solvency under arbitrary interleavings, first-write-wins
# permanence, one-shot withdrawal, eligibility ends at withdraw with nothing
# restoring it, cross-key isolation. UsageCounter reads the withdrawn flag of
# the process designs' deployment when it counts a use and RpgfMinter._isDesigner
# reads it at the claim, so this state machine carries the designer half of
# the Sybil bound.

run_pass "Pass 6 (KeyRegistry)" \
    --contract HalmosKeyRegistry \
    --solver z3 \
    --solver-timeout-assertion "$HALMOS_SOLVER_TIMEOUT_MS" \
    "$@"

echo ""
if [ "${#FAILED_PASSES[@]}" -gt 0 ]; then
    echo "❌ ${#FAILED_PASSES[@]} pass(es) failed:"
    for name in "${FAILED_PASSES[@]}"; do
        echo "   - $name"
    done
    exit 1
fi
echo "✅ All 39 Halmos properties proved (10 FigaroCore + 9 MembersRegistry + 10 UsageCounter + 2 RpgfMinter + 8 KeyRegistry)."
