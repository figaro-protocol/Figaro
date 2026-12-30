#!/usr/bin/env node
// Refuse a change that adds a copy of code the repository already holds.
//
//   node scripts/check-no-new-copies.mjs [--base <git ref>]     default base: origin/main
//   node scripts/check-no-new-copies.mjs --count                 print what the tree holds now
//   node scripts/check-no-new-copies.mjs --list [folder]         print each copy the tree holds, by its places
//   node scripts/check-no-new-copies.mjs --list-values [folder]  print each named value declared in two files
//   node scripts/check-no-new-copies.mjs --list-renamed [folder] print each copy whose names were changed
//
// The rule: a run of WINDOW consecutive lines of code that stands in two places
// is a copy. The check reads the tree at the base and the tree as it is now,
// and fails when the tree holds a copy the base did not. It keeps no list of
// allowed copies: nothing can be added to one. A copy the base already held
// passes until it is removed, in the places it had: one more place for it is a
// copy added. `--count` says how many lines are left.
//
// The check does not know the layers (CLAUDE.md). A repeat is never removed by
// moving code into the Core's folders or by joining two layers' files: the
// layer above imports from the layer below, and where that cannot be done the
// maintainer decides. The advice the check prints says so.
//
// What is read: every tracked text file of the languages in EXTENSIONS, in any
// folder: contracts, Rust, TypeScript, scripts, workflows, tests. What is not:
// the folders and files in SKIP (compiled output, vendored code, lockfiles,
// data; a fixtures folder's data is no language of EXTENSIONS, and the code
// helpers that live in one are read), and within a file the lines in `significant` below (blank lines,
// comments, lone brackets, import statements).
//
// A line is compared after its indentation is removed. A window counts only
// when it holds WEIGHT characters or more, so a run of short lines, a list of
// names or eight closing tags is no copy.
//
// A second rule, for what a window of lines cannot see: a named value. A
// declaration `NAME = <value>` whose value holds a long literal (an address, a
// key, a hash, a phrase) and which stands under the same name with the same
// value in two files is a copy of one line. `--list-values [folder]` prints
// each. The check fails when the tree holds such a declaration in a file where
// the base did not, while another file already declares it.
//
// A third rule, for a copy whose names were changed. The same window of
// WINDOW lines is compared once more with every name and every literal set
// aside (`renamed` below): a block copied and then given other variable names,
// other strings and other numbers is still the block. `--list-renamed [folder]`
// prints each the tree holds that the first rule does not already name. The
// check fails when the tree holds one the base did not.
//
//   node --test scripts/test-check-no-new-copies.mjs   proves the rules, with a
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
// The least a window weighs once its names and literals are set aside.
export const RENAMED_WEIGHT = 160;
export const EXTENSIONS = [".sol", ".rs", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".sh", ".py", ".yml", ".yaml", ".tla", ".lean", ".spec"];
export const SKIP = [
    /(^|\/)node_modules\//, /^lib\//, /^abi\//, /(^|\/)dist\//, /(^|\/)out\//, /(^|\/)target\//,
    /^deployments\//, /package-lock\.json$/, /\.min\.js$/, /^frontend\/public\//,
];

/** Whether the check reads the file at `file`, a path from the repository's root. */
export function isRead(file) {
    return EXTENSIONS.includes(path.extname(file)) && !SKIP.some((skip) => skip.test(file));
}

/** How many brackets a line opens and leaves open: an import statement runs
 *  on to later lines only while a `{` or a `(` it opened is not closed. */
function leftOpen(line) {
    return (line.match(/[{(]/g)?.length ?? 0) - (line.match(/[})]/g)?.length ?? 0);
}

/** The lines of `text` that count, each with its number: no blank line, no
 *  comment, no line without a letter or digit, no import statement. An
 *  import statement is its own line, and the lines after it up to the
 *  bracket that closes it: Python's `import os` and a workflow's or a
 *  script's line that begins with `import` or `use` end where they stand. */
