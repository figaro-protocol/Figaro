#!/usr/bin/env node
// The fingerprint part of scripts/check-deployment.mjs, run with no node: the
// checkout's deployment fingerprint (frontend/lib/shared/deploymentFingerprint.ts)
// hashes a set of the record's address fields, and shows no fingerprint when the
// record it reads lacks any of them (its `canonicalSerialization`).
//
//   node --test scripts/test-check-deployment-fingerprint.mjs
//
// The rule under test: a field the record holds must be a 40-hex address, always.
// A field the record does not hold (absent, or the empty string a deploy writes for
// a contract it did not deploy) fails, unless the expectations file, written before
// the deployment, names it under "fingerprintAbsent": then it is reported, saying
// that the checkout shows no fingerprint for that deployment. An expectations file
// with no such list requires the whole set.
//
// Cases: the field set is read from the real helper, between its markers; a record
// holding every field passes; a missing, an empty and a non-address field each fail
// by name with no list; a field named in the list is reported when absent and still
// fails when malformed; a field absent and not named fails; the helper hashes
// only Figaro's own contracts, never an outside contract a record does not name;
// the real expectations files: the devnet's, Sepolia's and mainnet's name
// nothing, and Hoodi's names the swap coordinator its deploy creates none of; a
// helper with no markers fails; a list naming a field the helper does not hash is
// refused; a contract is stated absent only when the record holds nothing there
// and the list names it (the swap coordinator of a deployment with no router).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { fingerprintFields, fingerprintCheck, statedAbsent } from "./check-deployment-fingerprint.mjs";
import { NEVER_RECORDED } from "./release-code-lib.mjs";
import { same } from "./same-hex.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const helper = fs.readFileSync(path.join(root, "frontend/lib/shared/deploymentFingerprint.ts"), "utf8");
const readExpected = (chainId) => JSON.parse(fs.readFileSync(path.join(root, "deployments", `${chainId}.expected.json`), "utf8"));
const ADDRESS = "0x5FbDB2315678afecb367f032d93F642f64180aa3";

const recordWith = (fields) => Object.fromEntries(fields.map((f) => [f, ADDRESS]));
/** A record holding every fingerprinted field but `field`. */
const recordWithout = (field) => {
    const record = recordWith(fingerprintFields(helper));
    delete record[field];
    return record;
};

test("the field set is the helper's, read between its markers", () => {
    const fields = fingerprintFields(helper);
    assert.ok(fields.length > 0);
    assert.ok(fields.includes("keyRegistry"), "the one list's address is fingerprinted");
    assert.deepEqual([...fields].sort(), fields, "returned sorted");
});

test("a record holding every field as an address passes", () => {
    const fields = fingerprintFields(helper);
    assert.deepEqual(fingerprintCheck(helper, recordWith(fields), {}), { failures: [], withheld: [] });
});

test("with no list, a missing, an empty and a non-address field each fail by name", () => {
    const fields = fingerprintFields(helper);
    const record = recordWith(fields);
    delete record[fields[0]];
    record[fields[1]] = "";
    record[fields[2]] = "0x1234";
    const { failures, withheld } = fingerprintCheck(helper, record, {});
    assert.deepEqual(failures.map((b) => b.field), [fields[0], fields[1], fields[2]]);
    assert.equal(failures[0].value, "");
    assert.equal(failures[2].value, "0x1234");
    assert.deepEqual(withheld, []);
});

const COORDINATOR = "witnessSwapAndCommitCoordinator";

test("the helper hashes only Figaro's own contracts, never an outside contract or an endpoint", () => {
    const fields = fingerprintFields(helper);
    for (const key of NEVER_RECORDED) {
        assert.ok(!fields.includes(key), `the fingerprint hashes ${key}`);
    }
});

