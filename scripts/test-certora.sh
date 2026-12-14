#!/bin/bash
# test-certora.sh — Reproducible Certora formal verification.
#
# Certora's prover is a paid cloud service. This script cannot run entirely
# offline — it requires:
#   1. `certora-cli` installed locally
#   2. `CERTORAKEY` env var set to a valid Certora API key
#
# The script runs each committed spec against Certora's cloud and reports
# per-spec outcome. Verification reports are returned as URLs.
#
# Specs currently committed (each spec's rule count is its own `rule` and
# `invariant` declarations):
#   certora/FigaroCore.spec             — FigaroCore state-machine invariants
#   certora/AttestationCoordinator.spec — role-gate + parametric Core-immutability
#   certora/TokenOpsVerification.spec   — FigaroCore token-flow invariants
#   certora/FigaroCoreSums.spec         — FigaroCore running total, open-order count, multi-order payouts
#   certora/FlorinToken.spec            — supply cap + minter registry
#   certora/BatchVerifierTokenOps.spec  — batch-path token-flow invariants
#   certora/BatchVerifierStateRoot.spec — the batch state root's unbroken chain
#   certora/RpgfMinter.spec             — RPGF payout conservation, no-double-claim,
#                                         eligibility + budget monotonicity
#   certora/RpgfMinterAuthor.spec       — `_isAuthor` reads the one registry its kind names
#   certora/SwapCoordinatorTokenOps.spec — the swap coordinator keeps no token across swapAndCommit
#
# Conf flag note:
#   Any spec whose rules pass symbolic `bytes` (dynamic-length) to a function
#   that computes `keccak256(bytes)` MUST set `"optimistic_hashing": true` in
#   its .conf. Without it, the prover aborts every reaching rule with
#   "Trying to hash a non-constant length array". Currently applied to
#   AttestationCoordinator.conf (content → keccak256(content) in
#   _verifyInclusion). Sound for rules that don't assert specific hash values.
#
# Prerequisites (one-time):
#   pip install certora-cli        # or: pipx install certora-cli
#   export CERTORAKEY=<key>        # from https://certora.com/signup
#
# Usage:
#   ./scripts/test-certora.sh                          # run all specs
#   ./scripts/test-certora.sh FigaroCore               # run only FigaroCore.conf
#   CERTORA_WAIT=1 ./scripts/test-certora.sh <spec>    # block until the cloud verdict
#   ./scripts/test-certora.sh --self-test              # prove the verdict reader on fixed lines
#
# Every named spec runs, whatever an earlier one returned; the script fails at the
# end when any spec failed, and names each one. A spec fails when certoraRun exits
# non-zero, or when a rule result line in its output reports a failure that the
# exit code might not carry.
#
# How certora-cli 8.8.1 prints a rule's result, read from probe jobs whose answer
# is known (`satisfy true`, `satisfy false`, an assert a run reaches):
#   - an assert rule that holds:      `Result for R: R: SUCCESS`
#   - an assert rule that is violated: `Result for R: R: FAIL: <message>`, with
#     "Prover found violations" and a non-zero exit;
#   - a satisfy that IS MET:          `Result for R: R: Satisfy_<name>: FAIL: <condition>`,
#     with "Not violated (sat)" and a witness in the results table, and the job
#     ends with "No errors found by Prover!" and exit 0. This line names the
#     prover's internal check of the negated condition, which a witness fails;
#     it is not a failure of the rule;
#   - a satisfy that is NOT met:      `Result for R: R: Satisfy_<name>: SANITY_FAIL`,
#     with "Violated (unsat)" in the table, "Prover found violations" and a
#     non-zero exit.
# So a result line fails the spec when it is not SUCCESS and is not a met
# satisfy's `Satisfy_<name>: FAIL` line: an assert's FAIL, any SANITY_FAIL (an
# unmet satisfy, or a rule whose sanity check found it vacuous), a TIMEOUT or an
# ERROR. A satisfy's FAIL line is never read as an unmet satisfy.
#
# certora-cli 8.21.0 prints one result line for a parametric rule, naming one
# function it was checked against. A violation on another function shows in the
# list after "Prover found violations" (`[rule] <name>:`) and in the non-zero
# exit, which fails the spec here; `scripts/test-certora-mutants.sh` reads that
# list to name the rule.
#
# Exit codes:
#   0  — all invocations dispatched successfully (cloud verification may still be
#        pending; with CERTORA_WAIT=1, 0 means every assert rule held and every
#        satisfy was met)
#   >0 — a spec invocation failed locally, the environment is misconfigured, or
#        (with CERTORA_WAIT=1) the prover reported a failed rule

