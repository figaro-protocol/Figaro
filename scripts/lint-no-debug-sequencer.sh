#!/usr/bin/env bash
# lint-no-debug-sequencer.sh — the release binary is the only sequencer whose
# embedded guest is canonical. A debug build (target/debug/sequencer) embeds a
# guest built under different flags, so a test or workflow that runs it proves
# nothing about the guest the verification key names. Ratchet: the string
# `target/debug/sequencer` is banned in .github/workflows/, sdk/tests/ and
# scripts/.
#
# Whole-tree guard. Exit 0 clean, 1 on any hit.
#
#   bash scripts/lint-no-debug-sequencer.sh              — the tree
#   bash scripts/lint-no-debug-sequencer.sh --self-test  — prove it fires and stays quiet

set -euo pipefail

BANNED='target/debug/sequencer'

# scan <root> — reads paths, relative to <root>, on stdin (scan_paths,
# scripts/guard-common.sh). This file is skipped: it names the banned string by design.
# shellcheck source=guard-common.sh
source "$(dirname "${BASH_SOURCE[0]}")/guard-common.sh"
scan() {
    scan_paths "$1" no-debug-sequencer \
        "the debug sequencer's embedded guest is not canonical (use target/release/sequencer)" \
        F "$BANNED" "" scripts/lint-no-debug-sequencer.sh
}

if [ "${1:-}" = "--self-test" ]; then
    tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT; fail=0
    mkdir -p "$tmp/scripts" "$tmp/sdk/tests"
    echo 'cargo run --release; ./target/release/sequencer' > "$tmp/scripts/a.sh"
    printf 'scripts/a.sh\n' | self_test_case no-debug-sequencer quiet "quiet on the release binary" "fired on the release binary" scan "$tmp" || fail=1
    echo "spawn('./$BANNED')" > "$tmp/sdk/tests/b.ts"
    printf 'scripts/a.sh\nsdk/tests/b.ts\n' | self_test_case no-debug-sequencer fires "fires on the debug binary" "quiet on the debug binary" scan "$tmp" || fail=1
    exit $fail
fi

cd "$(dirname "$0")/.."
if ! git ls-files -co --exclude-standard .github/workflows sdk/tests scripts | scan .; then
    echo "[no-debug-sequencer] FAILED"
    exit 1
fi
echo "[no-debug-sequencer] clean — no target/debug/sequencer in workflows, sdk/tests or scripts"
