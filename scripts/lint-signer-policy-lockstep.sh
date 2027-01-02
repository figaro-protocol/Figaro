#!/usr/bin/env bash
# lint-signer-policy-lockstep.sh — a chain's signer policy names the addresses its
# deployment record carries. For every tracked `deployments/signer-policy.<chain>.json`
# with a sibling `deployments/<chain>.json`, every address in the policy's
# `verifyingContracts[]` and the keys of its `contracts{}` must appear among the
# record's address values (compared case-insensitively). Two call targets
# are external contracts no record holds, and `contracts{}` alone may name them:
# the policy's own `token`, and Multicall3, at the address sdk/src/orderFee.ts
# states; a record's non-address values (chainId,
# deploymentBlock, programVKey) are not addresses and never match. Every address
# in the policy's `retiredBatchVerifiers[]` must appear in the record's list of
# the same name, and a replaced verifier under `verifyingContracts[]` is a hit.
#
# Why: the policy is what an operated wallet is allowed to sign; a record whose
# address moved (a redeployed verifier) and a policy that kept the old one let the
# signer act on a retired contract and refuse the live one. The derivation script
# (sdk/scripts/signer-policy-from-record.mjs) then fails on every record.
#
# Out of reach: selector drift (an ABI change) and `.deployments/` (gitignored,
# written by scripts/deploy-local.sh). Exit 0 clean, 1 on any hit.
#
#   bash scripts/lint-signer-policy-lockstep.sh              — the tree
#   bash scripts/lint-signer-policy-lockstep.sh <directory>  — the pairs of another directory, by its absolute path
#   bash scripts/lint-signer-policy-lockstep.sh --self-test  — prove it fires and stays quiet
set -euo pipefail
cd "$(dirname "$0")/.."

# multicall3_address: the address the SDK states once, MULTICALL3_ADDRESS in
# sdk/src/orderFee.ts. It is read from the text: that file imports viem and the
# SDK's other files, and this guard runs where neither is installed or built.
multicall3_address() {
    local found
    found=$(sed -nE 's/^export const MULTICALL3_ADDRESS: Address = "(0x[0-9a-fA-F]{40})";$/\1/p' sdk/src/orderFee.ts)
    [ -n "$found" ] || { echo "[signer-policy] sdk/src/orderFee.ts states no MULTICALL3_ADDRESS this guard can read" >&2; return 1; }
    printf '%s\n' "$found"
}

check_dir() {
    local multicall3
    multicall3=$(multicall3_address) || return 1
    node - "$1" "$multicall3" <<'JS'
const fs = require("fs"), path = require("path");
const { isAddressHex } = require("./scripts/same-hex.mjs");
const dir = process.argv[2];
const multicall3 = process.argv[3].toLowerCase();
let fail = 0, pairs = 0;
for (const f of fs.readdirSync(dir)) {
    const m = /^signer-policy\.(\d+)\.json$/.exec(f);
    if (!m) continue;
    const recordPath = path.join(dir, `${m[1]}.json`);
    if (!fs.existsSync(recordPath)) continue;
    pairs++;
    const policy = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
    const record = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    const recordAddrs = new Set(Object.values(record)
        .filter(isAddressHex).map((v) => v.toLowerCase()));
    const token = String(policy.token || "").toLowerCase();
    // A verifier the record lists as replaced is named by the policy's list
    // of the same name and nowhere else: under `verifyingContracts` the
    // wallet could begin a process there.
    const replaced = new Set((Array.isArray(record.retiredBatchVerifiers) ? record.retiredBatchVerifiers : []).map((v) => String(v).toLowerCase()));
    for (const a of policy.retiredBatchVerifiers || []) {
        if (!replaced.has(String(a).toLowerCase())) { console.log(`[signer-policy] ${dir}/${f}: ${a} is not a replaced verifier in ${m[1]}.json`); fail = 1; }
    }
    // Two call targets stand in no record: the token, and Multicall3, which
    // carries the order fee and the commit. Neither is a signing domain.
    const targets = new Set([...recordAddrs, token, multicall3]);
    const outside = [
        ...(policy.verifyingContracts || []).filter((a) => !recordAddrs.has(String(a).toLowerCase())),
        ...Object.keys(policy.contracts || {}).filter((a) => !targets.has(a.toLowerCase())),
    ];
    for (const a of outside) {
        console.log(`[signer-policy] ${dir}/${f}: ${a} is not an address in ${m[1]}.json`);
        fail = 1;
    }
}
if (!fail) console.log(`[signer-policy] clean — ${pairs} policy/record pair(s) agree on every address`);
process.exit(fail);
JS
}

