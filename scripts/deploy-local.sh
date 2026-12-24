#!/bin/bash
set -e

# Deploy the full Figaro Protocol stack to local Anvil and auto-write
# addresses into:
#   frontend/.env.local            (frontend)
#   .deployments/local.json         (downstream/manual consumption)
#
# Stack: FigaroCore, AttestationCoordinator, the list of keys (one KeyRegistry:
#        clauses, agreements and process designs, each under its kind), MembersRegistry, WitnessSwapAndCommitCoordinator (+ MockWitnessPermit2,
#        MockSwapVenue), FigaroBatchVerifier, MockERC20, MockPermitToken.
#
# Usage:
#   ./scripts/deploy-local.sh                                  # Anvil (default)
#   RPC_URL=https://... PRIVATE_KEY=0x... ./scripts/deploy-local.sh  # Any chain

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
CORE_ENV="$REPO_ROOT/frontend/.env.local"
DEPLOY_DIR="$REPO_ROOT/.deployments"
CORE_DEPLOYMENT="$DEPLOY_DIR/local.json"

RPC_URL="${RPC_URL:-http://127.0.0.1:8545}"

# Randomized throwaway deployer (devnet default). The universal Anvil
# default-deployer addresses (FigaroCore at 0xCf7Ed3…, MockERC20 at
# 0x5FbDB…, etc. — identical on every dev machine on Earth) collide with
# wallet-security threat lists: MetaMask/Blockaid flags the EIP-712 commit
# signature as "This is a deceptive request" because those exact addresses
# host flagged contracts on public chains. A fresh deployer per deploy
# yields per-machine-unique addresses — which is also what a real network
# deployment looks like. An explicit PRIVATE_KEY env still wins (the
# testnet/mainnet path). Deploy.s.sol mints to anvil[0..19] explicitly,
# so no fixture depends on the deployer identity.
if [ -z "${PRIVATE_KEY:-}" ]; then
    PRIVATE_KEY="0x$(openssl rand -hex 32)"
    DEPLOYER_ADDR=$(cast wallet address --private-key "$PRIVATE_KEY")
    echo "🎲 Throwaway deployer $DEPLOYER_ADDR — funding 10 ETH from anvil[0]"
    cast send "$DEPLOYER_ADDR" --value 10ether \
        --private-key 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80 \
        --rpc-url "$RPC_URL" >/dev/null
fi
export PRIVATE_KEY

# Optional: --verify flag for Etherscan contract verification
VERIFY_FLAG=""
if [ "${VERIFY:-}" = "true" ] || [ "${VERIFY:-}" = "1" ]; then
    if [ -z "${ETHERSCAN_API_KEY:-}" ]; then
        echo "⚠️  VERIFY=true but ETHERSCAN_API_KEY is not set. Skipping verification."
    else
        VERIFY_FLAG="--verify"
    fi
fi

# The guest fingerprint the batch verifier pins: the sequencer this tree
# built reports its own (`sequencer --vkey`; the first derivation takes
# minutes, cached per guest after), so a relay started against this devnet
# passes its startup check (a relay refuses a verifier that pins a key its
# guest does not carry — the audit-relay e2e runs one here). With no binary
# built, Deploy.s.sol pins a dev constant; an explicit SP1_PROGRAM_VKEY wins.
# The binary's key is read by relay_vkey, which takes only a well-formed key
# from a run that ended well; scripts/check-deployment.mjs reads it the same way.
# shellcheck source=deploy-common.sh
source "$SCRIPT_DIR/deploy-common.sh"
SEQUENCER_BIN="$REPO_ROOT/prover/target/release/sequencer"
if [ -z "${SP1_PROGRAM_VKEY:-}" ] && [ -x "$SEQUENCER_BIN" ]; then
    echo "🔑 Reading the built sequencer's guest fingerprint (minutes on a first run)..."
    if SP1_PROGRAM_VKEY=$(relay_vkey "$SEQUENCER_BIN" 2>/dev/null); then
        export SP1_PROGRAM_VKEY
        echo "   the verifier pins $SP1_PROGRAM_VKEY"
    else
        unset SP1_PROGRAM_VKEY
        echo "   the binary printed no fingerprint — the verifier pins the dev constant"
    fi
fi

echo "🚀 Deploying Figaro Protocol stack..."
echo "   rpc=$(printf '%s' "$RPC_URL" | node "$SCRIPT_DIR/url-host.mjs")"
echo ""

