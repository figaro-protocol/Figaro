#!/bin/bash
# lint-chain-gas.sh — Gate: the per-order gas constants in
# sdk/src/gasCeilings.ts (the canonical TS home, which the frontend
# imports) must byte-match the Foundry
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
             test/core/verifier/BatchGasCeilingTest.t.sol; do
        mkdir -p "$tmp/$(dirname "$f")" && cp "$root/$f" "$tmp/$f"
    done
    if (cd "$tmp" && bash "$self") >/dev/null 2>&1; then echo "[chain-gas] self-test: quiet on a copy of the tree's four files — ok"; else echo "[chain-gas] self-test: fired on a copy of the tree — FAIL"; fail=1; fi
    for c in RESOLVE_GAS_PER_ORDER COMMIT_GAS_PER_ORDER; do
        sed -E "s/(${c}[[:space:]]*=[[:space:]]*)[0-9_]+/\\11/" "$root/sdk/src/gasCeilings.ts" > "$tmp/sdk/src/gasCeilings.ts"
        if ! (cd "$tmp" && bash "$self") >/dev/null 2>&1; then echo "[chain-gas] self-test: fires when the SDK's $c leaves the Foundry anchor — ok"; else echo "[chain-gas] self-test: quiet on a diverged $c — FAIL"; fail=1; fi
    done
    cp "$root/sdk/src/gasCeilings.ts" "$tmp/sdk/src/gasCeilings.ts"
    sed -E 's/(SETTLE_GAS_PER_POSITION: u64[[:space:]]*=[[:space:]]*)[0-9_]+/\11/' "$tmp/prover/sequencer/src/gas.rs" > "$tmp/t" && mv "$tmp/t" "$tmp/prover/sequencer/src/gas.rs"
    if ! (cd "$tmp" && bash "$self") >/dev/null 2>&1; then echo "[chain-gas] self-test: fires when the relay's constant leaves the Foundry anchor — ok"; else echo "[chain-gas] self-test: quiet on a diverged relay constant — FAIL"; fail=1; fi
    exit $fail
fi

declare -a failures=()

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

# extract <file> <pattern> — the integer after `<pattern> = ` at the first
# match in <file>, its underscores removed: `NAME = 14_000n` (TypeScript),
# `NAME = 14_000;` (Solidity), `NAME: u64 = 60_000;` (Rust). Nothing when the
# file or the constant is missing.
extract() {
    grep -oE "$2[[:space:]]*=[[:space:]]*[0-9_]+" "$1" 2>/dev/null \
        | head -1 \
        | grep -oE '[0-9_]+$' \
        | tr -d '_'
}

# check <name> <file a> <pattern a> <label a> <file b> <pattern b> <label b>
# — records a failure when either side is missing or the two differ.
check() {
    local name="$1" a b
    a=$(extract "$2" "$3")
    b=$(extract "$5" "$6")
    if [ -z "$a" ]; then failures+=("$2: $name not found"); return; fi
    if [ -z "$b" ]; then failures+=("$5: $name not found"); return; fi
    if [ "$a" != "$b" ]; then failures+=("$name diverges: $4=$a, $7=$b"); fi
}

ANCHORS="RESOLVE_GAS_PER_ORDER COMMIT_GAS_PER_ORDER RESOLVE_FIXED_OVERHEAD TRANSACTION_GAS_CAP RESOLVE_MEMORY_WORDS_PER_ORDER RESOLVE_MEMORY_QUADRATIC_DIVISOR"
for name in $ANCHORS; do
    check "$name" "$TS_FILE" "$name" TS "$SOL_FILE" "$name" Solidity
done

# Rust (`const NAME: u64 = 60_000;`) against the batch Foundry anchors.
BATCH_ANCHORS="SETTLE_GAS_PER_POSITION SETTLE_GAS_PER_ATTESTATION SETTLE_FIXED_EXEC_GAS SETTLE_PROOF_VERIFY_GAS SETTLE_GAS_PER_STREAM_WORD SETTLE_STREAM_QUADRATIC_DIVISOR SETTLE_GAS_PER_STREAM_COMMIT SETTLE_GAS_PER_STREAM_RESOLVED_ORDER SETTLE_GAS_PER_STREAM_RESOLUTION SETTLE_GAS_PER_STREAM_WALLET_CODE_CHECK SETTLE_GAS_PER_STREAM_WALLET_CODE_ATTESTATION"
if [ ! -f "$RS_FILE" ] || [ ! -f "$BATCH_SOL_FILE" ]; then
    failures+=("batch pair missing: $RS_FILE / $BATCH_SOL_FILE")
else
    for name in $BATCH_ANCHORS; do
        check "$name" "$RS_FILE" "$name: u64" Rust "$BATCH_SOL_FILE" "$name" Solidity
    done
fi

# The share of a block's gas a plan may use is stated twice, once by the relay
# (Rust) and once by the SDK (TypeScript). The two must agree, or the relay
# plans a batch the SDK's ceiling would refuse, or the reverse.
check GAS_HEADROOM_PCT "$RS_FILE" "^pub const GAS_HEADROOM_PCT: u64" Rust "$TS_FILE" "^const GAS_HEADROOM_PCT" TypeScript

if [ ${#failures[@]} -eq 0 ]; then
    echo "[chain-gas] in sync (${ANCHORS// / + }; the $(printf '%s\n' $BATCH_ANCHORS | wc -l | tr -d ' ') SETTLE_* batch anchors, Rust = Foundry)"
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
