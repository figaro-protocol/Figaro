/**
 * lib/shared/runtimeCode.ts
 *
 * Pure reading of a contract's runtime code, as `eth_getCode` returns it, for
 * comparing it with the code a release builds: zero the bytes of each
 * immutable, split off the metadata tail solc appends, hash both forms, and
 * read each immutable's word back out of the code.
 *
 * `scripts/release-code-lib.mjs` holds the same masking and the same split
 * for the scripts that write the release's code file;
 * `tests/lib/releaseCodeParity.test.ts` holds the two to the same bytes.
 */

import { keccak256, type Hex } from "viem";

/** A run of bytes in the runtime code that holds one copy of an immutable. */
export interface CodeRange {
    start: number;
    length: number;
}

/** The code with every given range's bytes set to zero. A range that does not
 *  lie inside the code throws: the code is then not the one the ranges were
 *  computed for, and a partial mask would hash something else.
 *  @public `codeDigests` calls it; `tests/lib/releaseCodeParity.test.ts`
 *  holds it to `scripts/release-code-lib.mjs`. */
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
 *  above, at exactly its length, is accepted; anything else returns null.
 *  @public `codeDigests` calls it; `tests/lib/releaseCodeParity.test.ts`
 *  holds it to `scripts/release-code-lib.mjs`. */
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
}

/** The digests of runtime code, with the immutables of one contract entry of
 *  the release's code file zeroed. */
export function codeDigests(code: Hex, entry: { immutables: readonly { ranges: readonly CodeRange[] }[] }): CodeDigests {
    const zeroed = maskImmutables(code, entry.immutables.flatMap((i) => i.ranges));
    const split = splitMetadata(zeroed);
    return {
        length: (code.length - 2) / 2,
        maskedKeccak: keccak256(zeroed),
        executableKeccak: split ? keccak256(split.body) : null,
    };
}

/** The bytes at each range of the code, in the order given: one word for each
 *  copy of an immutable. The copies of one immutable are equal in code the
 *  compiler wrote, so a caller that finds two different words has code no
 *  constructor of this contract wrote. Throws on a range outside the code. */
export function immutableWords(code: Hex, ranges: readonly CodeRange[]): Hex[] {
    const hex = code.slice(2);
    const length = hex.length / 2;
    return ranges.map(({ start, length: n }) => {
        if (start < 0 || n < 0 || start + n > length) {
            throw new Error(`the range ${start}+${n} lies outside ${length} bytes of code`);
        }
        return `0x${hex.slice(start * 2, (start + n) * 2)}` as Hex;
    });
}

/** A string of at most 31 bytes as OpenZeppelin's `ShortStrings` stores it in
 *  an immutable word: the UTF-8 bytes from the left, their count in the last
 *  byte. A longer string is stored elsewhere by `ShortStrings`, so it throws. */
export function shortString(s: string): Hex {
    const bytes = new TextEncoder().encode(s);
    if (bytes.length > 31) throw new Error(`"${s}" is ${bytes.length} bytes; a short string holds at most 31`);
    const word = new Uint8Array(32);
    word.set(bytes, 0);
    word[31] = bytes.length;
    return `0x${Array.from(word, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}
