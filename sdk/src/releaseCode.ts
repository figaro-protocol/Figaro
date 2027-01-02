/**
 * Reading a deployed contract's runtime code, to compare it with the code a
 * release builds: zero the bytes of each immutable and split off the metadata
 * tail solc appends, and hash what is left. Beside it, the links between the
 * contracts that a deployment wires and a check reads back, and the reading of
 * the values the expected-values file states.
 *
 * The repository's scripts import this file as it is, with no build: Node
 * strips its types, and it imports nothing of the SDK's own.
 */

import { keccak256, type Hex } from "viem";

/** A run of bytes in the runtime code that holds one copy of an immutable. */
export interface CodeRange {
    start: number;
    length: number;
}

/** The code with every given range's bytes set to zero. A range that does not
 *  lie inside the code throws: the code is then not the one the ranges were
 *  computed for, and a partial mask would hash something else. */
export function maskImmutables(code: Hex, ranges: readonly CodeRange[]): Hex {
    const hex = code.slice(2);
    const length = hex.length / 2;
    const bytes = hex.split("");
    for (const { start, length: n } of ranges) {
        if (start < 0 || n < 0 || start + n > length) {
            throw new Error(`the range ${start}+${n} lies outside ${length} bytes of code`);
        }
        for (let i = start * 2; i < (start + n) * 2; i++) bytes[i] = "0";
    }
    return `0x${bytes.join("")}`;
}

/** The metadata tail of a build with `bytecodeHash = "ipfs"`: a CBOR map of two
 *  entries, `ipfs` → a 34-byte multihash (sha2-256) and `solc` → three
 *  version bytes. 51 bytes, then their length in two big-endian bytes. */
const CBOR_HEAD = "a2" + "64" + "69706673" + "5822" + "1220";
const CBOR_SOLC = "64" + "736f6c63" + "43";
const CBOR_LENGTH = 51;

/** Runtime code split at its metadata tail. */
export interface MetadataSplit {
    /** The code before the tail: what it executes. */
    body: Hex;
    /** The CBOR map, without its two length bytes. */
    cbor: Hex;
    /** The IPFS multihash of the build's metadata file, `0x1220…`. */
    ipfs: Hex;
    /** The compiler version the tail names, as `major.minor.patch`. */
    solc: string;
}

/** Split runtime code at its metadata tail. Strict: only the two-entry map
 *  above, at exactly its length, is accepted; anything else returns null. */
export function splitMetadata(code: Hex): MetadataSplit | null {
    const hex = code.slice(2).toLowerCase();
    if (hex.length % 2 !== 0 || hex.length < 4) return null;
    const cborLength = parseInt(hex.slice(-4), 16);
    if (cborLength !== CBOR_LENGTH) return null;
    const end = hex.length - 4;
    const startAt = end - cborLength * 2;
    if (startAt < 0) return null;
    const cbor = hex.slice(startAt, end);
    if (!cbor.startsWith(CBOR_HEAD)) return null;
    const solcAt = CBOR_HEAD.length + 64;
    if (cbor.slice(solcAt, solcAt + CBOR_SOLC.length) !== CBOR_SOLC) return null;
    const version = cbor.slice(solcAt + CBOR_SOLC.length);
    if (version.length !== 6) return null;
    const [major, minor, patch] = [0, 2, 4].map((i) => parseInt(version.slice(i, i + 2), 16));
    return {
        body: `0x${hex.slice(0, startAt)}`,
        cbor: `0x${cbor}`,
        ipfs: `0x${cbor.slice(CBOR_HEAD.length - 4, solcAt)}`,
        solc: `${major}.${minor}.${patch}`,
    };
}

/** The two hashes a release states for one contract, and the code's length. */
export interface CodeDigests {
    /** Bytes of code. */
    length: number;
    /** keccak256 of the code with the immutables zeroed, metadata tail included. */
    maskedKeccak: Hex;
    /** keccak256 of the same without the metadata tail and its length bytes;
     *  null when the code carries no tail `splitMetadata` accepts. */
    executableKeccak: Hex | null;
    /** The metadata tail; null when `splitMetadata` accepts none. */
    metadata: MetadataSplit | null;
}

/** The digests of runtime code whose immutables stand at `ranges`. Uppercase
 *  hex is the same code. */
export function codeDigests(code: Hex, ranges: readonly CodeRange[]): CodeDigests {
    const zeroed = maskImmutables(code.toLowerCase() as Hex, ranges);
    const metadata = splitMetadata(zeroed);
    return {
        length: (code.length - 2) / 2,
        maskedKeccak: keccak256(zeroed),
        executableKeccak: metadata ? keccak256(metadata.body) : null,
        metadata,
    };
}

