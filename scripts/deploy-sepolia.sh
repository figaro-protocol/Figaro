#!/bin/bash
set -e

# Deploy the full Figaro Protocol stack to Ethereum SEPOLIA, or to another
# chain of the table below (DEPLOY_CHAIN_ID), via script/DeploySepolia.s.sol,
# and write the address record to deployments/<chainId>.json (see
# deployments/README.md).
#
# The wrapper has the guardrail structure of scripts/deploy-mainnet.sh and
# the same env contract: every chain runs the same code under the same rules.
# The treasury is a Safe this wrapper derives and creates by CREATE2 from the
# expectations file, then hands the script as DAO_WALLET; the script deploys
# no mock (DeploySepolia.s.sol's header).
#
# The same wrapper deploys to every chain of its table below, the chain named
# by DEPLOY_CHAIN_ID (default 11155111, Sepolia; 560048, Hoodi): the same
# script, guards, parameters and read-back. The table holds only what the
# chains differ in: the name, the confirmation variable, and whether a
# Uniswap SwapRouter02 stands there for the swap coordinator.
# Each chain's expectations file is deployments/<chainId>.expected.json.
#
#   - refuses to run, in every mode, unless RELEASE_COMMIT names the full sha
#     of the release revision and this checkout builds it: a clean tree that
#     does not differ from it in the code, the guest, the proofs or the build
#     (scripts/check-release-revision.mjs); the deployment record stores it
#     as `releaseCommit` (VERIFIER_ONLY leaves the stored one: the rest of the
#     stack was built at it)
#   - refuses to run unless every required env var is set
#   - refuses to run without an explicit SEPOLIA_DEPLOY_CONFIRM=yes
#     (HOODI_DEPLOY_CONFIRM=yes on Hoodi)
#   - reads the target RPC's chain id back and refuses unless it is
#     DEPLOY_CHAIN_ID — an Anvil FORK of a chain keeps its chain id,
#     which is what makes the fork rehearsal run through this same wrapper
#   - signs on a Ledger: DEPLOYER_ADDRESS names the deployer and
#     DEPLOYER_LEDGER_HD_PATH its account on the device (default
#     m/44'/60'/0'/0/0); forge broadcasts with `--ledger --hd-paths --sender`,
#     and the treasury's Safe is created from the same account. It refuses a
#     PRIVATE_KEY in the environment (an empty one is unset), a .env forge
#     would load that defines PRIVATE_KEY, a device that does not answer or
#     holds another address, an expectations file that is missing or states
#     another wallets.deployer, and one whose treasury Safe the deployer owns
#     while it states no wallets.deployer. Only a local node (an RPC
#     host of 127.0.0.1, localhost or ::1 that answers chain 31337 or as
#     Anvil, such as the fork rehearsal) signs otherwise: with PRIVATE_KEY,
#     or as DEPLOYER_ADDRESS through the node (`--unlocked --sender`)
#     (choose_signer, select_signer, confirm_signer: scripts/deploy-common.sh)
#   - refuses, before any transaction, when SWAP_ROUTER is set and it or
#     PERMIT2 holds no code on the chain: script/DeployBase.s.sol then requires both
#     (_requireSwapVenue), and the treasury's Safe is created before forge runs
#   - refuses, before any transaction, a SWAP_ROUTER or PERMIT2 that differs
#     from the router and the Permit2 the expectations file states for the swap
#     coordinator, a file that leaves either undecided while SWAP_ROUTER is set,
#     and a file that states a router while it is unset (guard_swap_venue,
#     scripts/deploy-common.sh; the verifier-only deploy builds no coordinator)
#   - writes the record FIRST, then verifies every contract it names on
#     Etherscan (scripts/verify-etherscan.mjs, constructor arguments read from
#     forge's broadcast file), unless SKIP_VERIFY=1 (fork rehearsal only: a
#     fork's contracts do not exist on the real Etherscan, so verification
#     there can only fail). A verification that fails after the transactions
#     landed leaves the record written and exits 1; VERIFY_ONLY=1 then
#     verifies the deployment the record names, sending no transaction:
#
#       VERIFY_ONLY=1 RELEASE_COMMIT=<full sha> ETHERSCAN_API_KEY=... ./scripts/deploy-sepolia.sh
#
#   - RECORD_DIR names the directory the record is written to (default
#     deployments/; under SKIP_VERIFY=1, ${TMPDIR:-/tmp}/figaro-rehearsal-deployments)
#
# A broadcast that stopped part way (an RPC failure, a dropped transaction) is
# continued with the same command plus `--resume`: forge resumes from
# broadcast/DeploySepolia.s.sol/11155111/run-latest.json, and the addresses are read
# from that file (scripts/broadcast-addresses.mjs), which refuses unless every
# contract has one creation with a status 0x1 receipt.
#
# Usage:
#   RELEASE_COMMIT=<full sha> \
#   SEPOLIA_DEPLOY_CONFIRM=yes \
#   RPC_URL=https://... \
#   DEPLOYER_ADDRESS=0x... [DEPLOYER_LEDGER_HD_PATH="m/44'/60'/0'/0/0"] \
#   SP1_VERIFIER_GATEWAY=0x... SP1_PROGRAM_VKEY=0x... \
#   ETHERSCAN_API_KEY=... \
#   ./scripts/deploy-sepolia.sh
#
# VERIFIER_ONLY=1 redeploys ONLY FigaroBatchVerifier, via
# script/DeployBatchVerifier.s.sol, beside the stack the record already names:
# the Core, the two registries and their stakes are untouched, and the
# verifier reads none of them. The record is UPDATED in place: only
# batchVerifier and programVKey change.
#
#   VERIFIER_ONLY=1 RELEASE_COMMIT=<full sha> SEPOLIA_DEPLOY_CONFIRM=yes \
#   RPC_URL=https://... DEPLOYER_ADDRESS=0x... \
#   SP1_VERIFIER_GATEWAY=0x... SP1_PROGRAM_VKEY=0x... \
#   ETHERSCAN_API_KEY=... \
#   ./scripts/deploy-sepolia.sh

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

