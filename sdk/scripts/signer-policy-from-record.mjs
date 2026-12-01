#!/usr/bin/env node
// A signer policy derived from one deployment record, or a published policy
// checked against the same derivation.
//
// Which functions an operated wallet may call on each contract is a fact about
// the code, stated once in the SDK by record key and function NAME
// (sdk/src/signer/operatedCalls.ts, `OPERATED_CALLS` and `SIGNING_DOMAINS`);
// each selector is computed from the SDK's ABIs. The addresses are a fact
// about one deployment, read from its record. So a policy is the source paired
// with a record, and no deployment's policy file is the template of another's.
//
//   node sdk/scripts/signer-policy-from-record.mjs .deployments/local.json > .deployments/signer-policy.31337.json
//
// Derive: the record's `tokenAddress` becomes the policy's token (the approve
// target); a local run's egress is its own RPC and Kubo API. Every record key
// the source names must stand in the record as an address, or nothing is
// written. Ceilings are the owner's choice, not the code's: they are copied
// from the reference policy (deployments/signer-policy.11155111.json, its
// `ceilings` alone) unless CEILING_PER_ACTION / CEILING_PER_PERIOD (token base
// units) say otherwise — the reference token has 6 decimals, a devnet's 18.
//
//   node sdk/scripts/signer-policy-from-record.mjs --check deployments/signer-policy.11155111.json deployments/11155111.json
//
// Check: the published policy's `contracts` and `verifyingContracts` against
// the source paired with the record it was made for. Exit 1 when a key the
// record holds is granted other selectors than the source computes, when a
// granted address is no address of the record, or when the signing domains
// differ. Reported without failing: a key the source names that the record
// does not hold, and a granted contract under a record key the source does not
// name — that record changes only when its stack is redeployed.
//
// Built output: run `npm run build` in sdk/ when dist/ is stale.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { policyCallsFromRecord, checkPolicyCalls } from "../dist/signer/operatedCalls.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");
const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8"));

if (process.argv[2] === "--check") {
    const [policyPath, recordPath] = process.argv.slice(3);
    if (!policyPath || !recordPath) { console.error("usage: signer-policy-from-record.mjs --check <policy.json> <record.json>"); process.exit(2); }
    const c = checkPolicyCalls(readJson(policyPath), readJson(recordPath));
    const fail = c.mismatched.length + c.domains.length;
    for (const m of c.mismatched) {
        console.log(`✗ ${m.key ?? "(no record key)"} ${m.address}: the policy grants ${JSON.stringify(m.policyOnly)} the source does not compute; the source allows ${JSON.stringify(m.sourceOnly)} the policy does not grant`);
    }
    for (const d of c.domains) console.log(`✗ verifyingContracts: ${d} differs from the source's signing domains`);
    for (const k of c.notInRecord) console.log(`· ${k}: the source names it and ${recordPath} does not hold it (reported: the record changes at its redeploy)`);
    for (const u of c.unnamed) console.log(`· ${u.key} ${u.address}: granted ${JSON.stringify(u.selectors)} under a record key the source does not name (reported: the record changes at its redeploy)`);
    console.log(fail ? `${fail} failure(s)` : "every key the record holds is granted what the source computes");
    process.exit(fail ? 1 : 0);
}

const recordPath = process.argv[2];
if (!recordPath) { console.error("usage: signer-policy-from-record.mjs <deployment-record.json> | --check <policy.json> <record.json>"); process.exit(2); }

const reference = readJson(path.join(root, "deployments", "signer-policy.11155111.json"));
const record = readJson(recordPath);
const token = record.tokenAddress ?? record.token;
if (!token) { console.error("the record names no tokenAddress"); process.exit(1); }

const calls = policyCallsFromRecord(record, token);
if (calls.missing.length) { console.error(`cannot map: ${calls.missing.map((k) => `${k} (not in ${recordPath})`).join(", ")}`); process.exit(1); }
const rpcUrl = process.env.RPC_URL ?? "http://127.0.0.1:8545";
const policy = {
    chainId: Number(record.chainId ?? 31337),
    verifyingContracts: calls.verifyingContracts,
    contracts: calls.contracts,
    token,
    ceilings: {
        ...reference.ceilings,
        ...(process.env.CEILING_PER_ACTION ? { perAction: process.env.CEILING_PER_ACTION } : {}),
        ...(process.env.CEILING_PER_PERIOD ? { perPeriod: process.env.CEILING_PER_PERIOD } : {}),
    },
    egress: [rpcUrl, process.env.IPFS_API_URL ?? "http://127.0.0.1:5001"],
    rpcUrl,
};
process.stdout.write(JSON.stringify(policy, null, 2) + "\n");
