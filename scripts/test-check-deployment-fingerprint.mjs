#!/usr/bin/env node
// The fingerprint part of scripts/check-deployment.mjs, run with no node: the
// checkout's deployment fingerprint (frontend/lib/shared/deploymentFingerprint.ts)
// hashes a set of the record's address fields, and every one of them must be a
// 40-hex address in the record the check reads, or a reader following the
// documented recipe extracts nothing for it and the hashes diverge.
//
//   node --test scripts/test-check-deployment-fingerprint.mjs
//
// Cases: the field set is read from the real helper, between its markers; a
// record holding every field passes; a missing field, an empty one and one that
// is no address each fail by name; a helper with no markers fails.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { fingerprintFields, fingerprintFieldsNotInRecord } from "./check-deployment-fingerprint.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const helper = fs.readFileSync(path.join(root, "frontend/lib/shared/deploymentFingerprint.ts"), "utf8");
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
    assert.deepEqual(fingerprintFieldsNotInRecord(helper, recordWith(fields)), []);
});

test("a missing, an empty and a non-address field each fail by name", () => {
    const fields = fingerprintFields(helper);
    const record = recordWith(fields);
    delete record[fields[0]];
    record[fields[1]] = "";
    record[fields[2]] = "0x1234";
    const bad = fingerprintFieldsNotInRecord(helper, record);
    assert.deepEqual(bad.map((b) => b.field), [fields[0], fields[1], fields[2]]);
    assert.equal(bad[0].value, "");
    assert.equal(bad[2].value, "0x1234");
});

test("a helper with no markers is refused", () => {
    assert.throws(() => fingerprintFields("const OPERATIVE_FIELDS = [];"), /no fields/);
});
