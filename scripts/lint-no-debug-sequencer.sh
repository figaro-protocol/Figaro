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

# scan <root> — reads paths, relative to <root>, on stdin.
scan() {
    local root="$1" fail=0 f hits
    while IFS= read -r f; do
        case "$f" in
            scripts/lint-no-debug-sequencer.sh) continue ;;  # names the banned string by design
        esac
        [ -f "$root/$f" ] || continue
        hits=$(grep -nF "$BANNED" "$root/$f" || true)
        if [ -n "$hits" ]; then
            echo "[no-debug-sequencer] $f — the debug sequencer's embedded guest is not canonical (use target/release/sequencer)"
            echo "$hits" | sed 's/^/    /' | cut -c1-160
            fail=1
        fi
    done
    return $fail
}

if [ "${1:-}" = "--self-test" ]; then
    tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT; fail=0
    mkdir -p "$tmp/scripts" "$tmp/sdk/tests"
    echo 'cargo run --release; ./target/release/sequencer' > "$tmp/scripts/a.sh"
    if printf 'scripts/a.sh\n' | scan "$tmp" >/dev/null; then echo "[no-debug-sequencer] self-test: quiet on the release binary — ok"; else echo "[no-debug-sequencer] self-test: fired on the release binary — FAIL"; fail=1; fi
    echo "spawn('./$BANNED')" > "$tmp/sdk/tests/b.ts"
    if ! printf 'scripts/a.sh\nsdk/tests/b.ts\n' | scan "$tmp" >/dev/null; then echo "[no-debug-sequencer] self-test: fires on the debug binary — ok"; else echo "[no-debug-sequencer] self-test: quiet on the debug binary — FAIL"; fail=1; fi
    exit $fail
fi

cd "$(dirname "$0")/.."
if ! git ls-files -co --exclude-standard .github/workflows sdk/tests scripts | scan .; then
    echo "[no-debug-sequencer] FAILED"
    exit 1
fi
echo "[no-debug-sequencer] clean — no target/debug/sequencer in workflows, sdk/tests or scripts"
