#!/usr/bin/env node
// Refuse a change that adds a copy of code the repository already holds.
//
//   node scripts/check-no-new-copies.mjs [--base <git ref>]     default base: origin/main
//   node scripts/check-no-new-copies.mjs --count                 print what the tree holds now
//   node scripts/check-no-new-copies.mjs --list [folder]         print each copy the tree holds, by its places
//
// The rule: a run of WINDOW consecutive lines of code that stands in two places
// is a copy. The check reads the tree at the base and the tree as it is now,
// and fails when the tree holds a copy the base did not. It keeps no list of
// allowed copies: nothing can be added to one. A copy the base already held
// passes until it is removed, and `--count` says how many lines are left.
//
// What is read: every tracked text file of the languages in EXTENSIONS, in any
// folder: contracts, Rust, TypeScript, scripts, workflows, tests. What is not:
// the folders and files in SKIP (compiled output, vendored code, lockfiles,
// data), and within a file the lines in `significant` below (blank lines,
// comments, lone brackets, import statements).
//
// A line is compared after its indentation is removed. A window counts only
// when it holds WEIGHT characters or more, so a run of short lines, a list of
// names or eight closing tags is no copy.
//
//   node --test scripts/test-check-no-new-copies.mjs   proves the rule, with a
//   copy planted in Rust, in a script, in a workflow and in a test.

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isProgram } from "./run-as-program.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const WINDOW = 8;
export const WEIGHT = 240;
export const EXTENSIONS = [".sol", ".rs", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".sh", ".py", ".yml", ".yaml", ".tla", ".lean", ".spec"];
export const SKIP = [
    /(^|\/)node_modules\//, /^lib\//, /^abi\//, /(^|\/)dist\//, /(^|\/)out\//, /(^|\/)target\//,
    /(^|\/)fixtures\//, /^deployments\//, /package-lock\.json$/, /\.min\.js$/, /^frontend\/public\//,
];

/** Whether the check reads the file at `file`, a path from the repository's root. */
export function isRead(file) {
    return EXTENSIONS.includes(path.extname(file)) && !SKIP.some((skip) => skip.test(file));
}

/** The lines of `text` that count, each with its number: no blank line, no
 *  comment, no line without a letter or digit, no import statement. */
export function significant(text) {
    const out = [];
    let importing = false;
    for (const [i, raw] of text.split("\n").entries()) {
        const line = raw.trim();
        if (importing) {
            if (/;\s*$|\bfrom\s+['"][^'"]+['"]\s*$/.test(line)) importing = false;
            continue;
        }
        if (/^(import\b|use\s|export\s+(\*|\{[^}]*\}?)\s*(from\b|$))/.test(line)) {
            importing = !/;\s*$|\bfrom\s+['"][^'"]+['"]\s*;?\s*$/.test(line);
            continue;
        }
        if (!/[A-Za-z0-9]/.test(line)) continue;
        if (/^(\/\/|\/\*|\*|#|--|\\\*|\(\*)/.test(line)) continue;
        out.push({ number: i + 1, line });
    }
    return out;
}

/** Every window of `text`, as its hash and the lines it spans. */
export function windows(text) {
    const lines = significant(text);
    const out = [];
    for (let i = 0; i + WINDOW <= lines.length; i++) {
        const body = lines.slice(i, i + WINDOW).map((l) => l.line).join("\n");
        if (body.length < WEIGHT) continue;
        out.push({
            hash: crypto.createHash("sha256").update(body).digest("hex").slice(0, 16),
            from: lines[i].number,
            to: lines[i + WINDOW - 1].number,
        });
    }
    return out;
}

/** The copies among `files` (a map of path to text): each hash that stands in
 *  two places or more, with its places. Two windows of one file that overlap
 *  are one place. */
export function copies(files) {
    const places = new Map();
    for (const [file, text] of files) {
        for (const w of windows(text)) {
            const at = places.get(w.hash) ?? [];
            const last = at[at.length - 1];
            if (last && last.file === file && w.from <= last.to) continue;
            at.push({ file, from: w.from, to: w.to });
            places.set(w.hash, at);
        }
    }
    return new Map([...places].filter(([, at]) => at.length > 1));
}

/** The copies of `head` that `base` did not hold, merged into runs of lines:
 *  each as the place added and one other place the same lines stand. */
export function added(base, head) {
    const before = copies(base);
    const runs = [];
    for (const [hash, at] of copies(head)) {
        if (before.has(hash)) continue;
        for (const [i, place] of at.entries()) {
            const other = at[i === 0 ? 1 : 0];
            const run = runs.find((r) => r.file === place.file && r.other === other.file && place.from <= r.to + 1 && place.to >= r.from - 1);
            if (run) {
                run.from = Math.min(run.from, place.from);
                run.to = Math.max(run.to, place.to);
            } else {
                runs.push({ file: place.file, from: place.from, to: place.to, other: other.file, otherFrom: other.from });
            }
        }
    }
    return runs.sort((a, b) => a.file.localeCompare(b.file) || a.from - b.from);
}

/** How many lines of `files` stand in a copy. */
export function copiedLines(files) {
    const seen = new Set();
    for (const at of copies(files).values()) {
        for (const p of at) for (let n = p.from; n <= p.to; n++) seen.add(`${p.file}:${n}`);
    }
    return seen.size;
}

const git = (args, cwd = root) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 1 << 30 });