set -e

# The rule result lines in one spec's output that report a failure, one per line.
# Empty when every result is SUCCESS or a met satisfy.
certora_failed_results() {
    grep -E '^Result for [^:]+: ' "$1" \
        | grep -vE ': SUCCESS$' \
        | grep -vE ': Satisfy_[^:]*: FAIL(: |$)' || true
}

if [ "${1:-}" = "--self-test" ]; then
    tmp=$(mktemp -d)
    # Lines as certora-cli 8.8.1 printed them, each from a job whose answer is known.
    printf '%s\n' \
        'Result for nonBuyerCannotAttestAsBuyer: nonBuyerCannotAttestAsBuyer: SUCCESS' \
        'Result for successfulBuyerAttestationIsReachable: successfulBuyerAttestationIsReachable: Satisfy_lastReverted_(AttestationCoordinator_spec_104_5): FAIL: !(lastReverted)' \
        'Result for dTrivial: dTrivial: Satisfy_true_(DiagAC_spec_6_5): FAIL: true' \
        'Result for orderStatusTransitionsAreValid: orderStatusTransitionsAreValid: commit((bytes32,address)): SUCCESS' \
        'No errors found by Prover!' > "$tmp/clean"
    printf '%s\n' \
        'Result for dImpossible: dImpossible: Satisfy_false_(DiagAC_spec_9_5): SANITY_FAIL' > "$tmp/unmet-satisfy"
    printf '%s\n' \
        'Result for theReleaseReadsNoAmountOfUse: theReleaseReadsNoAmountOfUse: FAIL: the second run read the first total' > "$tmp/violated"
    printf '%s\n' \
        'Result for attestationCannotChangeOrderStatus: attestationCannotChangeOrderStatus: attestAsSeller((bytes32,address)): FAIL: No AttestationCoordinator function can change FigaroCore order status' > "$tmp/violated-parametric"
    printf '%s\n' \
        'Result for noDoubleCommit: noDoubleCommit: SANITY_FAIL' > "$tmp/vacuous"
    for f in unmet-satisfy violated violated-parametric vacuous; do
        if [ -z "$(certora_failed_results "$tmp/$f")" ]; then
            echo "[test-certora] self-test: the $f output was read as passing — FAIL"; rm -rf "$tmp"; exit 1
        fi
    done
    if [ -n "$(certora_failed_results "$tmp/clean")" ]; then
        echo "[test-certora] self-test: SUCCESS lines and met satisfies were read as failing — FAIL"; rm -rf "$tmp"; exit 1
    fi
    rm -rf "$tmp"
    echo "[test-certora] self-test: an unmet satisfy, a violated assert and a vacuous rule fail the spec; SUCCESS and a met satisfy stand — ok"
    exit 0
fi

bash "$(dirname "$0")/bench-stamp.sh" "$0"

