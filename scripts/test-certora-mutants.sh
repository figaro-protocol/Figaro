#!/usr/bin/env bash
# test-certora-mutants.sh — the mutation check of the two batch specs.
#
# A rule that passes proves something only if it can fail. This script changes
# `src/core/verifier/FigaroBatchVerifier.sol` in one place at a time, in a copy
# of the sources, runs the spec that should notice, and requires that exactly
# the rules named for that mutant fail and that every other rule of the spec
# holds. Seven mutants; between them each of the three rules of
# `certora/BatchVerifierStateRoot.spec` and each of the four rules of
# `certora/BatchVerifierTokenOps.spec` fails at least once.
#
#   root-1  settleBatch without the previous-root check   settleBatchChainsTheRoot
#   root-2  settleBatch without `stateRoot = pv.newRoot`   settleBatchChainsTheRoot
#   root-3  settleBatch counting two batches               settleBatchCountsOneBatch
#   root-4  an added external function that writes the root onlySettleBatchMovesTheRoot
#   ops-1   the gross deposit pulled in place of the net   rules 1, 2 and 4
#   ops-2   one pass, each payout before a later pull      noPayoutWaitsOnAPull alone
#   ops-3   each payout sent in the first position's token all four rules
#
# The working tree is never changed: each mutant is made in a temporary copy of
# `src/`, `certora/` and the OpenZeppelin sources the confs name. A mutant whose
# text is not found exactly once in the contract fails the script before any
# job is sent, so a change to the contract cannot turn a mutant into a no-op.
#
# Certora's prover is a cloud service: this needs `certora-cli` and `CERTORAKEY`,
# as `scripts/test-certora.sh` does, and it never runs in CI. Each mutant is one
# job of some minutes.
#
# Usage:
#   ./scripts/test-certora-mutants.sh            # all seven
#   ./scripts/test-certora-mutants.sh root-3     # the named mutants only
#   ./scripts/test-certora-mutants.sh --make-only # make every mutant and send no job (needs no key)
#
# Exit codes: 0 when every mutant run failed exactly its rules; 1 otherwise;
# 127 when the tool or the key is missing.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT" || exit 1
bash "$ROOT/scripts/bench-stamp.sh" "$0"
# shellcheck source=bench-common.sh
source "$ROOT/scripts/bench-common.sh"

MAKE_ONLY=0
if [ "${1:-}" = "--make-only" ]; then MAKE_ONLY=1; shift; fi

if [ "$MAKE_ONLY" = "0" ]; then need_certora; fi

CONTRACT="src/core/verifier/FigaroBatchVerifier.sol"
ALL=(root-1 root-2 root-3 root-4 ops-1 ops-2 ops-3)
if [ "$#" -gt 0 ]; then MUTANTS=("$@"); else MUTANTS=("${ALL[@]}"); fi

spec_of() {
    case "$1" in
        root-*) echo "BatchVerifierStateRoot" ;;
        ops-*) echo "BatchVerifierTokenOps" ;;
        *) return 1 ;;
    esac
}

# The rules each mutant must fail, sorted, one per line.
expected_of() {
    case "$1" in
        root-1|root-2) echo "settleBatchChainsTheRoot" ;;
        root-3) echo "settleBatchCountsOneBatch" ;;
        root-4) echo "onlySettleBatchMovesTheRoot" ;;
        ops-1) printf '%s\n' eachUserMovesByItsNetPosition noPayoutWaitsOnAPull verifierMovesByTheBatchNetInEachToken ;;
        ops-2) echo "noPayoutWaitsOnAPull" ;;
        ops-3) printf '%s\n' eachUserMovesByItsNetPosition noOtherBalanceMoves noPayoutWaitsOnAPull verifierMovesByTheBatchNetInEachToken ;;
        *) return 1 ;;
    esac
}

# Writes the mutant of the contract at $2 in place. The text it replaces must
# stand in the contract exactly once.
mutate() {
    python3 - "$1" "$2" "$ROOT/scripts" <<'PY'
import sys
mutant, path = sys.argv[1], sys.argv[2]
sys.path.insert(0, sys.argv[3])
sys.dont_write_bytecode = True
from replace_once import replace_once
src = open(path).read()
PULL = "if (p.deposit > p.payout) _pullExact(IERC20(p.token), p.user, p.deposit - p.payout);"
TWO_PASSES = """        for (uint256 i = 0; i < positions.length; i++) {
            NetPosition calldata p = positions[i];
            """ + PULL + """
        }
        for (uint256 i = 0; i < positions.length; i++) {
            NetPosition calldata p = positions[i];
            if (p.payout > p.deposit) {"""
ONE_PASS = """        for (uint256 i = 0; i < positions.length; i++) {
            NetPosition calldata p = positions[i];
            """ + PULL + """
            if (p.payout > p.deposit) {"""
STEP = "    function _executePositions(NetPosition[] calldata positions) internal {"
edits = {
    "root-1": ("""        if (pv.prevRoot != stateRoot) {
            revert StateRootMismatch(stateRoot, pv.prevRoot);
        }
""", ""),
    "root-2": ("        stateRoot = pv.newRoot;\n", ""),
    "root-3": ("        uint64 newBatchId = ++batchCount;", "        batchCount += 2;\n        uint64 newBatchId = batchCount;"),
    "root-4": (STEP, "    function mutantWritesTheRoot(bytes32 root) external {\n        stateRoot = root;\n    }\n\n" + STEP),
    "ops-1": (PULL, "if (p.deposit > p.payout) _pullExact(IERC20(p.token), p.user, p.deposit);"),
    "ops-2": (TWO_PASSES, ONE_PASS),
    "ops-3": ("IERC20(p.token).safeTransfer(p.user, net);", "IERC20(positions[0].token).safeTransfer(p.user, net);"),
}
if mutant not in edits:
    sys.exit(f"unknown mutant {mutant}")
old, new = edits[mutant]
try:
    mutated = replace_once(src, old, new)
except ValueError as e:
    sys.exit(f"mutant {mutant}: {e}")
open(path, "w").write(mutated)
PY
}

