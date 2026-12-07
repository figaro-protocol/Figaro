#!/bin/bash
# lint-chain-gas.sh — Gate: the per-order gas constants in
# sdk/src/gasCeilings.ts (the canonical TS home; the frontend's
# chainGasCeilings.ts is a re-export) must byte-match the Foundry
# anchor constants in test/core/kernel/GasCeilingTest.t.sol.
#
# Source of truth is the Foundry test — that's where the empirical
# measurement happens (binary-search of max orders that fit in 30M
# gas). The TS module reads those constants to derive chain-aware
# per-process and per-block ceilings; the lint asserts both copies
# stay locked.
#
# Without this gate, a per-order regression caught only by the Foundry
# test would never make its way into the TS publish-time check, and
# the runtime would silently accept process designs that can't resolve
# atomically on the target chain.
#
# Exit codes:
#   0 — both copies agree
#   1 — at least one constant diverges
#   2 — tooling error (file missing, regex failed to match)

#
#   bash scripts/lint-chain-gas.sh              — the tree, from the repository's root
#   bash scripts/lint-chain-gas.sh --self-test  — prove it fires and stays quiet

set -u

if [ "${1:-}" = "--self-test" ]; then
    self="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
    root="$(cd "$(dirname "$0")/.." && pwd)"
    tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT; fail=0
    for f in sdk/src/gasCeilings.ts test/core/kernel/GasCeilingTest.t.sol prover/sequencer/src/gas.rs \
             test/core/verifier/BatchGasCeilingTest.t.sol test/core/verifier/FigaroBatchVerifierTest.t.sol; do
        mkdir -p "$tmp/$(dirname "$f")" && cp "$root/$f" "$tmp/$f"
    done
    if (cd "$tmp" && bash "$self") >/dev/null 2>&1; then echo "[chain-gas] self-test: quiet on a copy of the tree's five files — ok"; else echo "[chain-gas] self-test: fired on a copy of the tree — FAIL"; fail=1; fi
    sed -E 's/(RESOLVE_GAS_PER_ORDER[[:space:]]*=[[:space:]]*)[0-9_]+/\11/' "$tmp/sdk/src/gasCeilings.ts" > "$tmp/t" && mv "$tmp/t" "$tmp/sdk/src/gasCeilings.ts"
    if ! (cd "$tmp" && bash "$self") >/dev/null 2>&1; then echo "[chain-gas] self-test: fires when the SDK's constant leaves the Foundry anchor — ok"; else echo "[chain-gas] self-test: quiet on a diverged constant — FAIL"; fail=1; fi
    cp "$root/sdk/src/gasCeilings.ts" "$tmp/sdk/src/gasCeilings.ts"
    sed -E 's/(SETTLE_GAS_PER_USE: u64[[:space:]]*=[[:space:]]*)[0-9_]+/\11/' "$tmp/prover/sequencer/src/gas.rs" > "$tmp/t" && mv "$tmp/t" "$tmp/prover/sequencer/src/gas.rs"
    if ! (cd "$tmp" && bash "$self") >/dev/null 2>&1; then echo "[chain-gas] self-test: fires when the relay's constant leaves the Foundry anchor — ok"; else echo "[chain-gas] self-test: quiet on a diverged relay constant — FAIL"; fail=1; fi
    exit $fail
fi

failures=()

TS_FILE="sdk/src/gasCeilings.ts"
SOL_FILE="test/core/kernel/GasCeilingTest.t.sol"
# The batch path's pair: the relay's settle-cost constants (Rust) must
# byte-match the Foundry anchors measured in BatchGasCeilingTest.
RS_FILE="prover/sequencer/src/gas.rs"
BATCH_SOL_FILE="test/core/verifier/BatchGasCeilingTest.t.sol"

if [ ! -f "$TS_FILE" ]; then
    echo "[chain-gas] TS module not found: $TS_FILE" >&2
    exit 2
fi
if [ ! -f "$SOL_FILE" ]; then
    echo "[chain-gas] Foundry test not found: $SOL_FILE" >&2
    exit 2
fi

# extract <file> <const_name> — pulls the underscored integer literal
# `<const> = 14_000n` (TS) or `<const> = 14_000;` (Solidity).
extract() {
    local file="$1" name="$2"
    grep -oE "${name}[[:space:]]*=[[:space:]]*[0-9_]+" "$file" \
        | head -1 \
        | grep -oE '[0-9_]+$' \
        | tr -d '_'
}

declare -a failures
check() {
    local name="$1"
    local ts_val sol_val
    ts_val=$(extract "$TS_FILE" "$name")
    sol_val=$(extract "$SOL_FILE" "$name")
    if [ -z "$ts_val" ]; then
        failures+=("$TS_FILE: $name not found")
        return
    fi
    if [ -z "$sol_val" ]; then
        failures+=("$SOL_FILE: $name not found")
        return
    fi
    if [ "$ts_val" != "$sol_val" ]; then
        failures+=("$name diverges: TS=$ts_val, Solidity=$sol_val")
    fi
}

check "RESOLVE_GAS_PER_ORDER"
check "COMMIT_GAS_PER_ORDER"
check "RESOLVE_FIXED_OVERHEAD"
check "TRANSACTION_GAS_CAP"
check "RESOLVE_MEMORY_WORDS_PER_ORDER"
check "RESOLVE_MEMORY_QUADRATIC_DIVISOR"

