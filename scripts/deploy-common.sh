# shellcheck shell=bash
#
# deploy-common.sh — the guards and steps the public deploy wrappers share.
#
# Sourced, never run: scripts/deploy-mainnet.sh and scripts/deploy-sepolia.sh
# take every step they have in common from here, so both chains run the same
# guards in the same words, and scripts/deploy-swap-coordinator.sh, which adds
# one contract to a stack that stands, takes its steps from here too. Each wrapper keeps only its chain's
# parameters (chain id, confirmation variable, script name, record shape) and
# its genuine differences. Sourcing defines functions and one constant and
# runs nothing.
#
# The functions read and set the wrapper's variables by name: SCRIPT_DIR,
# REPO_ROOT, DEPLOY_DIR, RPC_URL, ACTUAL_CHAIN_ID, and the addresses
# parse_stack_addresses sets. A function that refuses exits the wrapper.

# The swap-funded on-ramp's Permit2: Uniswap's canonical deployment, at this
# address on Ethereum and Sepolia. On Hoodi the same address holds the same
# code, the chain id and the domain separator it caches aside (read on the
# chain; Uniswap's deployment pages list no Hoodi). The one copy the deploy wrappers read; a
# wrapper's PERMIT2 overrides it for a chain where it differs. The Solidity
# scripts hold no copy: they take PERMIT2 from the environment.
CANONICAL_PERMIT2=0x000000000022D473030F116dDEE9F6B43aC78BA3

# ── Guard 0: the checkout builds the release revision ──────────────────────
# RELEASE_COMMIT names the full sha every bench ran at and the guest key was
# built from. The tree must be clean and must not differ from it in the code,
# the guest, the proofs or the build (scripts/check-release-revision.mjs).
# A missing RELEASE_COMMIT refuses; it is never skipped. It runs first, in
# every mode, since each compiles this tree.
guard_release_revision() {
  node "$REPO_ROOT/scripts/check-release-revision.mjs" "${RELEASE_COMMIT:-}" || {
    echo "❌ Refusing to run: this checkout is not the release revision (RELEASE_COMMIT)."
    exit 1
  }
}

# ── Verification on Etherscan ────────────────────────────────────────────────
# With a record key, that contract alone: a deploy that adds one contract to a
# record holds the build of that one, not of the contracts that stood before.
verify_record() { # <record path> [record key]
  local what="every contract $1 names"
  [ -z "${2:-}" ] || what="$2 of $1"
  echo ""
  echo "🔎 Verifying $what on Etherscan ..."
  if node "$REPO_ROOT/scripts/verify-etherscan.mjs" "$1" --artifacts "$REPO_ROOT/out" ${2:+--only "$2"}; then
    echo "✅ Verified: $what."
  else
    echo "❌ Verification did not complete. The record stands at $1;"
    echo "   rerun only the verification, which sends no transaction:"
    echo "   VERIFY_ONLY=1 RELEASE_COMMIT=$RELEASE_COMMIT RECORD_DIR=$(dirname "$1") ETHERSCAN_API_KEY=... $0"
    exit 1
  fi
}

# ── Verify only: the deployment the record names, no transaction ────────────
verify_only_if_asked() { # <chain id> [record key]
  if [ "${VERIFY_ONLY:-}" = "1" ]; then
    : "${ETHERSCAN_API_KEY:?VERIFY_ONLY needs ETHERSCAN_API_KEY}"
    local record="${RECORD_DIR:-$DEPLOY_DIR}/$1.json"
    [ -f "$record" ] || { echo "❌ no record at $record to verify"; exit 1; }
    # The artifacts must reproduce the deployed creation code: the deploy's own build.
    (cd "$REPO_ROOT" && forge build --via-ir) || exit 1
    verify_record "$record" "${2:-}"
    exit 0
  fi
}

# ── Guard 2: every required env var present ─────────────────────────────────
# ETHERSCAN_API_KEY is required too: verification always runs after the
# record is written, unless SKIP_VERIFY=1 (fork rehearsal).
require_env() { # <variable name>...
  local required=("$@")
  if [ "${SKIP_VERIFY:-}" != "1" ]; then
    required+=(ETHERSCAN_API_KEY)
  fi
  local missing=() var
  for var in "${required[@]}"; do
    if [ -z "${!var:-}" ]; then
      missing+=("$var")
    fi
  done
  if [ "${#missing[@]}" -ne 0 ]; then
    echo "❌ Refusing to deploy — missing required environment variable(s):"
    for var in "${missing[@]}"; do
      echo "   - $var"
    done
    exit 1
  fi
}

# ── Guard 3: chain-id read-back before broadcasting ─────────────────────────
# Sets ACTUAL_CHAIN_ID from the node.
read_chain_id() {
  echo "🔎 Reading chain id from $(printf '%s' "$RPC_URL" | node "$SCRIPT_DIR/url-host.mjs") (scheme and host only) ..."
  ACTUAL_CHAIN_ID=$(cast chain-id --rpc-url "$RPC_URL")
}
# The refusal's closing lines are the wrapper's, since they name its chain.
guard_chain_id() { # <expected chain id> <chain name> <refusal line>...
  local expected="$1" name="$2"
  shift 2
  read_chain_id
  echo "   RPC_URL   = $(printf '%s' "$RPC_URL" | node "$SCRIPT_DIR/url-host.mjs")"
  echo "   chain id  = $ACTUAL_CHAIN_ID (expecting $expected — $name)"
  if [ "$ACTUAL_CHAIN_ID" != "$expected" ]; then
    echo "❌ Refusing to deploy — RPC_URL resolves to chain id $ACTUAL_CHAIN_ID, not"
    printf '%s\n' "$@"
    exit 1
  fi
}

# holds_code: the node answered, and code stands at the address. A node that
# does not answer is never read as code.
holds_code() { # <address>
  local code
  code=$(cast code --rpc-url "$RPC_URL" "$1") || return 1
  [ -n "$code" ] && [ "$code" != "0x" ]
}