# --resume continues a broadcast that stopped part way (forge's own --resume) and
# reads the addresses from forge's broadcast file, not its output
# (run_forge_script, scripts/deploy-common.sh).
RESUME=
if [ "${1:-}" = "--resume" ]; then RESUME=1; fi
DEPLOY_DIR="$REPO_ROOT/deployments"
# ── The chains this wrapper deploys to, and what they differ in ─────────────
#   CHAIN_NAME          the name the messages use
#   CONFIRM_VAR         the variable that must read "yes" (Guard 1)
#   ROUTER_REQUIRED     1 where a Uniswap SwapRouter02 stands on the chain.
#                       Empty where none does: SWAP_ROUTER must then be unset,
#                       the script deploys no swap coordinator, and the record
#                       holds no `witnessSwapAndCommitCoordinator`
#                       (deployments/<chainId>.expected.json names it under
#                       fingerprintAbsent)
DEPLOY_CHAIN_ID="${DEPLOY_CHAIN_ID:-11155111}"
case "$DEPLOY_CHAIN_ID" in
  11155111)
    CHAIN_NAME=Sepolia; CONFIRM_VAR=SEPOLIA_DEPLOY_CONFIRM
    ROUTER_REQUIRED=1 ;;
  560048)
    CHAIN_NAME=Hoodi; CONFIRM_VAR=HOODI_DEPLOY_CONFIRM
    ROUTER_REQUIRED= ;;
  *)
    echo "❌ DEPLOY_CHAIN_ID=$DEPLOY_CHAIN_ID is not a chain this wrapper deploys to (11155111, 560048)."
    exit 1 ;;
esac
# Every step this wrapper shares with scripts/deploy-mainnet.sh.
source "$SCRIPT_DIR/deploy-common.sh"

# ── Guard 0: the checkout builds the release revision ──────────────────────
# For VERIFY_ONLY and VERIFIER_ONLY too.
guard_release_revision

# ── Verify only: the deployment the record names, no transaction ────────────
verify_only_if_asked "$DEPLOY_CHAIN_ID"

# ── Guard 1: explicit confirmation ──────────────────────────────────────────
if [ "${!CONFIRM_VAR:-}" != "yes" ]; then
  echo "❌ Refusing to deploy to $CHAIN_NAME."
  echo "   This broadcasts real transactions on $CHAIN_NAME, irreversibly for this"
  echo "   deployment. Set $CONFIRM_VAR=yes to proceed."
  exit 1
fi

# The swap-funded on-ramp's Permit2: canonical on every chain of the table (override for a chain that differs).
export PERMIT2="${PERMIT2:-$CANONICAL_PERMIT2}"

