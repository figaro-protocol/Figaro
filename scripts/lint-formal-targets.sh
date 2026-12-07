#!/usr/bin/env bash
# lint-formal-targets.sh — existence gate for the formal-verification runner targets.
#
# The heavy formal runners name concrete contracts, specs, and models BY HAND:
#   scripts/test-certora.sh  → certora/<spec>.conf   (default SPECS list)
#   scripts/test-halmos.sh   → --contract Halmos<X>  (symbolic harness in test/)
#   scripts/test-echidna.sh  → --contract Echidna<X> + src/echidna/<X>.sol
#   scripts/test-tla.sh      → -config <M>.cfg + <M>.tla  (under formal/)
#
# When a contract is deleted (the System B rebuild removed
# IRpgfArbitrator, KlerosRpgfAdapter and DonationRail) a runner keeps pointing
# at the corpse — a "Pass 3/3 … RpgfMinter"
# step that errors ONLY when someone with the paid/heavy toolchain (Z3, a Certora
# key, TLC, echidna) actually runs it. This is the cheap, toolchain-free floor:
# it fails if any target a runner names no longer exists in the tree, so the drift
# surfaces at commit time instead of mid formal-verification session.
#
# Targets are resolved FROM the runner scripts themselves (no second inventory to
# drift) and each is checked against the working tree. Comment lines are ignored —
# only executable `--contract` / `-config` / path references count.
#
# ALSO gates docs/VERIFICATION_MAP.md's cited names: the map cites suites,
# functions, and test files as `Name`: <coverage>. A deleted suite left a
# phantom citation for months (`ParityVectors` survived in three invariant
# rows long after the suite was removed) — exactly the drift an external
# auditor reads as live coverage. Every `Name`: cite must resolve to a
# defined contract, a defined Solidity, Rust or exported TypeScript function, or a tracked or unignored file basename.
#
# `--self-test` proves the certora check fails a conf with no list entry and a
# list entry with no conf, and that a `Contract.function`: cite parses and resolves.
#
# Exit codes:
#   0 — every formal runner targets a live contract / spec / model
#   1 — a runner points at a deleted target (drop the dead pass, or restore it)

set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

fail=0
note() { echo "[formal-targets] $*" >&2; }

# A `contract <Name>` defined in any tracked or unignored .sol (src/ or test/ harness)?
# (git grep's regex engine does not honor \b, so bound with a non-word char / EOL.)
contract_defined() {
    git grep -qE "contract[[:space:]]+$1([^A-Za-z0-9_]|$)" -- '*.sol' 2>/dev/null
}

# Strip comment lines so a --contract/-config mentioned in a doc header is not
# treated as an executable target.
code_only() { grep -vE '^[[:space:]]*#' "$1"; }