# ── The signer ───────────────────────────────────────────────────────────────
# A public chain's deploy signs on a Ledger, never with a key in the
# environment. DEPLOYER_ADDRESS names the deployer and DEPLOYER_LEDGER_HD_PATH
# its account on the device (default m/44'/60'/0'/0/0, the first Ledger Live
# account). Forge broadcasts with `--ledger --hd-paths <path> --sender
# <address>`, and the one transaction the wrapper sends outside forge, the
# creation of the treasury's Safe, is signed on the same account
# (scripts/safe-treasury.mjs, through `cast send --ledger`). For a public
# chain the wrapper refuses a PRIVATE_KEY in the environment, and a `.env`
# that forge would load and that defines PRIVATE_KEY; the Solidity scripts
# also refuse a key beside a sender that is not its own (DeployBase._signer).
#
# A local node is an RPC on a loopback host (127.0.0.1, localhost, ::1) that
# answers as Anvil, or reports chain 31337: the devnet or the fork rehearsal
# (scripts/fork-rehearsal.sh). It signs with PRIVATE_KEY. With no key and
# DEPLOYER_ADDRESS set, the node signs for DEPLOYER_ADDRESS itself
# (`anvil_impersonateAccount`, forge `--unlocked --sender`), so a rehearsal
# deploys from the real deployer's address and runs the sender path.
#
# An empty PRIVATE_KEY is no key: select_signer unsets it before forge runs.
DEFAULT_LEDGER_HD_PATH="m/44'/60'/0'/0/0"
DEPLOY_COMMON_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# rpc_host: the host of RPC_URL, lowercased, with no port, no brackets and no
# credentials.
rpc_host() {
  local rest="${RPC_URL#*://}"
  rest="${rest%%/*}"
  rest="${rest##*@}"
  if [[ "$rest" == \[* ]]; then
    rest="${rest#\[}"
    rest="${rest%%\]*}"
  else
    rest="${rest%%:*}"
  fi
  printf '%s' "$rest" | tr '[:upper:]' '[:lower:]'
}

# rpc_is_loopback: RPC_URL names this machine.
rpc_is_loopback() {
  case "$(rpc_host)" in
    127.0.0.1|localhost|::1) return 0 ;;
    *) return 1 ;;
  esac
}

# rpc_is_anvil: the node at RPC_URL answers Anvil's own method.
rpc_is_anvil() { cast rpc anvil_nodeInfo --rpc-url "$RPC_URL" > /dev/null 2>&1; }

# dotenv_with_key: prints each `.env` forge would load that defines
# PRIVATE_KEY. Forge loads the project's `.env` and the first `.env` found
# from the working directory upward.
dotenv_with_key() {
  local dir="$PWD" files=("$DEPLOY_COMMON_ROOT/.env") f
  while :; do
    if [ -f "$dir/.env" ]; then files+=("$dir/.env"); break; fi
    [ "$dir" = "/" ] && break
    dir=$(dirname "$dir")
  done
  for f in "${files[@]}"; do
    if [ -f "$f" ] && grep -qE '^[[:space:]]*(export[[:space:]]+)?PRIVATE_KEY[[:space:]]*=' "$f"; then
      printf '%s\n' "$f"
    fi
  done | sort -u
}

# select_signer <local: 1 or 0> <chain name>: reads no node and no device.
# Sets SIGNER_MODE (key, impersonated or ledger), DEPLOYER_ADDR and
# FORGE_SIGNER_ARGS. Exports what the Safe step signs with
# (scripts/safe-treasury.mjs): DEPLOYER_LEDGER_HD_PATH in ledger mode,
# DEPLOYER_IMPERSONATE in impersonated mode, PRIVATE_KEY in key mode, and
# unsets the other two.
select_signer() {
  local local_chain="$1" name="$2" with_key
  FORGE_SIGNER_ARGS=()
  [ -n "${PRIVATE_KEY:-}" ] || unset PRIVATE_KEY
  unset DEPLOYER_IMPERSONATE
  if [ "$local_chain" = "1" ]; then
    unset DEPLOYER_LEDGER_HD_PATH
    if [ -n "${PRIVATE_KEY:-}" ]; then
      SIGNER_MODE=key
      DEPLOYER_ADDR=$(cast wallet address --private-key "$PRIVATE_KEY")
      if [ -n "${DEPLOYER_ADDRESS:-}" ] && ! same_hex "$DEPLOYER_ADDRESS" "$DEPLOYER_ADDR"; then
        echo "❌ Refusing to deploy — DEPLOYER_ADDRESS=$DEPLOYER_ADDRESS is not the address of PRIVATE_KEY, $DEPLOYER_ADDR."
        exit 1
      fi
      return
    fi
    if [[ "${DEPLOYER_ADDRESS:-}" =~ ^0x[0-9a-fA-F]{40}$ ]]; then
      SIGNER_MODE=impersonated
      DEPLOYER_ADDR="$DEPLOYER_ADDRESS"
      export DEPLOYER_IMPERSONATE="$DEPLOYER_ADDR"
      FORGE_SIGNER_ARGS=(--unlocked --sender "$DEPLOYER_ADDR")
      return
    fi
    echo "❌ Refusing to deploy — $name is a local node: set PRIVATE_KEY, or DEPLOYER_ADDRESS for the node to sign as that address."
    exit 1
  fi
  if [ -n "${PRIVATE_KEY:-}" ]; then
    echo "❌ Refusing to deploy — PRIVATE_KEY is set, and $name is a public chain, whose deploy signs on a Ledger."
    echo "   Unset PRIVATE_KEY, and set DEPLOYER_ADDRESS to the deployer's address on the device"
    echo "   (DEPLOYER_LEDGER_HD_PATH names its account; default $DEFAULT_LEDGER_HD_PATH)."
    exit 1
  fi
  with_key=$(dotenv_with_key)
  if [ -n "$with_key" ]; then
    echo "❌ Refusing to deploy — forge would load PRIVATE_KEY from $(printf '%s' "$with_key" | tr '\n' ' ')and $name signs on a Ledger."
    echo "   Remove PRIVATE_KEY from that file."
    exit 1
  fi
  if ! [[ "${DEPLOYER_ADDRESS:-}" =~ ^0x[0-9a-fA-F]{40}$ ]]; then
    echo "❌ Refusing to deploy — $name signs on a Ledger: set DEPLOYER_ADDRESS to the deployer's address (0x and 40 hex digits)."
    exit 1
  fi
  SIGNER_MODE=ledger
  DEPLOYER_ADDR="$DEPLOYER_ADDRESS"
  export DEPLOYER_LEDGER_HD_PATH="${DEPLOYER_LEDGER_HD_PATH:-$DEFAULT_LEDGER_HD_PATH}"
  FORGE_SIGNER_ARGS=(--ledger --hd-paths "$DEPLOYER_LEDGER_HD_PATH" --sender "$DEPLOYER_ADDR")
}

