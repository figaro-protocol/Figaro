#!/usr/bin/env bash
# Build the sequencer release binary embedding the ALREADY-INJECTED docker ELF
# (run build-guest.sh first), then run the guest drift tests against the same
# ELF. SP1_SKIP_PROGRAM_BUILD on every cargo invocation keeps sp1_build from
# replacing the reproducible ELF with a host build.
set -euxo pipefail
# shellcheck source=sp1-env.sh
source "$(dirname "${BASH_SOURCE[0]}")/sp1-env.sh"

# The repository root is this script's own checkout, two levels up, the same
# read build-guest.sh makes.
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_ROOT/prover"
SP1_SKIP_PROGRAM_BUILD=true cargo build --release --locked -p figaro-sequencer --bin sequencer
# --build-only stops here: the CI jobs that build the relay by this line leave
# the drift tests to prover-ci.yml (.github/actions/box-build).
if [ "${1:-}" != "--build-only" ]; then
    SP1_SKIP_PROGRAM_BUILD=true cargo test --release --locked -p figaro-prove-test
fi
ls -la target/release/sequencer
echo BUILD-SEQUENCER-COMPLETE
