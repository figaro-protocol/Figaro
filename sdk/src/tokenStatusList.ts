/**
 * The status value at one index of a Status List, as the Token Status List
 * draft states it (draft-ietf-oauth-status-list-21, the version
 * draft-ietf-oauth-sd-jwt-vc-28 references): § 4.1 (the compressed byte
 * array), § 4.2 (its JSON form, `bits` and `lst`), § 7.1 (the status types)
 * and § 8.3 steps 5 and 6 (decompress, then read the index).
 *
 * The list is decompressed with `DecompressionStream("deflate")`, the ZLIB
 * format of RFC 1950 that § 4.1 step 4 names, which Node and browsers both
 * have. Only the bytes up to the index are decompressed, so the checksum at
 * the end of the stream is not read; the token's signature covers `lst`.
 */

import { b64UrlDecode, b64UrlEncode } from "./handoff/ecdh.js";

/** The most bytes of a list this reader decompresses to reach an index. */
const MAX_LIST_BYTES = 1 << 26;

/** A list this reader cannot read: no statement about the status is made. */
export class StatusListUnreadable extends Error {}

/** The index lies beyond the list: § 8.3 step 6 says the credential MUST be
 *  rejected. */
export class StatusIndexOutOfBounds extends Error {}

/** The names § 7.1 gives the status types. */
export function statusTypeName(value: number): string {
    if (value === 0) return "VALID";
    if (value === 1) return "INVALID";
    if (value === 2) return "SUSPENDED";
    if (value === 3 || (value >= 0x0c && value <= 0x0f)) return "application-specific";
    return "reserved";
}

/** The first `need` decompressed bytes of `compressed`, or fewer when the
 *  stream ends before them. */
async function inflatePrefix(compressed: Uint8Array, need: number): Promise<Uint8Array> {
    const stream = new Blob([compressed.slice()]).stream().pipeThrough(new DecompressionStream("deflate"));
    const reader = stream.getReader();
    const out = new Uint8Array(need);
    let have = 0;
    try {
        while (have < need) {
            const { value, done } = await reader.read();
            if (done) break;
            const take = Math.min(value.length, need - have);
            out.set(value.subarray(0, take), have);
            have += take;
        }
    } catch {
        throw new StatusListUnreadable("the status list's lst is not a ZLIB stream");
    } finally {
        void reader.cancel().catch(() => undefined);
    }
    return out.subarray(0, have);
}

/**
 * The status value at `idx` of the Status List `{ bits, lst }` (§ 4.2).
 * Throws `StatusListUnreadable` when `bits` or `lst` breaks § 4.2 or the
 * stream does not decompress, and `StatusIndexOutOfBounds` when the list
 * holds no entry at `idx`.
 */
export async function statusListValue(list: unknown, idx: number): Promise<number> {
    if (typeof list !== "object" || list === null || Array.isArray(list)) throw new StatusListUnreadable("the status list is not a JSON object");
    const { bits, lst } = list as { bits?: unknown; lst?: unknown };
    if (bits !== 1 && bits !== 2 && bits !== 4 && bits !== 8) throw new StatusListUnreadable("the status list's bits is not 1, 2, 4 or 8");
    if (typeof lst !== "string" || !/^[A-Za-z0-9_-]+$/.test(lst) || lst.length % 4 === 1) throw new StatusListUnreadable("the status list's lst is not base64url");
    const compressed = b64UrlDecode(lst);
    if (b64UrlEncode(compressed) !== lst) throw new StatusListUnreadable("the status list's lst is not canonical base64url");
    if (!Number.isSafeInteger(idx) || idx < 0) throw new StatusListUnreadable("the index is not a non-negative integer");
    const byte = Math.floor((idx * bits) / 8);
    if (byte >= MAX_LIST_BYTES) throw new StatusListUnreadable("the index lies beyond the size of list this verifier decompresses");
    const prefix = await inflatePrefix(compressed, byte + 1);
    if (prefix.length <= byte) throw new StatusIndexOutOfBounds(`the status list holds no entry at index ${idx}`);
    // § 4.1 step 3: entries are packed from the least significant bit.
    return (prefix[byte]! >> ((idx * bits) % 8)) & ((1 << bits) - 1);
}