# choose_signer <chain name>: select_signer for the node at RPC_URL. Reads
# ACTUAL_CHAIN_ID (guard_chain_id sets it).
choose_signer() {
  if rpc_is_loopback && { [ "$ACTUAL_CHAIN_ID" = "31337" ] || rpc_is_anvil; }; then
    select_signer 1 "$1 (a local node)"
  else
    select_signer 0 "$1"
  fi
  echo "   signer   = $SIGNER_MODE, deployer $DEPLOYER_ADDR"
}

# confirm_signer: run before the first transaction.
#   key           nothing to confirm.
#   impersonated  the node is told to sign for the deployer.
#   ledger        the device's account at DEPLOYER_LEDGER_HD_PATH is
#                 DEPLOYER_ADDRESS. Where the expectations file (EXPECTED_FILE)
#                 states `wallets.deployer`, it is that address; where the
#                 file lists the deployer among the owners of the treasury's
#                 Safe (`treasurySafe.owners`), it must state it, since the
#                 Safe's address is computed from its owners. A file that
#                 names no deployer and no such owner asks nothing more: the
#                 deployer then holds nothing once the deploy ends. A device
#                 that does not answer, another address on it, a missing
#                 expectations file, another deployer there, and a Safe owned
#                 by a deployer the file does not state are each refused.
#                 It asks the device for an address and signs nothing.
confirm_signer() {
  case "$SIGNER_MODE" in
    key) return 0 ;;
    impersonated)
      cast rpc anvil_impersonateAccount "$DEPLOYER_ADDR" --rpc-url "$RPC_URL" > /dev/null || {
        echo "❌ Refusing to deploy — the node did not impersonate $DEPLOYER_ADDR."
        exit 1
      }
      echo "   the node signs for the deployer $DEPLOYER_ADDR (impersonated)"
      return 0 ;;
  esac
  local on_device stated
  on_device=$(cast wallet address --ledger --hd-path "$DEPLOYER_LEDGER_HD_PATH" 2>/dev/null) || {
    echo "❌ Refusing to deploy — the Ledger did not answer at $DEPLOYER_LEDGER_HD_PATH: unlock it and open the Ethereum app."
    exit 1
  }
  if ! same_hex "$on_device" "$DEPLOYER_ADDR"; then
    echo "❌ Refusing to deploy — the Ledger's account at $DEPLOYER_LEDGER_HD_PATH is $on_device, not DEPLOYER_ADDRESS=$DEPLOYER_ADDR."
    exit 1
  fi
  if [ -z "${EXPECTED_FILE:-}" ] || [ ! -f "$EXPECTED_FILE" ]; then
    echo "❌ Refusing to deploy — no expectations file (${EXPECTED_FILE:-EXPECTED_FILE unset}) to name the deployer."
    exit 1
  fi
  stated=$(jq -r '.wallets.deployer | strings' "$EXPECTED_FILE")
  if [ -z "$stated" ]; then
    if [ "$(jq -r '[.treasurySafe.owners[]?] | index("deployer") != null' "$EXPECTED_FILE")" = "true" ]; then
      echo "❌ Refusing to deploy — $EXPECTED_FILE lists the deployer among the owners of the treasury's Safe and states no deployer address (wallets.deployer); write the Ledger's address there."
      exit 1
    fi
    echo "   the Ledger's account at $DEPLOYER_LEDGER_HD_PATH is the deployer $DEPLOYER_ADDR; $EXPECTED_FILE names no deployer, and the treasury's Safe is not its to own"
    return 0
  fi
  if ! [[ "$stated" =~ ^0x[0-9a-fA-F]{40}$ ]]; then
    echo "❌ Refusing to deploy — $EXPECTED_FILE states a deployer that is no address (wallets.deployer: $stated)."
    exit 1
  fi
  if ! same_hex "$stated" "$DEPLOYER_ADDR"; then
    echo "❌ Refusing to deploy — $EXPECTED_FILE names the deployer $stated, and the Ledger signs as $DEPLOYER_ADDR."
    exit 1
  fi
  echo "   the Ledger's account at $DEPLOYER_LEDGER_HD_PATH is the deployer $DEPLOYER_ADDR, as $EXPECTED_FILE states"
}

# ── Guard 4: the SP1 verifier gateway routes the proof form we will produce ──
# The gateway (SP1_VERIFIER_GATEWAY) is where the routed verifier for our sdk
# version's Groth16 (or PLONK, per SP1_PROOF_MODE) proofs is looked up; a
# gateway that routes none means every real proof would revert RouteNotFound.
# UsageCounter binds the verifier immutably, so a wrong binding redeploys the
# whole stack: this guard exists to prevent it.
# FigaroBatchVerifier binds the ROUTED verifier the gateway names for this
# release's proof form, never the gateway itself: a gateway's owner can freeze
# a route, and a frozen route would strand every process open on the batch
# path. The contract refuses a gateway (no `VERIFIER_HASH()`), so the address
# the script passes is the route the preflight resolved. Exports SP1_VERIFIER.
resolve_sp1_verifier() {
  local route_out
  route_out=$(bash "$SCRIPT_DIR/check-sp1-gateway-route.sh") || { printf '%s\n' "$route_out"; exit 1; }
  printf '%s\n' "$route_out"
  export SP1_VERIFIER
  SP1_VERIFIER=$(printf '%s\n' "$route_out" | sed -n 's/^SP1_VERIFIER=//p' | tail -1)
  [ -n "$SP1_VERIFIER" ] || { echo "❌ the route preflight named no verifier"; exit 1; }
}

# ── The verification key is this checkout's relay's ──────────────────────────
# SP1_PROGRAM_VKEY is not taken as given. The verifier pins it for good, and a
# key no built relay holds leaves a batch path nobody can prove on. It must be
# the key this checkout's release relay prints (`sequencer --vkey`; the relay
# embeds the proof program), and the key the expectations file states, which
# is written from the release build before a deploy. This guard holds the
# three to one value; it cannot tell how the relay was built. The release
# build is scripts/prover-box/build-guest.sh, then build-sequencer.sh: a plain
# `cargo build` replaces the reproducible proof program with a host build,
# whose key is another.
# EXPECTED_FILE names another expectations file; scripts/fork-rehearsal.sh
# passes its rehearsal copy. Sets EXPECTED_FILE and RELAY_KEY.
same_hex() { [ "$(printf '%s' "$1" | tr 'A-F' 'a-f')" = "$(printf '%s' "$2" | tr 'A-F' 'a-f')" ]; }

