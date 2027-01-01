#!/usr/bin/env node
// scripts/reclaim-stakes.mjs's plan, run against a stand-in chain (no node):
// each registry's code is the constants its shape's selectors and topics push,
// its logs are encoded by viem's own encoder, and its getters answer from a
// table.
//
//   node --test scripts/test-reclaim-stakes.mjs
//
// Cases: each shape is told from its code; the list of keys plans the request
// for a live stake and the claim to the wallet only once its wait has passed;
// an earlier list of keys, a registry of one family and an earlier clause
// registry each plan one withdrawal per live stake of the wallet, none for
// another wallet's or a withdrawn one; the members registry plans the
// request, then the withdrawal only once its wait has passed; a registry of
// unknown code is reported as not read.

import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import fs from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { encodeAbiParameters, encodeEventTopics, toEventSelector, toFunctionSelector } from "viem";
import { SHAPES, describePlan, identifying, planReclaim, shapeOf } from "./reclaim-stakes.mjs";
import { codePushes } from "../sdk/dist/index.js";
import { ANVIL_ACCOUNTS } from "../test/fixtures/anvilAccounts.ts";

const [WALLET, OTHER] = ANVIL_ACCOUNTS;
const k = (n) => `0x${n.toString(16).padStart(64, "0")}`;
const KIND = k(0xc1);

/** Runtime code that pushes each constant, as a dispatcher does. */
const codeOf = (shape) => {
    const parts = identifying(shape).map((f) => `63${toFunctionSelector(f).slice(2)}`);
    if (shape.event) parts.push(`7f${toEventSelector(shape.event).slice(2)}`);
    return `0x6080${parts.join("5b")}00`;
};
const shapeNamed = (kind, eventName) => SHAPES.find((s) => s.kind === kind && (!eventName || s.event?.name === eventName));

const logOf = (event, args) => {
    const indexed = event.inputs.filter((i) => i.indexed);
    const plain = event.inputs.filter((i) => !i.indexed);
    return {
        topics: encodeEventTopics({ abi: [event], eventName: event.name, args: Object.fromEntries(indexed.map((i) => [i.name, args[i.name]])) }),
        data: encodeAbiParameters(plain, plain.map((i) => args[i.name])),
    };
};

/** A stand-in chain: `registries` maps address → { shape, logs, state(fn, args) }. */
function chain(registries, now = 1_000n) {
    return {
        getCode: async (a) => registries[a]?.code ?? "0x",
        getLogs: async (a) => registries[a].logs ?? [],
        readContract: async ({ address, functionName, args }) => registries[address].state(functionName, args),
        now,
    };
}

test("codePushes reads a constant whatever its leading zero bytes", () => {
    assert.ok(codePushes("0x6080630a0b0c0d00", "0x0a0b0c0d"));
    assert.ok(codePushes("0x6080620b0c0d00", "0x000b0c0d"));
    assert.ok(!codePushes("0x6080630b0c0d0e00", "0x0a0b0c0d"));
});

test("a shape is not told from bytes that sit inside another push's data", () => {
    const shape = SHAPES[0];
    const fns = identifying(shape);
    // Every identifying constant, opcode and all, inside the data of one PUSH32 each.
    const hidden = [...fns.map((f) => `63${toFunctionSelector(f).slice(2)}`), ...(shape.event ? [`7f${toEventSelector(shape.event).slice(2)}`] : [])]
        .map((part) => `7f${part.padEnd(64, "0").slice(0, 64)}`);
    assert.equal(shapeOf(`0x6080${hidden.join("5b")}00`), null);
    assert.equal(shapeOf(codeOf(shape)), shape);
});

test("each shape is told from its code, and an unknown code from none", () => {
    for (const shape of SHAPES) assert.equal(shapeOf(codeOf(shape)), shape);
    assert.equal(shapeOf("0x6080600000"), null);
    assert.equal(shapeOf("0x"), null);
});

