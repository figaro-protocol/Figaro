#!/usr/bin/env node
// The rule of scripts/check-no-new-copies.mjs, both ways.
//
//   node --test scripts/test-check-no-new-copies.mjs
//
// Cases: a tree with no change passes; a copy planted in Rust, in a script, in
// a workflow and in a test each fails and names both places; a copy the base
// already held passes, and passes again when one of its places moves to
// another file; a run of short lines, a block of comments and a block of
// imports are no copy; a copy with other indentation is one; a new file that
// repeats nothing passes; the command exits 1 on a planted copy in a real
// repository and 0 once the copy is taken out. The named value: a declaration
// another file holds fails in TypeScript, Rust and Solidity, whatever its cast
// or the case of its hex; one the base held in that file passes; another name,
// another value or a short value is no copy.
// The renamed copy: a block copied with other names, strings and numbers fails
// and names both places; one the base held passes; a block of another shape,
// and a run of lines too light once names are set aside, are no copy; a copy
// as written is named once, by the first rule.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { WINDOW, added, addedRenamed, addedValues, copiedLines, copies, isRead, namedValues, renamed, renamedOnly, repeatedValues, significant } from "./check-no-new-copies.mjs";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "check-no-new-copies.mjs");

/** Ten lines of code no other block here holds, named by `seed`. */
const block = (seed, indent = "") =>
    Array.from({ length: 10 }, (_, i) => `${indent}const ${seed}Value${i} = compute${seed}(input${i}, "${seed}-${i}-with-enough-text");`).join("\n");

const BASE = new Map([
    ["prover/sequencer/src/a.rs", `fn a() {\n${block("alpha")}\n}\n`],
    ["scripts/one.mjs", `${block("beta")}\n`],
    [".github/workflows/one.yml", `${block("gamma")}\n`],
    ["sdk/tests/one.test.ts", `${block("delta")}\n`],
]);
const withFile = (file, text) => new Map([...BASE, [file, text]]);

test("a tree with no change adds no copy", () => {
    assert.deepEqual(added(BASE, BASE), []);
    assert.equal(copiedLines(BASE), 0);
});

for (const [language, file, seed, original] of [
    ["Rust", "prover/sequencer/src/b.rs", "alpha", "prover/sequencer/src/a.rs"],
    ["a script", "scripts/two.mjs", "beta", "scripts/one.mjs"],
    ["a workflow", ".github/workflows/two.yml", "gamma", ".github/workflows/one.yml"],
    ["a test", "frontend/tests/lib/two.test.ts", "delta", "sdk/tests/one.test.ts"],
]) {
    test(`a copy planted in ${language} is refused, and both places are named`, () => {
        const runs = added(BASE, withFile(file, `// a new file\n${block(seed)}\n`));
        assert.deepEqual(runs.map((r) => [r.file, r.other]).sort(), [[file, original], [original, file]].sort());
        const planted = runs.find((r) => r.file === file);
        assert.equal(planted.from, 2);
        assert.equal(planted.to, 11);
    });
}

test("a copy the base already held passes, and still passes when one of its places moves", () => {
    const base = withFile("scripts/two.mjs", `${block("beta")}\n`);
    assert.equal(copies(base).size > 0, true);
    assert.deepEqual(added(base, base), []);
    const moved = new Map(base);
    moved.delete("scripts/two.mjs");
    moved.set("scripts/renamed.mjs", `${block("beta")}\n`);
    assert.deepEqual(added(base, moved), []);
});

test("the base's copies are counted, and a third place for a copy the base held twice is a copy added", () => {
    const base = withFile("scripts/two.mjs", `${block("beta")}\n`);
    assert.equal(copiedLines(base), 20);
    const third = new Map([...base, ["scripts/three.mjs", `${block("beta")}\n`]]);
    const runs = added(base, third);
    assert.deepEqual(runs.map((r) => r.file), ["scripts/three.mjs"]);
    // A second place inside a file that held one is one more place too.
    const twiceInOne = new Map([...base, ["scripts/two.mjs", `${block("beta")}\nconst between = 1;\n${block("beta")}\n`]]);
    assert.deepEqual([...new Set(added(base, twiceInOne).map((r) => r.file))], ["scripts/two.mjs"]);
});

test("the same lines with other indentation are a copy", () => {
    assert.equal(added(BASE, withFile("scripts/two.mjs", `${block("beta", "        ")}\n`)).length, 2);
});

test("short lines, comments and imports are no copy", () => {
    const short = Array.from({ length: 12 }, (_, i) => `x${i},`).join("\n");
    const comments = Array.from({ length: 12 }, (_, i) => `// a long comment line number ${i} that says the same thing in two files`).join("\n");
    const imports = Array.from({ length: 12 }, (_, i) => `import { thing${i}, otherThing${i} } from "../src/some/module${i}.js";`).join("\n");
    const multiline = `import {\n${Array.from({ length: 12 }, (_, i) => `    aLongImportedName${i}, anotherLongImportedName${i},`).join("\n")}\n} from "../src/index.js";`;
    for (const text of [short, comments, imports, multiline]) {
        const head = new Map([...BASE, ["sdk/tests/x.test.ts", text], ["sdk/tests/y.test.ts", text]]);
        assert.deepEqual(added(BASE, head), []);
    }
    assert.deepEqual(significant(multiline), []);
});