# ── The swap coordinator's outside contracts are the ones the file states ────
# The record names no outside contract, so the expectations file states the
# router and the Permit2 a swap coordinator holds (witnessSwapAndCommitCoordinator
# .router and .permit2), and scripts/check-deployment.mjs reads them back after
# the deploy. Before any transaction, a deploy that will build a coordinator
# (SWAP_ROUTER set) refuses a SWAP_ROUTER or a PERMIT2 that differs from the
# file's, and a file that leaves either undecided (null, or not stated); a
# deploy that builds none refuses a file that states a router. Reads
# EXPECTED_FILE, SWAP_ROUTER and PERMIT2; asks no node.
guard_swap_venue() {
  [ -f "${EXPECTED_FILE:-}" ] || { echo "❌ Refusing to deploy — no expectations file ${EXPECTED_FILE:-(EXPECTED_FILE unset)} to state the swap coordinator's router and Permit2"; exit 1; }
  local getter var stated
  if [ -z "${SWAP_ROUTER:-}" ]; then
    stated=$(jq -r '.witnessSwapAndCommitCoordinator.router? // empty | strings' "$EXPECTED_FILE")
    if [ -n "$stated" ]; then
      echo "❌ Refusing to deploy — $EXPECTED_FILE states the router $stated for the swap coordinator, and SWAP_ROUTER is unset."
      exit 1
    fi
    echo "   swap coordinator              = none: SWAP_ROUTER is unset"
    return 0
  fi
  for getter in router permit2; do
    if [ "$getter" = router ]; then var=SWAP_ROUTER; else var=PERMIT2; fi
    stated=$(jq -r --arg g "$getter" '.witnessSwapAndCommitCoordinator[$g]? // empty | strings' "$EXPECTED_FILE")
    if [[ ! "$stated" =~ ^0x[0-9a-fA-F]{40}$ ]]; then
      echo "❌ Refusing to deploy — $EXPECTED_FILE states no $getter for the swap coordinator (witnessSwapAndCommitCoordinator.$getter), and SWAP_ROUTER asks for one."
      echo "   Write the address there before the deploy."
      exit 1
    fi
    if ! same_hex "${!var:-}" "$stated"; then
      echo "❌ Refusing to deploy — $var=${!var:-(unset)} is not the $getter $stated that $EXPECTED_FILE states."
      exit 1
    fi
  done
  echo "   swap coordinator's router     = $SWAP_ROUTER, Permit2 = $PERMIT2 (as $EXPECTED_FILE states)"
}

guard_program_vkey() {
  EXPECTED_FILE="${EXPECTED_FILE:-$REPO_ROOT/deployments/${ACTUAL_CHAIN_ID}.expected.json}"
  RELAY_BIN="${RELAY_BIN:-$REPO_ROOT/prover/target/release/sequencer}"
  [ -x "$RELAY_BIN" ] || { echo "❌ Refusing to deploy — no release relay at $RELAY_BIN to read the verification key from"; exit 1; }
  RELAY_KEY=$("$RELAY_BIN" --vkey | sed -n 's/^SP1_PROGRAM_VKEY=//p' | tail -1)
  [[ "$RELAY_KEY" =~ ^0x[0-9a-fA-F]{64}$ ]] || { echo "❌ Refusing to deploy — $RELAY_BIN --vkey printed no key"; exit 1; }
  if ! same_hex "$SP1_PROGRAM_VKEY" "$RELAY_KEY"; then
    echo "❌ Refusing to deploy — SP1_PROGRAM_VKEY=$SP1_PROGRAM_VKEY is not the key this checkout's relay holds,"
    echo "   $RELAY_KEY: a verifier that pins it could be proven on by no relay built here."
    exit 1
  fi
  [ -f "$EXPECTED_FILE" ] || { echo "❌ Refusing to deploy — no expectations file $EXPECTED_FILE"; exit 1; }
  local expected_key
  expected_key=$(jq -r '.batchVerifier.programVKey // empty' "$EXPECTED_FILE")
  if ! same_hex "$expected_key" "$RELAY_KEY"; then
    echo "❌ Refusing to deploy — $EXPECTED_FILE states the key ${expected_key:-(none)},"
    echo "   and this checkout's relay holds $RELAY_KEY: write the built key there before the deploy."
    exit 1
  fi
  echo "   verification key            = $RELAY_KEY (the relay's, and the expectations file's)"
}

# ── The rewards schedule starts at this broadcast ───────────────────────────
# RPGF_GENESIS only sets the period ends: a start before the broadcast
# shortens the first period, and a later one lengthens it. The start is the
# chain's present time. A value set by hand must be within an hour of it.
start_schedule_at_chain_time() {
  local chain_now
  chain_now=$(cast block latest --field timestamp --rpc-url "$RPC_URL")
  [[ "$chain_now" =~ ^[0-9]+$ ]] || { echo "❌ Refusing to deploy — the chain's time read as '$chain_now', not a number"; exit 1; }
  if [ -z "${RPGF_GENESIS:-}" ]; then
    export RPGF_GENESIS="$chain_now"
  elif ! [[ "$RPGF_GENESIS" =~ ^[0-9]+$ ]]; then
    echo "❌ Refusing to deploy — RPGF_GENESIS=$RPGF_GENESIS is not a decimal number of seconds; unset it to start the schedule at this broadcast."
    exit 1
  elif [ "$RPGF_GENESIS" -gt $((chain_now + 3600)) ] || [ "$RPGF_GENESIS" -lt $((chain_now - 3600)) ]; then
    echo "❌ Refusing to deploy — RPGF_GENESIS=$RPGF_GENESIS is more than an hour from the chain's time $chain_now;"
    echo "   unset it to start the schedule at this broadcast."
    exit 1
  fi
}

