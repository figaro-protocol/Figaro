# shellcheck shell=bash
#
# anvil-fork.sh — the Anvil fork of a public chain that the deploy rehearsals
# run on: scripts/fork-rehearsal.sh and scripts/test-deploy-resume.sh.
#
# Sourced, never run. Sourcing defines functions and runs nothing. The caller
# sets EXPECTED, the expectations file exp reads.

# start_anvil_fork <fork url> <port> <chain id> <log file>: starts an Anvil
# fork of the chain at <fork url> on 127.0.0.1:<port>, its output to <log
# file> (it can carry the fork URL: never print it), and leaves its process
# id in ANVIL_PID. The caller sets the trap that stops it.
# The fork paces what it asks of the upstream node (FORK_CUPS, compute units a
# second, default 50) and retries a refusal with a growing wait: with the
# pacing off, a deploy's burst of state reads is answered "Too Many Requests"
# by a keyed node on a metered plan, and the deploy fails on a read.
start_anvil_fork() {
  anvil --quiet --fork-url "$1" --port "$2" --chain-id "$3" \
    --compute-units-per-second "${FORK_CUPS:-50}" --retries 10 --fork-retry-backoff 1500 > "$4" 2>&1 &
  ANVIL_PID=$!
}

# wait_for_rpc <url>: waits up to a minute for a node at <url> to answer its
# chain id. It never fails: the caller checks the node after.
wait_for_rpc() {
  for _ in $(seq 1 60); do cast chain-id --rpc-url "$1" > /dev/null 2>&1 && break; sleep 1; done
}

# exp <jq path>: the value at that path of the expectations file, or nothing.
exp() { jq -r "$1 // empty" "$EXPECTED"; }
