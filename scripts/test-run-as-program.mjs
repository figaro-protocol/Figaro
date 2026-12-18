#!/usr/bin/env node
// Whether a script was started or imported (isProgram, scripts/run-as-program.mjs).
//
//   node --test scripts/test-run-as-program.mjs
//
// Cases: a script started by its path, through a symlink, by a relative path and
// from a folder whose name holds a space runs; the same script imported by
// another does not; a real script of the repository runs through a symlink; and
// no script of the repository compares the two paths in its own way.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const node = (args, opts = {}) => spawnSync(process.execPath, args, { encoding: "utf8", ...opts });

const folder = (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "run as program "));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const script = path.join(dir, "script.mjs");
    const helper = pathToFileURL(path.join(root, "scripts/run-as-program.mjs")).href;
    fs.writeFileSync(script, `import { isProgram } from ${JSON.stringify(helper)};\nif (isProgram(import.meta.url)) console.log("ran");\n`);
    return { dir, script };
};

test("a started script runs, whatever path it was started by", (t) => {
    const { dir, script } = folder(t);
    const link = path.join(dir, "link.mjs");
    fs.symlinkSync(script, link);
    assert.equal(node([script]).stdout, "ran\n", "its own path, with a space in it");
    assert.equal(node([link]).stdout, "ran\n", "a symlink");
    assert.equal(node(["./script.mjs"], { cwd: dir }).stdout, "ran\n", "a relative path");
});

test("an imported script does not run", (t) => {
    const { dir } = folder(t);
    const importer = path.join(dir, "importer.mjs");
    fs.writeFileSync(importer, `import "./script.mjs";\nconsole.log("imported");\n`);
    assert.equal(node([importer]).stdout, "imported\n");
    assert.equal(node(["--input-type=module", "-e", `import "./script.mjs"; console.log("imported");`], { cwd: dir }).stdout, "imported\n", "with no file started");
});

test("the release-revision guard refuses through a symlink as it does by its own path", (t) => {
    const { dir } = folder(t);
    const link = path.join(dir, "guard.mjs");
    const guard = path.join(root, "scripts/check-release-revision.mjs");
    fs.symlinkSync(guard, link);
    const direct = node([guard, ""]);
    const linked = node([link, ""]);
    assert.notEqual(direct.status, 0, "no release named");
    assert.equal(linked.status, direct.status);
});

test("no script answers the question in its own way", () => {
    const files = spawnSync("git", ["ls-files", "*.mjs", "*.ts"], { cwd: root, encoding: "utf8" }).stdout.split("\n").filter(Boolean);
    assert.ok(files.length > 100);
    // The analyst is published in a package of its own, which cannot import this folder.
    const allowed = new Set(["scripts/run-as-program.mjs", "scripts/test-run-as-program.mjs", "ecosystem-agents/runtime/figaro-analyst.mjs"]);
    const own = files.filter((f) => !allowed.has(f) && fs.existsSync(path.join(root, f))
        && /process\.argv\[1\]/.test(fs.readFileSync(path.join(root, f), "utf8")));
    assert.deepEqual(own, []);
});
