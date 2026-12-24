#!/usr/bin/env bash
# Launch a mewt mutation run detached, holding .mewt.lock for its duration.
# mewt rewrites the target's source ON DISK between mutants; anything that reads
# or builds the tree while the run goes sees a mutated contract. The lock names
# the target so the subagent-dispatch hook can
# tell every subagent, and so nobody commits (pre-commit builds) mid-run.
#   scripts/mewt-run.sh <target.sol> [log]   — mewt.toml's [targets]/[test] must already point at it
set -euo pipefail
target="${1:?target .sol}"; log="${2:-/tmp/mewt-$(basename "$target" .sol).console}"
root="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=bench-common.sh
source "$root/scripts/bench-common.sh"
say_gate_layers "$root"
run_locked "$root" "mewt run on $target" "$root" "$log" mewt run "$target"