if [ "${1:-}" = "--self-test" ]; then
    tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT; fail=0
    # shellcheck source=guard-common.sh
    source scripts/guard-common.sh
    printf '{"chainId":1,"figaroCore":"0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","batchVerifier":"0xBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB","tokenAddress":"0xCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC"}\n' > "$tmp/1.json"
    printf '{"chainId":1,"token":"0xcccccccccccccccccccccccccccccccccccccccc","verifyingContracts":["0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","0xBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"],"contracts":{"0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa":["0x01"],"0xcccccccccccccccccccccccccccccccccccccccc":["0x02"]}}\n' > "$tmp/signer-policy.1.json"
    self_test_case signer-policy quiet "quiet when every address is in the record (case-insensitive; token exempt)" "fired on an agreeing pair" check_dir "$tmp" || { check_dir "$tmp"; fail=1; }
    sed 's/0xBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"\]/0xDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD"]/' "$tmp/signer-policy.1.json" > "$tmp/p" && mv "$tmp/p" "$tmp/signer-policy.1.json"
    self_test_case signer-policy fires "fires on an address the record does not carry" "quiet on a stale address" check_dir "$tmp" || fail=1
    printf '{"chainId":2,"verifyingContracts":["0xEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE"],"contracts":{}}\n' > "$tmp/signer-policy.2.json"; rm "$tmp/signer-policy.1.json"
    self_test_case signer-policy quiet "a policy with no sibling record is skipped" "fired on a policy without a record" check_dir "$tmp" || fail=1
    printf '{"chainId":3,"figaroCore":"0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","batchVerifier":"0xBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB","retiredBatchVerifiers":["0x9999999999999999999999999999999999999999"]}\n' > "$tmp/3.json"
    printf '{"chainId":3,"verifyingContracts":["0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],"retiredBatchVerifiers":["0x9999999999999999999999999999999999999999"],"contracts":{}}\n' > "$tmp/signer-policy.3.json"
    self_test_case signer-policy quiet "quiet on a replaced verifier the record lists" "fired on a replaced verifier the record lists" check_dir "$tmp" || fail=1
    printf '{"chainId":3,"verifyingContracts":["0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","0x9999999999999999999999999999999999999999"],"contracts":{}}\n' > "$tmp/signer-policy.3.json"
    self_test_case signer-policy fires "fires on a replaced verifier under verifyingContracts" "quiet on a replaced verifier under verifyingContracts" check_dir "$tmp" || fail=1
    printf '{"chainId":3,"verifyingContracts":["0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],"retiredBatchVerifiers":["0x8888888888888888888888888888888888888888"],"contracts":{}}\n' > "$tmp/signer-policy.3.json"
    self_test_case signer-policy fires "fires on a replaced verifier the record does not list" "quiet on a replaced verifier the record does not list" check_dir "$tmp" || fail=1
    rm "$tmp/3.json" "$tmp/signer-policy.3.json"
    # The order fee's bundle: Multicall3 is a call target, and no record holds it.
    printf '{"chainId":4,"figaroCore":"0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}\n' > "$tmp/4.json"
    call_target() { printf '{"chainId":4,"verifyingContracts":["%s"],"contracts":{"0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa":["0x01"],"%s":["0x02"]}}\n' "$1" "$2" > "$tmp/signer-policy.4.json"; }
    core=0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa; bundle=$(multicall3_address)
    call_target "$core" "$bundle"
    self_test_case signer-policy quiet "quiet on Multicall3 as a call target" "fired on Multicall3 as a call target" check_dir "$tmp" || fail=1
    call_target "$core" 0xdddddddddddddddddddddddddddddddddddddddd
    self_test_case signer-policy fires "fires on any other call target outside the record" "quiet on a call target outside the record" check_dir "$tmp" || fail=1
    call_target "$bundle" "$bundle"
    self_test_case signer-policy fires "fires on Multicall3 as a signing domain" "quiet on Multicall3 as a signing domain" check_dir "$tmp" || fail=1
    rm "$tmp/4.json" "$tmp/signer-policy.4.json"
    exit $fail
fi

check_dir "${1:-deployments}"