export function significant(text) {
    const out = [];
    let open = 0;
    for (const [i, raw] of text.split("\n").entries()) {
        const line = raw.trim();
        if (open > 0) {
            open += leftOpen(line);
            continue;
        }
        if (/^(import\b|from\s+\S+\s+import\b|use\s|export\s+(\*|\{[^}]*\}?)\s*(from\b|$))/.test(line)) {
            open = Math.max(0, leftOpen(line));
            continue;
        }
        if (!/[A-Za-z0-9]/.test(line)) continue;
        if (/^(\/\/|\/\*|\*|#|--|\\\*|\(\*)/.test(line)) continue;
        out.push({ number: i + 1, line });
    }
    return out;
}

// The words of a language that give a line its shape: they stay when names are set aside.
const SHAPE = new Set(("const let var function return if else for while do switch case break continue try catch finally throw await async "
    + "new class extends implements interface type enum public private internal external view pure payable returns memory calldata storage "
    + "contract library event error emit require revert mapping struct modifier fn pub mut impl use mod match loop where trait "
    + "assert expect it test describe true false null undefined").split(" "));

/** A line with every name and every literal set aside: each string is `S`,
 *  each number `N`, each word that is no word of a language `I`. */
export function renamed(line) {
    return line.replace(
        /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|(0x[0-9a-fA-F]+|\b\d[\d_]*n?\b)|([A-Za-z_$][A-Za-z0-9_$]*)/g,
        (all, string, number, word) => (string ? "S" : number ? "N" : SHAPE.has(word) ? word : "I"),
    );
}

/** The two ways a window is compared: as written, and with names set aside. */
export const AS_WRITTEN = { of: (line) => line, weight: WEIGHT };
export const RENAMED = { of: renamed, weight: RENAMED_WEIGHT };

/** Every window of `text`, as its hash and the lines it spans. */
export function windows(text, how = AS_WRITTEN) {
    const lines = significant(text).map((l) => ({ number: l.number, line: how.of(l.line) }));
    const out = [];
    for (let i = 0; i + WINDOW <= lines.length; i++) {
        const body = lines.slice(i, i + WINDOW).map((l) => l.line).join("\n");
        if (body.length < how.weight) continue;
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
export function copies(files, how = AS_WRITTEN) {
    const places = new Map();
    for (const [file, text] of files) {
        for (const w of windows(text, how)) {
            const at = places.get(w.hash) ?? [];
            const last = at[at.length - 1];
            if (last && last.file === file && w.from <= last.to) continue;
            at.push({ file, from: w.from, to: w.to });
            places.set(w.hash, at);
        }
    }
    return new Map([...places].filter(([, at]) => at.length > 1));
}

/** How many places each file of `at` holds. */
const perFile = (at) => at.reduce((count, p) => count.set(p.file, (count.get(p.file) ?? 0) + 1), new Map());

/** The copies of `head` that `base` did not hold, merged into runs of lines:
 *  each as the place added and one other place the same lines stand. A copy
 *  the base held in as many places passes, wherever its places now are (a
 *  file renamed moves one). One more place for it is a copy added: the places
 *  reported are those of the files that hold more of them than at the base. */
export function added(base, head, how = AS_WRITTEN) {
    const before = copies(base, how);
    const runs = [];
    for (const [hash, at] of copies(head, how)) {
        const held = before.get(hash) ?? [];
        if (at.length <= held.length) continue;
        const heldIn = perFile(held);
        const nowIn = perFile(at);
        for (const [i, place] of at.entries()) {
            if (held.length > 0 && nowIn.get(place.file) <= (heldIn.get(place.file) ?? 0)) continue;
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

/** The copies of `head` that `base` did not hold once names are set aside,
 *  without those `added` already names as written. */
export function addedRenamed(base, head) {
    const written = added(base, head);
    return added(base, head, RENAMED).filter((r) => !written.some((w) => w.file === r.file && w.from <= r.to && w.to >= r.from));
}

/** The runs of lines of `files` that stand in a copy by `how`, each with the
 *  other places that hold it. Windows that overlap are one run. */
export function runsOf(files, how = AS_WRITTEN) {
    const runs = new Map();
    for (const at of copies(files, how).values()) {
        for (const p of at) {
            const others = at.filter((o) => o !== p).map((o) => `${o.file}:${o.from}`);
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
    return [...runs].flatMap(([file, of]) => of.map((r) => ({ file, ...r }))).sort((a, b) => a.file.localeCompare(b.file) || a.from - b.from);
}

/** The runs that are copies only once names are set aside: those of which
 *  less than half the lines stand in a copy as written. */
export function renamedOnly(files) {
    const written = new Set();
    for (const r of runsOf(files)) for (let n = r.from; n <= r.to; n++) written.add(`${r.file}:${n}`);
    return runsOf(files, RENAMED).filter((r) => {
        let seen = 0;
        for (let n = r.from; n <= r.to; n++) if (written.has(`${r.file}:${n}`)) seen++;
        return seen * 2 < r.to - r.from + 1;
    });
}

/** How many lines of `files` stand in a copy. */
export function copiedLines(files) {
    const seen = new Set();
    for (const at of copies(files).values()) {
        for (const p of at) for (let n = p.from; n <= p.to; n++) seen.add(`${p.file}:${n}`);
    }
    return seen.size;
}

const DECLARATION = /^(?:export\s+)?(?:pub(?:\([a-z]+\))?\s+)?(?:const|let|static|(?:[A-Za-z0-9_]+(?:\s+(?:internal|private|public))*\s+constant))\s+([A-Za-z_][A-Za-z0-9_]*)\b[^=]*=\s*(.+?);?$/;
const LONG_LITERAL = /0x[0-9a-fA-F]{16,}|"[^"]{24,}"|'[^']{24,}'/;

/** The named values `text` declares: each declaration of one line whose value
 *  holds a long literal, as its key (the name and the value, without a cast
 *  and in lower-case hex) and its line. */
export function namedValues(text) {
    const out = [];
    for (const { number, line } of significant(text)) {
        const found = DECLARATION.exec(line);
        if (!found || !LONG_LITERAL.test(found[2])) continue;
        const value = found[2].replace(/\s+as\s+[A-Za-z`][^;]*$/, "").replace(/0x[0-9a-fA-F]+/g, (hex) => hex.toLowerCase());
        out.push({ key: `${found[1]} = ${value}`, number });
    }
    return out;
}

/** The named values that stand in two files or more of `files`, each with its places. */
export function repeatedValues(files) {
    const places = new Map();
    for (const [file, text] of files) {
        for (const v of namedValues(text)) {
            const at = places.get(v.key) ?? [];
            if (!at.some((p) => p.file === file)) at.push({ file, number: v.number });
            places.set(v.key, at);
        }
    }
    return new Map([...places].filter(([, at]) => at.length > 1));
}

/** The declarations of `head` that repeat a named value in a file where
 *  `base` did not declare it: each with one other file that declares it. A
 *  value that as many files of `base` declared is not added: a file moved
 *  or renamed brings its declarations with it. */
export function addedValues(base, head) {
    const before = new Map();
    for (const [file, text] of base) {
        for (const v of namedValues(text)) before.set(v.key, (before.get(v.key) ?? new Set()).add(file));
    }
    const out = [];
    for (const [key, at] of repeatedValues(head)) {
        const held = before.get(key) ?? new Set();
        if (at.length <= held.size) continue;
        for (const place of at) {
            if (held.has(place.file)) continue;
            const other = at.find((p) => p !== place);
            out.push({ file: place.file, number: place.number, key, other: other.file, otherNumber: other.number });
        }
    }
    return out.sort((a, b) => a.file.localeCompare(b.file) || a.number - b.number);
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
        const repeated = [...repeatedValues(tree).values()];
        console.log(`${repeated.length} named values are declared in two files or more, ${repeated.reduce((n, at) => n + at.length, 0)} declarations in all.`);
        const other = renamedOnly(tree);
        console.log(`${other.length} runs, ${other.reduce((n, r) => n + r.to - r.from + 1, 0)} lines, are copies once their names are set aside.`);
        process.exit(0);
    }
    if (args.includes("--list-values")) {
        const under = args[args.indexOf("--list-values") + 1] ?? "";
        const rows = [...repeatedValues(treeAt(null))].filter(([, at]) => at.some((p) => p.file.startsWith(under)));
        for (const [key, at] of rows.sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))) {
            console.log(`${at.length}  ${key}\n      ${at.map((p) => `${p.file}:${p.number}`).join("\n      ")}`);
        }
        process.exit(0);
    }
    if (args.includes("--list-renamed")) {
        const under = args[args.indexOf("--list-renamed") + 1] ?? "";
        for (const r of renamedOnly(treeAt(null)).filter((r) => r.file.startsWith(under))) {
            console.log(`${r.file}:${r.from}-${r.to}  also at ${[...r.others].sort().slice(0, 3).join(", ")}`);
        }
        process.exit(0);
    }
    if (args.includes("--list")) {
        const under = args[args.indexOf("--list") + 1] ?? "";
        for (const r of runsOf(treeAt(null)).filter((r) => r.file.startsWith(under))) {
            console.log(`${r.file}:${r.from}-${r.to}  also in ${[...new Set([...r.others].map((o) => o.replace(/:\d+$/, "")))].sort().join(", ")}`);
        }
        process.exit(0);
    }
    const base = args.includes("--base") ? args[args.indexOf("--base") + 1] : "origin/main";
    if (!base) {
        console.error("--base needs a git ref");
        process.exit(2);
    }
    const from = git(["merge-base", base, "HEAD"]).trim();
    const before = treeAt(from);
    const now = treeAt(null);
    const runs = added(before, now);
    const values = addedValues(before, now);
    const others = addedRenamed(before, now);
    if (runs.length === 0 && values.length === 0 && others.length === 0) {
        console.log(`No copy added since ${base} (${from.slice(0, 9)}).`);
        process.exit(0);
    }
    if (runs.length > 0) {
        console.error(`This change adds ${runs.length} cop${runs.length === 1 ? "y" : "ies"} of code the repository already holds:\n`);
        for (const r of runs) console.error(`  ${r.file}:${r.from}-${r.to}\n      the same lines stand at ${r.other}:${r.otherFrom}`);
        console.error("");
    }
    if (others.length > 0) {
        console.error(`This change adds ${others.length} cop${others.length === 1 ? "y" : "ies"} of code the repository already holds, with the names changed:\n`);
        for (const r of others) console.error(`  ${r.file}:${r.from}-${r.to}\n      the same lines, but for names and values, stand at ${r.other}:${r.otherFrom}`);
        console.error("");
    }
    if (values.length > 0) {
        console.error(`This change declares ${values.length} named value${values.length === 1 ? "" : "s"} another file already declares:\n`);
        for (const v of values) console.error(`  ${v.file}:${v.number}  ${v.key}\n      the same declaration stands at ${v.other}:${v.otherNumber}`);
        console.error("");
    }
    console.error("Use the one that exists, or move it to one place both read; where only values differ, write one\nfunction or one table of cases. Never move code into the Core's folders, and never join the files of\ntwo layers, to pass this check (CLAUDE.md, \"The layers\"): import from the layer below, and where\nthat cannot be done, stop and ask the maintainer. Tests share theirs in\ntest/helpers/, src/mocks/, sdk/tests/*Harness.ts, frontend/tests/support/ and frontend/tests/e2e/devnet-*.ts.");
    process.exit(1);
}
