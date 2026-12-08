#!/usr/bin/env node
// The chains scripts/deploy-sepolia.sh deploys to, read from its own table, with
// no node and no transaction.
//
//   node --test scripts/test-deploy-chains.mjs
//
// Cases: a chain id outside the table is refused before anything else runs; a
// chain of the table passes the table and reaches the release-revision guard,
// which refuses with no RELEASE_COMMIT; every chain of the table has its
// expectations file, naming that chain; the fork rehearsal maps every chain of
// the table to this wrapper; a chain whose table entry names no multisender or
// requires no quoter has an expectations file that names the field the record
// then lacks under fingerprintAbsent.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const wrapper = path.join(root, "scripts/deploy-sepolia.sh");
const source = fs.readFileSync(wrapper, "utf8");

/** The wrapper's table: each `<chain id>)` entry of its DEPLOY_CHAIN_ID case, with its assignments. */
function table() {
    const start = source.indexOf('case "$DEPLOY_CHAIN_ID" in');
    const end = source.indexOf("esac", start);
    assert.ok(start >= 0 && end > start, "the wrapper has its DEPLOY_CHAIN_ID table");
    const entries = {};
    for (const m of source.slice(start, end).matchAll(/^\s+(\d+)\)\s*\n([\s\S]*?);;/gm)) {
        const vars = Object.fromEntries([...m[2].matchAll(/([A-Z_]+)=([^;\s]*)/g)].map((v) => [v[1], v[2]]));
        entries[m[1]] = vars;
    }
    return entries;
}

const run = (env) => {
    const clean = { ...process.env };
    delete clean.RELEASE_COMMIT;
    return spawnSync("bash", [wrapper], { encoding: "utf8", env: { ...clean, ...env } });
};

test("the table names Sepolia and Hoodi", () => {
    assert.deepEqual(Object.keys(table()).sort(), ["11155111", "560048"]);
});

test("a chain outside the table is refused before anything else runs", () => {
    const r = run({ DEPLOY_CHAIN_ID: "5" });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /DEPLOY_CHAIN_ID=5 is not a chain this wrapper deploys to/);
    assert.doesNotMatch(r.stdout, /release revision/);
});

test("a chain of the table passes the table and meets the release-revision guard", () => {
    for (const id of Object.keys(table())) {
        const r = run({ DEPLOY_CHAIN_ID: id });
        assert.equal(r.status, 1, id);
        assert.doesNotMatch(r.stdout, /is not a chain this wrapper deploys to/, id);
        assert.match(r.stdout, /Refusing to run: this checkout is not the release revision/, id);
    }
});

test("every chain of the table has its expectations file", () => {
    for (const id of Object.keys(table())) {
        const file = path.join(root, `deployments/${id}.expected.json`);
        assert.ok(fs.existsSync(file), `${file} exists`);
        assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).chainId, Number(id));
    }
});

test("the fork rehearsal runs every chain of the table through this wrapper", () => {
    const rehearsal = fs.readFileSync(path.join(root, "scripts/fork-rehearsal.sh"), "utf8");
    for (const [id, vars] of Object.entries(table())) {
        const line = rehearsal.split("\n").find((l) => l.trim().startsWith(`${id})`));
        assert.ok(line, `fork-rehearsal.sh maps ${id}`);
        assert.match(line, /deploy-sepolia\.sh/, id);
        assert.match(line, new RegExp(`${vars.CONFIRM_VAR}=yes`), id);
        if (id !== "11155111") assert.match(line, new RegExp(`DEPLOY_CHAIN_ID=${id}`), id);
    }
});

test("a field the table leaves out is named absent in that chain's expectations", () => {
    for (const [id, vars] of Object.entries(table())) {
        const absent = JSON.parse(fs.readFileSync(path.join(root, `deployments/${id}.expected.json`), "utf8")).fingerprintAbsent ?? [];
        assert.equal(absent.includes("multisender"), vars.CHAIN_MULTISENDER === "", `${id}: multisender`);
        assert.equal(absent.includes("swapQuoter"), vars.QUOTER_REQUIRED !== "1", `${id}: swapQuoter`);
    }
});