# The names of the rules a run reports as failed, sorted, one per line, read
# from two places in the tool's output. The result lines that report a failure
# (certora_failed_results, the reading `scripts/test-certora.sh` states in its
# header). And the list the tool prints
# after "Prover found violations", one `[rule] <name>:` line for each violated
# rule: certora-cli 8.21.0 prints one result line for a parametric rule, naming
# one function it was checked against, so a violation on another function shows
# only in that list.
failed_rules() {
    {
        certora_failed_results "$1" | sed -E 's/^Result for ([^:]+): .*/\1/'
        sed -n '/Prover found violations/,$p' "$1" \
            | sed -nE 's/^\[rule\] ([^:]+):.*/\1/p'
    } | sort -u
}

# Every mutant is made once before any job is sent: a mutant that no longer
# applies stops the script here.
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
for m in "${MUTANTS[@]}"; do
    spec_of "$m" >/dev/null || { echo "❌ unknown mutant: $m (known: ${ALL[*]})"; exit 1; }
    dir="$WORK/$m"
    mkdir -p "$dir/lib/openzeppelin-contracts"
    cp -R "$ROOT/src" "$dir/src"
    cp -R "$ROOT/certora" "$dir/certora"
    # The verifier's harness is test/helpers/VerifierSteps.sol with one view added.
    mkdir -p "$dir/test"
    cp -R "$ROOT/test/helpers" "$dir/test/helpers"
    cp -R "$ROOT/lib/openzeppelin-contracts/contracts" "$dir/lib/openzeppelin-contracts/contracts"
    # Every file a harness imports from the repository stands in the mutant's
    # tree: without one the tool compiles nothing and the run reports no rule.
    # Checked here so that --make-only shows it, with no job sent.
    for imported in $(sed -nE 's/^import .*"((src|test|certora)\/[^"]+)";$/\1/p' "$dir"/certora/harness/*.sol | sort -u); do
        [ -f "$dir/$imported" ] || { echo "❌ $m: a harness imports $imported, which the mutant's tree does not hold"; exit 1; }
    done
    mutate "$m" "$dir/$CONTRACT" || { echo "❌ $m could not be made"; exit 1; }
    if cmp -s "$ROOT/$CONTRACT" "$dir/$CONTRACT"; then
        echo "❌ $m left the contract unchanged"; exit 1
    fi
done
echo "[certora-mutants] ${#MUTANTS[@]} mutant(s) made from $CONTRACT"
if [ "$MAKE_ONLY" = "1" ]; then
    for m in "${MUTANTS[@]}"; do
        echo "── $m"
        diff "$ROOT/$CONTRACT" "$WORK/$m/$CONTRACT" || true
    done
    exit 0
fi
echo ""

BAD=()
for m in "${MUTANTS[@]}"; do
    spec="$(spec_of "$m")"
    out="$WORK/$m.out"
    echo "▶ $m against $spec"
    ( cd "$WORK/$m" && certoraRun "certora/${spec}.conf" --disable_local_typechecking --wait_for_results all --msg "mutant $m of FigaroBatchVerifier" ) > "$out" 2>&1
    rc=$?
    grep -E '^Result for |https://prover\.certora\.com/|Prover found violations|No errors found' "$out" || true
    if ! grep -qE '^Result for [^:]+: ' "$out"; then
        echo "❌ $m: the job gave no rule result (certoraRun exited $rc); its output:"
        tail -30 "$out"
        BAD+=("$m (no result)")
        echo ""
        continue
    fi
    got="$(failed_rules "$out")"
    want="$(expected_of "$m" | sort -u)"
    if [ "$got" = "$want" ]; then
        echo "✓ $m: failed exactly $(echo "$want" | tr '\n' ' ')"
    else
        echo "❌ $m: expected the failing rules [$(echo "$want" | tr '\n' ' ')], got [$(echo "$got" | tr '\n' ' ')]"
        BAD+=("$m")
    fi
    echo ""
done

if [ "${#BAD[@]}" -gt 0 ]; then
    echo "❌ ${#BAD[@]} of ${#MUTANTS[@]} mutant runs did not fail exactly their rules: ${BAD[*]}"
    exit 1
fi
echo "✅ each of the ${#MUTANTS[@]} mutants failed exactly its rules"
