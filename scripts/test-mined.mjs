#!/usr/bin/env node
// A reverted transaction, or one another took the place of, is an error, never
// a line that says done: `mined`
// (scripts/mined.mjs) and `sendCall`
// (frontend/scripts/populate-clauses.mjs), against a stand-in chain.
//
//   node --test scripts/test-mined.mjs          # the SDK built
//
// The last case holds the rule for the seeding and withdrawal scripts as they
// are written: none waits for a receipt without reading its status.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { parseAbi } from "viem";
import { mined } from "./mined.mjs";
import { sendCall } from "../frontend/scripts/populate-clauses.mjs";
import { ANVIL_ACCOUNTS } from "../test/fixtures/anvilAccounts.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HASH = `0x${"ab".repeat(32)}`;
const WALLET = ANVIL_ACCOUNTS[0];
const REGISTRY = "0x2222222222222222222222222222222222222222";
const abi = parseAbi(["function register(string uri) payable"]);

const chain = (status, replacement) => {
    const calls = [];
    return {
        calls,
        publicClient: {
            waitForTransactionReceipt: async ({ onReplaced, ...args }) => {
                calls.push(["wait", args]);
                if (replacement) onReplaced?.(replacement);
                return { status, transactionHash: replacement?.transaction.hash ?? args.hash };
            },
            simulateContract: async (args) => { calls.push(["simulate", args]); },
        },
        walletClient: {
            account: { address: WALLET },
            writeContract: async (args) => { calls.push(["write", args]); return HASH; },
        },
    };
};

test("mined returns a successful receipt and hands its options on", async () => {
    const { publicClient, calls } = chain("success");
    assert.equal((await mined(publicClient, HASH, "the call", { timeout: 5 })).transactionHash, HASH);
    assert.deepEqual(calls, [["wait", { timeout: 5, hash: HASH }]]);
});

test("mined throws for a reverted transaction, naming it", async () => {
    await assert.rejects(mined(chain("reverted").publicClient, HASH, "the registration"), { message: `the registration reverted: ${HASH}` });
});

const TAKES_ITS_PLACE = { transaction: { hash: `0x${"cd".repeat(32)}` } };

test("mined throws when another transaction took the place of the one sent, though that one succeeded", async () => {
    const { publicClient } = chain("success", { reason: "cancelled", ...TAKES_ITS_PLACE });
    await assert.rejects(mined(publicClient, HASH, "the registration"), { message: `the registration was replaced (cancelled) by ${TAKES_ITS_PLACE.transaction.hash}: ${HASH}` });
});

test("mined takes the same call sent again at another gas price as the one sent", async () => {
    const { publicClient } = chain("success", { reason: "repriced", ...TAKES_ITS_PLACE });
    assert.equal((await mined(publicClient, HASH, "the call")).transactionHash, TAKES_ITS_PLACE.transaction.hash);
});

const call = (c) => sendCall({
    publicClient: c.publicClient, walletClient: c.walletClient, address: REGISTRY, abi, functionName: "register", args: ["ipfs://x"], value: 7n, what: "the registration of x",
});

test("sendCall simulates, sends the same call, and waits for it", async () => {
    const c = chain("success");
    await call(c);
    assert.deepEqual(c.calls.map(([name]) => name), ["simulate", "write", "wait"]);
    const sent = { address: REGISTRY, abi, functionName: "register", args: ["ipfs://x"], value: 7n };
    assert.deepEqual(c.calls[0][1], { account: WALLET, ...sent });
    assert.deepEqual(c.calls[1][1], sent);
});

test("sendCall throws when its transaction reverts", async () => {
    await assert.rejects(call(chain("reverted")), /the registration of x reverted/);
});

test("no seeding or withdrawal script, and no script under scripts/, waits for a receipt without reading its status", () => {
    const own = fs.readdirSync(path.join(root, "scripts")).filter((f) => f.endsWith(".mjs") && f !== "mined.mjs" && f !== "test-mined.mjs").map((f) => `scripts/${f}`);
    for (const file of ["frontend/scripts/populate-clauses.mjs", "frontend/scripts/populate-members.mjs", "frontend/scripts/populate-test-data.mjs",
        "frontend/scripts/dao-operator-delegation.mjs", ...own]) {
        assert.doesNotMatch(fs.readFileSync(path.join(root, file), "utf8"), /waitForTransactionReceipt/, file);
    }
});