# ── Guard 2: every required env var present ─────────────────────────────────
# Required by script/DeploySepolia.s.sol itself (DeployPublicStack in
# script/DeployBase.s.sol, the deployment mainnet runs):
#   PRIVATE_KEY            — run(): vm.envOr("PRIVATE_KEY"); on a local node
#                              only. Unset here, the script broadcasts as forge's
#                              --sender, DEPLOYER_ADDRESS, and the Ledger signs;
#                              a key forge loads beside another sender reverts
#   DAO_WALLET              — _validateEnv(): must be nonzero; set by this wrapper
#                             to the treasury's Safe, never by hand
#   SP1_VERIFIER_GATEWAY    — the gateway the routed verifier is looked up on (Guard 4);
#                             the script binds that route as SP1_VERIFIER, exported here
#   SP1_PROGRAM_VKEY        — _deployProtocol(): must be nonzero
# Required by this script for the target/verification:
#   RPC_URL                 — an RPC endpoint of DEPLOY_CHAIN_ID (or an Anvil fork of it)
#   SWAP_ROUTER             — where ROUTER_REQUIRED: the Uniswap SwapRouter02.
#                             The script deploys the swap coordinator only
#                             where it is set, and _deployProtocol() probes it
#   ETHERSCAN_API_KEY       — unless SKIP_VERIFY=1 (fork rehearsal)
#   DEPLOYER_ADDRESS        — the deployer's address on the Ledger; checked by
#                             choose_signer below, once the chain is known
if [ "${VERIFIER_ONLY:-}" = "1" ]; then
  # Verifier-only: no swap composition.
  require_env SP1_VERIFIER_GATEWAY SP1_PROGRAM_VKEY RPC_URL
else
  require_env SP1_VERIFIER_GATEWAY SP1_PROGRAM_VKEY RPC_URL \
              ${ROUTER_REQUIRED:+SWAP_ROUTER}
  # The script deploys a swap coordinator wherever SWAP_ROUTER is set, so on a
  # chain whose table row names no router a set SWAP_ROUTER is refused: the
  # record would hold a field its expectations file names as absent.
  if [ -z "$ROUTER_REQUIRED" ] && [ -n "${SWAP_ROUTER:-}" ]; then
    echo "❌ Refusing to deploy — SWAP_ROUTER is set, and this wrapper's table names no SwapRouter02 on chain $DEPLOY_CHAIN_ID ($CHAIN_NAME)."
    exit 1
  fi
fi

# ── Guard 3: chain-id read-back before broadcasting ─────────────────────────
# An Anvil FORK of a chain keeps its chain id, which is what makes the fork
# rehearsal run through this same wrapper.
guard_chain_id "$DEPLOY_CHAIN_ID" "$CHAIN_NAME" \
  "   $DEPLOY_CHAIN_ID. DEPLOY_CHAIN_ID names $CHAIN_NAME; point RPC_URL at" \
  "   $CHAIN_NAME (or an Anvil fork of it), or name the chain you meant."

# ── The signer: the Ledger, or PRIVATE_KEY on an Anvil fork alone ───────────
choose_signer "$CHAIN_NAME"

# ── The swap venue stands on the chain ──────────────────────────────────────
# Where SWAP_ROUTER is set, script/DeployBase.s.sol requires PERMIT2 and a
# SwapRouter02 at SWAP_ROUTER (_requireSwapVenue). The treasury's Safe is created below, before forge
# runs, so a venue that is not on the chain is refused here, before any
# transaction. The script still probes the router for behavior.
if [ "${VERIFIER_ONLY:-}" != "1" ] && [ -n "${SWAP_ROUTER:-}" ]; then
  for venue in PERMIT2 SWAP_ROUTER; do
    if ! holds_code "${!venue}"; then
      echo "❌ Refusing to deploy — $venue=${!venue} holds no code on chain $ACTUAL_CHAIN_ID ($CHAIN_NAME)."
      echo "   script/DeployBase.s.sol requires Permit2 and a Uniswap SwapRouter02 (_requireSwapVenue)."
      exit 1
    fi
  done
fi

# ── Guard 4: the SP1 verifier gateway routes the proof form we will produce ──
resolve_sp1_verifier

# ── The verification key is this checkout's relay's ──────────────────────────
guard_program_vkey

# ── SWAP_ROUTER and PERMIT2 are the ones the expectations file states ────────
# The verifier-only deploy builds no swap coordinator.
[ "${VERIFIER_ONLY:-}" = "1" ] || guard_swap_venue

# ── The device holds the deployer, as the expectations file states where it names one ──
confirm_signer

# ── The guest fingerprint the verifier pins, read back from the chain ───────
# Recorded beside the addresses: a relay's guest must hash to exactly this
# value (`sequencer --vkey`), and the sequencer refuses to start otherwise.
# Sets PROGRAM_VKEY_ONCHAIN.
check_pinned_vkey() {
  PROGRAM_VKEY_ONCHAIN=$(cast call --rpc-url "$RPC_URL" "$BATCH_VERIFIER_ADDR" 'programVKey()(bytes32)')
  if [ "$(echo "$PROGRAM_VKEY_ONCHAIN" | tr '[:upper:]' '[:lower:]')" != "$(echo "$SP1_PROGRAM_VKEY" | tr '[:upper:]' '[:lower:]')" ]; then
    echo "❌ The verifier pins $PROGRAM_VKEY_ONCHAIN, not the SP1_PROGRAM_VKEY given ($SP1_PROGRAM_VKEY)."
    exit 1
  fi
  echo "   programVKey pinned = $PROGRAM_VKEY_ONCHAIN"
}