/** The files the check reads at `ref`, or in the working tree when `ref` is null. */
export function treeAt(ref, cwd = root) {
    const files = new Map();
    if (ref === null) {
        // The working tree: tracked files and new ones git does not ignore.
        const listed = git(["ls-files", "-z", "--cached", "--others", "--exclude-standard"], cwd).split("\0");
        for (const file of listed.filter((f) => f && isRead(f))) {
            // A file deleted in the working tree is not part of it.
            if (fs.existsSync(path.join(cwd, file))) files.set(file, fs.readFileSync(path.join(cwd, file), "utf8"));
        }
        return files;
    }
    const listed = git(["ls-tree", "-r", "-z", "--name-only", ref], cwd).split("\0").filter((f) => f && isRead(f));
    // One `git cat-file --batch` for every file: a blob's header line, its bytes, a newline.
    const out = execFileSync("git", ["cat-file", "--batch"], {
        cwd, input: listed.map((f) => `${ref}:${f}`).join("\n") + "\n", maxBuffer: 1 << 30,
    });
    let at = 0;
    for (const file of listed) {
        const end = out.indexOf(10, at);
        const [, type, size] = out.subarray(at, end).toString().split(" ");
        at = end + 1;
        if (type !== "blob") continue;
        files.set(file, out.subarray(at, at + Number(size)).toString("utf8"));
        at += Number(size) + 1;
    }
    return files;
}

if (isProgram(import.meta.url)) {
    const args = process.argv.slice(2);
    if (args.includes("--count")) {
        const tree = treeAt(null);
        console.log(`${copiedLines(tree)} lines of ${tree.size} files stand in a copy.`);
        process.exit(0);
    }
    if (args.includes("--list")) {
        const under = args[args.indexOf("--list") + 1] ?? "";
        // Windows that overlap are one run: each run of lines, with the other files that hold it.
        const runs = new Map();
        for (const at of copies(treeAt(null)).values()) {
            for (const p of at) {
                if (!p.file.startsWith(under)) continue;
                const others = at.filter((o) => o !== p).map((o) => o.file);
                const of = runs.get(p.file) ?? [];
                const run = of.find((r) => p.from <= r.to + 1 && p.to >= r.from - 1);
                if (run) {
                    run.from = Math.min(run.from, p.from);
                    run.to = Math.max(run.to, p.to);
                    for (const o of others) run.others.add(o);
                } else {
                    of.push({ from: p.from, to: p.to, others: new Set(others) });
                }
                runs.set(p.file, of);
            }
        }
        for (const [file, of] of [...runs].sort(([a], [b]) => a.localeCompare(b))) {
            for (const r of of.sort((a, b) => a.from - b.from)) console.log(`${file}:${r.from}-${r.to}  also in ${[...r.others].sort().join(", ")}`);
        }
        process.exit(0);
    }
    const base = args.includes("--base") ? args[args.indexOf("--base") + 1] : "origin/main";
    if (!base) {
        console.error("--base needs a git ref");
        process.exit(2);
    }
    const from = git(["merge-base", base, "HEAD"]).trim();
    const runs = added(treeAt(from), treeAt(null));
    if (runs.length === 0) {
        console.log(`No copy added since ${base} (${from.slice(0, 9)}).`);
        process.exit(0);
    }
    console.error(`This change adds ${runs.length} cop${runs.length === 1 ? "y" : "ies"} of code the repository already holds:\n`);
    for (const r of runs) console.error(`  ${r.file}:${r.from}-${r.to}\n      the same lines stand at ${r.other}:${r.otherFrom}`);
    console.error("\nUse the one that exists, or move the lines to one place both read. Tests share theirs in\ntest/helpers/, src/mocks/, sdk/tests/*Harness.ts, frontend/tests/support/ and frontend/tests/e2e/devnet-*.ts.");
    process.exit(1);
}