# The repo's .env carries an empty `CERTORAKEY=` on purpose (the key is supplied
# inline at run time, never stored). A shell that sources .env after the env
# file holding the key blanks it; say so while the key is still inherited.
env_file="$(cd "$(dirname "$0")/.." && pwd)/.env"
if [ -n "${CERTORAKEY:-}" ] && [ -f "$env_file" ] && grep -qE '^[[:space:]]*(export[[:space:]]+)?CERTORAKEY=[[:space:]]*$' "$env_file"; then
    echo "⚠️  $env_file holds an empty CERTORAKEY= while this shell inherits a key:"
    echo "   sourcing .env in this shell blanks the key; source the env file that holds it alone."
fi

if ! command -v certoraRun >/dev/null 2>&1; then
    echo "❌ certoraRun not found on PATH."
    echo "   Install: pip install certora-cli   (or: pipx install certora-cli)"
    exit 127
fi

if [ -z "${CERTORAKEY:-}" ]; then
    echo "❌ CERTORAKEY env var not set."
    echo "   Get a key from https://certora.com/signup"
    echo "   Then: export CERTORAKEY=<key>"
    exit 127
fi

# Which layers this change re-runs (handover § "The baseline commit"): a change
# whose stripped code is equal to the baseline's needs the quick layers only.
# FIGARO_GATE_LAYERS, when set, names a file that defines gate_layers, read from the checkout root.
( cd "$(dirname "$0")/.." && [ -n "${FIGARO_GATE_LAYERS:-}" ] && [ -f "$FIGARO_GATE_LAYERS" ] && source "$FIGARO_GATE_LAYERS" && gate_layers ) || true
echo ""

echo "🔎 Using: $(command -v certoraRun)"
certoraRun --version 2>&1 | head -1
echo ""

# Token-ops inventory gate: every ERC20 transfer call site and Permit2 pull in src/ must be
# tracked. Runs before any cloud dispatch so a stale inventory fails fast.
if [ -x "./scripts/lint-token-ops.sh" ]; then
    ./scripts/lint-token-ops.sh || exit $?
    echo ""
else
    echo "❌ Token-ops inventory gate cannot run: scripts/lint-token-ops.sh is not in this tree." >&2
    exit 1
fi

# Default spec list; callers can override by passing spec basenames as args
# (e.g. ./scripts/test-certora.sh FigaroCore).
if [ "$#" -gt 0 ]; then
    SPECS=("$@")
else
    SPECS=(FigaroCore FigaroCoreSums AttestationCoordinator TokenOpsVerification FlorinToken BatchVerifierTokenOps BatchVerifierStateRoot RpgfMinter RpgfMinterAuthor SwapCoordinatorTokenOps)
fi

# Every named spec has its configuration before any is dispatched: a spec that
# cannot run is a failure, never a skip.
for spec in "${SPECS[@]}"; do
    if [ ! -f "certora/${spec}.conf" ]; then
        echo "❌ $spec — certora/${spec}.conf not found"
        exit 1
    fi
done

FAILED=()
out_dir=$(mktemp -d)
for spec in "${SPECS[@]}"; do
    conf="certora/${spec}.conf"
    out="$out_dir/${spec}.out"
    echo "▶ Dispatching $spec ($conf)"
    set +e
    certoraRun "$conf" --disable_local_typechecking ${CERTORA_WAIT:+--wait_for_results all} 2>&1 | tee "$out"
    rc=${PIPESTATUS[0]}
    set -e
    bad="$(certora_failed_results "$out")"
    if [ "$rc" -ne 0 ]; then
        FAILED+=("$spec (certoraRun exited $rc)")
    elif [ -n "$bad" ]; then
        FAILED+=("$spec (a rule result reports a failure)")
        echo "❌ $spec: these rule results report a failure:"
        printf '%s\n' "$bad"
    fi
    echo ""
done
rm -rf "$out_dir"

if [ "${#FAILED[@]}" -gt 0 ]; then
    echo "❌ ${#FAILED[@]} of ${#SPECS[@]} Certora specs failed:"
    printf '   %s\n' "${FAILED[@]}"
    exit 1
fi

echo "✅ All requested Certora specs dispatched. Check the Prover URLs above for results."
