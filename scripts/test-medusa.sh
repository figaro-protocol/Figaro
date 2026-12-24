#!/bin/bash
# test-medusa.sh — Coverage-guided fuzzing with Medusa over the Echidna harness.
#
# Runs the same harness and the same properties as scripts/test-echidna.sh:
#   FigaroCore (src/echidna/EchidnaFuzzer.sol) — 8 invariants
#        echidna_solvency                  echidna_token_conservation
#        echidna_active_count_consistent   echidna_buyer_dominance
#        echidna_cumulative_accounting     echidna_atomic_resolution
#        echidna_state_monotonicity        echidna_valid_calls_land
#
# medusa.json mirrors echidna.yaml: property mode on the `echidna_` prefix,
# sequences of 30 calls, deployer 0x30000, senders 0x10000/0x20000/0x30000,
# the HEVM cheatcodes the harness signs with (sign, addr, prank). Medusa runs
# by wall clock: 900s (medusa.json).
# Coverage reports (HTML and LCOV) land in medusa/corpus/coverage/.
#
# Prerequisites (one-time):
#   go install "github.com/crytic/medusa@$(scripts/tool-version.sh medusa)"   # the release tool-versions states
#   # crytic-compile (pip) is the compilation platform, as for Echidna
#
# Usage:
#   ./scripts/test-medusa.sh
#
# Extra CLI args are forwarded to medusa (for example `--timeout 60` for a
# short run).
#
# Exit codes:
#   0  — all properties held across the run
#   >0 — at least one property failed OR the environment is misconfigured

set -e
bash "$(dirname "$0")/bench-stamp.sh" "$0"

MEDUSA="$(command -v medusa || true)"
if [ -z "$MEDUSA" ] && command -v go >/dev/null 2>&1; then
    candidate="$(go env GOPATH)/bin/medusa"
    [ -x "$candidate" ] && MEDUSA="$candidate"
fi
if [ -z "$MEDUSA" ]; then
    echo "❌ medusa not found on PATH or in \$(go env GOPATH)/bin."
    echo "   Install: go install github.com/crytic/medusa@$(bash "$(dirname "$0")/tool-version.sh" medusa)"
    exit 127
fi

echo "🔎 Using: $MEDUSA"
"$MEDUSA" --version 2>&1 | head -1
echo ""

echo "── FigaroCore (EchidnaFuzzer) ──"
"$MEDUSA" fuzz --config medusa.json "$@"

echo ""
echo "✅ Medusa completed. Review output above for per-property results."