test("the list of keys: the request for a live stake, the claim to the wallet only after the wait, nothing for a paid one", async () => {
    const shape = shapeNamed("keys");
    const reg = "0x00000000000000000000000000000000000000a2";
    const logs = [1, 2, 3, 4, 5].map((n) => logOf(shape.event, { kind: KIND, key: k(n), registeredBy: n === 5 ? OTHER : WALLET, contentURI: `ipfs://${n}` }));
    // 1 is live; 2 is requested and still waiting; 3 is requested and due; 4 is paid; 5 is another wallet's.
    const releaseAt = { [k(2)]: 2_000n, [k(3)]: 900n, [k(4)]: 0n };
    const state = (fnName, [, key]) => (fnName === "releaseAt" ? releaseAt[key] : [key === k(5) ? OTHER : WALLET, 5n, key !== k(1) && key !== k(5), ""]);
    const plan = await planReclaim({ record: { keyRegistry: reg }, wallet: WALLET, ...chain({ [reg]: { code: codeOf(shape), logs, state } }) });
    assert.equal(plan[0].shape, shape.name);
    assert.deepEqual(plan[0].steps.map((s) => [s.functionName, s.args, s.now]), [
        ["requestWithdrawal", [KIND, k(1)], true],
        ["withdraw", [KIND, k(2), WALLET], false],
        ["withdraw", [KIND, k(3), WALLET], true],
    ]);
    assert.match(plan[0].steps[1].why, /chain time 2000/);
    // Two claims of one wallet carry different nonces, and neither its request's.
    assert.deepEqual(plan[0].steps.map((s) => s.nonce), [undefined, BigInt(k(2)) + 1n, BigInt(k(3)) + 1n]);
});

test("an earlier list of keys: one withdrawal per live stake of the wallet", async () => {
    const shape = SHAPES.find((s) => s.kind === "keys" && !s.request);
    const reg = "0x00000000000000000000000000000000000000a1";
    const logs = [
        logOf(shape.event, { kind: KIND, key: k(1), registeredBy: WALLET, contentURI: "ipfs://a" }),
        logOf(shape.event, { kind: KIND, key: k(2), registeredBy: WALLET, contentURI: "ipfs://b" }),
        logOf(shape.event, { kind: KIND, key: k(3), registeredBy: OTHER, contentURI: "ipfs://c" }),
    ];
    const state = (_fn, [, key]) => [key === k(3) ? OTHER : WALLET, 5n, key === k(2), ""];
    const plan = await planReclaim({ record: { keyRegistry: reg }, wallet: WALLET, ...chain({ [reg]: { code: codeOf(shape), logs, state } }) });
    assert.equal(plan[0].shape, shape.name);
    assert.deepEqual(plan[0].steps.map((s) => [s.functionName, s.args, s.now]), [["withdrawDeposit", [KIND, k(1)], true]]);
});

test("a registry of one family and an earlier clause registry each read their own return shape", async () => {
    const family = shapeNamed("family", "ProcessRegistered");
    const clause = shapeNamed("clause");
    const p = "0x00000000000000000000000000000000000000b1";
    const c = "0x00000000000000000000000000000000000000c1";
    const registries = {
        [p]: {
            code: codeOf(family),
            logs: [logOf(family.event, { key: k(7), registeredBy: WALLET, contentURI: "ipfs://p" })],
            state: (fn) => { assert.equal(fn, "bindings"); return [WALLET, 9n, false, "ipfs://p"]; },
        },
        [c]: {
            code: codeOf(clause),
            logs: [
                logOf(clause.event, { key: k(8), contentURI: "ipfs://c", registeredBy: WALLET }),
                logOf(clause.event, { key: k(9), contentURI: "ipfs://d", registeredBy: WALLET }),
            ],
            // depositOf → (registeredBy, withdrawn): the second field is the flag.
            state: (fn, [key]) => { assert.equal(fn, "depositOf"); return [WALLET, key === k(9)]; },
        },
    };
    const plan = await planReclaim({ record: { processRegistry: p, clauseRegistry: c, figaroCore: OTHER }, wallet: WALLET, ...chain(registries) });
    assert.deepEqual(plan.map((r) => r.registry), ["processRegistry", "clauseRegistry"]);
    assert.deepEqual(plan[0].steps.map((s) => s.args), [[k(7)]]);
    assert.deepEqual(plan[1].steps.map((s) => s.args), [[k(8)]]);
});

