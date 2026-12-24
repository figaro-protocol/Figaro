#!/usr/bin/env bash
# lint-sp1-release-literal.sh — the SP1 release has ONE owner: prover/Cargo.lock.
# Every installer, workflow and doc DERIVES the version from the lock
# (scripts/prover-box/sp1-version.sh, which the composite action
# .github/actions/sp1/action.yml and the box's scripts call); a hardcoded literal is a
# second owner that drifts, and a drifted SP1 release builds a guest with a
# different verification key. This guard fails any version literal in
# the installer / image-tag / env positions under scripts/, .github/workflows/,
# .github/actions/, docs/ and prover/.
#
# Whole-tree guard (tracked or unignored files; the sweep is cheap and the tree is the
# authority). Exit 0 clean, 1 on any literal.
#
#   bash scripts/lint-sp1-release-literal.sh              — the tree
#   bash scripts/lint-sp1-release-literal.sh --self-test  — prove it fires and stays quiet

set -euo pipefail

LITERAL_RE='sp1up --version v[0-9]|--tag v[0-9]|SP1_VERSION: "v'

# A line that derives the version from the lock names Cargo.lock on the same line.
# Add an entry only with a reason on the line above it.
# reason: Cargo\.lock no line in scope carries a literal today; the entry is the derivation rule above, kept for the line that next derives a release from the lock
ALLOW_RE='Cargo\.lock'

# scan <root> — reads paths, relative to <root>, on stdin.
scan() {
    local root="$1" fail=0 f hits
    while IFS= read -r f; do
        case "$f" in
            prover/Cargo.lock|scripts/lint-sp1-release-literal.sh) continue ;;  # the owner; this guard's own pattern
        esac
        [ -f "$root/$f" ] || continue
        hits=$(grep -nE "$LITERAL_RE" "$root/$f" | grep -vE "$ALLOW_RE" || true)
        if [ -n "$hits" ]; then
            echo "[sp1-release-literal] $f — a hardcoded SP1 version (derive it from prover/Cargo.lock)"
            echo "$hits" | sed 's/^/    /' | cut -c1-160
            fail=1
        fi
    done
    return $fail
}

if [ "${1:-}" = "--self-test" ]; then
    tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT; fail=0
    mkdir -p "$tmp/scripts"
    echo 'sp1up --version "$(awk -f ver.awk prover/Cargo.lock)"' > "$tmp/scripts/a.sh"
    if printf 'scripts/a.sh\n' | scan "$tmp" >/dev/null; then echo "[sp1-release-literal] self-test: quiet on a version derived from the lock — ok"; else echo "[sp1-release-literal] self-test: fired on a derived version — FAIL"; fail=1; fi
    echo 'sp1up --version v9.9.9' > "$tmp/scripts/b.sh"
    if ! printf 'scripts/a.sh\nscripts/b.sh\n' | scan "$tmp" >/dev/null; then echo "[sp1-release-literal] self-test: fires on a version literal — ok"; else echo "[sp1-release-literal] self-test: quiet on a version literal — FAIL"; fail=1; fi
    exit $fail
fi

cd "$(dirname "$0")/.."
if ! git ls-files -co --exclude-standard scripts .github/workflows .github/actions docs prover | scan .; then
    echo "[sp1-release-literal] FAILED — prover/Cargo.lock is the one owner of the SP1 release."
    exit 1
fi
echo "[sp1-release-literal] clean — no SP1 version literal outside prover/Cargo.lock"