test("an import with no closing mark ends on its own line: the lines after it are read", () => {
    const after = block("beta").split("\n");
    const numbers = (text) => significant(text).map((l) => l.number);
    // Python's imports, a shell or workflow line that begins with the word, and a Rust `use`.
    for (const opening of ["import os", "from pathlib import Path", "import yaml  # the workflow reader", "use strict", "import-check: true"]) {
        assert.deepEqual(numbers(`${opening}\n${after.join("\n")}`), after.map((_, i) => i + 2), opening);
    }
    // One that opens a bracket runs to the line that closes it, in each language.
    for (const [opening, closing] of [["from typing import (", ")"], ["use crate::kernel::{", "};"], ["import {", '} from "./x.js";'], ["export {", '} from "./x.js";']]) {
        assert.deepEqual(numbers(`${opening}\n    first,\n    second,\n${closing}\n${after.join("\n")}`), after.map((_, i) => i + 5), opening);
    }
    // A copy that follows a Python import is found.
    const python = `import os\n${block("beta")}\n`;
    const head = new Map([...BASE, ["scripts/one.py", python], ["scripts/two.py", python]]);
    assert.ok(added(BASE, head).length > 0);
});

test("fewer lines than a window are no copy", () => {
    const few = block("beta").split("\n").slice(0, WINDOW - 1).join("\n");
    assert.deepEqual(added(BASE, withFile("scripts/two.mjs", few)), []);
});

test("a new file that repeats nothing passes", () => {
    assert.deepEqual(added(BASE, withFile("scripts/two.mjs", `${block("epsilon")}\n`)), []);
});

test("what is read: every language's code, and no compiled output, vendored code, lockfile or fixture", () => {
    for (const file of ["src/core/kernel/FigaroCore.sol", "prover/lib/src/lib.rs", "scripts/devup.sh", ".github/workflows/sdk-ci.yml", "frontend/tests/e2e/a.spec.ts", "formal/MC.tla", "test/fixtures/hydrateInline.ts"]) {
        assert.equal(isRead(file), true, file);
    }
    for (const file of ["lib/forge-std/src/Test.sol", "sdk/dist/index.js", "frontend/node_modules/x/index.js", "package-lock.json", "test/fixtures/x.json", "abi/FigaroCore.json", "docs/THEORY.md"]) {
        assert.equal(isRead(file), false, file);
    }
});

test("the command exits 1 on a planted copy and 0 once it is taken out", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "no-new-copies-"));
    const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
    try {
        fs.mkdirSync(path.join(dir, "scripts"));
        for (const name of ["check-no-new-copies.mjs", "run-as-program.mjs"]) fs.copyFileSync(path.join(path.dirname(SCRIPT), name), path.join(dir, "scripts", name));
        fs.writeFileSync(path.join(dir, "scripts", "one.sh"), `${block("zeta")}\n`);
        git("init", "-q", "-b", "main");
        git("add", "-A");
        git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "base");
        const run = () => spawnSync("node", ["scripts/check-no-new-copies.mjs", "--base", "main"], { cwd: dir, encoding: "utf8" });

        assert.equal(run().status, 0);
        fs.writeFileSync(path.join(dir, "scripts", "two.sh"), `${block("zeta")}\n`);
        const refused = run();
        assert.equal(refused.status, 1);
        assert.match(refused.stderr, /scripts\/two\.sh:1-10/);
        assert.match(refused.stderr, /the same lines stand at scripts\/one\.sh:1/);
        fs.rmSync(path.join(dir, "scripts", "two.sh"));
        assert.equal(run().status, 0);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

const PLANTED = `0x${"00".repeat(19)}b1`;
const VALUES = new Map([["sdk/tests/one.test.ts", `const BUYER = "${PLANTED}" as const;\n`]]);

test("a named value another file declares is refused, whatever its cast or the case of its hex", () => {
    for (const [file, line] of [
        ["frontend/tests/two.test.ts", `export const BUYER = "${PLANTED.toUpperCase().replace("0X", "0x")}" as Address;`],
        ["sdk/tests/two.test.ts", `    const BUYER = "${PLANTED}";`],
    ]) {
        const found = addedValues(VALUES, new Map([...VALUES, [file, `${line}\n`]]));
        assert.deepEqual(found.map((v) => [v.file, v.number, v.other, v.otherNumber]), [[file, 1, "sdk/tests/one.test.ts", 1]], file);
    }
});

