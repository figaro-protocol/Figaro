# shellcheck shell=bash
#
# anvil-fork.sh — the Anvil fork of a public chain that the deploy rehearsals
# run on (scripts/fork-rehearsal.sh and scripts/test-deploy-resume.sh), and the
# one the proving box keeps (scripts/prover-box/run-fork.sh).
#
# Sourced, never run. Sourcing defines functions and one constant and runs
# nothing. The caller sets REPO_ROOT and EXPECTED, the expectations file exp
# reads, and sources deploy-common.sh (relay_vkey, same_hex). wait_for_rpc is
# devstack-common.sh's.

# shellcheck source=devstack-common.sh
source "$(dirname "${BASH_SOURCE[0]}")/devstack-common.sh"

# start_anvil_fork <fork url> <port> <chain id> <log file>: starts an Anvil
# fork of the chain at <fork url> on 127.0.0.1:<port>, its output to <log
# file> (it can carry the fork URL: never print it), and leaves its process
# id in ANVIL_PID. An empty <chain id> takes the upstream's. The caller sets
# the trap that stops it; with FORK_DETACHED=1 the fork outlives the caller's
# session (nohup), for a caller that leaves it running.
# The fork paces what it asks of the upstream node (FORK_CUPS, compute units a
# second, default 50) and retries a refusal with a growing wait: with the
# pacing off, a deploy's burst of state reads is answered "Too Many Requests"
# by a keyed node on a metered plan, and the deploy fails on a read.
start_anvil_fork() {
  ${FORK_DETACHED:+nohup} anvil --quiet --fork-url "$1" --port "$2" ${3:+--chain-id "$3"} \
    --compute-units-per-second "${FORK_CUPS:-50}" --retries 10 --fork-retry-backoff 1500 > "$4" 2>&1 &
  ANVIL_PID=$!
}

# exp <jq path>: the value at that path of the expectations file, or nothing.
exp() { jq -r "$1 // empty" "$EXPECTED"; }

# refuse_port_in_use <port>...: stops when something already answers on a
# loopback port the run is about to take.
refuse_port_in_use() {
  local port
  for port in "$@"; do
    if cast chain-id --rpc-url "http://127.0.0.1:$port" > /dev/null 2>&1; then
      echo "❌ something already answers on port $port; choose another FORK_PORT"; exit 1
    fi
  done
}

# fund_on_fork <fork rpc> <address>...: gives each address FORK_GAS, on the
# fork only.
FORK_GAS=0x56BC75E2D63100000 # 100 ETH
fund_on_fork() {
  local rpc="$1" address
  shift
  for address in "$@"; do
    cast rpc anvil_setBalance "$address" "$FORK_GAS" --rpc-url "$rpc" > /dev/null
  done
}

# rehearsal_settings <work dir>: exports what a chain's wrapper reads on a
# fork, each from the chain's expectations file unless the environment names
# it: SP1_VERIFIER_GATEWAY, RELAY_BIN, SP1_PROGRAM_VKEY, EXPECTED_FILE,
# SP1_PROOF_MODE and FORGE_GAS_MULTIPLIER. SWAP_ROUTER is the caller's.
# The key is this checkout's relay's, never the expectations file's own: the
# verifier a rehearsal deploys must be one a relay built here can prove on.
# When the file states another key, the run goes against a copy that states
# the relay's, written under <work dir>, and says so; a real deploy refuses
# until the file does. Sets RELAY_KEY, and EXPECTED to the copy where one is
# written.
rehearsal_settings() {
  local dir="$1" stated
  export SP1_VERIFIER_GATEWAY="${SP1_VERIFIER_GATEWAY:-$(exp '.batchVerifier.gateway')}"
  export RELAY_BIN="${RELAY_BIN:-$REPO_ROOT/prover/target/release/sequencer}"
  [ -x "$RELAY_BIN" ] || { echo "❌ no release relay at $RELAY_BIN: build it by the release recipe (scripts/prover-box/build-guest.sh, then build-sequencer.sh)"; exit 1; }
  RELAY_KEY=$(relay_vkey "$RELAY_BIN") || { echo "❌ $RELAY_BIN --vkey printed no key"; exit 1; }
  export SP1_PROGRAM_VKEY="${SP1_PROGRAM_VKEY:-$RELAY_KEY}"
  stated=$(exp '.batchVerifier.programVKey')
  if ! same_hex "$stated" "$RELAY_KEY"; then
    jq --arg k "$RELAY_KEY" '.batchVerifier.programVKey = $k' "$EXPECTED" > "$dir/expected.json"
    echo "   ⚠ $EXPECTED states the key ${stated:-(none)}, and this checkout's relay holds $RELAY_KEY."
    echo "     The run goes against a copy that states the relay's key: $dir/expected.json"
    echo "     A real deploy refuses until $EXPECTED states the built key."
    EXPECTED="$dir/expected.json"
  fi
  export EXPECTED_FILE="$EXPECTED"
  export SP1_PROOF_MODE="${SP1_PROOF_MODE:-groth16}"
  export FORGE_GAS_MULTIPLIER="${FORGE_GAS_MULTIPLIER:-200}"
}

# deploy_on_fork <fork rpc> <record dir> <wrapper> [wrapper argument]...: runs
# the wrapper against the fork, unverified, its record under <record dir>
# (deployments/ is never touched).
deploy_on_fork() {
  SKIP_VERIFY=1 RECORD_DIR="$2" RPC_URL="$1" bash "$3" "${@:4}"
}

# only_registrations_fail <fork rpc> <record> <log>: scripts/check-deployment.mjs
# on a record no registration has been made for, its output in <log>. The
# check must finish, and nothing may fail but the registrations, which a deploy
# does not make; anything else is printed and stops the caller. Sets
# CHECK_COUNT to the check's own "<n> held, <n> did not." line.
only_registrations_fail() {
  local log="$3" unexpected
  RPC_URL="$1" node "$REPO_ROOT/scripts/check-deployment.mjs" "$2" "$EXPECTED" --artifacts "$REPO_ROOT/out" > "$log" 2>&1 || true
  CHECK_COUNT=$(grep -E '^[0-9]+ held, [0-9]+ did not\.' "$log") \
    || { echo "❌ check-deployment did not finish ($log):"; tail -5 "$log"; exit 1; }
  unexpected=$(sed -n '/^What does not hold:/,$p' "$log" | grep '^  - ' | grep -v -E 'not registered|holds no live member stake' || true)
  if [ -n "$unexpected" ]; then
    echo "❌ before any registration, more than the registrations fails ($log):"
    echo "$unexpected"; exit 1
  fi
}
