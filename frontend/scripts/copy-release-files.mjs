#!/usr/bin/env node
// copy-release-files.mjs — the files the /contracts page compares with,
// served as the site's own static files:
//
//   deployments/code/*.json             → public/release-code/  (the release
//                                         code files and releases.json)
//   deployments/<chainId>.expected.json → public/expected/
//
// Run before `next build` and `next dev` (package.json `prebuild`, `predev`).
// Each target folder is emptied first, so a file removed from deployments/
// is not served. A source folder with nothing to copy is not an error: the
// page then says the site carries no release file. The copies are generated
// and ignored by version control; deployments/ is the source.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const pub = path.resolve(here, "../public");

/** Copy the files of `from` whose names `keep` accepts into an emptied `to`. */
function copyInto(from, to, keep) {
    fs.rmSync(to, { recursive: true, force: true });
    fs.mkdirSync(to, { recursive: true });
    const names = fs.existsSync(from)
        ? fs.readdirSync(from).filter((n) => keep(n) && fs.statSync(path.join(from, n)).isFile())
        : [];
    for (const n of names) fs.copyFileSync(path.join(from, n), path.join(to, n));
    return names.length;
}

const releases = copyInto(path.join(root, "deployments/code"), path.join(pub, "release-code"), (n) => n.endsWith(".json"));
const expected = copyInto(path.join(root, "deployments"), path.join(pub, "expected"), (n) => /^\d+\.expected\.json$/.test(n));
console.log(`[copy-release-files] ${releases} release code file(s), ${expected} expected-values file(s) copied into public/`);
