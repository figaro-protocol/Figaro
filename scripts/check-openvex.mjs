#!/usr/bin/env node
// check-openvex.mjs — one OpenVEX document for each advisory the project sets
// aside, checked against the files that set it aside.
//
// The set-aside files are the osv-scanner.toml beside each lockfile
// ([[IgnoredVulns]]), prover/deny.toml (`ignore = [{ id = ... }]`) and
// prover/.cargo/audit.toml (`ignore = ["RUSTSEC-..."]`). Each advisory id
// found in them has exactly one file, vex/<id>.openvex.json, whose one
// statement says "not_affected" for every part of the repository that sets the
// id aside, with the reason the set-aside file gives. A file with no set-aside
// entry, an id with no file, or a statement that differs from what the
// set-aside files say fails.
//
//   node scripts/check-openvex.mjs            check (the CI job runs this)
//   node scripts/check-openvex.mjs --write    write the files from the set-aside files
//   node scripts/check-openvex.mjs --self-test
import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isProgram } from "./run-as-program.mjs";
import { selfTestCases } from "./self-test-cases.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = "pkg:github/figaro-protocol/Figaro";

// [file, the part of the repository it governs].
export const SOURCES = [
    ["osv-scanner.toml", "sdk"],
    ["prover/osv-scanner.toml", "prover"],
    ["prover/deny.toml", "prover"],
    ["prover/.cargo/audit.toml", "prover"],
    ["formal/kani/osv-scanner.toml", "formal/kani"],
    ["fuzz/prover/osv-scanner.toml", "fuzz/prover"],
];

/** The ids a set-aside file names, each with its reason when the file gives one. */
export function parseSetAside(file, text) {
    const out = [];
    if (file.endsWith("osv-scanner.toml")) {
        for (const block of text.split("[[IgnoredVulns]]").slice(1)) {
            const id = /^id\s*=\s*"([^"]+)"/m.exec(block)?.[1];
            const reason = /^reason\s*=\s*"((?:[^"\\]|\\.)*)"/m.exec(block)?.[1];
            if (id) out.push({ id, reason });
        }
    } else if (file.endsWith("deny.toml")) {
        for (const m of text.matchAll(/\{\s*id\s*=\s*"([^"]+)"\s*,\s*reason\s*=\s*"((?:[^"\\]|\\.)*)"/g)) {
            out.push({ id: m[1], reason: m[2] });
        }
    } else if (file.endsWith("audit.toml")) {
        const body = /ignore\s*=\s*\[([\s\S]*?)\n\]/.exec(text)?.[1] ?? "";
        for (const line of body.split("\n")) {
            const m = /^\s*"([^"]+)",?\s*$/.exec(line);
            if (m) out.push({ id: m[1], reason: undefined });
        }
    }
    return out;
}

/** id -> { reason, parts } over the given [file, part, text] triples. */
export function collect(triples) {
    const byId = new Map();
    for (const [file, part, text] of triples) {
        for (const { id, reason } of parseSetAside(file, text)) {
            const e = byId.get(id) ?? { reason: undefined, parts: new Set() };
            e.parts.add(part);
            if (!e.reason && reason) e.reason = reason;
            byId.set(id, e);
        }
    }
    return byId;
}

export function documentFor(id, { reason, parts }, timestamp) {
    return {
        "@context": "https://openvex.dev/ns/v0.2.0",
        "@id": `${REPO.replace("pkg:github/", "https://github.com/")}/blob/main/vex/${id}.openvex.json`,
        author: "Figaro maintainers",
        timestamp,
        version: 1,
        statements: [
            {
                vulnerability: { name: id },
                products: [...parts].sort().map((p) => ({ "@id": `${REPO}#${p}` })),
                status: "not_affected",
                justification: "vulnerable_code_not_in_execute_path",
                impact_statement: reason ?? "Set aside in prover/.cargo/audit.toml; see the comment beside the entry.",
            },
        ],
    };
}