test("a field the expectations name as absent is reported when absent, and fails when malformed", () => {
    const expected = { fingerprintAbsent: [COORDINATOR] };
    const record = recordWithout(COORDINATOR);
    assert.deepEqual(fingerprintCheck(helper, record, expected), { failures: [], withheld: [COORDINATOR] });
    record[COORDINATOR] = "";
    assert.deepEqual(fingerprintCheck(helper, record, expected), { failures: [], withheld: [COORDINATOR] });
    record[COORDINATOR] = "0xnot";
    const malformed = fingerprintCheck(helper, record, expected);
    assert.deepEqual(malformed.failures.map((b) => b.field), [COORDINATOR]);
    assert.deepEqual(malformed.withheld, []);
});

test("a field absent and not named by the expectations still fails", () => {
    const record = recordWithout(COORDINATOR);
    delete record.keyRegistry;
    const { failures, withheld } = fingerprintCheck(helper, record, { fingerprintAbsent: [COORDINATOR] });
    assert.deepEqual(failures.map((b) => b.field), ["keyRegistry"]);
    assert.deepEqual(withheld, [COORDINATOR]);
});

test("the devnet's and the public networks' expectations require the whole set", () => {
    for (const chainId of [31337, 11155111, 1]) {
        assert.equal(readExpected(chainId).fingerprintAbsent, undefined, `${chainId}.expected.json names no absent field`);
        const record = recordWithout(COORDINATOR);
        assert.deepEqual(fingerprintCheck(helper, record, readExpected(chainId)).failures.map((b) => b.field), [COORDINATOR]);
    }
});

test("Hoodi's expectations name the swap coordinator, which its deploy does not create", () => {
    const hoodi = readExpected(560048);
    assert.deepEqual(hoodi.fingerprintAbsent, [COORDINATOR]);
    const record = recordWithout(COORDINATOR);
    const { failures, withheld } = fingerprintCheck(helper, record, hoodi);
    assert.deepEqual(failures, []);
    assert.deepEqual(withheld, [COORDINATOR]);
    delete record.batchVerifier;
    assert.deepEqual(fingerprintCheck(helper, record, hoodi).failures.map((b) => b.field), ["batchVerifier"], "Hoodi's deploy creates the batch verifier, so the record must hold it");
});

test("a helper with no markers is refused", () => {
    assert.throws(() => fingerprintFields("const OPERATIVE_FIELDS = [];"), /no fields/);
});

test("a list naming a field the helper does not hash is refused", () => {
    assert.throws(() => fingerprintCheck(helper, {}, { fingerprintAbsent: ["clauseRegistry"] }), /clauseRegistry/);
    assert.throws(() => fingerprintCheck(helper, {}, { fingerprintAbsent: COORDINATOR }), /list/);
});

test("a contract is stated absent only when the record holds nothing there and the list names it", () => {
    const expected = { fingerprintAbsent: [COORDINATOR] };
    assert.equal(statedAbsent({}, expected, "witnessSwapAndCommitCoordinator"), true);
    assert.equal(statedAbsent({ witnessSwapAndCommitCoordinator: "" }, expected, "witnessSwapAndCommitCoordinator"), true);
    assert.equal(statedAbsent({ witnessSwapAndCommitCoordinator: ADDRESS }, expected, "witnessSwapAndCommitCoordinator"), false);
    assert.equal(statedAbsent({}, expected, "batchVerifier"), false);
    assert.equal(statedAbsent({}, {}, "witnessSwapAndCommitCoordinator"), false);
    for (const chainId of [31337, 11155111, 1]) {
        assert.equal(statedAbsent({}, readExpected(chainId), "witnessSwapAndCommitCoordinator"), false, `${chainId} requires the coordinator`);
    }
});

test("a value that is missing equals nothing, itself included", () => {
    for (const missing of [undefined, null]) {
        assert.equal(same(missing, missing), false, String(missing));
        assert.equal(same(missing, ADDRESS), false, String(missing));
        assert.equal(same(ADDRESS, missing), false, String(missing));
    }
    assert.equal(same(ADDRESS, ADDRESS.toLowerCase()), true);
    assert.equal(same(10n, "10"), true, "a number the chain reads equals the one a file states");
});
