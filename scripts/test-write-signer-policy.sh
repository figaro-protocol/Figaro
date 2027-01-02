#!/usr/bin/env bash
# test-write-signer-policy.sh — holds `write_signer_policy` (scripts/deploy-common.sh)
# on a stand-in record, with no chain: the policy is written beside the record
# from the SDK's source and the record, passes the check, carries the published
# policy's token, ceilings and keyless endpoint, or names POLICY_RPC_URL; it
# never names the deploy's own RPC_URL, nor an endpoint a record carries, since
# a record names no endpoint. A policy whose endpoint is a private endpoint of
# the environment, or a chain with no published policy and no POLICY_RPC_URL,
# writes nothing. The generator run alone takes RPC_URL only for the devnet
# (chainId 31337) and otherwise asks for POLICY_RPC_URL. The lockstep guard
# passes the written policy and refuses it with one more address. Needs sdk/dist.
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
source "$REPO_ROOT/scripts/deploy-common.sh"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
stand_in_record() { # <chainId> <path>
  node --input-type=module -e '
const [chainId, path, lib] = process.argv.slice(1);
const { CONTRACTS } = await import(lib);
const r = { chainId: Number(chainId) };
Object.keys(CONTRACTS).forEach((k, i) => { r[k] = "0x" + (i + 1).toString(16).padStart(40, "0"); });
(await import("node:fs")).writeFileSync(path, JSON.stringify(r));' "$1" "$2" "$REPO_ROOT/scripts/release-code-lib.mjs"
}
stand_in_record 11155111 "$tmp/11155111.json"
published="$REPO_ROOT/deployments/signer-policy.11155111.json"
p="$tmp/signer-policy.11155111.json"

