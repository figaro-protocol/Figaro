#!/usr/bin/env bash
# Start (or restart) the sequencer in real-Groth16 mode against RPC_TARGET —
# the box-local fork (default) for layer 2, or the live chain for the real
# resolve. Every address comes from the deployment record of the chain
# RPC_TARGET answers for (DEPLOYMENT_RECORD, default
# $FIGARO_DIR/deployments/<chainId>.json); BATCH_VERIFIER overrides the batch
# verifier it names, for a fork-deployed validation verifier. The relay rebuilds the state behind the verifier's root from the
# chain at every start (REBUILD_FROM_CHAIN=1), scanning from the record's
# deployment block, which is at or before the verifier's. The record must name
# the chain RPC_TARGET answers for; a mismatch refuses.
# A value neither the record nor the environment gives refuses too, and so does a
# DAO address with no code on that chain, both before a running relay is
# touched; scripts/prover-box/test-run-sequencer.sh holds that.
# SEQUENCER_PRIVATE_KEY arrives via the invocation environment — never
# written to disk. FIGARO_DIR names the checkout, the one provision.sh put at
# the release commit (default $HOME/Figaro); the binary is built there.
#
# The full sequencer environment table is prover/sequencer/README.md's.
set -euo pipefail
: "${SEQUENCER_PRIVATE_KEY:?}"
RPC_TARGET="${RPC_TARGET:-http://127.0.0.1:8546}"
FIGARO="${FIGARO_DIR:-$HOME/Figaro}"
CHAIN_ID=$(cast chain-id --rpc-url "$RPC_TARGET")
REC="${DEPLOYMENT_RECORD:-$FIGARO/deployments/$CHAIN_ID.json}"
[ -f "$REC" ] || { echo "no deployment record at $REC for chain $CHAIN_ID"; exit 1; }
addr() { jq -r ".$1 // empty" "$REC"; }
[ "$(addr chainId)" = "$CHAIN_ID" ] || { echo "$REC is chain $(addr chainId), RPC_TARGET is chain $CHAIN_ID"; exit 1; }
BATCH_VERIFIER="${BATCH_VERIFIER:-$(addr batchVerifier)}"
LISTEN_ADDR="${LISTEN_ADDR:-127.0.0.1:3001}"
# The recipients of the order fee and the list of keys its designer is read
# from: the record's, and the founder the chain's expectations file states.
# Without them the relay takes no commit.
founder() { jq -r '.wallets.founder // empty' "$FIGARO/deployments/$CHAIN_ID.expected.json"; }
DAO_ADDRESS="${DAO_ADDRESS:-$(addr daoTreasury)}"
KEY_REGISTRY_ADDRESS="${KEY_REGISTRY_ADDRESS:-$(addr keyRegistry)}"
FOUNDER_ADDRESS="${FOUNDER_ADDRESS:-$(founder)}"
REBUILD_FROM_BLOCK="${REBUILD_FROM_BLOCK:-$(addr deploymentBlock)}"

# Everything the new relay needs is checked before the running one is stopped:
# a relay started with an address missing refuses to start, and the one that
# was working would be gone with nothing in its place.
MISSING=""
for name in BATCH_VERIFIER DAO_ADDRESS KEY_REGISTRY_ADDRESS FOUNDER_ADDRESS REBUILD_FROM_BLOCK; do
  [ -n "${!name}" ] || MISSING="$MISSING $name"
done
if [ -n "$MISSING" ]; then
  echo "not started, and no running relay was stopped: $REC and the environment give no value for$MISSING"
  exit 1
fi
# The DAO's address must hold code (docs/DESIGN_DECISIONS.md § 62). A read that
# fails is not read as code.
# shellcheck source=../deploy-common.sh
source "$(dirname "${BASH_SOURCE[0]}")/../deploy-common.sh"
if ! RPC_URL="$RPC_TARGET" holds_code "$DAO_ADDRESS"; then
  echo "not started, and no running relay was stopped: DAO_ADDRESS=$DAO_ADDRESS holds no code on chain $CHAIN_ID, or the node did not answer for it"
  exit 1
fi

pkill -x sequencer 2>/dev/null || true
sleep 1

cd "$FIGARO/prover"
RPC_URL="$RPC_TARGET" \
FIGARO_CORE_ADDRESS="$BATCH_VERIFIER" \
BATCH_VERIFIER_ADDRESS="$BATCH_VERIFIER" \
DAO_ADDRESS="$DAO_ADDRESS" \
KEY_REGISTRY_ADDRESS="$KEY_REGISTRY_ADDRESS" \
FOUNDER_ADDRESS="$FOUNDER_ADDRESS" \
SP1_PROVER="${SP1_PROVER:-cpu}" \
SP1_PROOF_MODE="${SP1_PROOF_MODE:-groth16}" \
BATCH_INTERVAL_SECS="${BATCH_INTERVAL_SECS:-30}" \
STATE_PATH="${STATE_PATH:-$HOME/sequencer-state-$BATCH_VERIFIER.json}" \
REBUILD_FROM_CHAIN=1 \
REBUILD_FROM_BLOCK="$REBUILD_FROM_BLOCK" \
LISTEN_ADDR="$LISTEN_ADDR" \
RUST_LOG=figaro_sequencer=debug,info \
nohup "${SEQUENCER_BIN:-./target/release/sequencer}" > "${SEQUENCER_LOG:-$HOME/sequencer-current.log}" 2>&1 &
echo "sequencer pid $!"
for _ in $(seq 1 "${READY_WAIT_SECS:-600}"); do
  if curl -sf "http://$LISTEN_ADDR/status" > /dev/null; then
    curl -sf "http://$LISTEN_ADDR/status" && echo && echo SEQUENCER-UP
    exit 0
  fi
  sleep 1
done
echo "the sequencer did not answer on $LISTEN_ADDR"; exit 1
