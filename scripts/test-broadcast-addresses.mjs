#!/usr/bin/env node
// scripts/broadcast-addresses.mjs: the deployed addresses read from forge's
// broadcast file, for `--resume` (scripts/deploy-common.sh, run_forge_script).
//
//   node --test scripts/test-broadcast-addresses.mjs
//
// The fixture, scripts/fixtures/broadcast-run-latest.json, is a real broadcast
// file of the Sepolia deploy (its hashes, addresses, blocks and mint calls), cut
// down: the init code and gas fields are dropped (the module reads none), the
// three registries of an older build stand as the one KeyRegistry, and nothing
// else is changed. A broadcast file holds no key.
//
// Cases: (a) a complete file gives the expected name -> address map and genesis
// balances; (b) a file stopped half way, one CREATE with no receipt, or with a
// failed one, is refused naming the contract; a contract created twice and a file
// of another chain are refused; (c) the wrapper's stdout parser
// (parse_stack_addresses, run in bash) and this parser agree on one complete run;
// (d) a run with no swap coordinator (no SWAP_ROUTER) gives no line for it;
// (e) the wrapper's read-back of the swap coordinator follows SWAP_ROUTER.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { addressesFromBroadcast, genesisFromBroadcast, printedLines, PRINTED_NAMES } from "./broadcast-addresses.mjs";
import { VERIFIED_CONTRACTS } from "./verify-etherscan.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixture = () => JSON.parse(fs.readFileSync(path.join(root, "scripts/fixtures/broadcast-run-latest.json"), "utf8"));
const WALLETS = {
    founder: "0xB4592b12F02a46a8FD8529CE992f067403BDe3e9",
    supporters: "0xE75DA40Ee55ecECBc1161A4dD6798086b968C87C",
    dao: "0x0f222950011d0a37670d5290e04739491CEc7386",
};
const EXPECTED = {
    figaroCore: "0x771504ba5fb9de9481ae276a639d4997d2f55c0f",
    attestationCoordinator: "0x008d0943a4a0d5b41ce5ae12470e8373459a5442",
    keyRegistry: "0xcc8c84cadf3ab588c45170ddda95341f96a656bb",
    membersRegistry: "0x406d5c62988cbc885d8c329fd97059efab10b32a",
    florinToken: "0x36e989bbcd8abe737e51ed2bbcc636663ffb4c20",
    usageCounter: "0x4ec822f03014c1b3baf266118d5830cd351dbe4f",
    rpgfMinter: "0xf0198ffa5934a36ede5ddeb96fc6b50ae71dd417",
    batchVerifier: "0x1dbf8eac5c22fde9400793c9f051aa087baefd9d",
    witnessSwapAndCommitCoordinator: "0x37b004569ab0c20d10f92087ed02d605df544e1b",
};
const hashOf = (run, name) => run.transactions.find((t) => t.contractName === name && t.transactionType === "CREATE").hash;

test("(a) a complete broadcast file gives the expected map and genesis balances", () => {
    const map = addressesFromBroadcast(fixture(), { chainId: 11155111 });
    for (const [k, v] of Object.entries(EXPECTED)) assert.equal(map[k], v, k);
    assert.equal(map.deploymentBlock, 0xba396e);
    const g = genesisFromBroadcast(fixture(), WALLETS);
    assert.equal(g.founder, "70000000000000000000000000");
    assert.equal(g.dao, "300000000000000000000000000");
});

test("(b) a creation with no receipt is refused, naming the contract", () => {
    const run = fixture();
    const h = hashOf(run, "RpgfMinter");
    run.receipts = run.receipts.filter((r) => r.transactionHash !== h);
    assert.throws(() => addressesFromBroadcast(run), /RpgfMinter.*no receipt/);
});

test("(b) a creation whose receipt failed is refused, naming the contract", () => {
    const run = fixture();
    const h = hashOf(run, "UsageCounter");
    run.receipts.find((r) => r.transactionHash === h).status = "0x0";
    assert.throws(() => addressesFromBroadcast(run), /UsageCounter.*not 0x1/);
});

test("(b) a contract the record needs, never created, is refused", () => {
    const run = fixture();
    run.transactions = run.transactions.filter((t) => t.contractName !== "KeyRegistry");
    assert.throws(() => addressesFromBroadcast(run), /KeyRegistry.*no creation/);
});

test("(d) a run with no swap coordinator, deployed with no SWAP_ROUTER, gives no line for it", () => {
    const run = fixture();
    run.transactions = run.transactions.filter((t) => t.contractName !== "WitnessSwapAndCommitCoordinator");
    const map = addressesFromBroadcast(run, { chainId: 11155111 });
    assert.equal(map.witnessSwapAndCommitCoordinator, undefined);
    assert.equal(map.figaroCore, EXPECTED.figaroCore);
    const lines = printedLines(map, genesisFromBroadcast(run, WALLETS), WALLETS.dao);
    assert.doesNotMatch(lines, /NEXT_PUBLIC_WITNESS_SWAP_AND_COMMIT_COORDINATOR/);
});

