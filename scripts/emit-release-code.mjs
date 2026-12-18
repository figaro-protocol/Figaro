#!/usr/bin/env node
// emit-release-code.mjs — the release's code file: for each contract the
// release builds, what a reader needs to compare the code at a deployment's
// address with that build, using the chain alone.
//
//   node scripts/emit-release-code.mjs <release sha> --artifacts <dir> [--guest-key 0x…] [--out-dir <dir>]
//   node scripts/emit-release-code.mjs --self-test
//
// <dir> is the output of `forge build --via-ir --ast` run at the release
// revision: the deploy's settings, with the AST in each artifact so every
// immutable's AST id can be named. The script refuses unless the checkout
// builds what the release revision builds (scripts/check-release-revision.mjs),
// which ties the artifacts to that revision.
//
// For each record key → contract (scripts/release-code-lib.mjs) it writes:
//   runtimeLength     the deployed code's length in bytes
//   maskedKeccak      keccak256 of the deployed code with every immutable's
//                     bytes zeroed, metadata tail included
//   executableKeccak  the same without the metadata tail and its two length
//                     bytes: what the code executes, whatever the source text
//   metadata          the tail's length, its IPFS multihash and solc version
//   immutables        each immutable's name, the contract that declares it,
//                     that contract's source file, and its byte ranges. An AST
//                     id no artifact's AST declares is written with null names
//                     and reported, never named by guess
//   functions         the contract's external functions and their selectors
// The build settings are read from the artifacts' metadata, and all contracts
// must agree on them. `guestKey` is the key built from the release's guest,
// passed in since the prover box builds it; null when not given.
//
// Without --out-dir the file goes to stdout. With it, the file is written as
// <out-dir>/<sha>.json and <out-dir>/releases.json names it as current and
// lists every release file in the folder.
//
// Exit 0 when the file was emitted (or every self-test case holds), 1 when
// something refused, 2 on a usage error.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { keccak256 } from "viem";
import { checkReleaseRevision } from "./check-release-revision.mjs";
import { CONTRACTS, masked, splitMetadata } from "./release-code-lib.mjs";
import { isProgram } from "./run-as-program.mjs";

const BYTES32 = /^0x[0-9a-f]{64}$/;

/** Every artifact JSON under `dir`, as `out/<File>.sol/<Name>.json` lays them out. */
function artifactFiles(dir) {
    const files = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        for (const f of fs.readdirSync(path.join(dir, entry.name))) {
            if (f.endsWith(".json")) files.push(path.join(dir, entry.name, f));
        }
    }
    return files;
}

/** AST id → { name, declaredIn, source } for every variable any artifact's AST
 *  declares. One id that two artifacts declare differently is a refusal: the
 *  artifacts then come from more than one compilation, and no id is trusted. */
export function declarationsOf(asts) {
    const found = new Map();
    const problems = [];
    const visit = (node, contract, source) => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) { for (const n of node) visit(n, contract, source); return; }
        const inContract = node.nodeType === "ContractDefinition" ? node.name : contract;
        if (node.nodeType === "VariableDeclaration" && Number.isInteger(node.id)) {
            const d = { name: node.name, declaredIn: inContract ?? null, source };
            const seen = found.get(node.id);
            if (seen && (seen.name !== d.name || seen.declaredIn !== d.declaredIn || seen.source !== d.source)) {
                problems.push(`AST id ${node.id} is ${seen.declaredIn}.${seen.name} in ${seen.source} and ${d.declaredIn}.${d.name} in ${d.source}`);
            }
            found.set(node.id, d);
        }
        for (const value of Object.values(node)) if (value && typeof value === "object") visit(value, inContract, source);
    };
    for (const ast of asts) visit(ast, undefined, ast.absolutePath);
    return { declarations: found, problems };
}

/** The build settings one artifact's metadata states. */
function buildOf(artifact) {
    const s = artifact.metadata?.settings ?? {};
    return {
        solc: String(artifact.metadata?.compiler?.version ?? "").split("+")[0],
        evmVersion: s.evmVersion ?? null,
        optimizer: s.optimizer?.enabled ?? null,
        runs: s.optimizer?.runs ?? null,
        viaIR: s.viaIR ?? false,
        bytecodeHash: s.metadata?.bytecodeHash ?? "ipfs",
    };
}

