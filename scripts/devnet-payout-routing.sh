#!/usr/bin/env bash
#
# devnet-payout-routing.sh — give a person running the app on the devnet a
# payout-routing contract to name in the payout panel.
#
# The app names no payout-routing contract: a seller names the one it trusts in
# its own browser, one per chain (frontend/lib/composability/payoutRoutingSetting.ts).
# On the devnet no public Disperse exists, so this step deploys a stand-in with
# Disperse's interface, src/mocks/MockDisperse.sol, and prints its address for
# the person to paste into the panel. It writes nothing into any deployment
# record or env file. Each run deploys a fresh one; any earlier one keeps working.
#
# Usage:
#   ./scripts/devnet-payout-routing.sh            # the devnet on :8545
#   RPC_URL=http://127.0.0.1:8545 ./scripts/devnet-payout-routing.sh
#
# Local Anvil only: it sends from anvil[0], unlocked, and refuses any other chain.

set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

RPC_URL="${RPC_URL:-http://127.0.0.1:8545}"
# shellcheck source=deploy-common.sh
source "$SCRIPT_DIR/deploy-common.sh"
# shellcheck source=devstack-common.sh
source "$SCRIPT_DIR/devstack-common.sh"
rpc_is_loopback || { echo "❌ devnet only: RPC_URL must be a local Anvil node" >&2; exit 1; }
if [ "$(cast chain-id --rpc-url "$RPC_URL")" != "31337" ]; then
  echo "❌ devnet only: the node at RPC_URL is not chain 31337" >&2; exit 1
fi

ARTIFACT="${FOUNDRY_OUT:-$REPO_ROOT/out}/MockDisperse.sol/MockDisperse.json"
if [ ! -f "$ARTIFACT" ]; then
  forge build --contracts src/mocks/MockDisperse.sol >/dev/null
fi
BYTECODE=$(jq -r '.bytecode.object' "$ARTIFACT")

SENDER=$(anvil_accounts 0 1) # anvil[0], unlocked on the devnet
RECEIPT=$(cast send --unlocked --from "$SENDER" --rpc-url "$RPC_URL" --json --create "$BYTECODE")
ADDRESS=$(echo "$RECEIPT" | jq -r '.contractAddress')
if [ -z "$ADDRESS" ] || [ "$ADDRESS" = "null" ]; then
  echo "❌ the stand-in was not deployed" >&2; exit 1
fi

echo "Payout-routing stand-in (Disperse's interface) deployed at:"
echo "  $ADDRESS"
echo "Name it in the payout panel of a resolved order you sold (/orders/view)."