echo "📝 Running forge script..."
# --slow: wait for each transaction's receipt before sending the
# next, instead of pipelining all transactions at once. Without it,
# forge's nonce tracking races anvil's instamine + receipt-polling
# loop and a single missed nonce parks the rest in the queued pool,
# hanging the whole deploy. Slightly slower; far more reliable.
FORGE_OUT=$(forge script script/Deploy.s.sol:Deploy \
    --rpc-url "$RPC_URL" \
    --broadcast --slow --via-ir $VERIFY_FLAG 2>&1) || { echo "$FORGE_OUT"; echo "❌ forge script failed — see its output above"; exit 1; }
echo "$FORGE_OUT"

# ── Parse addresses from console.log output (macOS-safe: no grep -P) ────────────
CORE_ADDR=$(echo "$FORGE_OUT"        | grep 'FigaroCore deployed at:'             | grep -oE '0x[0-9a-fA-F]+')
TOKEN_ADDR=$(echo "$FORGE_OUT"       | grep 'MockERC20 deployed at:'              | grep -oE '0x[0-9a-fA-F]+')
PERMIT_ADDR=$(echo "$FORGE_OUT"      | grep 'MockPermitToken deployed at:'        | grep -oE '0x[0-9a-fA-F]+')
ATTESTATION_ADDR=$(echo "$FORGE_OUT" | grep 'AttestationCoordinator deployed at:' | grep -oE '0x[0-9a-fA-F]+')
SWAP_COORD_ADDR=$(echo "$FORGE_OUT"  | grep 'WitnessSwapAndCommitCoordinator deployed at:' | grep -oE '0x[0-9a-fA-F]+')
KEY_ADDR=$(echo "$FORGE_OUT"         | grep 'KeyRegistry deployed at:'            | grep -oE '0x[0-9a-fA-F]+')
MEMBERS_ADDR=$(echo "$FORGE_OUT"    | grep 'MembersRegistry deployed at:'      | grep -oE '0x[0-9a-fA-F]+')
DAO_TREASURY_ADDR=$(echo "$FORGE_OUT" | grep 'MockTreasuryMultisig deployed at:' | grep -oE '0x[0-9a-fA-F]+')
BATCH_VERIFIER_ADDR=$(echo "$FORGE_OUT" | grep 'FigaroBatchVerifier deployed at:' | grep -oE '0x[0-9a-fA-F]+')

if [ -z "$CORE_ADDR" ]; then
  echo "❌ Could not parse FigaroCore address from forge output. Aborting env update."
  exit 1
fi

# ── Gas top-up for anvil[10..19] — belt-and-suspenders, local Anvil only ──
# Anvil MUST be started with `--accounts 47` (devup does) so indices 10-46 are
# unlocked SIGNERS — a default `anvil` only unlocks (and funds) 0-9, and sellers
# beyond anvil[9] (see tests/e2e/seller-roster.ts) cannot sign otherwise.
# `--accounts 47` also funds all 47 with ETH, so this setBalance loop is just a
# safety net for the 10-19 range (22-46 get their ETH from the launch funding —
# a self-seeding spec's dedicated wallets). `anvil_setBalance` only funds gas — it
# does NOT unlock a signer, which is why the launch flag is required. Skipped on
# non-Anvil RPCs (anvil_setBalance is Anvil-only).
if rpc_is_loopback; then
  GAS_ETH=0x21e19e0c9bab2400000  # 10000 ETH, matching anvil's default funding
  for addr in \
    0xBcd4042DE499D14e55001CcbB24a551F3b954096 \
    0x71bE63f3384f5fb98995898A86B02Fb2426c5788 \
    0xFABB0ac9d68B0B445fB7357272Ff202C5651694a \
    0x1CBd3b2770909D4e10f157cABC84C7264073C9Ec \
    0xdF3e18d64BC6A983f673Ab319CCaE4f1a57C7097 \
    0xcd3B766CCDd6AE721141F452C550Ca635964ce71 \
    0x2546BcD3c84621e976D8185a91A922aE77ECEc30 \
    0xbDA5747bFD65F08deb54cb465eB87D40e51B197E \
    0xdD2FD4581271e230360230F9337D5c0430Bf44C0 \
    0x8626f6940E2eb28930eFb4CeF49B2d1F2C9C1199; do
    cast rpc anvil_setBalance "$addr" "$GAS_ETH" --rpc-url "$RPC_URL" >/dev/null 2>&1 || true
  done
  echo "⛽ Funded anvil[10..19] with ETH for gas (launch-independent)."
fi

