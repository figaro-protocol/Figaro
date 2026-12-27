/**
 * lib/shared/releaseCodeFile.ts
 *
 * The release's code file, `deployments/code/<releaseCommit>.json`, as
 * `scripts/emit-release-code.mjs` writes it: for each contract of a
 * deployment record, the hashes of the code the release builds, its metadata
 * tail, its immutables' ranges and its functions. A page fetches the file and holds the
 * code at each address to it.
 *
 * The parser is strict. The file reaches the page over the network, and a
 * visitor may point the page at a file of their own, so every field is checked
 * and a key the shape does not name is refused, never ignored.
 */

import type { Hex } from "viem";
import { isPlainRecord, type CodeRange } from "@figaro-protocol/sdk";

/** One immutable of a contract: its name and the contract that declares it,
 *  as the build's AST gives them, or null when the AST named no declaration. */
export interface ReleaseImmutable {
    name: string | null;
    declaredIn: string | null;
    source: string | null;
    ranges: CodeRange[];
}

/** What the release builds for one record key. */
export interface ReleaseContract {
    name: string;
    source: string;
    runtimeLength: number;
    maskedKeccak: Hex;
    executableKeccak: Hex;
    metadata: { cborLength: number; ipfs: Hex; solc: string };
    immutables: ReleaseImmutable[];
    /** Function signature → its four-byte selector. */
    functions: Record<string, Hex>;
}

/** The build settings, read by the script from the artifacts' metadata. */
export interface ReleaseBuild {
    command: string;
    solc: string;
    evmVersion: string;
    optimizer: boolean;
    runs: number;
    viaIR: boolean;
    bytecodeHash: string;
}

/** The whole file. */
export interface ReleaseCodeFile {
    releaseCommit: string;
    about: string;
    build: ReleaseBuild;
    /** The key built from the release's guest, or null when the file states none. */
    guestKey: Hex | null;
    /** Record key → what the release builds for it. */
    contracts: Record<string, ReleaseContract>;
}

/** The parse: the file, or every reason it was refused. */
export type ReleaseCodeParse = { ok: true; file: ReleaseCodeFile } | { ok: false; problems: string[] };

/** A release's commit: forty lowercase hex digits. */
export const SHA = /^[0-9a-f]{40}$/;
const BYTES32 = /^0x[0-9a-f]{64}$/;
const SELECTOR = /^0x[0-9a-f]{8}$/;
const MULTIHASH = /^0x1220[0-9a-f]{64}$/;
const VERSION = /^\d+\.\d+\.\d+$/;

type Obj = Record<string, unknown>;
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/** Parse the release's code file from JSON already parsed (the page reads it
 *  through `safeJsonFromResponse`). Returns every problem found, not the first. */
export function parseReleaseCodeFile(value: unknown): ReleaseCodeParse {
    const problems: string[] = [];
    const keys = (where: string, o: Obj, allowed: readonly string[]) => {
        for (const k of Object.keys(o)) if (!allowed.includes(k)) problems.push(`${where}: unknown key "${k}"`);
        for (const k of allowed) if (!(k in o)) problems.push(`${where}: no "${k}"`);
    };
    const text = (where: string, v: unknown, pattern?: RegExp) => {
        if (typeof v !== "string" || (pattern && !pattern.test(v))) problems.push(`${where}: not ${pattern ? `a string of the form ${pattern}` : "a string"}`);
    };

    if (!isPlainRecord(value)) return { ok: false, problems: ["the file is not a JSON object"] };
    keys("file", value, ["releaseCommit", "about", "build", "guestKey", "contracts"]);
    text("releaseCommit", value.releaseCommit, SHA);
    text("about", value.about);
    if (value.guestKey !== null) text("guestKey", value.guestKey, BYTES32);

    const build = value.build;
    if (!isPlainRecord(build)) problems.push("build: not an object");
    else {
        keys("build", build, ["command", "solc", "evmVersion", "optimizer", "runs", "viaIR", "bytecodeHash"]);
        text("build.command", build.command);
        text("build.solc", build.solc, VERSION);
        text("build.evmVersion", build.evmVersion);
        text("build.bytecodeHash", build.bytecodeHash);
        if (typeof build.optimizer !== "boolean") problems.push("build.optimizer: not a boolean");
        if (typeof build.viaIR !== "boolean") problems.push("build.viaIR: not a boolean");
        if (!isCount(build.runs)) problems.push("build.runs: not a count");
    }

    const contracts = value.contracts;
    if (!isPlainRecord(contracts)) problems.push("contracts: not an object");
    else {
        if (Object.keys(contracts).length === 0) problems.push("contracts: none listed");
        for (const [key, c] of Object.entries(contracts)) {
            const at = `contracts.${key}`;
            if (!isPlainRecord(c)) { problems.push(`${at}: not an object`); continue; }
            keys(at, c, ["name", "source", "runtimeLength", "maskedKeccak", "executableKeccak", "metadata", "immutables", "functions"]);
            text(`${at}.name`, c.name);
            text(`${at}.source`, c.source);
            text(`${at}.maskedKeccak`, c.maskedKeccak, BYTES32);
            text(`${at}.executableKeccak`, c.executableKeccak, BYTES32);
            const length = isCount(c.runtimeLength) ? c.runtimeLength : null;
            if (length === null) problems.push(`${at}.runtimeLength: not a count`);
            const m = c.metadata;
            if (!isPlainRecord(m)) problems.push(`${at}.metadata: not an object`);
            else {
                keys(`${at}.metadata`, m, ["cborLength", "ipfs", "solc"]);
                if (!isCount(m.cborLength)) problems.push(`${at}.metadata.cborLength: not a count`);
                text(`${at}.metadata.ipfs`, m.ipfs, MULTIHASH);
                text(`${at}.metadata.solc`, m.solc, VERSION);
            }
            if (!Array.isArray(c.immutables)) problems.push(`${at}.immutables: not a list`);
            else c.immutables.forEach((im: unknown, i: number) => {
                const iat = `${at}.immutables[${i}]`;
                if (!isPlainRecord(im)) { problems.push(`${iat}: not an object`); return; }
                keys(iat, im, ["name", "declaredIn", "source", "ranges"]);
                for (const k of ["name", "declaredIn", "source"] as const) if (im[k] !== null) text(`${iat}.${k}`, im[k]);
                if (!Array.isArray(im.ranges) || im.ranges.length === 0) { problems.push(`${iat}.ranges: not a list of ranges`); return; }
                im.ranges.forEach((r: unknown, j: number) => {
                    const rat = `${iat}.ranges[${j}]`;
                    if (!isPlainRecord(r)) { problems.push(`${rat}: not an object`); return; }
                    keys(rat, r, ["start", "length"]);
                    if (!isCount(r.start) || !isCount(r.length) || r.length === 0) { problems.push(`${rat}: not a start and a length`); return; }
                    if (length !== null && r.start + r.length > length) problems.push(`${rat}: lies outside the ${length} bytes of code`);
                });
            });
            if (!isPlainRecord(c.functions)) problems.push(`${at}.functions: not an object`);
            else for (const [sig, sel] of Object.entries(c.functions)) text(`${at}.functions["${sig}"]`, sel, SELECTOR);
        }
    }
    return problems.length ? { ok: false, problems } : { ok: true, file: value as unknown as ReleaseCodeFile };
}