# ── The treasury's Safe ──────────────────────────────────────────────────────
# DAO_WALLET is not an input. The treasury is the Safe the expectations file
# states (treasurySafe: its owners, its threshold, a salt), at the address
# Safe's own factory gives for them by CREATE2. scripts/safe-treasury.mjs
# derives that address, creates the Safe when none stands there (the deploy's
# signer pays: the account select_signer names; the owners sign nothing), and
# checks its owners and threshold. A DAO_WALLET set by hand must be that
# address. Exports DAO_WALLET.
ensure_treasury_safe() {
  local safe_addr
  safe_addr=$(node "$SCRIPT_DIR/safe-treasury.mjs" ensure "$EXPECTED_FILE" --rpc-url "$RPC_URL") || {
    echo "❌ Refusing to deploy — the treasury's Safe is not as $EXPECTED_FILE states it"
    exit 1
  }
  [[ "$safe_addr" =~ ^0x[0-9a-fA-F]{40}$ ]] || { echo "❌ Refusing to deploy — the Safe step printed no address: $safe_addr"; exit 1; }
  if [ -n "${DAO_WALLET:-}" ] && [ "$(printf '%s' "$DAO_WALLET" | tr 'A-F' 'a-f')" != "$(printf '%s' "$safe_addr" | tr 'A-F' 'a-f')" ]; then
    echo "❌ Refusing to deploy — DAO_WALLET=$DAO_WALLET is not the treasury's Safe $safe_addr;"
    echo "   unset it, or state the Safe you mean under treasurySafe in the expectations file."
    exit 1
  fi
  export DAO_WALLET="$safe_addr"
}

# ── The scan window's first block ────────────────────────────────────────────
# Read BEFORE broadcasting, so it is at or below every contract's creation
# block. Frontends read events from here (NEXT_PUBLIC_DEPLOYMENT_BLOCK) —
# public gateways cap eth_getLogs ranges, and a from-genesis scan of a real
# network never loads. Sets DEPLOYMENT_BLOCK.
read_deployment_block() {
  DEPLOYMENT_BLOCK=$(cast block-number --rpc-url "$RPC_URL")
  echo "📝 Running forge script (deployment block $DEPLOYMENT_BLOCK)..."
}

# ── The broadcast ────────────────────────────────────────────────────────────
# --slow: wait for each transaction's receipt before sending the next — see
# deploy-local.sh's identical rationale (nonce-tracking race under
# pipelined broadcast). Verification runs after the record is written
# (verify_record), never inside forge: a verification failure must not lose
# the record of transactions that landed.
# The output is printed whether forge succeeds or fails: under `set -e` a
# failing forge would otherwise exit the wrapper with its output unseen.
# FORGE_GAS_MULTIPLIER (percent) widens forge's gas limits: forge sizes each
# transaction from its own local simulation, and a live chain whose fork
# charges more for the same creation runs the transaction out of gas at
# forge's default 130 — a failed creation that still costs its gas.
# FORGE_SKIP_SIMULATION=1 goes further: forge skips its own simulation and
# takes the node's eth_estimateGas for every transaction, so a chain whose
# rules forge's EVM does not model (Sepolia under Glamsterdam charges about
# seven times forge's figure for a creation) sizes its own transactions;
# pair it with a small multiplier so the largest creation stays under the
# per-transaction gas cap. Sets FORGE_OUT.
# RESUME=1 (the wrappers' --resume): forge continues the broadcast that stopped
# (forge's `--resume`, beside `--broadcast`), and the addresses are read
# from its broadcast file (scripts/broadcast-addresses.mjs), since a resumed run
# prints none of the contracts that landed before the stop. FORGE_OUT then holds
# the lines parse_stack_addresses reads, and DEPLOYMENT_BLOCK is the lowest block
# of a creation, not the chain's head.
# forge_script_args builds the command alone, with the signer's flags
# (select_signer), and sets FORGE_ARGS; the self-test reads it with no device.
forge_script_args() { # <script path:contract>
  FORGE_ARGS=(forge script "$1" --rpc-url "$RPC_URL" --broadcast)
  [ -z "${RESUME:-}" ] || FORGE_ARGS+=(--resume)
  FORGE_ARGS+=(--slow --via-ir)
  [ -z "${FORGE_GAS_MULTIPLIER:-}" ] || FORGE_ARGS+=(--gas-estimate-multiplier "$FORGE_GAS_MULTIPLIER")
  [ -z "${FORGE_SKIP_SIMULATION:-}" ] || FORGE_ARGS+=(--skip-simulation)
  FORGE_ARGS+=(${FORGE_SIGNER_ARGS[@]+"${FORGE_SIGNER_ARGS[@]}"})
}
# A resume sends through the node RPC_URL names now. forge saves the node's
# address with each transaction of the first run, in the sensitive file under
# cache/, and a resume sends the rest there whatever `--rpc-url` says: after a
# node fails, the same command with another RPC_URL would go back to the failed
# one. The saved address is replaced before forge runs, and never printed.
point_resume_at_rpc() { # <script path:contract>
  local saved="$REPO_ROOT/cache/$(basename "${1%%:*}")/$ACTUAL_CHAIN_ID/run-latest.json" pointed
  [ -f "$saved" ] || { echo "❌ nothing to resume: $saved does not exist"; exit 1; }
  pointed=$(RPC_URL="$RPC_URL" jq '.transactions[].rpc = env.RPC_URL' "$saved") \
    || { echo "❌ $saved is not the file forge saves for a resume"; exit 1; }
  printf '%s\n' "$pointed" > "$saved"
}
run_forge_script() { # <script path:contract>
  [ -z "${RESUME:-}" ] || point_resume_at_rpc "$1"
  forge_script_args "$1"
  FORGE_OUT=$("${FORGE_ARGS[@]}" 2>&1) || { echo "$FORGE_OUT"; echo "❌ forge script failed — see its output above"; exit 1; }
  echo "$FORGE_OUT"
  if [ -n "${RESUME:-}" ]; then
    local run_file="$REPO_ROOT/broadcast/$(basename "${1%%:*}")/$ACTUAL_CHAIN_ID/run-latest.json"
    FORGE_OUT=$(node "$SCRIPT_DIR/broadcast-addresses.mjs" "$run_file" --chain-id "$ACTUAL_CHAIN_ID" \
        --founder "$FOUNDER_WALLET" --supporters "$SUPPORTERS_WALLET" --dao "$DAO_WALLET") \
      || { echo "❌ the broadcast file does not show a complete deployment: $run_file"; exit 1; }
    echo "$FORGE_OUT"
    DEPLOYMENT_BLOCK=$(printed_number 'DEPLOYMENT_BLOCK=')
  fi
}

