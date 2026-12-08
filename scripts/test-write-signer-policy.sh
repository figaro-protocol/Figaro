#!/usr/bin/env bash
# test-write-signer-policy.sh — holds `write_signer_policy` (scripts/deploy-common.sh)
# on a stand-in record, with no chain: the policy is written beside the record
# from the SDK's source and the record, passes the check, names the record's
# keyless rpcUrl and never the deploy's RPC_URL, carries the published policy's
# token and ceilings; and a record with no rpcUrl writes nothing. Needs sdk/dist.
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
source "$REPO_ROOT/scripts/deploy-common.sh"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
node -e '
const keys = ["figaroCore","attestationCoordinator","witnessSwapAndCommitCoordinator","keyRegistry","membersRegistry","batchVerifier"];
const r = { chainId: 11155111, rpcUrl: "https://ethereum-sepolia-rpc.publicnode.com" };
keys.forEach((k, i) => { r[k] = "0x" + (i + 1).toString(16).padStart(40, "0"); });
require("fs").writeFileSync(process.argv[1], JSON.stringify(r));' "$tmp/11155111.json"
published="$REPO_ROOT/deployments/signer-policy.11155111.json"

RPC_URL=https://provider.invalid/KEY write_signer_policy "$tmp/11155111.json" > "$tmp/out" 2>&1 || { cat "$tmp/out"; echo "FAIL: the policy was not written"; exit 1; }
p="$tmp/signer-policy.11155111.json"
[ -f "$p" ] || { echo "FAIL: no $p"; exit 1; }
node "$REPO_ROOT/sdk/scripts/signer-policy-from-record.mjs" --check "$p" "$tmp/11155111.json" > /dev/null || { echo "FAIL: the written policy fails its check"; exit 1; }
grep -q "provider.invalid" "$p" && { echo "FAIL: the deploy's RPC_URL entered the policy"; exit 1; }
[ "$(jq -r .rpcUrl "$p")" = "https://ethereum-sepolia-rpc.publicnode.com" ] || { echo "FAIL: rpcUrl is not the record's"; exit 1; }
[ "$(jq -c '{token,ceilings}' "$p")" = "$(jq -c '{token,ceilings}' "$published")" ] || { echo "FAIL: token or ceilings not carried from the published policy"; exit 1; }

jq 'del(.rpcUrl)' "$tmp/11155111.json" > "$tmp/r" && mv "$tmp/r" "$tmp/11155111.json"; rm -f "$p"
if (write_signer_policy "$tmp/11155111.json") > "$tmp/out" 2>&1; then echo "FAIL: a record with no rpcUrl wrote a policy"; exit 1; fi
[ -f "$p" ] && { echo "FAIL: a policy stands after a refusal"; exit 1; }
echo "ok — write_signer_policy writes a checked policy from the record, and refuses a record with no rpcUrl"
