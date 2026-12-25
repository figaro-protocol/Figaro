# shellcheck shell=bash
#
# bench-common.sh — what the bench runners (scripts/test-*.sh) and the mutation
# launchers share. Sourced, never run: sourcing defines functions and runs
# nothing. Each function is the one copy of its job.

# need_tool <tool> <install hint line>... — the tool is on the path, or the
# script ends with 127 after naming the tool and printing each hint line.
need_tool() {
    command -v "$1" >/dev/null 2>&1 && return 0
    echo "❌ $1 not found on PATH."
    shift
    local line
    for line in "$@"; do echo "   $line"; done
    exit 127
}

# need_certora — certoraRun is on the path and CERTORAKEY is set, or the script
# ends with 127. The key is given at the run and never stored.
need_certora() {
    need_tool certoraRun "Install: pip install certora-cli   (or: pipx install certora-cli)"
    if [ -z "${CERTORAKEY:-}" ]; then
        echo "❌ CERTORAKEY env var not set."
        echo "   Get a key from https://certora.com/signup"
        echo "   Then: export CERTORAKEY=<key>"
        exit 127
    fi
}

# need_tlc — java is on the path and tla2tools.jar stands at TLA2TOOLS (default:
# formal/tla2tools.jar of this checkout), or the script ends with 127 after
# saying how to get it. Sets TLA2TOOLS to the jar's absolute path, so TLC is
# found from any folder. The one place the jar is looked for by the shell
# scripts that run TLC (scripts/test-tla.sh, scripts/export-tlc-traces.sh).
need_tlc() {
    need_tool java "Install a JDK (11+ recommended)."
    TLA2TOOLS="${TLA2TOOLS:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/formal/tla2tools.jar}"
    if [ ! -f "$TLA2TOOLS" ]; then
        echo "❌ tla2tools.jar not found at '$TLA2TOOLS'"
        echo ""
        echo "   Download once, at the release CI runs, with:"
        echo "     ./scripts/fetch-tlc.sh"
        echo ""
        echo "   Or set TLA2TOOLS=/path/to/tla2tools.jar to use a different location."
        exit 127
    fi
    case "$TLA2TOOLS" in /*) ;; *) TLA2TOOLS="$PWD/$TLA2TOOLS" ;; esac
}

# certora_failed_results <output file> — the rule result lines in one spec's
# output that report a failure, one per line: every result that is not SUCCESS
# and is not a met satisfy's line. Empty when every result is SUCCESS or a met
# satisfy. scripts/test-certora.sh states the reading in its header and holds
# it with --self-test.
certora_failed_results() {
    grep -E '^Result for [^:]+: ' "$1" \
        | grep -vE ': SUCCESS$' \
        | grep -vE ': Satisfy_[^:]*: FAIL(: |$)' || true
}

# say_gate_layers <checkout root> — which layers this change re-runs (handover
# § "The baseline commit"), said before a run: a change whose stripped code is
# equal to the baseline's needs the quick layers only. FIGARO_GATE_LAYERS, when
# set, names a file that defines gate_layers, read from the checkout root.
say_gate_layers() {
    # shellcheck disable=SC1090
    ( cd "$1" && [ -n "${FIGARO_GATE_LAYERS:-}" ] && [ -f "$FIGARO_GATE_LAYERS" ] && source "$FIGARO_GATE_LAYERS" && gate_layers ) || true
}

# run_locked <checkout root> <what the lock says> <directory> <log> <command>...
# — launch the command detached in the directory, its output in the log,
# holding <checkout root>/.mewt.lock until it ends. A mutation run rewrites a
# source ON DISK between mutants, so anything that reads or builds the tree
# while it goes sees a mutated source: the one lock keeps two mutation runs
# from overlapping, and names the run for whoever finds it. Refuses, with
# status 1, while a lock stands.
run_locked() {
    local root="$1" says="$2" dir="$3" log="$4" lock="$1/.mewt.lock"
    shift 4
    if [[ -e "$lock" ]]; then
        echo "a mutation run already holds $lock ($(cat "$lock")); wait for it or remove the lock"
        return 1
    fi
    echo "$says since $(date -u +%FT%TZ)" > "$lock"
    ( cd "$dir" && "$@" > "$log" 2>&1; rm -f "$lock" ) &
    disown
    echo "$says: detached → $log; lock: $lock (removed when the run ends)"
}