test("(e) the wrapper's read-back of the swap coordinator follows SWAP_ROUTER", () => {
    // _expect_swap_wiring (scripts/deploy-common.sh), with cast never reached
    // in the two refusals and the quiet case.
    const readBack = (router, coordinator) => spawnSync("bash", ["-c",
        `source scripts/deploy-common.sh; SWAP_ROUTER="$1"; SWAP_COORD_ADDR="$2"; WIRING_FAIL=0
         read_call() { echo "cast reached"; }
         _expect_swap_wiring; echo "WIRING_FAIL=$WIRING_FAIL"`,
        "_", router, coordinator], { cwd: root, encoding: "utf8" });
    const none = readBack("", "");
    assert.equal(none.status, 0, none.stderr);
    assert.match(none.stdout, /no swap coordinator: SWAP_ROUTER is unset/);
    assert.match(none.stdout, /WIRING_FAIL=0/);
    assert.doesNotMatch(none.stdout, /cast reached/);
    const unasked = readBack("", EXPECTED.witnessSwapAndCommitCoordinator);
    assert.match(unasked.stdout, /SWAP_ROUTER is unset, and the script printed a swap coordinator/);
    assert.match(unasked.stdout, /WIRING_FAIL=1/);
    const missing = readBack("0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E", "");
    assert.match(missing.stdout, /the script printed no swap coordinator/);
    assert.match(missing.stdout, /WIRING_FAIL=1/);
    assert.doesNotMatch(missing.stdout, /cast reached/);
});

test("(b) a contract created twice is refused as ambiguous", () => {
    const run = fixture();
    const again = { ...run.transactions.find((t) => t.contractName === "FigaroCore"), hash: "0xdead" };
    run.transactions.push(again);
    assert.throws(() => addressesFromBroadcast(run), /FigaroCore.*ambiguous/);
});

test("(b) a file of another chain is refused", () => {
    assert.throws(() => addressesFromBroadcast(fixture(), { chainId: 1 }), /chain 11155111, not 1/);
});

test("(c) the wrapper's stdout parser and the broadcast parser agree on one complete run", () => {
    // The summary the Foundry script prints (script/DeployBase.s.sol, _logAddresses
    // and _deployFlorinEcosystem; script/DeploySepolia.s.sol, _logTreasury), noise included.
    const stdout = [
        "== Logs ==",
        `FlorinToken:                ${EXPECTED.florinToken}`,
        ...VERIFIED_CONTRACTS.map(({ key }) => `  ${PRINTED_NAMES[key]}=                 ${EXPECTED[key]}`),
        `  NEXT_PUBLIC_DAO_TREASURY=              ${WALLETS.dao}`,
        "  FLORIN_GENESIS_FOUNDER_WEI=  70000000000000000000000000",
        "  FLORIN_GENESIS_SUPPORTERS_WEI=  30000000000000000000000000",
        "  FLORIN_GENESIS_DAO_WEI=  300000000000000000000000000",
    ].join("\n");
    const run = fixture();
    const fromBroadcast = printedLines(
        addressesFromBroadcast(run, { chainId: 11155111 }), genesisFromBroadcast(run, WALLETS), WALLETS.dao);
    const parse = (text) => {
        const r = spawnSync("bash", ["-c",
            `source scripts/deploy-common.sh; FORGE_OUT="$1"; parse_stack_addresses
             printf '%s\\n' "$CORE_ADDR" "$ATTESTATION_ADDR" "$KEY_ADDR" "$MEMBERS_ADDR" "$FLORIN_TOKEN_ADDR" "$USAGE_COUNTER_ADDR" "$RPGF_MINTER_ADDR" "$BATCH_VERIFIER_ADDR" "$SWAP_COORD_ADDR" "$GENESIS_FOUNDER_WEI" "$GENESIS_SUPPORTERS_WEI" "$GENESIS_DAO_WEI" "$(printed_address NEXT_PUBLIC_DAO_TREASURY=)"`,
            "_", text], { cwd: root, encoding: "utf8" });
        assert.equal(r.status, 0, r.stderr);
        return r.stdout.trim().split("\n");
    };
    const a = parse(stdout);
    assert.deepEqual(parse(fromBroadcast), a);
    assert.deepEqual(a.slice(0, 9), VERIFIED_CONTRACTS.map(({ key }) => EXPECTED[key]));
});
