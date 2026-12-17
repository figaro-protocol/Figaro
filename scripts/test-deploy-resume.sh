#!/usr/bin/env bash
# A deploy that stops part way, then goes on with --resume, on an Anvil fork of
# Sepolia. Every transaction goes to the fork.
#
#   RELEASE_COMMIT=<full sha> FORK_URL=<keyed RPC of Sepolia> scripts/test-deploy-resume.sh
#
# The wrapper (scripts/deploy-sepolia.sh) runs as scripts/fork-rehearsal.sh runs
# it, the fork signing as the deployer deployments/11155111.expected.json names.
#   1. The deploy goes through a node that refuses every transaction after the
#      first LET_THROUGH (scripts/test-deploy-resume-node.mjs). The wrapper must
#      fail and write no record.
#   2. The same command with --resume, RPC_URL naming the fork itself, which is
#      another node than the first run's. The wrapper must end and write the
#      record.
#   3. scripts/check-deployment.mjs on that record. Nothing may fail but the
#      registrations, which a deploy does not make.
#
#   RELEASE_COMMIT   required; the full sha of the release revision
#   FORK_URL         required; never printed
#   FORK_PORT        default 8547; the refusing node takes the port after it
#   FORK_CUPS        default 50; the compute units a second the fork asks of FORK_URL
#   LET_THROUGH      default 6
#   RELAY_BIN        default prover/target/release/sequencer, the release relay
#   IPFS_GATEWAY_URL default http://127.0.0.1:8080; the check reads files through it
#   OUT_DIR          default ${TMPDIR:-/tmp}/figaro-deploy-resume
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
node "$SCRIPT_DIR/check-release-revision.mjs" "${RELEASE_COMMIT:-}" || exit 1
export RELEASE_COMMIT
: "${FORK_URL:?FORK_URL (a keyed RPC of Sepolia) is required}"
[ "$(cast chain-id --rpc-url "$FORK_URL")" = 11155111 ] || { echo "❌ FORK_URL does not answer for Sepolia"; exit 1; }

FORK_PORT="${FORK_PORT:-8547}"
FORK="http://127.0.0.1:$FORK_PORT"
REFUSING_PORT=$((FORK_PORT + 1))
REFUSING="http://127.0.0.1:$REFUSING_PORT"
LET_THROUGH="${LET_THROUGH:-6}"
OUT_DIR="${OUT_DIR:-${TMPDIR:-/tmp}/figaro-deploy-resume}"
export EXPECTED_FILE="$REPO_ROOT/deployments/11155111.expected.json"
export RELAY_BIN="${RELAY_BIN:-$REPO_ROOT/prover/target/release/sequencer}"
export IPFS_GATEWAY_URL="${IPFS_GATEWAY_URL:-http://127.0.0.1:8080}"
RECORD="$OUT_DIR/records/11155111.json"
mkdir -p "$OUT_DIR/records"
rm -f "$RECORD"
for port in "$FORK_PORT" "$REFUSING_PORT"; do
  if cast chain-id --rpc-url "http://127.0.0.1:$port" > /dev/null 2>&1; then
    echo "❌ something already answers on port $port; choose another FORK_PORT"; exit 1
  fi
done

anvil --quiet --fork-url "$FORK_URL" --port "$FORK_PORT" --chain-id 11155111 \
  --compute-units-per-second "${FORK_CUPS:-50}" --retries 10 --fork-retry-backoff 1500 > "$OUT_DIR/anvil.log" 2>&1 &
ANVIL_PID=$!
node "$SCRIPT_DIR/test-deploy-resume-node.mjs" "$REFUSING_PORT" "$FORK" "$LET_THROUGH" > "$OUT_DIR/node.log" 2>&1 &
NODE_PID=$!
trap 'kill "$ANVIL_PID" "$NODE_PID" 2>/dev/null || true' EXIT
for _ in $(seq 1 60); do cast chain-id --rpc-url "$REFUSING" > /dev/null 2>&1 && break; sleep 1; done
echo "   a fork of chain $(cast chain-id --rpc-url "$REFUSING") at block $(cast block-number --rpc-url "$FORK")"