# ── certora: the default SPECS list and certora/*.conf are the same set ──
# Each name in the list must have its conf, and each conf must be in the list:
# a conf no list entry names is a spec the default run never proves, though the
# map may cite it as coverage. `certora_check <runner> <conf dir>` prints one
# line per gap and returns 1 when there is one (the self-test calls it on a stand-in).
certora_check() {
    local runner="$1" dir="$2" specs spec conf rc=0
    [ -f "$runner" ] || return 0
    # The DEFAULT spec list (literal names), not the caller-override `SPECS=("$@")`.
    specs=$(grep -oE 'SPECS=\([A-Za-z][^)]*\)' "$runner" | head -1 | sed -E 's/SPECS=\((.*)\)/\1/')
    for spec in $specs; do
        conf="$dir/${spec}.conf"
        if [ ! -f "$conf" ]; then
            note "$runner default SPECS names '$spec', but $conf does not exist"
            rc=1
        fi
    done
    for conf in "$dir"/*.conf; do
        [ -f "$conf" ] || continue
        spec="$(basename "$conf" .conf)"
        # No pipe here: under `pipefail` a `grep -q` that exits at its match can
        # leave the writer a broken pipe, and the pipeline then reads as no match.
        case " $(printf '%s ' $specs)" in *" $spec "*) continue ;; esac
        note "$conf exists, but $runner's default SPECS does not name '$spec' (add it to the list, or delete the conf)"
        rc=1
    done
    return $rc
}

# ── VERIFICATION_MAP: every `Name`: cite must resolve to something live ──
# The map's suite-cite convention is a backticked name immediately followed by
# a colon (`FigaroCoreTest`: bond-amount coverage). Resolution order: a
# defined contract, a defined Solidity function (code-enforcement cites), or
# a tracked or unignored file with that basename (`FlorinToken.t.sol`, SDK `bonds.test.ts`).
# `cite_resolves <name>` returns 0 when the name resolves. A `Contract.function`
# cite (`RpgfMinter.claim`) that is no file basename resolves when the contract is
# defined and its file defines the function.
cite_resolves() {
    local name="$1" c f file
    if contract_defined "$name"; then return 0; fi
    if git grep -qE "function[[:space:]]+$name[[:space:]]*\(" -- '*.sol' 2>/dev/null; then return 0; fi
    # A Rust function (the proof program's and the relay's tests) or a TypeScript
    # function the SDK or the frontend exports: the map cites those by name too.
    if git grep -qE "fn[[:space:]]+$name[[:space:]]*[(<]" -- '*.rs' 2>/dev/null; then return 0; fi
    if git grep -qE "export[[:space:]]+(async[[:space:]]+)?function[[:space:]]+$name[[:space:]]*[(<]" -- '*.ts' '*.tsx' 2>/dev/null; then return 0; fi
    # A TLA+ name: a SPECIFICATION / INVARIANT / PROPERTY a formal/*.cfg runs, or an operator a
    # formal/*.tla defines (`ResolveSpec`, the module's third spec).
    if grep -qhE "^(SPECIFICATION|INVARIANT|INVARIANTS|PROPERTY|PROPERTIES)[[:space:]]+$name([^A-Za-z0-9_]|$)" formal/*.cfg 2>/dev/null; then return 0; fi
    if grep -qhE "^$name[[:space:]]*(\(.*\))?[[:space:]]*==" formal/*.tla 2>/dev/null; then return 0; fi
    # Tracked or unignored file: exact basename, or the Foundry suite-file convention
    # (`FigaroCoreRevertBranchTest` → test/core/kernel/FigaroCoreRevertBranchTest.t.sol —
    # suite cites name the FILE; the contract inside may differ).
    if git ls-files -co --exclude-standard "*/$name" "$name" "*/$name.t.sol" "*/$name.sol" | grep -q .; then return 0; fi
    # `Contract.function`: the contract's file defines the function.
    case "$name" in
        *.*.*|.*|*.) return 1 ;;
        *.*)
            c="${name%%.*}"; f="${name#*.}"
            while read -r file; do
                [ -n "$file" ] || continue
                if grep -qE "function[[:space:]]+$f[[:space:]]*\(" "$file"; then return 0; fi
            done < <(git grep -lE "contract[[:space:]]+$c([^A-Za-z0-9_]|$)" -- '*.sol' 2>/dev/null)
            ;;
    esac
    return 1
}

# The cited names of a map: a backticked name immediately followed by a colon.
# The colon closes the cite and is never part of the name. A commit hash (7 to 40 lowercase
# hex characters) before a colon is a commit named in prose, never a cited suite.
# A backtick is written as a bracket expression: GNU grep and sed read a backslash before
# one as the start of the text, and the pattern then matches nothing.
vmap_names() { grep -oE '[`][A-Za-z0-9_.]+[`]:' "$1" | sed -E 's/[`]([^`]+)[`]:/\1/' | grep -vE '^[0-9a-f]{7,40}$' | sort -u; }

