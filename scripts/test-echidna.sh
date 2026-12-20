#!/bin/bash
# test-echidna.sh — Reproducible Echidna property-based fuzzing.
#
# Runs one harness:
#   FigaroCore (src/echidna/EchidnaFuzzer.sol) — 8 invariants
#        echidna_solvency                  echidna_token_conservation
#        echidna_active_count_consistent   echidna_buyer_dominance
#        echidna_cumulative_accounting     echidna_atomic_resolution
#        echidna_state_monotonicity        echidna_valid_calls_land
#
# At 50,000 test limit, seqLen 30, 300s wall-clock timeout, property mode.
#
# Success: every property prints `passing!` and no counterexample is shown.
# Any other end is a failure to investigate, never a variant of success.
#
# Echidna is a random fuzzer, so call counts vary between runs. The 50,000
# testLimit is the reproducibility anchor, not raw call count.
#
# Prerequisites (one-time):
#   brew install echidna           # macOS
#   # or: https://github.com/crytic/echidna/releases
#
# Usage:
#   ./scripts/test-echidna.sh
#
# Extra CLI args are forwarded to echidna.
#
# Exit codes:
#   0  — all properties held across the configured fuzz budget
#   >0 — at least one property found a counterexample OR environment is misconfigured

set -e
bash "$(dirname "$0")/bench-stamp.sh" "$0"

if ! command -v echidna >/dev/null 2>&1; then
    echo "❌ echidna not found on PATH."
    echo "   Install: brew install echidna"
    echo "   Or download: https://github.com/crytic/echidna/releases"
    exit 127
fi

echo "🔎 Using: $(command -v echidna)"
echidna --version 2>&1 | head -1
echo ""

# Echidna invokes `crytic-compile` under the hood, which reads foundry.toml
# when --crytic-args specifies the Foundry backend. The `cryticArgs` field in
# echidna.yaml points at the forge `out/` directory.
echo "── FigaroCore (EchidnaFuzzer) ──"
echidna . \
    --contract EchidnaFuzzer \
    --config echidna.yaml \
    "$@"

echo ""
echo "✅ Echidna completed. Review output above for per-property results."