# The settings of the fork rehearsal. The fork signs, so no key is read.
unset PRIVATE_KEY DAO_WALLET RPGF_GENESIS
exp() { jq -r "$1 // empty" "$EXPECTED_FILE"; }
DEPLOYER_ADDRESS="${DEPLOYER_ADDRESS:-$(exp '.wallets.deployer')}"
FOUNDER_WALLET=$(exp '.wallets.founder')
SUPPORTERS_WALLET=$(exp '.wallets.supporters')
SP1_VERIFIER_GATEWAY=$(exp '.batchVerifier.gateway')
SWAP_ROUTER=$(exp '.witnessSwapAndCommitCoordinator.router')
SP1_PROGRAM_VKEY=$("$RELAY_BIN" --vkey | sed -n 's/^SP1_PROGRAM_VKEY=//p' | tail -1)
export DEPLOYER_ADDRESS FOUNDER_WALLET SUPPORTERS_WALLET SP1_VERIFIER_GATEWAY SWAP_ROUTER SP1_PROGRAM_VKEY
export SP1_PROOF_MODE=groth16 FORGE_GAS_MULTIPLIER=200 SEPOLIA_DEPLOY_CONFIRM=yes SKIP_VERIFY=1 RECORD_DIR="$OUT_DIR/records"
cast rpc anvil_setBalance "$DEPLOYER_ADDRESS" 0x56BC75E2D63100000 --rpc-url "$FORK" > /dev/null # 100 ETH, on the fork only
sent() { cast nonce "$DEPLOYER_ADDRESS" --rpc-url "$FORK"; }

START=$(sent)
if RPC_URL="$REFUSING" bash "$SCRIPT_DIR/deploy-sepolia.sh" > "$OUT_DIR/first.log" 2>&1; then
  echo "❌ the deploy ended through a node that refuses its transactions ($OUT_DIR/first.log)"; exit 1
fi
STOPPED=$(sent)
[ "$((STOPPED - START))" = "$LET_THROUGH" ] || { echo "❌ $((STOPPED - START)) transactions landed, not $LET_THROUGH ($OUT_DIR/first.log)"; exit 1; }
[ ! -e "$RECORD" ] || { echo "❌ the deploy that stopped wrote a record"; exit 1; }
echo "   1. the deploy stopped after $LET_THROUGH transactions and wrote no record"

RPC_URL="$FORK" bash "$SCRIPT_DIR/deploy-sepolia.sh" --resume > "$OUT_DIR/second.log" 2>&1 \
  || { echo "❌ the resume failed ($OUT_DIR/second.log):"; tail -2 "$OUT_DIR/second.log"; exit 1; }
[ -f "$RECORD" ] || { echo "❌ the resume wrote no record"; exit 1; }
echo "   2. --resume sent the other $(($(sent) - STOPPED)) through another node and wrote the record"

RPC_URL="$FORK" node "$SCRIPT_DIR/check-deployment.mjs" "$RECORD" "$EXPECTED_FILE" --artifacts "$REPO_ROOT/out" > "$OUT_DIR/check.log" 2>&1 || true
COUNT=$(grep -E '^[0-9]+ held, [0-9]+ did not\.' "$OUT_DIR/check.log") \
  || { echo "❌ check-deployment did not finish ($OUT_DIR/check.log)"; tail -5 "$OUT_DIR/check.log"; exit 1; }
UNEXPECTED=$(sed -n '/^What does not hold:/,$p' "$OUT_DIR/check.log" | grep '^  - ' | grep -v -E 'not registered|holds no live member stake' || true)
[ -z "$UNEXPECTED" ] || { echo "❌ more than the registrations fails ($OUT_DIR/check.log):"; echo "$UNEXPECTED"; exit 1; }
echo "   3. ${COUNT%%,*}; what does not hold is the registrations, which a deploy does not make"
echo "✅ A deploy that stops goes on with --resume. Logs: $OUT_DIR"