/** The links the deploy wires: [record key, getter, record key it must read].
 *  Each getter is a public immutable of the first contract, so the word read
 *  out of its code and the getter's answer are the same value. */
export const DEPLOYMENT_LINKS: readonly (readonly [string, string, string])[] = [
    ["attestationCoordinator", "core", "figaroCore"],
    ["witnessSwapAndCommitCoordinator", "figaroCore", "figaroCore"],
];

/** What a wired link must read:
 *  - `record`: the address the deployment record gives under `key`;
 *  - `stated`: the value the expected-values file states in its place,
 *    whatever its form, so a value that is no address never matches;
 *  - `absent`: nothing. The file states that the deployed contract has no such
 *    getter, so the contract must refuse the call. */
export type LinkExpectation =
    | { kind: "record"; key: string }
    | { kind: "stated"; value: unknown }
    | { kind: "absent" };

/** The value at `path` in a JSON value, or undefined where the path ends early. */
function valueAt(value: unknown, path: readonly string[]): unknown {
    return path.reduce<unknown>((at, key) => (at as Record<string, unknown> | null | undefined)?.[key], value);
}

/** What the link `contract.getter` must read, by the expected-values file's
 *  `links` and, where it states nothing for the link, by the deployment
 *  record. Null when the deploy wires no such link (`DEPLOYMENT_LINKS`). */
export function linkExpectation(contract: string, getter: string, expected: unknown): LinkExpectation | null {
    const link = DEPLOYMENT_LINKS.find(([from, name]) => from === contract && name === getter);
    if (!link) return null;
    const stated = valueAt(expected, ["links", `${contract}.${getter}`]);
    if (stated === undefined) return { kind: "record", key: link[2] };
    return stated === "absent" ? { kind: "absent" } : { kind: "stated", value: stated };
}

/** What one value of the expected-values file stands for. */
export type StatedValue =
    | { kind: "value"; value: string }
    /** The contract whose compiled code an address must hold. */
    | { kind: "code"; contract: string }
    | { kind: "undecided" }
    | { kind: "error"; why: string };

/** Read one value of the expected-values file: a literal, `{ "code": name }`,
 *  `{ "record": key }` followed into the deployment record, or
 *  `{ "wallet": name }` followed into the file's `wallets`. A wallet is written
 *  in any of these forms but another wallet. Null is a value not decided yet. */
export function statedValue(spec: unknown, record: Readonly<Record<string, unknown>>, expected: unknown): StatedValue {
    if (spec === null || spec === undefined) return { kind: "undecided" };
    if (typeof spec === "string") return { kind: "value", value: spec };
    const { record: key, code, wallet } = spec as { record?: unknown; code?: unknown; wallet?: unknown };
    if (typeof key === "string") {
        const value = record[key];
        return typeof value === "string" && value !== "" ? { kind: "value", value } : { kind: "error", why: `the record has no "${key}"` };
    }
    if (typeof code === "string") return { kind: "code", contract: code };
    if (typeof wallet === "string") {
        const named = valueAt(expected, ["wallets", wallet]);
        if (named === undefined) return { kind: "error", why: `the expectations file names no wallet "${wallet}"` };
        if (typeof (named as { wallet?: unknown } | null)?.wallet === "string") {
            return { kind: "error", why: `wallet "${wallet}" is unreadable: ${JSON.stringify(named)}` };
        }
        const read = statedValue(named, record, expected);
        return read.kind === "error" ? { kind: "error", why: `wallet "${wallet}": ${read.why}` } : read;
    }
    return { kind: "error", why: `unreadable expectation ${JSON.stringify(spec)}` };
}

/** The fixed parameters the expected-values file states
 *  (`deployments/<chainId>.expected.json`): [record key, public immutable,
 *  the path of its value in the file]. The deploy check and the site's
 *  release comparison both read this table, so a constant is added once. */
export const STATED_CONSTANTS: readonly (readonly [string, string, readonly string[]])[] = [
    ["keyRegistry", "registrationDeposit", ["registries", "keyRegistrationDeposit"]],
    ["keyRegistry", "withdrawalCooldown", ["registries", "keyWithdrawalCooldown"]],
    ["membersRegistry", "registrationDeposit", ["registries", "membersRegistrationDeposit"]],
    ["membersRegistry", "withdrawalCooldown", ["registries", "membersWithdrawalCooldown"]],
    ["batchVerifier", "programVKey", ["batchVerifier", "programVKey"]],
    // The swap coordinator's router and Permit2 are outside contracts, which
    // no deployment record names: the expected-values file states them.
    ["witnessSwapAndCommitCoordinator", "router", ["witnessSwapAndCommitCoordinator", "router"]],
    ["witnessSwapAndCommitCoordinator", "permit2", ["witnessSwapAndCommitCoordinator", "permit2"]],
];
