/**
 * lib/shared/runtimeCode.ts
 *
 * Pure reading of a contract's runtime code, as `eth_getCode` returns it, for
 * comparing it with the code a release builds: read each immutable's word back
 * out of the code. The hashes of the code are the SDK's `codeDigests`.
 */

import type { CodeRange } from "@figaro-protocol/sdk";
import { bytesToHex, type Hex } from "viem";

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
    return bytesToHex(word);
}