# ── VERIFIER_ONLY: redeploy the batch verifier beside the live stack ───────
if [ "${VERIFIER_ONLY:-}" = "1" ]; then
  RECORD_PATH="$DEPLOY_DIR/${DEPLOY_CHAIN_ID}.json"
  if [ ! -f "$RECORD_PATH" ]; then
    echo "❌ VERIFIER_ONLY needs the live record at $RECORD_PATH — there is no stack to deploy beside."
    exit 1
  fi
  OLD_VERIFIER=$(jq -r .batchVerifier "$RECORD_PATH")

  echo ""
  echo "🚀 Redeploying FigaroBatchVerifier on $CHAIN_NAME (chain id $ACTUAL_CHAIN_ID)..."
  echo "   deployer ($SIGNER_MODE)        = $DEPLOYER_ADDR"
  echo "   replacing FigaroBatchVerifier = $OLD_VERIFIER"
  if [ "${SKIP_VERIFY:-}" = "1" ]; then
    echo "   verification                = SKIPPED (fork rehearsal)"
  fi
  echo ""

  run_forge_script script/DeployBatchVerifier.s.sol:DeployBatchVerifier

  BATCH_VERIFIER_ADDR=$(printed_address 'NEXT_PUBLIC_BATCH_VERIFIER=')
  if [ -z "$BATCH_VERIFIER_ADDR" ]; then
    echo "❌ Could not parse the verifier's address from forge output. Aborting record update."
    echo "   (The broadcast above may still have succeeded —"
    echo "   check the forge output and the chain directly before retrying.)"
    exit 1
  fi

  check_pinned_vkey
  read_back_verifier_wiring

  # Update the record in place: only the verifier and the key it pins change.
  # A FORK REHEARSAL must never clobber the real record.
  select_record_dir
  mkdir -p "$DEPLOY_DIR"
  OUT_RECORD="$DEPLOY_DIR/${ACTUAL_CHAIN_ID}.json"
  echo ""
  echo "✍️  Updating $OUT_RECORD ..."
  jq --arg bv "$BATCH_VERIFIER_ADDR" --arg vk "$PROGRAM_VKEY_ONCHAIN" \
     '.batchVerifier = $bv | .programVKey = $vk' \
     "$RECORD_PATH" > "$OUT_RECORD.tmp"
  mv "$OUT_RECORD.tmp" "$OUT_RECORD"
  write_signer_policy "$OUT_RECORD"

  echo ""
  echo "✅ Verifier redeploy complete!"
  echo ""
  echo "   FigaroBatchVerifier     = $BATCH_VERIFIER_ADDR (was $OLD_VERIFIER)"
  echo "   Record: $OUT_RECORD"
  [ "${SKIP_VERIFY:-}" = "1" ] || verify_record "$OUT_RECORD"
  echo ""
  echo "⚠️  The relay must be rebuilt against the new verifier's key and the site"
  echo "   rebuilt from the updated record."
  exit 0
fi

# ── The treasury's Safe ──────────────────────────────────────────────────────
ensure_treasury_safe

echo ""
echo "🚀 Deploying Figaro Protocol stack to $CHAIN_NAME (chain id $ACTUAL_CHAIN_ID)..."
echo "   deployer ($SIGNER_MODE)        = $DEPLOYER_ADDR"
echo "   dao wallet                  = $DAO_WALLET"
if [ "${SKIP_VERIFY:-}" = "1" ]; then
  echo "   verification                = SKIPPED (fork rehearsal)"
fi
echo ""

read_deployment_block
run_forge_script script/DeploySepolia.s.sol:DeploySepolia

# ── Parse addresses from the script's NEXT_PUBLIC_* summary block ──────────
parse_stack_addresses
# Sepolia's script also prints the treasury it read (DeploySepolia.s.sol).
DAO_TREASURY_ADDR=$(printed_address 'NEXT_PUBLIC_DAO_TREASURY=')

check_pinned_vkey

# ── Guard 5: read the wiring back from the chain ────────────────────────────
# The guard mainnet runs, and one check of Sepolia's own: the treasury the
# script printed is the Safe this wrapper handed it.
read_back_chain_extra() {
  expect_eq "script's DAO treasury"          "$DAO_TREASURY_ADDR"                                                 "$DAO_WALLET"
}
read_back_stack_wiring

# ── Write deployments/<chainId>.json ─────────────────────────────────────────
# daoTreasury is the address DAO_WALLET named, the treasury's Safe, which the
# checks read back.
# A FORK REHEARSAL (SKIP_VERIFY=1) must never clobber the real record
# (select_record_dir, scripts/deploy-common.sh).
finish_deployment "$DAO_TREASURY_ADDR"
