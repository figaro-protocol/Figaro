#!/usr/bin/env bash
# test-seed-signer.sh — holds the promise in seed.sh's header, "Each signer's
# address is read and compared with the plan's before anything is sent", off a
# fork, with no chain and no key: `cast` and the script the step would run are
# stand-ins, the plan is read by the real plan.mjs from a stand-in record and
# expectations file. A signer that is not the plan's wallet is refused before
# the step's script starts; the plan's wallet passes, whatever its digits' case.
# Needs sdk/dist (plan.mjs imports it).
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
REAL_NODE=$(command -v node)
PLAN_WALLET=0x00000000000000000000000000000000000000aB
OTHER_WALLET=0x00000000000000000000000000000000000000cd

printf '{"chainId":11155111,"membersRegistry":"0x0000000000000000000000000000000000000001","daoTreasury":"0x0000000000000000000000000000000000000002"}' > "$tmp/record.json"
printf '{"chainId":11155111,"wallets":{"daoOperator":"%s","daoVault":{"record":"daoTreasury"}}}' "$PLAN_WALLET" > "$tmp/expected.json"

mkdir "$tmp/bin"
# cast: the chain id, a node that is not Anvil, and the signer's address from SIGNER.
cat > "$tmp/bin/cast" <<'CAST'
#!/usr/bin/env bash
case "$1 ${2:-}" in
  "chain-id "*) echo 11155111 ;;
  "rpc anvil_nodeInfo") exit 1 ;;
  "wallet address") echo "$SIGNER" ;;
  *) echo "stand-in cast: not expected: $*" >&2; exit 97 ;;
esac
CAST
# node: plan.mjs runs for real; any other script is the step's, and is only recorded.
cat > "$tmp/bin/node" <<NODE
#!/usr/bin/env bash
case "\$1" in
  */scripts/seed/plan.mjs) exec "$REAL_NODE" "\$@" ;;
  *) echo "\$*" >> "$tmp/reached" ;;
esac
NODE
chmod +x "$tmp/bin/cast" "$tmp/bin/node"

run_delegation() { # <signer's address>
  rm -f "$tmp/reached"
  env -u IMPERSONATE PATH="$tmp/bin:$PATH" SIGNER="$1" RPC_URL=http://127.0.0.1:1 \
    DEPLOYMENT_RECORD="$tmp/record.json" EXPECTED="$tmp/expected.json" \
    DAO_OPERATOR_KEY=stand-in DELEGATION_OUT="$tmp/delegation.json" \
    bash "$REPO_ROOT/scripts/seed/seed.sh" delegation > "$tmp/out" 2>&1
}

# 1. Another wallet's key: refused, and the step's script never starts.
if run_delegation "$OTHER_WALLET"; then cat "$tmp/out"; echo "FAIL: a signer that is not the plan's wallet was accepted"; exit 1; fi
grep -q "the daoOperator signer is $OTHER_WALLET; the plan names $PLAN_WALLET" "$tmp/out" || { cat "$tmp/out"; echo "FAIL: the refusal does not name both addresses"; exit 1; }
[ ! -e "$tmp/reached" ] || { cat "$tmp/reached"; echo "FAIL: the step's script started after a refused signer"; exit 1; }

# 2. The plan's wallet, its digits in another case: accepted, and the step's script starts.
run_delegation "$(printf '%s' "$PLAN_WALLET" | tr 'A-F' 'a-f')" || { cat "$tmp/out"; echo "FAIL: the plan's wallet was refused"; exit 1; }
grep -q "dao-operator-delegation.mjs grant" "$tmp/reached" 2>/dev/null || { cat "$tmp/out"; echo "FAIL: the step's script did not start for the plan's wallet"; exit 1; }

echo "OK: seed.sh refuses a signer that is not the plan's wallet"