# ── Parse addresses from the script's NEXT_PUBLIC_* summary block ──────────
# Also the genesis balances the script prints from its one allocation
# (FLORIN_GENESIS_*_WEI), which the read-back expects on the chain. A line
# that is missing reads as empty, so the refusal below (or the read-back's)
# names it; under `set -e` a failing grep would end the wrapper unexplained.
printed_address() { echo "$FORGE_OUT" | grep "$1" | grep -oE '0x[0-9a-fA-F]+' || true; }
printed_number() { echo "$FORGE_OUT" | grep "$1" | grep -oE '[0-9]+$' || true; }
parse_stack_addresses() {
  CORE_ADDR=$(printed_address 'NEXT_PUBLIC_FIGARO_CORE=')
  ATTESTATION_ADDR=$(printed_address 'NEXT_PUBLIC_ATTESTATION_COORDINATOR=')
  KEY_ADDR=$(printed_address 'NEXT_PUBLIC_KEY_REGISTRY=')
  MEMBERS_ADDR=$(printed_address 'NEXT_PUBLIC_MEMBERS_REGISTRY=')
  FLORIN_TOKEN_ADDR=$(printed_address 'NEXT_PUBLIC_FLORIN_TOKEN_ADDRESS=')
  USAGE_COUNTER_ADDR=$(printed_address 'NEXT_PUBLIC_USAGE_COUNTER=')
  RPGF_MINTER_ADDR=$(printed_address 'NEXT_PUBLIC_RPGF_MINTER=')
  BATCH_VERIFIER_ADDR=$(printed_address 'NEXT_PUBLIC_BATCH_VERIFIER=')
  SWAP_COORD_ADDR=$(printed_address 'NEXT_PUBLIC_WITNESS_SWAP_AND_COMMIT_COORDINATOR=')
  GENESIS_FOUNDER_WEI=$(printed_number 'FLORIN_GENESIS_FOUNDER_WEI=')
  GENESIS_SUPPORTERS_WEI=$(printed_number 'FLORIN_GENESIS_SUPPORTERS_WEI=')
  GENESIS_DAO_WEI=$(printed_number 'FLORIN_GENESIS_DAO_WEI=')

  if [ -z "$CORE_ADDR" ]; then
    echo "❌ Could not parse FigaroCore address from forge output. Aborting record write."
    echo "   (The broadcast above may still have succeeded or partially succeeded —"
    echo "   check the forge output and the chain directly before retrying.)"
    exit 1
  fi
}

# ── Guard 5: read the wiring back from the chain ────────────────────────────
# Nothing in the stack can be upgraded or re-parameterized, so the deploy is
# the one moment a wrong immutable is cheap to catch. Every binding below is
# read from the deployed contracts and compared with what the wrapper was
# given; a mismatch prints the addresses (the broadcast has happened) and
# refuses to write the record. test/script/DeployWiringTest.t.sol runs the
# same read-back, and more, against the scripts in Foundry. Both chains run
# this one guard: the full stack through read_back_stack_wiring, the Sepolia
# pair redeploy through read_back_pair_wiring, the swap coordinator alone
# through read_back_swap_wiring.
lower() { echo "$1" | tr '[:upper:]' '[:lower:]'; }
expect_eq() { # label, got, want
  if [ "$(lower "$2")" != "$(lower "$3")" ]; then
    echo "❌ wiring: $1 reads $2, expected $3"
    WIRING_FAIL=1
  else
    echo "   ✓ $1"
  fi
}
read_call() { cast call --rpc-url "$RPC_URL" "$1" "$2" "${@:3}"; }

# The pair's bindings: the verifier's three, the counter's six. Reads
# BATCH_VERIFIER_ADDR, USAGE_COUNTER_ADDR, CORE_ADDR, MEMBERS_ADDR,
# KEY_ADDR; sets PROGRAM_VKEY_ONCHAIN.
_expect_pair_wiring() {
  expect_eq "batchVerifier.usageCounter()"  "$(read_call "$BATCH_VERIFIER_ADDR" 'usageCounter()(address)')"   "$USAGE_COUNTER_ADDR"
  expect_eq "batchVerifier.verifier()"       "$(read_call "$BATCH_VERIFIER_ADDR" 'verifier()(address)')"       "$SP1_VERIFIER"
  PROGRAM_VKEY_ONCHAIN=$(read_call "$BATCH_VERIFIER_ADDR" 'programVKey()(bytes32)')
  expect_eq "batchVerifier.programVKey()"    "$PROGRAM_VKEY_ONCHAIN"    "$SP1_PROGRAM_VKEY"
  expect_eq "usageCounter.batchVerifier()"   "$(read_call "$USAGE_COUNTER_ADDR" 'batchVerifier()(address)')"   "$BATCH_VERIFIER_ADDR"
  expect_eq "usageCounter.core()"            "$(read_call "$USAGE_COUNTER_ADDR" 'core()(address)')"            "$CORE_ADDR"
  expect_eq "usageCounter.members()"         "$(read_call "$USAGE_COUNTER_ADDR" 'members()(address)')"         "$MEMBERS_ADDR"
  expect_eq "usageCounter.processDesigns()"  "$(read_call "$USAGE_COUNTER_ADDR" 'processDesigns()(address)')"      "$KEY_ADDR"
}

# The swap coordinator's three bindings. script/DeployBase.s.sol deploys it
# only where SWAP_ROUTER is set; with SWAP_ROUTER unset the script prints no
# coordinator, and the one check is that it printed none.
_expect_swap_wiring() {
  if [ -z "${SWAP_ROUTER:-}" ]; then
    if [ -n "$SWAP_COORD_ADDR" ]; then
      echo "❌ wiring: SWAP_ROUTER is unset, and the script printed a swap coordinator at $SWAP_COORD_ADDR"
      WIRING_FAIL=1
    else
      echo "   · no swap coordinator: SWAP_ROUTER is unset"
    fi
    return
  fi
  if [ -z "$SWAP_COORD_ADDR" ]; then
    echo "❌ wiring: SWAP_ROUTER is $SWAP_ROUTER, and the script printed no swap coordinator"
    WIRING_FAIL=1
    return
  fi
  expect_eq "swapCoordinator.figaroCore()"   "$(read_call "$SWAP_COORD_ADDR" 'figaroCore()(address)')"         "$CORE_ADDR"
  expect_eq "swapCoordinator.permit2()"      "$(read_call "$SWAP_COORD_ADDR" 'permit2()(address)')"            "$PERMIT2"
  expect_eq "swapCoordinator.router()"       "$(read_call "$SWAP_COORD_ADDR" 'router()(address)')"             "$SWAP_ROUTER"
}

