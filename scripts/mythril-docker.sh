#!/bin/bash
# Mythril over one contract of src/, in Docker (image mythril/myth).
#
#   ./scripts/mythril-docker.sh [contract-path] [extra mythril args]
#
# The contract analyzed is the one named as its file (src/core/kernel/FigaroCore.sol
# is FigaroCore). The compiler is the one foundry.toml names. Mythril's own
# download of it (--solv) asks solc-bin.ethereum.org, a name that no longer
# resolves, so this script fetches the static Linux build from
# binaries.soliditylang.org, checks it against that list's sha256, and mounts
# it as the container's solc. The settings are foundry.toml's: the optimizer at
# its run count, the EVM version, and the remappings of remappings.txt.
#
# Needs docker, curl and jq, on Linux x86-64 (the compiler build is Linux's).
# The cache (the compiler and the settings file) is MYTHRIL_CACHE, by default
# ~/.cache/figaro-mythril.
set -euo pipefail

PROJECT_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
CONTRACT_PATH=${1:-src/core/kernel/FigaroCore.sol}
shift || true
CONTRACT_NAME=$(basename "$CONTRACT_PATH" .sol)
[ -f "$PROJECT_ROOT/$CONTRACT_PATH" ] || { echo "no contract at $CONTRACT_PATH"; exit 1; }
[ -d "$PROJECT_ROOT/lib/openzeppelin-contracts" ] || { echo "lib/ is empty: run git submodule update --init --recursive"; exit 1; }

# shellcheck source=foundry-settings.sh
source "$PROJECT_ROOT/scripts/foundry-settings.sh"
SOLC_VERSION=$(foundry_setting solc)
EVM_VERSION=$(foundry_setting evm_version)
OPTIMIZER_RUNS=$(foundry_setting optimizer_runs)
[ -n "$SOLC_VERSION" ] && [ -n "$EVM_VERSION" ] && [ -n "$OPTIMIZER_RUNS" ] \
  || { echo "foundry.toml names no solc, evm_version or optimizer_runs"; exit 1; }

CACHE="${MYTHRIL_CACHE:-$HOME/.cache/figaro-mythril}"
mkdir -p "$CACHE"
SOLC="$CACHE/solc-$SOLC_VERSION"
if [ ! -x "$SOLC" ]; then
  LIST=$(curl -fsSL https://binaries.soliditylang.org/linux-amd64/list.json)
  BUILD=$(printf '%s' "$LIST" | jq -r --arg v "$SOLC_VERSION" '.builds[] | select(.version == $v) | .path')
  SHA=$(printf '%s' "$LIST" | jq -r --arg v "$SOLC_VERSION" '.builds[] | select(.version == $v) | .sha256' | sed 's/^0x//')
  [ -n "$BUILD" ] && [ -n "$SHA" ] || { echo "binaries.soliditylang.org lists no Linux build of solc $SOLC_VERSION"; exit 1; }
  curl -fsSL "https://binaries.soliditylang.org/linux-amd64/$BUILD" -o "$SOLC.part"
  echo "$SHA  $SOLC.part" | sha256sum -c - > /dev/null || { echo "the solc $SOLC_VERSION download does not match its listed sha256"; rm -f "$SOLC.part"; exit 1; }
  chmod +x "$SOLC.part"
  mv "$SOLC.part" "$SOLC"
fi

# The remappings, each made absolute under the container's mount.
jq -Rn --arg evm "$EVM_VERSION" --argjson runs "$OPTIMIZER_RUNS" \
  '{remappings: [inputs | select(length > 0) | sub("="; "=/workspace/")], optimizer: {enabled: true, runs: $runs}, evmVersion: $evm}' \
  < "$PROJECT_ROOT/remappings.txt" > "$CACHE/solc.json"

docker run --rm \
  -v "$PROJECT_ROOT:/workspace:ro" \
  -v "$SOLC:/usr/local/bin/solc:ro" \
  -v "$CACHE/solc.json:/solc.json:ro" \
  -w /workspace mythril/myth \
  analyze "/workspace/$CONTRACT_PATH:$CONTRACT_NAME" \
  --solc-json /solc.json --execution-timeout 300 "$@"
