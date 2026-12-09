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
// fails when malformed; a field absent and not named fails; the real expectations
// files: the devnet's names the quoter, Sepolia's and mainnet's name nothing, and
// Hoodi's names the four fields no contract on Hoodi stands for; a
// helper with no markers fails; a list naming a field the helper does not hash is
// refused; a contract is stated absent only when the record holds nothing there
// and the list names it (the swap coordinator of a deployment with no router).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { fingerprintFields, fingerprintCheck, statedAbsent } from "./check-deployment-fingerprint.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const helper = fs.readFileSync(path.join(root, "frontend/lib/shared/deploymentFingerprint.ts"), "utf8");
const readExpected = (chainId) => JSON.parse(fs.readFileSync(path.join(root, "deployments", `${chainId}.expected.json`), "utf8"));
const ADDRESS = "0x5FbDB2315678afecb367f032d93F642f64180aa3";

const recordWith = (fields) => Object.fromEntries(fields.map((f) => [f, ADDRESS]));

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

test("a field the expectations name as absent is reported when absent, and fails when malformed", () => {
    const fields = fingerprintFields(helper);
    const expected = { fingerprintAbsent: ["swapQuoter"] };
    const record = recordWith(fields);
    delete record.swapQuoter;
    assert.deepEqual(fingerprintCheck(helper, record, expected), { failures: [], withheld: ["swapQuoter"] });
    record.swapQuoter = "";
    assert.deepEqual(fingerprintCheck(helper, record, expected), { failures: [], withheld: ["swapQuoter"] });
    record.swapQuoter = "0xnot";
    const malformed = fingerprintCheck(helper, record, expected);
    assert.deepEqual(malformed.failures.map((b) => b.field), ["swapQuoter"]);
    assert.deepEqual(malformed.withheld, []);
});

test("a field absent and not named by the expectations still fails", () => {
    const fields = fingerprintFields(helper);
    const record = recordWith(fields);
    delete record.swapQuoter;
    delete record.keyRegistry;
    const { failures, withheld } = fingerprintCheck(helper, record, { fingerprintAbsent: ["swapQuoter"] });
    assert.deepEqual(failures.map((b) => b.field), ["keyRegistry"]);
    assert.deepEqual(withheld, ["swapQuoter"]);
});

test("the devnet's expectations name the quoter; the public networks' require the whole set", () => {
    assert.deepEqual(readExpected(31337).fingerprintAbsent, ["swapQuoter"]);
    for (const chainId of [11155111, 1]) {
        assert.equal(readExpected(chainId).fingerprintAbsent, undefined, `${chainId}.expected.json names no absent field`);
        const fields = fingerprintFields(helper);
        const record = recordWith(fields);
        delete record.swapQuoter;
        assert.deepEqual(fingerprintCheck(helper, record, readExpected(chainId)).failures.map((b) => b.field), ["swapQuoter"]);
    }
});

test("Hoodi's expectations name the four fields no contract on Hoodi stands for", () => {
    const hoodi = readExpected(560048);
    assert.deepEqual([...hoodi.fingerprintAbsent].sort(), ["multisender", "swapQuoter", "swapRouter", "witnessSwapAndCommitCoordinator"]);
    const fields = fingerprintFields(helper);
    const record = recordWith(fields);
    for (const f of hoodi.fingerprintAbsent) delete record[f];
    const { failures, withheld } = fingerprintCheck(helper, record, hoodi);
    assert.deepEqual(failures, []);
    assert.deepEqual(withheld.sort(), [...hoodi.fingerprintAbsent].sort());
    delete record.permit2;
    assert.deepEqual(fingerprintCheck(helper, record, hoodi).failures.map((b) => b.field), ["permit2"], "Permit2 stands on Hoodi, so the record must hold it");
});

test("a helper with no markers is refused", () => {
    assert.throws(() => fingerprintFields("const OPERATIVE_FIELDS = [];"), /no fields/);
});

test("a list naming a field the helper does not hash is refused", () => {
    assert.throws(() => fingerprintCheck(helper, {}, { fingerprintAbsent: ["clauseRegistry"] }), /clauseRegistry/);
    assert.throws(() => fingerprintCheck(helper, {}, { fingerprintAbsent: "swapQuoter" }), /list/);
});

test("a contract is stated absent only when the record holds nothing there and the list names it", () => {
    const expected = { fingerprintAbsent: ["swapRouter", "witnessSwapAndCommitCoordinator"] };
    assert.equal(statedAbsent({}, expected, "witnessSwapAndCommitCoordinator"), true);
    assert.equal(statedAbsent({ witnessSwapAndCommitCoordinator: "" }, expected, "witnessSwapAndCommitCoordinator"), true);
    assert.equal(statedAbsent({ witnessSwapAndCommitCoordinator: ADDRESS }, expected, "witnessSwapAndCommitCoordinator"), false);
    assert.equal(statedAbsent({}, expected, "batchVerifier"), false);
    assert.equal(statedAbsent({}, {}, "witnessSwapAndCommitCoordinator"), false);
    for (const chainId of [31337, 11155111, 1]) {
        assert.equal(statedAbsent({}, readExpected(chainId), "witnessSwapAndCommitCoordinator"), false, `${chainId} requires the coordinator`);
    }
});