test("the members registry: the request now, the withdrawal only after the wait", async () => {
    const members = shapeNamed("members");
    const m = "0x00000000000000000000000000000000000000d1";
    const at = (registered, pending, releaseAt, now) => planReclaim({
        record: { membersRegistry: m }, wallet: WALLET,
        ...chain({ [m]: { code: codeOf(members), state: (fn) => ({ registered, pendingDeposit: pending, releaseAt })[fn] } }, now),
    });
    const live = await at(true, 0n, 0n, 1_000n);
    assert.deepEqual(live[0].steps.map((s) => [s.functionName, s.now]), [["requestWithdrawal", true]]);
    const waiting = await at(false, 5n, 2_000n, 1_000n);
    assert.deepEqual(waiting[0].steps.map((s) => [s.functionName, s.now]), [["withdraw", false]]);
    assert.match(waiting[0].steps[0].why, /chain time 2000/);
    const open = await at(false, 5n, 2_000n, 2_000n);
    assert.deepEqual(open[0].steps.map((s) => [s.functionName, s.args, s.now]), [["withdraw", [WALLET], true]]);
    // An earlier members registry's claim names no address: it pays the caller.
    const earlier = SHAPES.find((s) => s.kind === "members" && s.withdraw.inputs.length === 0);
    const before = await planReclaim({
        record: { membersRegistry: m }, wallet: WALLET,
        ...chain({ [m]: { code: codeOf(earlier), state: (fn) => ({ registered: false, pendingDeposit: 5n, releaseAt: 2_000n })[fn] } }, 2_000n),
    });
    assert.equal(before[0].shape, earlier.name);
    assert.deepEqual(before[0].steps.map((s) => [s.functionName, s.args, s.now]), [["withdraw", [], true]]);
});

test("a registry of unknown code is not read, and nothing is planned for it", async () => {
    const r = "0x00000000000000000000000000000000000000e1";
    const plan = await planReclaim({ record: { oddRegistry: r }, wallet: WALLET, ...chain({ [r]: { code: "0x6080600000" } }) });
    assert.equal(plan[0].steps.length, 0);
    assert.match(plan[0].unread, /matches no registry shape/);
    assert.match(describePlan(plan, WALLET), /not read/);
});

test("a busy node is waited for before it is asked again", async (t) => {
    const asked = [];
    const server = createServer((req, res) => {
        req.resume();
        req.on("end", () => {
            asked.push(Date.now());
            if (asked.length === 1) return res.writeHead(429).end();
            res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x1" }));
        });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reclaim-busy-"));
    t.after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const record = path.join(dir, "record.json");
    fs.writeFileSync(record, JSON.stringify({ chainId: 2 }));
    const script = fileURLToPath(new URL("./reclaim-stakes.mjs", import.meta.url));
    const child = spawn("node", [script, record], { env: { PATH: process.env.PATH, RPC_URL: `http://127.0.0.1:${server.address().port}` } });
    let stderr = "";
    child.stderr.on("data", (d) => { stderr += d; });
    const status = await new Promise((resolve) => child.on("close", resolve));
    assert.equal(status, 1);
    assert.match(stderr, /the node is on chain 1; the record is chain 2/);
    assert.equal(asked.length, 2);
    assert.ok(asked[1] - asked[0] >= 1500, `asked again after ${asked[1] - asked[0]} ms`);
});