# The full stack: the pair, then the compositions, the minter and the
# florin's genesis. A wrapper may define read_back_chain_extra for checks of
# its own, run in the same pass.
read_back_stack_wiring() {
  echo ""
  echo "🔎 Reading the wiring back from chain $ACTUAL_CHAIN_ID ..."
  WIRING_FAIL=0
  _expect_pair_wiring
  expect_eq "attestation.core()"             "$(read_call "$ATTESTATION_ADDR" 'core()(address)')"              "$CORE_ADDR"
  _expect_swap_wiring
  expect_eq "rpgfMinter.florin()"            "$(read_call "$RPGF_MINTER_ADDR" 'florin()(address)')"            "$FLORIN_TOKEN_ADDR"
  expect_eq "rpgfMinter.counter()"           "$(read_call "$RPGF_MINTER_ADDR" 'counter()(address)')"           "$USAGE_COUNTER_ADDR"
  expect_eq "rpgfMinter.members()"           "$(read_call "$RPGF_MINTER_ADDR" 'members()(address)')"           "$MEMBERS_ADDR"
  expect_eq "rpgfMinter.processDesigns()"    "$(read_call "$RPGF_MINTER_ADDR" 'processDesigns()(address)')"        "$KEY_ADDR"
  expect_eq "florin.deployerMintRenounced()" "$(read_call "$FLORIN_TOKEN_ADDR" 'deployerMintRenounced()(bool)')" "true"
  expect_eq "florin.balanceOf(founder)"      "$(read_call "$FLORIN_TOKEN_ADDR" 'balanceOf(address)(uint256)' "$FOUNDER_WALLET" | awk '{print $1}')"    "$GENESIS_FOUNDER_WEI"
  expect_eq "florin.balanceOf(supporters)"   "$(read_call "$FLORIN_TOKEN_ADDR" 'balanceOf(address)(uint256)' "$SUPPORTERS_WALLET" | awk '{print $1}')" "$GENESIS_SUPPORTERS_WEI"
  expect_eq "florin.balanceOf(dao)"          "$(read_call "$FLORIN_TOKEN_ADDR" 'balanceOf(address)(uint256)' "$DAO_WALLET" | awk '{print $1}')"        "$GENESIS_DAO_WEI"
  if declare -F read_back_chain_extra > /dev/null; then
    read_back_chain_extra
  fi

  if [ "$WIRING_FAIL" != "0" ]; then
    echo ""
    echo "❌ The deployed wiring does not match what this script was given. The"
    echo "   broadcast above has happened; these are the addresses it produced:"
    echo "   core=$CORE_ADDR attestation=$ATTESTATION_ADDR keys=$KEY_ADDR"
    echo "   members=$MEMBERS_ADDR florin=$FLORIN_TOKEN_ADDR"
    echo "   usageCounter=$USAGE_COUNTER_ADDR rpgfMinter=$RPGF_MINTER_ADDR"
    echo "   batchVerifier=$BATCH_VERIFIER_ADDR swapCoordinator=$SWAP_COORD_ADDR"
    echo "   No record is written; a stack with a wrong immutable is redeployed, never recorded."
    exit 1
  fi
}

# The pair alone, against the live stack's addresses.
read_back_pair_wiring() {
  echo ""
  echo "🔎 Reading the wiring back from chain $ACTUAL_CHAIN_ID ..."
  WIRING_FAIL=0
  _expect_pair_wiring
  if [ "$WIRING_FAIL" != "0" ]; then
    echo ""
    echo "❌ The redeployed pair's wiring does not match what this script was given."
    echo "   The broadcast above has happened; these are the addresses it produced:"
    echo "   usageCounter=$USAGE_COUNTER_ADDR batchVerifier=$BATCH_VERIFIER_ADDR"
    echo "   No record is updated; a pair with a wrong immutable is redeployed, never recorded."
    exit 1
  fi
}

# The swap coordinator alone, against the live stack's core.
read_back_swap_wiring() {
  echo ""
  echo "🔎 Reading the wiring back from chain $ACTUAL_CHAIN_ID ..."
  WIRING_FAIL=0
  _expect_swap_wiring
  if [ "$WIRING_FAIL" != "0" ]; then
    echo ""
    echo "❌ The swap coordinator's wiring does not match what this script was given."
    echo "   The broadcast above has happened; it produced swapCoordinator=$SWAP_COORD_ADDR"
    echo "   No record is updated; a coordinator with a wrong immutable is redeployed, never recorded."
    exit 1
  fi
}

# ── Where the record goes ────────────────────────────────────────────────────
# A FORK REHEARSAL (SKIP_VERIFY=1) must never clobber the real record — an
# Anvil fork keeps the chain's id, so without this branch a rehearsal writes
# fork addresses over the deployed truth. RECORD_DIR names the directory
# instead. Sets DEPLOY_DIR.
select_record_dir() {
  if [ "${SKIP_VERIFY:-}" = "1" ]; then
    DEPLOY_DIR="${RECORD_DIR:-${TMPDIR:-/tmp}/figaro-rehearsal-deployments}"
    echo ""
    echo "ℹ️  Fork rehearsal — record diverted to $DEPLOY_DIR (deployments/ untouched)"
  else
    DEPLOY_DIR="${RECORD_DIR:-$DEPLOY_DIR}"
  fi
}

# ── What is kept beside the record ──────────────────────────────────────────
# Run after the record is written, each on the record's path, so a fork
# rehearsal's files stay beside its diverted record. A step that fails leaves
# the record standing and prints the one command that writes its file alone.

