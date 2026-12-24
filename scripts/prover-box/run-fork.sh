#!/usr/bin/env bash
# Start (or restart) the box-local fork of the chain FORK_RPC names — the
# layer-2 rehearsal chain. The fork takes the upstream's chain id (anvil's
# default when no --chain-id is given), so one script serves every chain.
# FORK_RPC must be a KEYED upstream (e.g. an Infura URL): anvil's fork
# backend has panicked mid-eth_estimateGas on the keyless public RPC, taking
# the whole fork state with it. The fork inherits live balances and contracts,
# so nothing is dealt or mocked; fund gas via anvil_setBalance.
set -euo pipefail
[ -n "${FORK_RPC:-}" ] || { echo "FORK_RPC not set (use a keyed RPC URL)"; exit 1; }

pkill -x sequencer 2>/dev/null || true
pkill -f "anvil --fork-url" 2>/dev/null || true
sleep 1

nohup "$HOME/.foundry/bin/anvil" --fork-url "$FORK_RPC" \
  --port 8546 --host 127.0.0.1 > "$HOME/anvil-fork.log" 2>&1 &
echo "anvil pid $!"
# shellcheck source=../devstack-common.sh
source "$(dirname "${BASH_SOURCE[0]}")/../devstack-common.sh"
wait_for_rpc http://127.0.0.1:8546 && { echo FORK-UP; exit 0; }
echo FORK-FAILED; exit 1
