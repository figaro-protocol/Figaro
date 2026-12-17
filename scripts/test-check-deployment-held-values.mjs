#!/usr/bin/env node
// The held-values part of scripts/check-deployment.mjs, run against stand-ins
// for the chain, the gateway and the SDK's reader (no node, no build needed).
// The SDK's reader itself is held by sdk/tests/heldValues.test.ts.
//
//   node --test scripts/test-check-deployment-held-values.mjs
//
// Cases: every value held passes; a value not held fails; a value stated
// absent is noted, and fails once held; an unfetched spec, a spec whose key is
// not the registered one, a malformed entry and a failed read each fail as not
// read; a spec with no hint, a hint with no contracts for the chain and a
// withdrawn registration are passed over; a stated divergence that names
// nothing read fails.

import assert from "node:assert/strict";
import { test } from "node:test";
import { checkHeldValues, contentUrl } from "./check-deployment-held-values.mjs";

const HINT = { reader: "some-standard", contracts: { "7": {} }, values: { a: ["A"], b: ["B"] } };
const KEY_A = `0x${"aa".repeat(32)}`;
const KEY_B = `0x${"bb".repeat(32)}`;

/** Specs carry their key in `k`; `clauseKeyOf` reads it, as the SDK derives it. */
const specWith = (k, heldValues) => ({ k, ...(heldValues ? { block: { checkout: { heldValues } } } : {}) });
const specHeldValues = (spec) => {
    const raw = spec.block?.checkout?.heldValues ?? {};
    const hints = {};
    const malformed = [];
    for (const [f, h] of Object.entries(raw)) (h && h.reader ? (hints[f] = h) : malformed.push(f));
    return { hints, malformed };
};

async function run({ docs, held = { kind: "held", values: ["a", "b"] }, clauses, absent }) {
    const passed = [];
    const failed = [];
    const notes = [];
    await checkHeldValues({
        clauses: clauses ?? Object.keys(docs).map((uri, i) => ({ key: docs[uri]?.k ?? `0x${String(i).repeat(64)}`, uri, withdrawn: false })),
        fetchSpec: async (uri) => docs[uri] ?? null,
        clauseKeyOf: (spec) => spec.k,
        specHeldValues,
        readOutcome: async () => held,
        chainId: 7,
        absent,
        ok: (l) => passed.push(l),
        bad: (l, why) => failed.push(`${l}: ${why}`),
        note: (n) => notes.push(n),
    });
    return { passed, failed, notes };
}

test("every value the hint names is held: passes", async () => {
    const r = await run({ docs: { "ipfs://a": specWith(KEY_A, { f: HINT }) } });
    assert.deepEqual(r.failed, []);
    assert.equal(r.passed.length, 2);
});

test("a value the chain does not hold fails, naming it", async () => {
    const r = await run({ docs: { "ipfs://a": specWith(KEY_A, { f: HINT }) }, held: { kind: "held", values: ["a"] } });
    assert.equal(r.failed.length, 1);
    assert.match(r.failed[0], /heldValues\.f b: not held on chain 7/);
});

test("a value stated absent is noted; once held, the statement fails as stale", async () => {
    const docs = { "ipfs://a": specWith(KEY_A, { f: HINT }) };
    const absent = [`${KEY_A}/f/b`];
    const noted = await run({ docs, held: { kind: "held", values: ["a"] }, absent });
    assert.deepEqual(noted.failed, []);
    assert.ok(noted.notes.some((n) => /as the expectations state/.test(n)));
    const stale = await run({ docs, absent });
    assert.equal(stale.failed.length, 1);
    assert.match(stale.failed[0], /heldValuesAbsent is stale/);
});

test("a stated divergence fails before its clause is registered, and says that it is not", async () => {
    const r = await run({ docs: {}, clauses: [], absent: [`${KEY_B}/f/a`] });
    assert.equal(r.failed.length, 1);
    assert.match(r.failed[0], /^heldValuesAbsent: .*\/f\/a names a value of a clause that is not registered/);
});

test("a stated divergence on a clause whose stake was withdrawn fails the same way", async () => {
    const r = await run({ docs: {}, clauses: [{ key: KEY_B, uri: "ipfs://b", withdrawn: true }], absent: [`${KEY_B}/f/a`] });
    assert.equal(r.failed.length, 1);
    assert.match(r.failed[0], /not registered, or whose stake was withdrawn/);
});

test("a stated divergence that names no value its registered clause declares fails as such", async () => {
    const r = await run({ docs: { "ipfs://a": specWith(KEY_A, { f: HINT }) }, absent: [`${KEY_A}/f/no-such-value`] });
    assert.equal(r.failed.length, 1);
    assert.match(r.failed[0], /^heldValuesAbsent: .*\/no-such-value names no value its clause's hints hold for this chain/);
});

test("content that cannot be fetched is not read, and fails", async () => {
    const r = await run({ docs: {}, clauses: [{ key: KEY_A, uri: "ipfs://gone", withdrawn: false }] });
    assert.equal(r.failed.length, 1);
    assert.match(r.failed[0], /not read .* could not be fetched/);
    assert.equal(r.passed.length, 0);
});

test("content whose key is not the registered key is not read, and fails", async () => {
    const r = await run({ docs: { "ipfs://a": specWith(KEY_B, { f: HINT }) }, clauses: [{ key: KEY_A, uri: "ipfs://a", withdrawn: false }] });
    assert.equal(r.failed.length, 1);
    assert.match(r.failed[0], /not the registered key/);
});

test("a malformed entry, a failed read and an unknown standard each fail as not read", async () => {
    const malformed = await run({ docs: { "ipfs://a": specWith(KEY_A, { f: { reader: "" } }) } });
    assert.equal(malformed.failed.length, 1);
    assert.match(malformed.failed[0], /malformed/);
    const unread = await run({ docs: { "ipfs://a": specWith(KEY_A, { f: HINT }) }, held: { kind: "unread", reason: "no reader is registered" } });
    assert.equal(unread.failed.length, 1);
    assert.match(unread.failed[0], /not read: no reader|not read — no reader/);
});

test("no hint, no contracts for this chain and a withdrawn stake are passed over", async () => {
    const none = await run({ docs: { "ipfs://a": specWith(KEY_A) } });
    assert.deepEqual(none.failed, []);
    assert.ok(none.notes.some((n) => /declare no held values/.test(n)));
    const unhinted = await run({ docs: { "ipfs://a": specWith(KEY_A, { f: HINT }) }, held: { kind: "unhinted" } });
    assert.deepEqual(unhinted.failed, []);
    assert.ok(unhinted.notes.some((n) => /gives no contracts for chain 7/.test(n)));
    const gone = await run({ docs: {}, clauses: [{ key: KEY_A, uri: "ipfs://gone", withdrawn: true }] });
    assert.deepEqual(gone.failed, []);
    assert.ok(gone.notes.some((n) => /withdrawn/.test(n)));
});

test("content URIs are read through the gateway, or not at all", () => {
    assert.equal(contentUrl("ipfs://Qm/x.json", "https://gw/"), "https://gw/ipfs/Qm/x.json");
    assert.equal(contentUrl("/ipfs/Qm/x.json", "https://gw"), "https://gw/ipfs/Qm/x.json");
    assert.equal(contentUrl("https://host/x.json", undefined), "https://host/x.json");
    assert.equal(contentUrl("ipfs://Qm", undefined), null);
    assert.equal(contentUrl("http://host/x", "https://gw"), null);
});
