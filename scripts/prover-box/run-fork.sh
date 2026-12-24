#!/usr/bin/env bash
# Start (or restart) the box-local fork of the chain FORK_RPC names — the
# layer-2 rehearsal chain. The fork takes the upstream's chain id, so one
# script serves every chain.
# FORK_RPC must be a KEYED upstream (e.g. an Infura URL): anvil's fork
# backend has panicked mid-eth_estimateGas on the keyless public RPC, taking
# the whole fork state with it. The fork inherits live balances and contracts,
# so nothing is dealt or mocked; fund gas via anvil_setBalance.
# The fork is started by start_anvil_fork (scripts/anvil-fork.sh), the one
# start the rehearsals use: it paces what it asks of the upstream (FORK_CUPS,
# default 50 compute units a second) and retries a refusal.
set -euo pipefail
[ -n "${FORK_RPC:-}" ] || { echo "FORK_RPC not set (use a keyed RPC URL)"; exit 1; }

pkill -x sequencer 2>/dev/null || true
pkill -f "anvil .*--fork-url" 2>/dev/null || true
sleep 1

# shellcheck source=../anvil-fork.sh
source "$(dirname "${BASH_SOURCE[0]}")/../anvil-fork.sh"
PATH="$HOME/.foundry/bin:$PATH"
FORK_DETACHED=1 start_anvil_fork "$FORK_RPC" 8546 "" "$HOME/anvil-fork.log"
echo "anvil pid $ANVIL_PID"
wait_for_rpc http://127.0.0.1:8546 && { echo FORK-UP; exit 0; }
echo FORK-FAILED; exit 1