# 1. A record with no endpoint: the policy carries the published policy's.
(unset POLICY_RPC_URL; RPC_URL=https://provider.invalid/KEY write_signer_policy "$tmp/11155111.json") > "$tmp/out" 2>&1 || { cat "$tmp/out"; echo "FAIL: the policy was not written"; exit 1; }
[ -f "$p" ] || { echo "FAIL: no $p"; exit 1; }
node "$REPO_ROOT/sdk/scripts/signer-policy-from-record.mjs" --check "$p" "$tmp/11155111.json" > /dev/null || { echo "FAIL: the written policy fails its check"; exit 1; }
lockstep() { bash "$REPO_ROOT/scripts/lint-signer-policy-lockstep.sh" "$tmp" > "$tmp/lockstep" 2>&1; }
lockstep || { cat "$tmp/lockstep"; echo "FAIL: the lockstep guard refuses the written policy"; exit 1; }
cp "$p" "$tmp/written"; extra=0x00000000000000000000000000000000000000ee
jq --arg a "$extra" '.contracts[$a] = ["0x12345678"]' "$tmp/written" > "$p"
lockstep && { echo "FAIL: the lockstep guard passes an address outside the record"; exit 1; }
grep -q "$extra is not an address in 11155111.json" "$tmp/lockstep" || { cat "$tmp/lockstep"; echo "FAIL: the lockstep guard's refusal does not name the extra address"; exit 1; }
mv "$tmp/written" "$p"
grep -qi "warning" "$tmp/out" && { cat "$tmp/out"; echo "FAIL: the generator prints a warning into a deployment's output"; exit 1; }
grep -q "provider.invalid" "$p" && { echo "FAIL: the deploy's RPC_URL entered the policy"; exit 1; }
[ "$(jq -r .rpcUrl "$p")" = "$(jq -r .rpcUrl "$published")" ] || { echo "FAIL: rpcUrl is not the published policy's"; exit 1; }
[ "$(jq -c '{token,ceilings}' "$p")" = "$(jq -c '{token,ceilings}' "$published")" ] || { echo "FAIL: token or ceilings not carried from the published policy"; exit 1; }

# 2. A record written before the deploy stopped naming an endpoint: its endpoint never enters.
jq '. + {rpcUrl: "https://record.invalid"}' "$tmp/11155111.json" > "$tmp/r" && mv "$tmp/r" "$tmp/old.json"
cp "$tmp/old.json" "$tmp/11155111.json"; rm -f "$p"
(unset POLICY_RPC_URL; write_signer_policy "$tmp/11155111.json") > "$tmp/out" 2>&1 || { cat "$tmp/out"; echo "FAIL: the policy was not written for an older record"; exit 1; }
grep -q "record.invalid" "$p" && { echo "FAIL: the record's endpoint entered the policy"; exit 1; }

# 3. POLICY_RPC_URL names the policy's endpoint.
rm -f "$p"
POLICY_RPC_URL=https://policy.example write_signer_policy "$tmp/11155111.json" > "$tmp/out" 2>&1 || { cat "$tmp/out"; echo "FAIL: the policy was not written with POLICY_RPC_URL"; exit 1; }
[ "$(jq -r .rpcUrl "$p")" = "https://policy.example" ] || { echo "FAIL: rpcUrl is not POLICY_RPC_URL"; exit 1; }

# 4. POLICY_RPC_URL equal to a private endpoint of the environment is refused.
for var in RPC_URL SEPOLIA_RPC_URL MAINNET_RPC_URL; do
  rm -f "$p"
  if (export "$var=https://keyed.invalid/KEY"; POLICY_RPC_URL=https://keyed.invalid/KEY write_signer_policy "$tmp/11155111.json") > "$tmp/out" 2>&1; then
    echo "FAIL: a policy naming $var was written"; exit 1
  fi
  [ -f "$p" ] && { echo "FAIL: a policy stands after refusing $var"; exit 1; }
  grep -q "its endpoint is the deploy's own $var" "$tmp/out" || { cat "$tmp/out"; echo "FAIL: the refusal of $var does not name it as the deploy's own endpoint"; exit 1; }
done

# 5. A chain with no published policy and no POLICY_RPC_URL writes nothing.
stand_in_record 4242 "$tmp/4242.json"
if (unset POLICY_RPC_URL; POLICY_TOKEN=0x00000000000000000000000000000000000000aa POLICY_EGRESS=https://ipfs.example \
    write_signer_policy "$tmp/4242.json") > "$tmp/out" 2>&1; then
  echo "FAIL: a chain with no published policy and no POLICY_RPC_URL wrote a policy"; exit 1
fi
[ -f "$tmp/signer-policy.4242.json" ] && { echo "FAIL: a policy stands after a refusal"; exit 1; }
grep -q "chain 4242 has no published policy to carry the endpoint from" "$tmp/out" || { cat "$tmp/out"; echo "FAIL: the refusal does not say the chain has no published policy to carry the endpoint from"; exit 1; }

# 6. The generator run alone, outside the wrapper, on a public chain's record:
#    it never takes the deploy's RPC_URL, and asks for POLICY_RPC_URL; on the
#    devnet (chainId 31337) RPC_URL is the endpoint.
gen="$REPO_ROOT/sdk/scripts/signer-policy-from-record.mjs"
stand_in_record 11155111 "$tmp/alone.json"
if (unset POLICY_RPC_URL PREVIOUS_POLICY; RPC_URL=https://keyed.invalid/KEY POLICY_TOKEN=0x00000000000000000000000000000000000000aa \
    node "$gen" "$tmp/alone.json") > "$tmp/alone.out" 2> "$tmp/alone.err"; then
  echo "FAIL: the generator wrote a policy for chain 11155111 with no POLICY_RPC_URL"; exit 1
fi
grep -q "keyed.invalid" "$tmp/alone.out" && { echo "FAIL: the generator wrote the deploy's RPC_URL into a policy"; exit 1; }
grep -q "POLICY_RPC_URL" "$tmp/alone.err" || { cat "$tmp/alone.err"; echo "FAIL: the generator's refusal does not ask for POLICY_RPC_URL"; exit 1; }
stand_in_record 31337 "$tmp/devnet.json"
(unset POLICY_RPC_URL PREVIOUS_POLICY; RPC_URL=http://127.0.0.1:9545 POLICY_TOKEN=0x00000000000000000000000000000000000000aa \
    node "$gen" "$tmp/devnet.json") > "$tmp/devnet.out" 2> "$tmp/devnet.err" || { cat "$tmp/devnet.err"; echo "FAIL: the generator refused the devnet's RPC_URL"; exit 1; }
[ "$(jq -r .rpcUrl "$tmp/devnet.out")" = "http://127.0.0.1:9545" ] || { echo "FAIL: the devnet policy does not name RPC_URL"; exit 1; }
# 7. A record that names no chain is refused: it is never read as the devnet's.
jq 'del(.chainId)' "$tmp/alone.json" > "$tmp/nochain.json"
if (unset POLICY_RPC_URL PREVIOUS_POLICY; RPC_URL=https://keyed.invalid/KEY POLICY_TOKEN=0x00000000000000000000000000000000000000aa \
    node "$gen" "$tmp/nochain.json") > "$tmp/nochain.out" 2> "$tmp/nochain.err"; then
  echo "FAIL: the generator wrote a policy from a record that names no chain"; exit 1
fi
grep -q "names no chainId" "$tmp/nochain.err" || { cat "$tmp/nochain.err"; echo "FAIL: the refusal does not say the record names no chainId"; exit 1; }
echo "ok — write_signer_policy writes a checked policy with the published or the named keyless endpoint, never the record's or a private one"