/** Problems found comparing the documents on disk with the set-aside ids. */
export function problems(byId, docs) {
    const bad = [];
    for (const id of byId.keys()) if (!docs.has(id)) bad.push(`${id}: set aside, and vex/${id}.openvex.json is missing`);
    for (const [id, doc] of docs) {
        const want = byId.get(id);
        if (!want) { bad.push(`vex/${id}.openvex.json: no set-aside entry names ${id}`); continue; }
        const s = doc.statements ?? [];
        if (doc["@context"] !== "https://openvex.dev/ns/v0.2.0" || s.length !== 1) { bad.push(`${id}: not an OpenVEX v0.2.0 document with one statement`); continue; }
        const st = s[0];
        if (st.vulnerability?.name !== id) bad.push(`${id}: the statement names ${st.vulnerability?.name}`);
        if (st.status !== "not_affected" || !st.justification) bad.push(`${id}: status must be not_affected, with a justification`);
        const have = (st.products ?? []).map((p) => p["@id"]).sort().join(",");
        const need = [...want.parts].sort().map((p) => `${REPO}#${p}`).join(",");
        if (have !== need) bad.push(`${id}: products ${have} differ from the set-aside files' ${need}`);
        if (want.reason && st.impact_statement !== want.reason) bad.push(`${id}: impact_statement differs from the set-aside reason`);
    }
    return bad;
}

function load(root) {
    return collect(SOURCES.map(([f, p]) => [f, p, readFileSync(join(root, f), "utf8")]));
}
function loadDocs(dir) {
    const docs = new Map();
    if (!existsSync(dir)) return docs;
    for (const n of readdirSync(dir)) {
        const m = /^(.+)\.openvex\.json$/.exec(n);
        if (m) docs.set(m[1], JSON.parse(readFileSync(join(dir, n), "utf8")));
    }
    return docs;
}

function selfTest() {
    const osv = `[[IgnoredVulns]]\nid = "GHSA-aaaa"\nreason = "r1"\n\n[[IgnoredVulns]]\nid = "RUSTSEC-1"\nreason = "r2"\n`;
    const deny = `ignore = [\n  { id = "RUSTSEC-1", reason = "r3" },\n]\n`;
    const audit = `[advisories]\nignore = [\n    # c\n    "RUSTSEC-9",\n]\n`;
    const byId = collect([["osv-scanner.toml", "sdk", osv], ["prover/deny.toml", "prover", deny], ["prover/.cargo/audit.toml", "prover", audit]]);
    const cases = selfTestCases("check-openvex");
    const ok = (holds, label) => cases.check(label, holds);
    ok([...byId.keys()].sort().join() === "GHSA-aaaa,RUSTSEC-1,RUSTSEC-9", "ids");
    const docs = new Map([...byId].map(([id, e]) => [id, documentFor(id, e, "t")]));
    ok(problems(byId, docs).length === 0, "clean set passes");
    const missing = new Map(docs); missing.delete("RUSTSEC-9");
    ok(problems(byId, missing).length === 1, "a missing file fails");
    const extra = new Map(docs); extra.set("GHSA-zzzz", docs.get("GHSA-aaaa"));
    ok(problems(byId, extra).length >= 1, "a file with no entry fails");
    const changed = new Map(docs); const d = structuredClone(docs.get("GHSA-aaaa")); d.statements[0].status = "affected"; changed.set("GHSA-aaaa", d);
    ok(problems(byId, changed).length === 1, "a changed status fails");
    return cases.finish();
}

const arg = process.argv[2];
if (isProgram(import.meta.url)) {
    if (arg === "--self-test") process.exitCode = selfTest();
    else {
        const byId = load(ROOT);
        const dir = join(ROOT, "vex");
        if (arg === "--write") {
            mkdirSync(dir, { recursive: true });
            const old = loadDocs(dir);
            for (const id of old.keys()) if (!byId.has(id)) rmSync(join(dir, `${id}.openvex.json`));
            const stamp = new Date().toISOString().replace(/\.\d+Z$/, "Z");
            for (const [id, e] of byId) {
                const prev = old.get(id);
                const doc = documentFor(id, e, prev?.timestamp ?? stamp);
                writeFileSync(join(dir, `${id}.openvex.json`), JSON.stringify(doc, null, 2) + "\n");
            }
            console.log(`check-openvex: wrote ${byId.size} documents`);
        } else {
            const bad = problems(byId, loadDocs(dir));
            if (bad.length) { console.error(bad.join("\n")); process.exit(1); }
            console.log(`check-openvex: ${byId.size} set-aside advisories, each with its OpenVEX document`);
        }
    }
}
