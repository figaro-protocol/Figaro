#!/usr/bin/env bash
#
# deploy-swap-coordinator.sh — deploy WitnessSwapAndCommitCoordinator onto a LIVE
# public stack (Sepolia or mainnet) and merge its address into the deployment
# record. Wrapper for script/DeploySwapCoordinator.s.sol (never a bare forge
# script — the repo's rule). Every step it shares with the stack wrappers is
# the one in scripts/deploy-common.sh. In order:
#   1. the checkout builds the release revision RELEASE_COMMIT names
#      (guard_release_revision). The record keeps its own `releaseCommit`:
#      the rest of the stack was built there;
#   2. every required env var present (RPC_URL, SWAP_ROUTER, ETHERSCAN_API_KEY;
#      PERMIT2 defaults to the canonical address);
#   3. the RPC's chain has a deployment record, which gives FIGARO_CORE;
#      SWAP_ROUTER and PERMIT2 are the router and the Permit2 the chain's
#      expectations file states (guard_swap_venue); the record names no
#      coordinator yet;
#   4. the signer (choose_signer, confirm_signer): the Ledger at
#      DEPLOYER_ADDRESS, or a key on a loopback Anvil node alone;
#   5. the router answers by BEHAVIOR (factory() and WETH9() hold code) —
#      re-checked in Solidity before broadcast;
#   6. after the broadcast, the coordinator's core, Permit2 and router are read
#      back from the chain (read_back_swap_wiring); a mismatch writes no record;
#   7. deployments/<chainId>.json gains witnessSwapAndCommitCoordinator, the one
#      contract this script deploys. Its router and Permit2 are stated by the
#      coordinator on the chain, and the record names neither;
#   8. the signer policy beside the record is written again, since it names the
#      coordinator (write_signer_policy);
#   9. that contract is verified on Etherscan, after the record is written, so a
#      failed verification loses nothing. VERIFY_ONLY=1 runs this step alone.
#
# SKIP_VERIFY=1 (fork rehearsal) diverts the record and skips the verification.
#
# Usage (from repo root):
#   set -a; source ~/.figaro-deploy.env; set +a
#   RELEASE_COMMIT=<full sha> RPC_URL=$SEPOLIA_RPC_URL DEPLOYER_ADDRESS=0x... \
#     SWAP_ROUTER=0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E \
#     ./scripts/deploy-swap-coordinator.sh
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
DEPLOY_DIR="$REPO_ROOT/deployments"
cd "$REPO_ROOT"
source "$SCRIPT_DIR/deploy-common.sh"

# The record key of the one contract this script deploys.
COORDINATOR_KEY=witnessSwapAndCommitCoordinator

guard_release_revision

: "${RPC_URL:?RPC_URL not set}"
read_chain_id
verify_only_if_asked "$ACTUAL_CHAIN_ID" "$COORDINATOR_KEY"

export PERMIT2="${PERMIT2:-$CANONICAL_PERMIT2}"
require_env RPC_URL SWAP_ROUTER

RECORD="$DEPLOY_DIR/${ACTUAL_CHAIN_ID}.json"
if [ ! -f "$RECORD" ]; then echo "❌ no deployment record for chain $ACTUAL_CHAIN_ID ($RECORD) — the coordinator joins a LIVE stack"; exit 1; fi
CORE_ADDR=$(jq -r '.figaroCore // empty' "$RECORD")
if [ -z "$CORE_ADDR" ]; then echo "❌ $RECORD has no figaroCore"; exit 1; fi
export FIGARO_CORE="$CORE_ADDR"
RECORDED=$(jq -r --arg k "$COORDINATOR_KEY" '.[$k] // empty' "$RECORD")
if [ -n "$RECORDED" ] && [ "${SKIP_VERIFY:-}" != "1" ]; then
  echo "❌ $RECORD already carries $COORDINATOR_KEY=$RECORDED — refusing to deploy a second"
  exit 1
fi

# guard_swap_venue reads the router and the Permit2 from this file, and
# confirm_signer the deployer, where it names one.
EXPECTED_FILE="${EXPECTED_FILE:-$REPO_ROOT/deployments/${ACTUAL_CHAIN_ID}.expected.json}"
guard_swap_venue
choose_signer "chain $ACTUAL_CHAIN_ID"

echo "🔎 chain $ACTUAL_CHAIN_ID · core $CORE_ADDR · permit2 $PERMIT2 · router $SWAP_ROUTER"
for getter in factory WETH9; do
  answer=$(read_call "$SWAP_ROUTER" "$getter()(address)" 2>/dev/null || true)
  if [ -z "$answer" ] || ! holds_code "$answer"; then
    echo "❌ SWAP_ROUTER does not behave like SwapRouter02: $getter() = '${answer:-<no answer>}' is not a contract"
    exit 1
  fi
  echo "   router $getter() = $answer"
done
confirm_signer
echo "   deployer ($SIGNER_MODE) = $DEPLOYER_ADDR"

run_forge_script script/DeploySwapCoordinator.s.sol:DeploySwapCoordinator
SWAP_COORD_ADDR=$(printed_address 'NEXT_PUBLIC_WITNESS_SWAP_AND_COMMIT_COORDINATOR=')
read_back_swap_wiring

# The coordinator joins the record in place. A FORK REHEARSAL must never
# clobber the real record (select_record_dir).
select_record_dir
mkdir -p "$DEPLOY_DIR"
OUT_RECORD="$DEPLOY_DIR/${ACTUAL_CHAIN_ID}.json"
jq --arg k "$COORDINATOR_KEY" --arg c "$SWAP_COORD_ADDR" '.[$k] = $c' "$RECORD" > "$OUT_RECORD.tmp"
mv "$OUT_RECORD.tmp" "$OUT_RECORD"
# The policy an operated wallet signs under names the coordinator too.
write_signer_policy "$OUT_RECORD"

echo ""
echo "✅ WitnessSwapAndCommitCoordinator = $SWAP_COORD_ADDR  (record: $OUT_RECORD)"
echo "   Bake NEXT_PUBLIC_WITNESS_SWAP_AND_COMMIT_COORDINATOR into the site build; the app reads the router and Permit2 from it."
[ "${SKIP_VERIFY:-}" = "1" ] || verify_record "$OUT_RECORD" "$COORDINATOR_KEY"