self_test() {
    local t rc=0 out
    t="$(mktemp -d)"; trap 'rm -rf "$t"' RETURN
    mkdir -p "$t/certora"
    printf 'SPECS=(Alpha Beta)\n' > "$t/runner.sh"
    : > "$t/certora/Alpha.conf"; : > "$t/certora/Beta.conf"
    if certora_check "$t/runner.sh" "$t/certora" 2>/dev/null; then echo "[formal-targets] self-test: list and confs agree, passes — ok"; else echo "[formal-targets] self-test: list and confs agree should pass — FAIL"; rc=1; fi
    : > "$t/certora/Gamma.conf"
    if out=$(certora_check "$t/runner.sh" "$t/certora" 2>&1); then echo "[formal-targets] self-test: a conf with no list entry should fail — FAIL"; rc=1
    elif [[ "$out" == *"'Gamma'"* ]]; then echo "[formal-targets] self-test: a conf with no list entry fails, naming it — ok"
    else echo "[formal-targets] self-test: a conf with no list entry failed without naming it — FAIL"; rc=1; fi
    rm -f "$t/certora/Gamma.conf" "$t/certora/Beta.conf"
    if certora_check "$t/runner.sh" "$t/certora" 2>/dev/null; then echo "[formal-targets] self-test: a list entry with no conf should fail — FAIL"; rc=1; else echo "[formal-targets] self-test: a list entry with no conf fails — ok"; fi
    printf '| `RpgfMinter.claim`: checks |\n' > "$t/map.md"
    if [ "$(vmap_names "$t/map.md")" = "RpgfMinter.claim" ]; then echo "[formal-targets] self-test: the trailing colon is not part of a cited name — ok"; else echo "[formal-targets] self-test: cited name parse — FAIL"; rc=1; fi
    printf 'the latest run at `ed8df9a50`: the watcher throws\n' > "$t/map.md"
    if [ -z "$(vmap_names "$t/map.md")" ]; then echo "[formal-targets] self-test: a commit hash before a colon is no cited name — ok"; else echo "[formal-targets] self-test: a commit hash was read as a cited name — FAIL"; rc=1; fi
    if cite_resolves RpgfMinter.claim; then echo "[formal-targets] self-test: a Contract.function cite resolves — ok"; else echo "[formal-targets] self-test: RpgfMinter.claim should resolve — FAIL"; rc=1; fi
    if cite_resolves RpgfMinter.noSuchFunction; then echo "[formal-targets] self-test: a Contract.function cite with no such function should not resolve — FAIL"; rc=1; else echo "[formal-targets] self-test: a Contract.function cite with no such function fails — ok"; fi
    return $rc
}

if [ "${1:-}" = "--self-test" ]; then self_test; exit $?; fi

# ── halmos + echidna: every --contract <Name> must be a defined contract ──
for runner in scripts/test-halmos.sh scripts/test-echidna.sh; do
    [ -f "$runner" ] || continue
    while read -r name; do
        [ -z "$name" ] && continue
        if ! contract_defined "$name"; then
            note "$runner targets '--contract $name', but no 'contract $name' is defined in any .sol"
            fail=1
        fi
    done < <(code_only "$runner" | grep -oE -- '--contract[[:space:]]+[A-Za-z0-9_]+' | awk '{print $2}' | sort -u)
done

# ── echidna: every src/echidna/<X>.sol path literal must exist ──
if [ -f scripts/test-echidna.sh ]; then
    while read -r p; do
        [ -z "$p" ] && continue
        if [ ! -f "$p" ]; then
            note "scripts/test-echidna.sh targets $p, which does not exist"
            fail=1
        fi
    done < <(code_only scripts/test-echidna.sh | grep -oE 'src/echidna/[A-Za-z0-9_]+\.sol' | sort -u)
fi

# ── tla: every -config <M>.cfg and every <M>.tla model must exist under formal/ ──
if [ -f scripts/test-tla.sh ]; then
    while read -r cfg; do
        [ -z "$cfg" ] && continue
        if [ ! -f "formal/$cfg" ]; then
            note "scripts/test-tla.sh targets config $cfg, but formal/$cfg does not exist"
            fail=1
        fi
    done < <(code_only scripts/test-tla.sh | grep -oE -- '-config[[:space:]]+[A-Za-z0-9_]+\.cfg' | awk '{print $2}' | sort -u)
    while read -r model; do
        [ -z "$model" ] && continue
        if [ ! -f "formal/$model" ]; then
            note "scripts/test-tla.sh targets model $model, but formal/$model does not exist"
            fail=1
        fi
    done < <(code_only scripts/test-tla.sh | grep -oE '[A-Za-z0-9_]+\.tla' | sort -u)
fi

if ! certora_check scripts/test-certora.sh certora; then fail=1; fi

VMAP="docs/VERIFICATION_MAP.md"
if [ -f "$VMAP" ]; then
    while read -r name; do
        [ -z "$name" ] && continue
        if cite_resolves "$name"; then continue; fi
        note "$VMAP cites \`$name\`: but no contract, function, or tracked file with that name exists"
        fail=1
    done < <(vmap_names "$VMAP")
fi

if [ "$fail" -eq 0 ]; then
    echo "[formal-targets] clean — every formal runner targets a live contract/spec/model, and every VERIFICATION_MAP cite resolves"
    exit 0
fi
note "a formal-verification runner points at a deleted target (above)."
note "fix the runner (drop the dead pass) or restore the target contract/spec/model."
exit 1