# ── Helper: update key=value in an env file, or append if absent ───────────────
update_env() {
  local file="$1" key="$2" value="$3"
  if [ -z "$value" ]; then return; fi
  if grep -q "^${key}=" "$file" 2>/dev/null; then
    sed -i.bak "s|^${key}=.*|${key}=${value}|" "$file" && rm -f "${file}.bak"
  else
    echo "${key}=${value}" >> "$file"
  fi
}

# ── Helper: set key=value only if the key is ABSENT ────────────────────────────
# For stable service endpoints (IPFS) — unlike contract addresses, which
# rotate every deploy and must be overwritten, a hand-set custom endpoint
# (Pinata, remote gateway, self-hosted Kubo) must survive a redeploy.
default_env() {
  local file="$1" key="$2" value="$3"
  if grep -q "^${key}=" "$file" 2>/dev/null; then return; fi
  echo "${key}=${value}" >> "$file"
}

# ── Helper: remove a key an earlier deploy wrote and no page reads ─────────────
drop_env() {
  local file="$1" key="$2"
  if grep -q "^${key}=" "$file" 2>/dev/null; then
    sed -i.bak "/^${key}=/d" "$file" && rm -f "${file}.bak"
  fi
}

# ── Multicall3, which carries the order fee with each commit ────────────────
# A public chain holds it at its one address; a local chain does not. On a
# local Anvil with no code there, the canonical runtime code is set at that
# address (scripts/fixtures/multicall3-runtime-code.json, read from a public
# chain), and its hash is checked against the one the fixture states.
MULTICALL3_FIXTURE="$REPO_ROOT/scripts/fixtures/multicall3-runtime-code.json"
MULTICALL3_ADDR=$(jq -r .address "$MULTICALL3_FIXTURE")
if [ "$(cast chain-id --rpc-url "$RPC_URL")" = "31337" ] && [ "$(cast code "$MULTICALL3_ADDR" --rpc-url "$RPC_URL")" = "0x" ]; then
  cast rpc anvil_setCode "$MULTICALL3_ADDR" "$(jq -r .code "$MULTICALL3_FIXTURE")" --rpc-url "$RPC_URL" > /dev/null
  if [ "$(cast keccak "$(cast code "$MULTICALL3_ADDR" --rpc-url "$RPC_URL")")" != "$(jq -r .codeHash "$MULTICALL3_FIXTURE")" ]; then
    echo "❌ Multicall3's code at $MULTICALL3_ADDR does not hash to the fixture's codeHash"
    exit 1
  fi
  echo "   Multicall3 set at $MULTICALL3_ADDR"
fi

