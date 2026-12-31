#!/usr/bin/env bash
# lint-signer-policy-lockstep.sh — a chain's signer policy names the addresses its
# deployment record carries. For every tracked `deployments/signer-policy.<chain>.json`
# with a sibling `deployments/<chain>.json`, every address in the policy's
# `verifyingContracts[]` and the keys of its `contracts{}` must appear among the
# record's address values (compared case-insensitively). The policy's own `token`
# is an external contract and is exempt; a record's non-address values (chainId,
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
#   bash scripts/lint-signer-policy-lockstep.sh --self-test  — prove it fires and stays quiet
set -euo pipefail
cd "$(dirname "$0")/.."

check_dir() {
    node - "$1" <<'JS'
const fs = require("fs"), path = require("path");
const dir = process.argv[2];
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
        .filter((v) => typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v)).map((v) => v.toLowerCase()));
    const token = String(policy.token || "").toLowerCase();
    const named = [...(policy.verifyingContracts || []), ...Object.keys(policy.contracts || {})];
    // A verifier the record lists as replaced is named by the policy's list
    // of the same name and nowhere else: under `verifyingContracts` the
    // wallet could begin a process there.
    const replaced = new Set((Array.isArray(record.retiredBatchVerifiers) ? record.retiredBatchVerifiers : []).map((v) => String(v).toLowerCase()));
    for (const a of policy.retiredBatchVerifiers || []) {
        if (!replaced.has(String(a).toLowerCase())) { console.log(`[signer-policy] ${dir}/${f}: ${a} is not a replaced verifier in ${m[1]}.json`); fail = 1; }
    }
    for (const a of named) {
        const l = String(a).toLowerCase();
        if (l === token) continue;
        if (!recordAddrs.has(l)) { console.log(`[signer-policy] ${dir}/${f}: ${a} is not an address in ${m[1]}.json`); fail = 1; }
    }
}
if (!fail) console.log(`[signer-policy] clean — ${pairs} policy/record pair(s) agree on every address`);
process.exit(fail);
JS
}

if [ "${1:-}" = "--self-test" ]; then
    tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT; fail=0
    printf '{"chainId":1,"figaroCore":"0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","batchVerifier":"0xBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB","tokenAddress":"0xCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC"}\n' > "$tmp/1.json"
    printf '{"chainId":1,"token":"0xcccccccccccccccccccccccccccccccccccccccc","verifyingContracts":["0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","0xBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"],"contracts":{"0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa":["0x01"],"0xcccccccccccccccccccccccccccccccccccccccc":["0x02"]}}\n' > "$tmp/signer-policy.1.json"
    if check_dir "$tmp" >/dev/null; then echo "[signer-policy] self-test: quiet when every address is in the record (case-insensitive; token exempt) — ok"; else echo "[signer-policy] self-test: fired on an agreeing pair — FAIL"; check_dir "$tmp"; fail=1; fi
    sed 's/0xBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"\]/0xDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD"]/' "$tmp/signer-policy.1.json" > "$tmp/p" && mv "$tmp/p" "$tmp/signer-policy.1.json"
    if ! check_dir "$tmp" >/dev/null; then echo "[signer-policy] self-test: fires on an address the record does not carry — ok"; else echo "[signer-policy] self-test: quiet on a stale address — FAIL"; fail=1; fi
    printf '{"chainId":2,"verifyingContracts":["0xEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE"],"contracts":{}}\n' > "$tmp/signer-policy.2.json"; rm "$tmp/signer-policy.1.json"
    if check_dir "$tmp" >/dev/null; then echo "[signer-policy] self-test: a policy with no sibling record is skipped — ok"; else echo "[signer-policy] self-test: fired on a policy without a record — FAIL"; fail=1; fi
    printf '{"chainId":3,"figaroCore":"0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","batchVerifier":"0xBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB","retiredBatchVerifiers":["0x9999999999999999999999999999999999999999"]}\n' > "$tmp/3.json"
    printf '{"chainId":3,"verifyingContracts":["0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],"retiredBatchVerifiers":["0x9999999999999999999999999999999999999999"],"contracts":{}}\n' > "$tmp/signer-policy.3.json"
    if check_dir "$tmp" >/dev/null; then echo "[signer-policy] self-test: quiet on a replaced verifier the record lists — ok"; else echo "[signer-policy] self-test: fired on a replaced verifier the record lists — FAIL"; fail=1; fi
    printf '{"chainId":3,"verifyingContracts":["0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","0x9999999999999999999999999999999999999999"],"contracts":{}}\n' > "$tmp/signer-policy.3.json"
    if ! check_dir "$tmp" >/dev/null; then echo "[signer-policy] self-test: fires on a replaced verifier under verifyingContracts — ok"; else echo "[signer-policy] self-test: quiet on a replaced verifier under verifyingContracts — FAIL"; fail=1; fi
    printf '{"chainId":3,"verifyingContracts":["0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],"retiredBatchVerifiers":["0x8888888888888888888888888888888888888888"],"contracts":{}}\n' > "$tmp/signer-policy.3.json"
    if ! check_dir "$tmp" >/dev/null; then echo "[signer-policy] self-test: fires on a replaced verifier the record does not list — ok"; else echo "[signer-policy] self-test: quiet on a replaced verifier the record does not list — FAIL"; fail=1; fi
    rm "$tmp/3.json" "$tmp/signer-policy.3.json"
    exit $fail
fi

check_dir deployments