# Rust (`const NAME: u64 = 60_000;`) against the batch Foundry anchors.
check_batch() {
    local name="$1"
    local rs_val sol_val
    rs_val=$(grep -oE "${name}: u64[[:space:]]*=[[:space:]]*[0-9_]+" "$RS_FILE" | head -1 | grep -oE '[0-9_]+$' | tr -d '_')
    sol_val=$(extract "$BATCH_SOL_FILE" "$name")
    if [ -z "$rs_val" ]; then failures+=("$RS_FILE: $name not found"); return; fi
    if [ -z "$sol_val" ]; then failures+=("$BATCH_SOL_FILE: $name not found"); return; fi
    if [ "$rs_val" != "$sol_val" ]; then failures+=("$name diverges: Rust=$rs_val, Solidity=$sol_val"); fi
}
BATCH_ANCHORS="SETTLE_GAS_PER_POSITION SETTLE_GAS_PER_ATTESTATION SETTLE_GAS_PER_USE SETTLE_FIXED_EXEC_GAS SETTLE_PROOF_VERIFY_GAS SETTLE_GAS_PER_STREAM_WORD SETTLE_STREAM_QUADRATIC_DIVISOR SETTLE_GAS_PER_STREAM_COMMIT SETTLE_GAS_PER_STREAM_RESOLVED_ORDER SETTLE_GAS_PER_STREAM_RESOLUTION SETTLE_GAS_PER_STREAM_CLAIM SETTLE_GAS_PER_STREAM_WALLET_CODE_CHECK SETTLE_GAS_PER_STREAM_WALLET_CODE_ATTESTATION"
if [ ! -f "$RS_FILE" ] || [ ! -f "$BATCH_SOL_FILE" ]; then
    failures+=("batch pair missing: $RS_FILE / $BATCH_SOL_FILE")
else
    for name in $BATCH_ANCHORS; do
        check_batch "$name"
    done
fi

# The share of a block's gas a plan may use is stated twice, once by the relay
# (Rust) and once by the SDK (TypeScript). The two must agree, or the relay
# plans a batch the SDK's ceiling would refuse, or the reverse.
rs_headroom=$(grep -oE "^pub const GAS_HEADROOM_PCT: u64[[:space:]]*=[[:space:]]*[0-9_]+" "$RS_FILE" 2>/dev/null | grep -oE '[0-9_]+$' | tr -d '_')
ts_headroom=$(grep -oE "^const GAS_HEADROOM_PCT[[:space:]]*=[[:space:]]*[0-9_]+" "$TS_FILE" | grep -oE '[0-9_]+$' | tr -d '_')
if [ -z "$rs_headroom" ]; then failures+=("$RS_FILE: GAS_HEADROOM_PCT not found");
elif [ -z "$ts_headroom" ]; then failures+=("$TS_FILE: GAS_HEADROOM_PCT not found");
elif [ "$rs_headroom" != "$ts_headroom" ]; then failures+=("GAS_HEADROOM_PCT diverges: Rust=$rs_headroom, TypeScript=$ts_headroom"); fi

# The verifier's own test restates four of the plan's terms, to assert that
# the relay's plan is at or above the lowest gas that lands a batch. They
# must byte-match the relay's too, or that assertion reads a stale plan.
PLAN_SOL_FILE="test/core/verifier/FigaroBatchVerifierTest.t.sol"
if [ ! -f "$PLAN_SOL_FILE" ]; then
    failures+=("plan restatement missing: $PLAN_SOL_FILE")
else
    for name in SETTLE_GAS_PER_POSITION SETTLE_GAS_PER_ATTESTATION SETTLE_GAS_PER_USE SETTLE_FIXED_EXEC_GAS; do
        rs_val=$(grep -oE "${name}: u64[[:space:]]*=[[:space:]]*[0-9_]+" "$RS_FILE" | head -1 | grep -oE '[0-9_]+$' | tr -d '_')
        sol_val=$(extract "$PLAN_SOL_FILE" "PLAN_${name#SETTLE_}")
        if [ -z "$sol_val" ]; then failures+=("$PLAN_SOL_FILE: PLAN_${name#SETTLE_} not found"); continue; fi
        if [ "$rs_val" != "$sol_val" ]; then failures+=("$name diverges: Rust=$rs_val, $PLAN_SOL_FILE=$sol_val"); fi
    done
fi

if [ ${#failures[@]} -eq 0 ]; then
    echo "[chain-gas] in sync (RESOLVE_GAS_PER_ORDER + COMMIT_GAS_PER_ORDER + RESOLVE_FIXED_OVERHEAD + TRANSACTION_GAS_CAP + RESOLVE_MEMORY_WORDS_PER_ORDER + RESOLVE_MEMORY_QUADRATIC_DIVISOR; the $(printf '%s\n' $BATCH_ANCHORS | wc -l | tr -d ' ') SETTLE_* batch anchors, Rust = Foundry)"
    exit 0
fi

echo "[chain-gas] drift between TS and Foundry per-order constants:" >&2
for f in "${failures[@]}"; do
    echo "   $f" >&2
done
echo "" >&2
echo "If the Foundry assertion has tightened (real cost regression), bump both" >&2
echo "constants in lockstep. If the TS is wrong, just update the TS." >&2
exit 1