# ── The Delegation Framework, which an order on the batch path pays through ──
# As Multicall3 above: a public chain holds its contracts at one address each,
# and a local Anvil gets their runtime code from the fixture
# (scripts/fixtures/delegation-framework-runtime-code.json), each checked
# against the hash the fixture states.
FRAMEWORK_FIXTURE="$REPO_ROOT/scripts/fixtures/delegation-framework-runtime-code.json"
if [ "$(cast chain-id --rpc-url "$RPC_URL")" = "31337" ]; then
  for name in $(jq -r '.contracts | keys[]' "$FRAMEWORK_FIXTURE"); do
    addr=$(jq -r ".contracts[\"$name\"].address" "$FRAMEWORK_FIXTURE")
    if [ "$(cast code "$addr" --rpc-url "$RPC_URL")" != "0x" ]; then continue; fi
    cast rpc anvil_setCode "$addr" "$(jq -r ".contracts[\"$name\"].code" "$FRAMEWORK_FIXTURE")" --rpc-url "$RPC_URL" > /dev/null
    if [ "$(cast keccak "$(cast code "$addr" --rpc-url "$RPC_URL")")" != "$(jq -r ".contracts[\"$name\"].codeHash" "$FRAMEWORK_FIXTURE")" ]; then
      echo "❌ $name's code at $addr does not hash to the fixture's codeHash"
      exit 1
    fi
    echo "   $name set at $addr"
  done
fi

# ── Write frontend/.env.local ─────────────────────────────────────────────────
echo ""
echo "✍️  Updating $CORE_ENV ..."
touch "$CORE_ENV"
update_env "$CORE_ENV" "NEXT_PUBLIC_FIGARO_CORE"              "$CORE_ADDR"
update_env "$CORE_ENV" "NEXT_PUBLIC_TOKEN_ADDRESS"             "$TOKEN_ADDR"
update_env "$CORE_ENV" "NEXT_PUBLIC_PERMIT_TOKEN_ADDRESS"      "$PERMIT_ADDR"
update_env "$CORE_ENV" "NEXT_PUBLIC_ATTESTATION_COORDINATOR"   "$ATTESTATION_ADDR"
update_env "$CORE_ENV" "NEXT_PUBLIC_WITNESS_SWAP_AND_COMMIT_COORDINATOR" "$SWAP_COORD_ADDR"
update_env "$CORE_ENV" "NEXT_PUBLIC_KEY_REGISTRY"              "$KEY_ADDR"
update_env "$CORE_ENV" "NEXT_PUBLIC_MEMBERS_REGISTRY"         "$MEMBERS_ADDR"
update_env "$CORE_ENV" "NEXT_PUBLIC_BATCH_VERIFIER"            "$BATCH_VERIFIER_ADDR"
update_env "$CORE_ENV" "NEXT_PUBLIC_DAO_TREASURY"              "$DAO_TREASURY_ADDR"
# The build names no contract Figaro did not deploy: the swap coordinator
# states its router and Permit2, and a seller names its own payout-routing
# contract (scripts/devnet-payout-routing.sh gives the devnet one).
for stale in NEXT_PUBLIC_PERMIT2 NEXT_PUBLIC_SWAP_ROUTER NEXT_PUBLIC_SWAP_QUOTER NEXT_PUBLIC_MULTISENDER; do
  drop_env "$CORE_ENV" "$stale"
done

# IPFS service endpoints — default to the local Kubo daemon. Set only if
# absent, so a custom endpoint configured by hand survives a redeploy.
default_env "$CORE_ENV" "NEXT_PUBLIC_IPFS_API_URL"     "http://127.0.0.1:5001"
default_env "$CORE_ENV" "NEXT_PUBLIC_IPFS_GATEWAY_URL" "http://127.0.0.1:8080"
# Devnet has no second gateway — the local Kubo node is the whole chain.
default_env "$CORE_ENV" "NEXT_PUBLIC_IPFS_FALLBACK_GATEWAY_URL" ""
# XMTP network: the public dev network on the devnet (empty = dev).
default_env "$CORE_ENV" "NEXT_PUBLIC_XMTP_ENV" ""
# Chain-read defaults — devnet reads Anvil from block 0, so both stay empty:
# the local chain's endpoint is the project's own definition of it
# (lib/shared/chains.ts). A public build names its endpoint for each chain in
# the map and its first block from the deployment record (LOCAL_DEV.md).
default_env "$CORE_ENV" "NEXT_PUBLIC_RPC_URL_BY_CHAIN" ""
default_env "$CORE_ENV" "NEXT_PUBLIC_DEPLOYMENT_BLOCK" ""

# ── Write deployment record ─────────────────────────────────────────────────
echo "✍️  Writing $CORE_DEPLOYMENT ..."
mkdir -p "$DEPLOY_DIR"
cat > "$CORE_DEPLOYMENT" <<EOF
{
  "chainId": 31337,
  "figaroCore": "$CORE_ADDR",
  "tokenAddress": "$TOKEN_ADDR",
  "permitTokenAddress": "$PERMIT_ADDR",
  "attestationCoordinator": "$ATTESTATION_ADDR",
  "witnessSwapAndCommitCoordinator": "$SWAP_COORD_ADDR",
  "keyRegistry": "$KEY_ADDR",
  "membersRegistry": "$MEMBERS_ADDR",
  "batchVerifier": "$BATCH_VERIFIER_ADDR",
  "daoTreasury": "$DAO_TREASURY_ADDR"
}
EOF

# ── Write the local signer policy ────────────────────────────────────────────
# The policy signer (sdk/dist/signer/cli.js) reads .deployments/signer-policy.31337.json:
# the SDK's allowed functions by record key (sdk/src/signer/operatedCalls.ts),
# their selectors computed from the SDK's ABIs, paired with THIS record's
# addresses, token, RPC and egress. The devnet token has 18 decimals, so the
# ceilings are set here (the reference token's 6-decimal ceilings would refuse
# every action). A policy the record cannot produce is removed, never left
# naming a previous deploy's addresses.
SIGNER_POLICY="$DEPLOY_DIR/signer-policy.31337.json"
echo "✍️  Writing $SIGNER_POLICY ..."
if RPC_URL="$RPC_URL" \
    CEILING_PER_ACTION="${CEILING_PER_ACTION:-50000000000000000000}" \
    CEILING_PER_PERIOD="${CEILING_PER_PERIOD:-200000000000000000000}" \
    node "$REPO_ROOT/sdk/scripts/signer-policy-from-record.mjs" "$CORE_DEPLOYMENT" > "$SIGNER_POLICY.tmp"; then
    mv "$SIGNER_POLICY.tmp" "$SIGNER_POLICY"
else
    rm -f "$SIGNER_POLICY.tmp" "$SIGNER_POLICY"
    echo "❌ No signer policy: signer-policy-from-record.mjs could not derive one from $CORE_DEPLOYMENT (its error is above). The policy signer has no policy on this devnet."
fi

echo ""
echo "✅ Deployment complete!"
echo ""
echo "   NEXT_PUBLIC_FIGARO_CORE=$CORE_ADDR"
echo "   NEXT_PUBLIC_TOKEN_ADDRESS=$TOKEN_ADDR"
echo "   NEXT_PUBLIC_PERMIT_TOKEN_ADDRESS=$PERMIT_ADDR"
echo "   NEXT_PUBLIC_ATTESTATION_COORDINATOR=$ATTESTATION_ADDR"
echo "   NEXT_PUBLIC_WITNESS_SWAP_AND_COMMIT_COORDINATOR=$SWAP_COORD_ADDR"
echo "   NEXT_PUBLIC_KEY_REGISTRY=$KEY_ADDR"
echo "   NEXT_PUBLIC_MEMBERS_REGISTRY=$MEMBERS_ADDR"
echo "   NEXT_PUBLIC_BATCH_VERIFIER=$BATCH_VERIFIER_ADDR"
echo "   NEXT_PUBLIC_DAO_TREASURY=$DAO_TREASURY_ADDR"
echo "   NEXT_PUBLIC_IPFS_API_URL / NEXT_PUBLIC_IPFS_GATEWAY_URL / NEXT_PUBLIC_IPFS_FALLBACK_GATEWAY_URL — local Kubo defaults (set only if absent)"
echo "   Deployment: $CORE_DEPLOYMENT"

# ── Clauses — pin specs to IPFS + anchor on the list of keys under the clause kind ─────────────
# Deploy.s.sol deploys the registry but registers NO clauses — Solidity cannot pin
# to IPFS (Deploy.s.sol:77-80). populate-clauses.mjs is the single clause-population
# path (same script prod/testnet/mainnet use) and is idempotent: a clause already on
# the registry is skipped. Running it HERE makes a bare `deploy-local.sh` self-
# sufficient — every deploy ends with the reference clauses pinned + anchored.
# Without it the
# frontend's useClauseSpecs() never loads and the designer/checkout surfaces crash
# with "clause specs not loaded: no structural clauses in the cache".
# The same invocation registers the reference assemblies, as the Sepolia
# genesis does: each assembly's distinct registered agreements on
# the list of keys' agreement entries, then the assembly on the list of keys under the process design kind, with the devnet's
# MockERC20 filled into the denomination pin a written reference leaves
# unfilled (the token populate-test-data.mjs and the e2e specs fill too).

echo ""
echo "📎 Populating clauses, agreements and reference assemblies (pin → IPFS, anchor → the list of keys, each under its kind)..."
(cd "$REPO_ROOT/frontend" && \
    NEXT_PUBLIC_KEY_REGISTRY="$KEY_ADDR" \
    PROCESS_DESIGN_TOKEN_ADDRESS="$TOKEN_ADDR" \
    DEPLOYMENT_RECORD="$CORE_DEPLOYMENT" \
    node scripts/populate-clauses.mjs)

# ── What must hold, checked against the chain ────────────────────────────────
# deployments/31337.expected.json states, ahead of the deploy, what the stack
# and the clause registration must read on chain; check-deployment.mjs reads
# the chain against it. `forge script --via-ir` above leaves the deploy's own
# compiled artifacts in out/, so each contract's code is compared too. The
# devnet run is the rehearsal of deployments/1.expected.json.
# Run on a devnet only: the expectations are 31337's.
if [ "$(cast chain-id --rpc-url "$RPC_URL")" = "31337" ]; then
    echo ""
    echo "🔎 Checking the deployment against deployments/31337.expected.json..."
    # The check fetches each registered clause's spec to read its held-values
    # hint, through the gateway of the node the step above pinned them to.
    RPC_URL="$RPC_URL" IPFS_GATEWAY_URL="${IPFS_GATEWAY_URL:-${NEXT_PUBLIC_IPFS_GATEWAY_URL:-http://127.0.0.1:8080}}" \
        node "$REPO_ROOT/scripts/check-deployment.mjs" \
        "$REPO_ROOT/.deployments/local.json" "$REPO_ROOT/deployments/31337.expected.json" \
        --artifacts "$REPO_ROOT/out"
fi