test("a named value is read in Rust and in Solidity", () => {
    assert.equal(namedValues(`pub const DAO: &str = "0x00000000000000000000000000000000000000da";`).length, 1);
    assert.equal(namedValues(`    address internal constant DAO = 0x00000000000000000000000000000000000000dA;`).length, 1);
    assert.equal(namedValues(`    bytes32 constant SALT = 0x00000000000000000000000000000000000000000000000000000000000000aa;`)[0].key.startsWith("SALT = "), true);
});

test("a named value the base held in that file passes, and so does one that moves to a single file", () => {
    const two = new Map([...VALUES, ["sdk/tests/two.test.ts", `const BUYER = "${PLANTED}";\n`]]);
    assert.equal(repeatedValues(two).size, 1);
    assert.deepEqual(addedValues(two, two), []);
    assert.deepEqual(addedValues(two, new Map([["sdk/tests/parties.ts", `export const BUYER = "${PLANTED}";\n`]])), []);
});

test("a file renamed brings its named values with it, and a third file that declares one is still a copy added", () => {
    const two = new Map([...VALUES, ["sdk/tests/two.test.ts", `const BUYER = "${PLANTED}";\n`]]);
    const moved = new Map([...VALUES, ["sdk/tests/renamed.test.ts", `const BUYER = "${PLANTED}";\n`]]);
    assert.deepEqual(addedValues(two, moved), []);
    const third = addedValues(two, new Map([...two, ["sdk/tests/three.test.ts", `const BUYER = "${PLANTED}";\n`]]));
    assert.deepEqual(third.map((v) => v.file), ["sdk/tests/three.test.ts"]);
});

test("another name, another value and a short value are no copy", () => {
    for (const line of [
        `const SELLER = "${PLANTED}";`,
        `const BUYER = "0x00000000000000000000000000000000000000b2";`,
    ]) {
        assert.deepEqual(addedValues(VALUES, new Map([...VALUES, ["sdk/tests/two.test.ts", `${line}\n`]])), [], line);
    }
    const short = new Map([["a.ts", `const NAME = "figaro";\n`], ["b.ts", `const NAME = "figaro";\n`]]);
    assert.equal(repeatedValues(short).size, 0);
});

/** Ten lines of one shape, with names, strings and numbers that `seed` and `n` choose. */
const shaped = (seed, n) =>
    Array.from({ length: 10 }, (_, i) => `    const ${seed}Row${i} = await read${seed}(client, "${seed}-${i}", ${n + i}, { retries: ${n}, label: "${seed}" });`).join("\n");
const SHAPED = new Map([["sdk/tests/one.test.ts", `${shaped("alpha", 3)}\n`]]);

test("names and literals are set aside, and the words of a language stay", () => {
    assert.equal(renamed(`const total = await sum(rows, "label", 0x1f, 12n);`), "const I = await I(I, S, N, N);");
    assert.equal(renamed("if (buyer === seller) return null;"), "if (I === I) return null;");
});

test("a block copied with other names, strings and numbers is refused, and both places are named", () => {
    const head = new Map([...SHAPED, ["frontend/tests/two.test.ts", `${shaped("omega", 70)}\n`]]);
    assert.deepEqual(added(SHAPED, head), [], "no line is the same as written");
    const found = addedRenamed(SHAPED, head);
    assert.deepEqual(found.map((r) => [r.file, r.other]), [
        ["frontend/tests/two.test.ts", "sdk/tests/one.test.ts"],
        ["sdk/tests/one.test.ts", "frontend/tests/two.test.ts"],
    ]);
    assert.equal(renamedOnly(head).length, 2);
});

test("a renamed copy the base held passes", () => {
    const two = new Map([...SHAPED, ["frontend/tests/two.test.ts", `${shaped("omega", 70)}\n`]]);
    assert.deepEqual(addedRenamed(two, two), []);
});

test("a block of another shape, and lines too light without their names, are no renamed copy", () => {
    const other = Array.from({ length: 10 }, (_, i) => `    expect(await page${i}.locate("row-${i}").count(), "rows of page ${i}").toBeGreaterThan(${i});`).join("\n");
    assert.deepEqual(addedRenamed(SHAPED, new Map([...SHAPED, ["frontend/tests/two.test.ts", `${other}\n`]])), []);
    const light = (seed) => Array.from({ length: 10 }, (_, i) => `    ${seed}Field${i}: ${seed}Value${i},`).join("\n");
    assert.deepEqual(addedRenamed(new Map([["a.ts", `${light("alpha")}\n`]]), new Map([["a.ts", `${light("alpha")}\n`], ["b.ts", `${light("omega")}\n`]])), []);
});

test("a copy as written is named once, by the first rule", () => {
    const head = new Map([...SHAPED, ["frontend/tests/two.test.ts", `${shaped("alpha", 3)}\n`]]);
    assert.equal(added(SHAPED, head).length, 2);
    assert.deepEqual(addedRenamed(SHAPED, head), []);
});
