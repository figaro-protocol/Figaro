#!/usr/bin/env node
// Hold one suite's coverage to its floor in coverage-floors.json.
//
//   node scripts/coverage-floor.mjs <suite> <report>
//
// <suite> is a key of coverage-floors.json's `suites`. <report> is the file the
// suite's coverage run wrote, in the format the suite's entry names:
//   istanbul-summary  the json-summary reporter's coverage-summary.json (Vitest);
//                     metrics lines, statements, functions, branches, read from `total`
//   lcov              an lcov.info (forge coverage, cargo llvm-cov); metrics lines,
//                     functions, branches, summed from LH/LF, FNH/FNF and BRH/BRF
//
// The rule: a floor is the measured figure rounded down to one decimal, and it
// only rises.
//   1. A figure below its floor fails: the change lowered coverage.
//   2. A figure above its floor by more than `margin` fails: the change raised
//      coverage, and the same change raises the floor to the figure the message
//      states, so a later change cannot give the gain back unseen.
//   3. A floor that is null fails, and the message states the figure to write:
//      a suite with no floor set never passes.
//   4. A metric the report does not carry, or one with nothing to count, fails.
// Every other figure passes. Exit 0 when every metric of the suite passes, 1
// otherwise; each failure names the suite, the metric, the floor and the figure.
//
//   node --test scripts/test-coverage-floor.mjs   proves each rule both ways.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const FLOORS_FILE = path.join(root, "coverage-floors.json");

export const METRICS = {
    "istanbul-summary": ["lines", "statements", "functions", "branches"],
    lcov: ["lines", "functions", "branches"],
};

/** The figure rounded down to one decimal: the floor a measured figure sets. */
export function roundDown(figure) {
    // The small addend keeps a figure such as 70.8, stored as 70.79999…, at 70.8.
    return Math.floor(figure * 10 + 1e-9) / 10;
}

/** The percentages an istanbul json-summary report states for the whole run. */
export function readIstanbulSummary(text) {
    const total = JSON.parse(text).total;
    if (!total) throw new Error("the report has no `total` entry");
    const out = {};
    for (const m of METRICS["istanbul-summary"]) {
        const entry = total[m];
        if (entry && typeof entry.total === "number" && entry.total > 0) out[m] = entry.pct;
    }
    return out;
}

/** The percentages summed over every record of an lcov report. */
export function readLcov(text) {
    const sums = { LF: 0, LH: 0, FNF: 0, FNH: 0, BRF: 0, BRH: 0 };
    for (const line of text.split("\n")) {
        const m = /^(LF|LH|FNF|FNH|BRF|BRH):(\d+)\s*$/.exec(line);
        if (m) sums[m[1]] += Number(m[2]);
    }
    const out = {};
    const pct = (hit, found) => (100 * hit) / found;
    if (sums.LF > 0) out.lines = pct(sums.LH, sums.LF);
    if (sums.FNF > 0) out.functions = pct(sums.FNH, sums.FNF);
    if (sums.BRF > 0) out.branches = pct(sums.BRH, sums.BRF);
    return out;
}

export function readReport(format, text) {
    if (format === "istanbul-summary") return readIstanbulSummary(text);
    if (format === "lcov") return readLcov(text);
    throw new Error(`unknown report format "${format}"`);
}

/**
 * Compare the measured figures with a suite's floors. Returns one line for each
 * metric and whether it failed.
 */
export function compare(suite, floors, measured, margin) {
    const results = [];
    for (const [metric, floor] of Object.entries(floors)) {
        const figure = measured[metric];
        const shown = figure === undefined ? "none" : figure.toFixed(2);
        if (figure === undefined) {
            results.push({ metric, failed: true, line: `${suite} ${metric}: the report carries no figure (floor ${floor})` });
        } else if (floor === null) {
            results.push({
                metric,
                failed: true,
                line: `${suite} ${metric}: no floor is set; measured ${shown}, set the floor to ${roundDown(figure).toFixed(1)} in coverage-floors.json`,
            });
        } else if (figure < floor) {
            results.push({ metric, failed: true, line: `${suite} ${metric}: measured ${shown} is below the floor ${floor.toFixed(1)}` });
        } else if (figure - floor > margin) {
            results.push({
                metric,
                failed: true,
                line: `${suite} ${metric}: measured ${shown} is above the floor ${floor.toFixed(1)} by more than ${margin}; raise the floor to ${roundDown(figure).toFixed(1)} in coverage-floors.json in this change`,
            });
        } else {
            results.push({ metric, failed: false, line: `${suite} ${metric}: measured ${shown}, floor ${floor.toFixed(1)}: held` });
        }
    }
    return results;
}

/** Check that the floors file states, for each suite, one floor per metric of its format. */
export function readFloors(text) {
    const doc = JSON.parse(text);
    if (typeof doc.margin !== "number" || !(doc.margin > 0)) throw new Error("coverage-floors.json: `margin` is not a positive number");
    for (const [suite, entry] of Object.entries(doc.suites ?? {})) {
        const metrics = METRICS[entry.format];
        if (!metrics) throw new Error(`coverage-floors.json: ${suite} names an unknown format "${entry.format}"`);
        const keys = Object.keys(entry.floors ?? {}).sort();
        if (keys.join() !== [...metrics].sort().join()) {
            throw new Error(`coverage-floors.json: ${suite} must state exactly the floors ${metrics.join(", ")}`);
        }
        for (const [metric, floor] of Object.entries(entry.floors)) {
            if (floor === null) continue;
            if (typeof floor !== "number" || floor < 0 || floor > 100 || roundDown(floor) !== floor) {
                throw new Error(`coverage-floors.json: ${suite} ${metric} floor ${floor} is not a percentage with one decimal`);
            }
        }
    }
    return doc;
}

export function check(suite, reportText, floorsText) {
    const doc = readFloors(floorsText);
    const entry = doc.suites[suite];
    if (!entry) throw new Error(`coverage-floors.json has no suite "${suite}"`);
    return compare(suite, entry.floors, readReport(entry.format, reportText), doc.margin);
}

function main(argv) {
    const [suite, report] = argv;
    if (!suite || !report) {
        console.error("usage: node scripts/coverage-floor.mjs <suite> <report>");
        return 1;
    }
    let results;
    try {
        results = check(suite, fs.readFileSync(report, "utf8"), fs.readFileSync(FLOORS_FILE, "utf8"));
    } catch (e) {
        console.error(`${suite}: ${e.message}`);
        return 1;
    }
    for (const r of results) (r.failed ? console.error : console.log)(r.line);
    return results.some((r) => r.failed) ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    process.exitCode = main(process.argv.slice(2));
}
