#!/usr/bin/env node
// The comparison of scripts/coverage-floor.mjs, each rule both ways.
//
//   node --test scripts/test-coverage-floor.mjs
//
// Cases: a figure below its floor fails, at the floor passes, above it within
// the margin passes, above it by more than the margin fails and states the floor
// to write; a null floor fails and states the figure; a metric the report lacks
// fails; the two report formats read as their totals; a floor is the figure
// rounded down to one decimal; the floors file is refused when a suite states
// a metric too many or too few, or a floor with two decimals; the tracked
// coverage-floors.json passes its own check; the command exits nonzero on a
// lowered figure and names the suite, the metric, the floor and the figure.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { FLOORS_FILE, check, compare, readFloors, readIstanbulSummary, readLcov, roundDown } from "./coverage-floor.mjs";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "coverage-floor.mjs");

const summary = (pct) =>
    JSON.stringify({
        total: Object.fromEntries(
            ["lines", "statements", "functions", "branches"].map((m) => [m, { total: 100, covered: pct, skipped: 0, pct }]),
        ),
    });

const floorsDoc = (floor) =>
    JSON.stringify({
        margin: 0.5,
        suites: {
            demo: { format: "istanbul-summary", floors: { lines: floor, statements: floor, functions: floor, branches: floor } },
        },
    });

test("a figure below its floor fails and names the suite, the metric, the floor and the figure", () => {
    const [r] = compare("demo", { lines: 80.0 }, { lines: 79.95 }, 0.5);
    assert.equal(r.failed, true);
    assert.equal(r.line, "demo lines: measured 79.95 is below the floor 80.0");
});

test("a figure at its floor passes", () => {
    const [r] = compare("demo", { lines: 80.0 }, { lines: 80.0 }, 0.5);
    assert.equal(r.failed, false);
});

test("a figure above its floor within the margin passes", () => {
    const [r] = compare("demo", { lines: 80.0 }, { lines: 80.5 }, 0.5);
    assert.equal(r.failed, false);
});

test("a figure above its floor by more than the margin fails and states the floor to write", () => {
    const [r] = compare("demo", { lines: 80.0 }, { lines: 80.57 }, 0.5);
    assert.equal(r.failed, true);
    assert.match(r.line, /raise the floor to 80\.5 /);
});

test("a floor that is not set fails and states the figure to write", () => {
    const [r] = compare("demo", { lines: null }, { lines: 91.26 }, 0.5);
    assert.equal(r.failed, true);
    assert.match(r.line, /no floor is set; measured 91\.26, set the floor to 91\.2/);
});

test("a metric the report does not carry fails", () => {
    const [r] = compare("demo", { branches: 70.0 }, {}, 0.5);
    assert.equal(r.failed, true);
    assert.match(r.line, /carries no figure/);
});

test("a floor is the figure rounded down to one decimal", () => {
    assert.equal(roundDown(85.27), 85.2);
    assert.equal(roundDown(70.8), 70.8);
    assert.equal(roundDown((100 * 2364) / 3109), 76.0);
    assert.equal(roundDown(99.99), 99.9);
});

test("an istanbul summary reads its totals, and a metric with nothing to count is absent", () => {
    const text = JSON.stringify({
        total: {
            lines: { total: 10, covered: 9, pct: 90 },
            statements: { total: 10, covered: 8, pct: 80 },
            functions: { total: 0, covered: 0, pct: 100 },
            branches: { total: 4, covered: 3, pct: 75 },
        },
    });
    assert.deepEqual(readIstanbulSummary(text), { lines: 90, statements: 80, branches: 75 });
});

test("an lcov report sums every record", () => {
    const text = ["SF:a.sol", "FNF:2", "FNH:1", "LF:10", "LH:5", "BRF:4", "BRH:4", "end_of_record",
        "SF:b.sol", "FNF:2", "FNH:2", "LF:10", "LH:10", "BRF:0", "BRH:0", "end_of_record"].join("\n");
    assert.deepEqual(readLcov(text), { lines: 75, functions: 75, branches: 100 });
});

test("the floors file is refused when a suite states a metric too few", () => {
    const doc = { margin: 0.5, suites: { demo: { format: "lcov", floors: { lines: 1.0, functions: 1.0 } } } };
    assert.throws(() => readFloors(JSON.stringify(doc)), /exactly the floors/);
});

test("the floors file is refused when a floor has two decimals", () => {
    const doc = { margin: 0.5, suites: { demo: { format: "lcov", floors: { lines: 1.25, functions: 1.0, branches: 1.0 } } } };
    assert.throws(() => readFloors(JSON.stringify(doc)), /one decimal/);
});

test("check reads the suite's format from the floors file", () => {
    const results = check("demo", summary(81.0), floorsDoc(80.8));
    assert.equal(results.length, 4);
    assert.ok(results.every((r) => !r.failed));
    assert.throws(() => check("absent", summary(81.0), floorsDoc(80.8)), /no suite "absent"/);
});

test("the tracked coverage-floors.json passes its own check", () => {
    const doc = readFloors(fs.readFileSync(FLOORS_FILE, "utf8"));
    assert.ok(Object.keys(doc.suites).length > 0);
});

test("the command exits nonzero on a lowered figure and passes on the measured one", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "coverage-floor-"));
    try {
        const doc = JSON.parse(fs.readFileSync(FLOORS_FILE, "utf8"));
        const [suite, entry] = Object.entries(doc.suites).find(([, e]) => e.format === "istanbul-summary" && e.floors.lines !== null);
        const report = (lines) =>
            JSON.stringify({
                total: Object.fromEntries(
                    Object.entries(entry.floors).map(([m, f]) => [m, { total: 1000, pct: m === "lines" ? lines : f }]),
                ),
            });
        fs.writeFileSync(path.join(dir, "held.json"), report(entry.floors.lines));
        const held = spawnSync(process.execPath, [SCRIPT, suite, path.join(dir, "held.json")], { encoding: "utf8" });
        assert.equal(held.status, 0, held.stderr);

        fs.writeFileSync(path.join(dir, "lowered.json"), report(entry.floors.lines - 0.3));
        const lowered = spawnSync(process.execPath, [SCRIPT, suite, path.join(dir, "lowered.json")], { encoding: "utf8" });
        assert.equal(lowered.status, 1);
        assert.match(lowered.stderr, new RegExp(`${suite} lines: measured [0-9.]+ is below the floor ${entry.floors.lines.toFixed(1)}`));
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