# The signer policy an operated wallet runs under on this deployment:
# the SDK's allowed functions by record key (sdk/src/signer/operatedCalls.ts),
# paired with THIS record's addresses (sdk/scripts/signer-policy-from-record.mjs),
# and checked against the same source before it replaces the published one.
# The token, the ceilings, the egress and the endpoint carry over from the
# chain's published policy; a chain with none needs POLICY_TOKEN,
# POLICY_EGRESS and POLICY_RPC_URL. The endpoint is a keyless public one: the
# record names no endpoint, and the policy never names the deploy's own
# RPC_URL, SEPOLIA_RPC_URL or MAINNET_RPC_URL.
write_signer_policy() { # <record path>
  local record="$1" chain policy previous endpoint var
  chain=$(jq -r .chainId "$record")
  policy="$(dirname "$record")/signer-policy.$chain.json"
  previous="$REPO_ROOT/deployments/signer-policy.$chain.json"
  local again="   Write it alone: PREVIOUS_POLICY=$previous POLICY_RPC_URL=<keyless endpoint> node sdk/scripts/signer-policy-from-record.mjs $record > $policy"
  endpoint="${POLICY_RPC_URL:-}"
  if [ -z "$endpoint" ] && [ -f "$previous" ]; then
    endpoint=$(jq -r '.rpcUrl // empty' "$previous")
  fi
  if [ -z "$endpoint" ]; then
    echo "❌ No signer policy: chain $chain has no published policy to carry the endpoint from."
    echo "   Set POLICY_RPC_URL to a keyless public endpoint, then:"
    echo "$again"
    exit 1
  fi
  for var in RPC_URL SEPOLIA_RPC_URL MAINNET_RPC_URL; do
    if [ -n "${!var:-}" ] && [ "$endpoint" = "${!var}" ]; then
      echo "❌ No signer policy: its endpoint is the deploy's own $var, and a policy is published."
      echo "   Set POLICY_RPC_URL to a keyless public endpoint, then:"
      echo "$again"
      exit 1
    fi
  done
  if [ ! -f "$previous" ] && { [ -z "${POLICY_TOKEN:-}" ] || [ -z "${POLICY_EGRESS:-}" ]; }; then
    echo "❌ No signer policy: chain $chain has no published policy to carry the token and the egress from."
    echo "   Set POLICY_TOKEN and POLICY_EGRESS (comma-separated), then:"
    echo "$again"
    exit 1
  fi
  echo ""
  echo "✍️  Writing $policy ..."
  if ( [ -f "$previous" ] && export PREVIOUS_POLICY="$previous"
       export POLICY_RPC_URL="$endpoint"
       node "$REPO_ROOT/sdk/scripts/signer-policy-from-record.mjs" "$record" > "$policy.tmp" &&
       node "$REPO_ROOT/sdk/scripts/signer-policy-from-record.mjs" --check "$policy.tmp" "$record" ); then
    mv "$policy.tmp" "$policy"
    echo "   signer policy written: $policy"
  else
    rm -f "$policy.tmp"
    echo "❌ No signer policy: the derivation or its check failed (above). The record stands at $record."
    echo "$again"
    exit 1
  fi
}

# ── After the wiring is read back ───────────────────────────────────────────
# The record, the signer policy, the verification and the summary, the same on
# every public chain.
finish_deployment() { # <treasury address>
  select_record_dir
  local record="$DEPLOY_DIR/${ACTUAL_CHAIN_ID}.json"
  echo ""
  echo "✍️  Writing $record ..."
  mkdir -p "$DEPLOY_DIR"
  # The record names what this deploy deployed, and nothing else: no contract
  # Figaro did not deploy (the swap coordinator states its router and Permit2
  # on the chain) and no endpoint (a reader brings its own; the site's build
  # names the site's).
  # A chain with no router has a record without the swap coordinator the
  # script did not deploy, never an empty field: the expectations file names
  # it under fingerprintAbsent (scripts/check-deployment-fingerprint.mjs).
  jq 'del(.witnessSwapAndCommitCoordinator | select(. == ""))' > "$record.tmp" <<EOF
{
  "chainId": $ACTUAL_CHAIN_ID,
  "figaroCore": "$CORE_ADDR",
  "attestationCoordinator": "$ATTESTATION_ADDR",
  "keyRegistry": "$KEY_ADDR",
  "membersRegistry": "$MEMBERS_ADDR",
  "florinToken": "$FLORIN_TOKEN_ADDR",
  "usageCounter": "$USAGE_COUNTER_ADDR",
  "rpgfMinter": "$RPGF_MINTER_ADDR",
  "batchVerifier": "$BATCH_VERIFIER_ADDR",
  "programVKey": "$PROGRAM_VKEY_ONCHAIN",
  "witnessSwapAndCommitCoordinator": "$SWAP_COORD_ADDR",
  "daoTreasury": "$1",
  "deploymentBlock": $DEPLOYMENT_BLOCK,
  "releaseCommit": "$RELEASE_COMMIT"
}
EOF
  mv "$record.tmp" "$record"
  echo "   record written: $record"
  write_signer_policy "$record"

  # The record stands before any verification: a failure below leaves it, and
  # VERIFY_ONLY=1 resumes the verification alone.
  [ "${SKIP_VERIFY:-}" = "1" ] || verify_record "$record"

  echo ""
  echo "✅ Deployment complete!"
  echo ""
  echo "   FigaroCore              = $CORE_ADDR"
  echo "   AttestationCoordinator  = $ATTESTATION_ADDR"
  echo "   KeyRegistry             = $KEY_ADDR"
  echo "   MembersRegistry         = $MEMBERS_ADDR"
  echo "   FlorinToken             = $FLORIN_TOKEN_ADDR"
  echo "   UsageCounter            = $USAGE_COUNTER_ADDR"
  echo "   RpgfMinter              = $RPGF_MINTER_ADDR"
  echo "   FigaroBatchVerifier     = $BATCH_VERIFIER_ADDR"
  if [ -n "$SWAP_COORD_ADDR" ]; then
    echo "   WitnessSwapAndCommitCoordinator = $SWAP_COORD_ADDR (router $SWAP_ROUTER, permit2 $PERMIT2)"
  fi
  echo "   DAO treasury (DAO_WALLET) = $1"
  echo "   Record: $record"
  echo ""
  echo "⚠️  Clauses are NOT registered by this script (Solidity cannot pin to"
  echo "   IPFS — see DeployMainnet.s.sol's comment). Run"
  echo "   frontend/scripts/populate-clauses.mjs against the new"
  echo "   NEXT_PUBLIC_KEY_REGISTRY=$KEY_ADDR with production IPFS"
  echo "   pinning credentials before the deployment is usable."
}