/** The entry of one contract, from its artifact and the AST declarations. */
export function contractEntry(artifact, declarations) {
    const code = artifact.deployedBytecode.object;
    const refs = artifact.deployedBytecode.immutableReferences ?? {};
    const zeroed = `0x${masked(code, refs)}`;
    const split = splitMetadata(zeroed);
    if (!split) return { problem: "its runtime code does not end in the metadata tail of an ipfs/solc build" };
    const unnamed = [];
    const immutables = Object.entries(refs)
        .map(([id, ranges]) => {
            const d = declarations.get(Number(id));
            if (!d) unnamed.push(id);
            return {
                name: d?.name ?? null,
                declaredIn: d?.declaredIn ?? null,
                source: d?.source ?? null,
                ranges: ranges.map(({ start, length }) => ({ start, length })),
            };
        })
        .sort((a, b) => a.ranges[0].start - b.ranges[0].start);
    const target = Object.entries(artifact.metadata?.settings?.compilationTarget ?? {})[0];
    return {
        entry: {
            name: target?.[1] ?? null,
            source: target?.[0] ?? null,
            runtimeLength: (code.length - 2) / 2,
            maskedKeccak: keccak256(zeroed),
            executableKeccak: keccak256(split.body),
            metadata: { cborLength: (split.cbor.length - 2) / 2, ipfs: split.ipfs, solc: split.solc },
            immutables,
            functions: Object.fromEntries(Object.entries(artifact.methodIdentifiers ?? {}).map(([sig, sel]) => [sig, `0x${sel}`])),
        },
        unnamed,
    };
}

/**
 * The release code file for `release`, from the artifacts under `artifactsDir`.
 * `checkRevision` is the revision check; the self-test passes its own.
 * @returns {{ file?: object, problems: string[], notes: string[] }}
 */
export function releaseCode({ repo, release, artifactsDir, guestKey = null, checkRevision = checkReleaseRevision }) {
    const problems = [];
    const notes = [];
    const revision = checkRevision({ repo, release });
    if (!revision.holds) {
        problems.push(`the checkout does not build what ${release || "(no revision)"} builds:`, ...revision.problems);
        return { problems, notes };
    }
    if (guestKey !== null && !BYTES32.test(guestKey)) {
        problems.push(`--guest-key must be 32 bytes of lowercase hex, not "${guestKey}"`);
        return { problems, notes };
    }
    if (!artifactsDir || !fs.existsSync(artifactsDir)) {
        problems.push(`no artifacts at ${artifactsDir ?? "(none given)"}: run \`forge build --via-ir --ast\` at the release revision`);
        return { problems, notes };
    }
    const artifacts = artifactFiles(artifactsDir).map((f) => JSON.parse(fs.readFileSync(f, "utf8")));
    const asts = artifacts.map((a) => a.ast).filter(Boolean);
    if (asts.length === 0) {
        problems.push(`no artifact under ${artifactsDir} carries its AST: build with \`forge build --via-ir --ast\``);
        return { problems, notes };
    }
    const { declarations, problems: idProblems } = declarationsOf(asts);
    problems.push(...idProblems);

    const contracts = {};
    let build = null;
    for (const [key, name] of Object.entries(CONTRACTS)) {
        const file = path.join(artifactsDir, `${name}.sol`, `${name}.json`);
        if (!fs.existsSync(file)) { problems.push(`${key}: no artifact ${file}`); continue; }
        const artifact = JSON.parse(fs.readFileSync(file, "utf8"));
        const b = buildOf(artifact);
        if (!build) build = b;
        else if (JSON.stringify(b) !== JSON.stringify(build)) {
            problems.push(`${key}: built with ${JSON.stringify(b)}, other contracts with ${JSON.stringify(build)}`);
        }
        if (!b.viaIR) problems.push(`${key}: not built with --via-ir, as the deploy builds`);
        const { entry, unnamed, problem } = contractEntry(artifact, declarations);
        if (problem) { problems.push(`${key}: ${problem}`); continue; }
        if (entry.name !== name) problems.push(`${key}: the artifact's compilation target is ${entry.name}, not ${name}`);
        for (const id of unnamed) notes.push(`${key}: the immutable with AST id ${id} is declared in no artifact's AST; written without a name`);
        contracts[key] = entry;
    }
    if (problems.length) return { problems, notes };
    return {
        file: {
            releaseCommit: release,
            about: "The code the release builds for each contract of a deployment record, as `forge build --via-ir --ast` writes it at this revision. A reader zeroes the immutables' ranges in the code at an address and compares its keccak256 with maskedKeccak, and without the metadata tail with executableKeccak. Written by scripts/emit-release-code.mjs.",
            build: { command: "forge build --via-ir --ast", ...build },
            guestKey,
            contracts,
        },
        problems,
        notes,
    };
}

