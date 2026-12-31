# shellcheck shell=bash
#
# guard-common.sh — what the guards under scripts/ share: the case of a guard's
# `--self-test` (self_test_case), and the scan of the whole-tree guards that ban
# a text (scan_paths; scripts/lint-no-debug-sequencer.sh and
# scripts/lint-sp1-release-literal.sh).
# Sourced, never run. Sourcing defines two functions and runs nothing.

# self_test_case <tag> <quiet|fires> <said when so> <said when not> <command>...
# runs <command> in a subshell, its output discarded, and prints
# "[<tag>] self-test: <said> — ok" when it exits zero under quiet, or not zero
# under fires. Otherwise prints <said when not> with FAIL and returns 1.
self_test_case() {
    local tag="$1" want="$2" so="$3" not="$4" got=quiet
    shift 4
    ("$@") >/dev/null 2>&1 || got=fires
    if [ "$got" = "$want" ]; then
        echo "[$tag] self-test: $so — ok"
        return 0
    fi
    echo "[$tag] self-test: $not — FAIL"
    return 1
}

# scan_paths <root> <tag> <message> <F|E> <pattern> <allow> [<skipped path>...]
# reads paths, relative to <root>, on standard input, and greps each file for
# <pattern>: a fixed string under F, an extended regular expression under E.
# A hit on a line that matches the extended regular expression <allow> is let
# through; an empty <allow> lets nothing through. A <skipped path> is never
# read. Each file with a hit is printed as "[<tag>] <path> — <message>", its
# hits under it, indented and cut to 160 columns. Returns 1 on any hit.
scan_paths() {
    local root="$1" tag="$2" message="$3" form="$4" pattern="$5" allow="$6" fail=0 f hits skip skipped
    shift 6
    while IFS= read -r f; do
        skipped=
        for skip in "$@"; do
            if [ "$f" = "$skip" ]; then skipped=1; fi
        done
        if [ -n "$skipped" ] || [ ! -f "$root/$f" ]; then continue; fi
        hits=$(grep -n"$form" -e "$pattern" "$root/$f" || true)
        if [ -n "$allow" ]; then
            hits=$(printf '%s\n' "$hits" | grep -vE "$allow" || true)
        fi
        if [ -n "$hits" ]; then
            echo "[$tag] $f — $message"
            echo "$hits" | sed 's/^/    /' | cut -c1-160
            fail=1
        fi
    done
    return $fail
}
