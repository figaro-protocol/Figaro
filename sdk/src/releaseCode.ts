/**
 * Reading a deployed contract's runtime code, to compare it with the code a
 * release builds: zero the bytes of each immutable and split off the metadata
 * tail solc appends. Beside it, the links between the contracts that a
 * deployment wires and a check reads back.
 *
 * The repository's scripts import this file as it is, with no build: it
 * imports types only, and Node strips them.
 */

import type { Hex } from "viem";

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

/** The links the deploy wires: [record key, getter, record key it must read].
 *  Each getter is a public immutable of the first contract, so the word read
 *  out of its code and the getter's answer are the same value. */
export const DEPLOYMENT_LINKS: readonly (readonly [string, string, string])[] = [
    ["attestationCoordinator", "core", "figaroCore"],
    ["witnessSwapAndCommitCoordinator", "figaroCore", "figaroCore"],
];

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