/** Write the file under `outDir` and name it as current in `releases.json`. */
function writeRelease(outDir, file) {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, `${file.releaseCommit}.json`), `${JSON.stringify(file, null, 2)}\n`);
    const files = fs.readdirSync(outDir).filter((f) => /^[0-9a-f]{40}\.json$/.test(f)).sort();
    const index = { current: file.releaseCommit, files };
    fs.writeFileSync(path.join(outDir, "releases.json"), `${JSON.stringify(index, null, 2)}\n`);
}

// ── Self-test ──────────────────────────────────────────────────────────────

/** A two-word contract with one immutable and a well-formed metadata tail. */
function fixtureArtifact() {
    const tail = "a2" + "64" + "69706673" + "5822" + "1220" + "11".repeat(32) + "64" + "736f6c63" + "43" + "000827" + "0033";
    const body = "6080" + "7f" + "22".repeat(32) + "00";
    return {
        deployedBytecode: { object: `0x${body}${tail}`, immutableReferences: { 7: [{ start: 3, length: 32 }] } },
        methodIdentifiers: { "core()": "f2f4eb26" },
        metadata: {
            compiler: { version: "0.8.39+commit.ce47f2c8" },
            settings: { compilationTarget: { "src/Fixture.sol": "Fixture" }, evmVersion: "cancun", optimizer: { enabled: true, runs: 200 }, viaIR: true, metadata: { bytecodeHash: "ipfs" } },
        },
        ast: {
            absolutePath: "src/Fixture.sol", nodeType: "SourceUnit",
            nodes: [{ nodeType: "ContractDefinition", name: "Fixture", nodes: [{ nodeType: "VariableDeclaration", id: 7, name: "core", mutability: "immutable" }] }],
        },
    };
}

function selfTest() {
    const cases = [];
    const check = (label, cond) => cases.push({ label, cond: Boolean(cond) });
    const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

    // A revision that does not hold is refused before any artifact is read.
    const refusedShort = releaseCode({ repo, release: "abc", artifactsDir: "/nonexistent" });
    check("a revision that is not a full sha is refused", !refusedShort.file && refusedShort.problems.some((p) => p.includes("40-character")));
    const absent = "0".repeat(40);
    const refusedAbsent = releaseCode({ repo, release: absent, artifactsDir: "/nonexistent" });
    check("a revision the checkout does not carry is refused", !refusedAbsent.file && refusedAbsent.problems.some((p) => p.includes("does not carry")));
    const refusedFirst = releaseCode({ repo, release: absent, artifactsDir: "/nonexistent", checkRevision: () => ({ holds: false, problems: ["stated"] }) });
    check("the revision is checked before the artifacts", !refusedFirst.file && !refusedFirst.problems.some((p) => p.includes("no artifacts")));

    // On a holding revision, the fixture's entry is computed as stated.
    const holds = () => ({ holds: true, problems: [] });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "release-code-"));
    try {
        const a = fixtureArtifact();
        for (const name of Object.values(CONTRACTS)) {
            fs.mkdirSync(path.join(dir, `${name}.sol`), { recursive: true });
            const own = structuredClone(a);
            own.metadata.settings.compilationTarget = { [`src/${name}.sol`]: name };
            fs.writeFileSync(path.join(dir, `${name}.sol`, `${name}.json`), JSON.stringify(own));
        }
        const r = releaseCode({ repo, release: "1".repeat(40), artifactsDir: dir, checkRevision: holds, guestKey: `0x${"ab".repeat(32)}` });
        const e = r.file?.contracts.figaroCore;
        check("a holding revision emits a file", r.file && r.problems.length === 0);
        check("the immutable is named from the AST", e?.immutables[0]?.name === "core" && e.immutables[0].declaredIn === "Fixture");
        const zeroed = `0x60807f${"00".repeat(32)}00`;
        const tail = a.deployedBytecode.object.slice(zeroed.length);
        check("maskedKeccak hashes the zeroed code with its tail", e?.maskedKeccak === keccak256(`${zeroed}${tail}`));
        check("executableKeccak hashes the zeroed code without its tail", e?.executableKeccak === keccak256(zeroed));
        check("the metadata tail is read", e?.metadata.solc === "0.8.39" && e.metadata.cborLength === 51 && e.metadata.ipfs === `0x1220${"11".repeat(32)}`);
        check("the selectors are 0x-prefixed", e?.functions["core()"] === "0xf2f4eb26");
        check("the build settings are read from the metadata", r.file?.build.viaIR === true && r.file.build.runs === 200 && r.file.build.solc === "0.8.39");

        // An id no AST declares is written unnamed and reported.
        const noAst = structuredClone(a);
        noAst.ast.nodes[0].nodes = [];
        const unnamed = contractEntry(noAst, declarationsOf([noAst.ast]).declarations);
        check("an undeclared AST id is written without a name", unnamed.entry.immutables[0].name === null && unnamed.unnamed[0] === "7");

        // Two ASTs that give one id two declarations are refused.
        const other = structuredClone(a.ast);
        other.nodes[0].nodes[0].name = "elsewhere";
        check("one id declared twice differently is refused", declarationsOf([a.ast, other]).problems.length === 1);

        // A tail that is not the two-entry ipfs/solc map is refused.
        const badTail = structuredClone(a);
        badTail.deployedBytecode.object = badTail.deployedBytecode.object.replace("a264697066", "a364697066");
        check("a tail that is not the two-entry map is refused", contractEntry(badTail, new Map()).problem);
        const littleEndian = structuredClone(a);
        littleEndian.deployedBytecode.object = littleEndian.deployedBytecode.object.replace(/0033$/, "3300");
        check("a tail length read the other way round is refused", contractEntry(littleEndian, new Map()).problem);

        // A contract built without --via-ir is refused.
        const legacy = structuredClone(a);
        legacy.metadata.settings.viaIR = false;
        legacy.metadata.settings.compilationTarget = { "src/FigaroCore.sol": "FigaroCore" };
        fs.writeFileSync(path.join(dir, "FigaroCore.sol", "FigaroCore.json"), JSON.stringify(legacy));
        const mixed = releaseCode({ repo, release: "1".repeat(40), artifactsDir: dir, checkRevision: holds });
        check("a build without --via-ir is refused", !mixed.file && mixed.problems.some((p) => p.includes("--via-ir")));
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }

    for (const c of cases) console.log(`[emit-release-code] self-test: ${c.label} — ${c.cond ? "ok" : "FAIL"}`);
    const failed = cases.filter((c) => !c.cond).length;
    console.log(failed ? `[emit-release-code] self-test: ${failed} of ${cases.length} cases failed` : `[emit-release-code] self-test: ${cases.length} cases hold`);
    return failed ? 1 : 0;
}

// ── Main ───────────────────────────────────────────────────────────────────

function main() {
    const args = process.argv.slice(2);
    if (args.includes("--self-test")) process.exit(selfTest());
    const flag = (name) => {
        const i = args.indexOf(`--${name}`);
        if (i < 0) return undefined;
        const v = args[i + 1];
        args.splice(i, 2);
        return v;
    };
    const artifactsDir = flag("artifacts");
    const guestKey = flag("guest-key") ?? null;
    const outDir = flag("out-dir");
    const [release] = args;
    if (!release || !artifactsDir) {
        console.error("usage: emit-release-code.mjs <release sha> --artifacts <dir> [--guest-key 0x…] [--out-dir <dir>] | --self-test");
        process.exit(2);
    }
    const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const r = releaseCode({ repo, release, artifactsDir, guestKey });
    for (const n of r.notes) console.error(`[emit-release-code] ${n}`);
    if (!r.file) {
        console.error("[emit-release-code] refused:");
        for (const p of r.problems) console.error(`   - ${p.replace(/\n/g, "\n     ")}`);
        process.exit(1);
    }
    if (outDir) {
        writeRelease(outDir, r.file);
        console.error(`[emit-release-code] wrote ${path.join(outDir, `${release}.json`)} and ${path.join(outDir, "releases.json")}`);
    } else {
        process.stdout.write(`${JSON.stringify(r.file, null, 2)}\n`);
    }
}

if (isProgram(import.meta.url)) main();
