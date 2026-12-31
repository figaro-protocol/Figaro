import { bytesToHex, isAddress, getAddress, zeroAddress, type Address } from "viem";

/** The zero address: viem's, under the name this site reads it by. */
export const ZERO_ADDRESS: Address = zeroAddress;
// The bytes32 sentinels, the 32-byte shape predicate and case-insensitive hex
// equality (a missing value equals nothing) — single home is the SDK;
// re-exported here so frontend call sites keep one import path.
import { hexEqual } from "@figaro-protocol/sdk";
export { ZERO_BYTES32, ZERO_PROCESS_ID, isBytes32Hex } from "@figaro-protocol/sdk";
export { hexEqual };

/** The items whose address none before them has, letter case ignored, in order. */
export function firstOfEachAddress<T>(items: readonly T[], addressOf: (item: T) => string): T[] {
    const seen = new Set<string>();
    return items.filter((item) => {
        const key = addressOf(item).toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

/**
 * True when a hex string carries no bytes — `null`, `undefined`, `""`, or the
 * bare `"0x"` prefix. Sentinel values like `ZERO_BYTES32` (zero-valued bytes32)
 * carry distinct semantic meaning and should be compared against directly
 * rather than folded in here.
 *
 * Type predicate so call sites can rely on negative narrowing — after
 * `if (isEmptyHex(x)) ...` an `else` branch (or post-guard early return)
 * sees `x` as the non-empty subtype.
 */
export function isEmptyHex<T extends string>(
    hex: T | null | undefined,
): hex is (T & ("" | "0x")) | null | undefined {
    return !hex || hex === "0x";
}

/**
 * True iff `addr` is a 0x-prefixed 20-byte hex string. Format-only: accepts
 * lowercase, valid checksum, AND mixed-case-with-bad-checksum (the last is
 * flagged `checksum-invalid` by `addressIntegrity`, but it's still a
 * syntactically valid 40-hex address). Returns a type predicate so callers can
 * narrow `string` to `` `0x${string}` `` inside an `if` block.
 */
export function isValidAddress(addr: string): addr is `0x${string}` {
    return isAddress(addr, { strict: false });
}

/** A deployment record's field as an address: `""` where the record has none. */
export function recordAddress(value: string | undefined): `0x${string}` {
    return (value || "") as `0x${string}`;
}

/** True for a whole number a `uint8` holds, the type of an attestation's stage. */
export function isUint8Stage(n: unknown): n is number {
    return typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 255;
}

/** True for `0x` and an even number of hex digits: bytes, possibly none. */
export function isBytesHex(x: unknown): x is `0x${string}` {
    return typeof x === "string" && /^0x([0-9a-fA-F]{2})*$/.test(x);
}

/** A log's place on the chain: its block, its transaction and its index there,
 *  the key two readings of one log are deduplicated by. */
export function logPlace(log: { blockNumber?: unknown; transactionHash?: unknown; logIndex?: unknown }): string {
    return `${log.blockNumber}:${log.transactionHash}:${log.logIndex}`;
}

/** `addr` when it is a well-formed address, else null: an absent or malformed
 *  entry is "not on this network", never an address handed to a call. */
export function validAddressOrNull(addr: `0x${string}`): `0x${string}` | null {
    return isValidAddress(addr) ? addr : null;
}

export type AddressIntegrity =
    /** Empty string. */
    | "empty"
    /** Doesn't match the 0x + 40 hex pattern at all. */
    | "not-address"
    /** All-lowercase (checksum not asserted by the user). */
    | "lowercase"
    /** Mixed case AND the EIP-55 checksum is correct. */
    | "checksum-valid"
    /** Mixed case BUT the EIP-55 checksum is wrong — likely typo. */
    | "checksum-invalid"
    /** The all-zero address (passes regex but is never a real token). */
    | "zero";

export function addressIntegrity(addr: string): AddressIntegrity {
    if (!addr) return "empty";
    if (!isAddress(addr, { strict: false })) return "not-address";
    if (hexEqual(addr, ZERO_ADDRESS)) return "zero";
    if (addr === addr.toLowerCase()) return "lowercase";
    try {
        return addr === getAddress(addr) ? "checksum-valid" : "checksum-invalid";
    } catch {
        return "checksum-invalid";
    }
}

/**
 * Truncate the UTF-8 encoding of `text` to 32 bytes (64 hex chars) and
 * return the 0x-prefixed form. Used by mock and synthetic-id paths that
 * need a bytes32-shaped key derived from a label. Does NOT zero-pad —
 * inputs shorter than 32 bytes produce a shorter hex string; callers
 * supply enough entropy to fill the 32 bytes.
 */
export function textToBytes32(text: string): string {
    return bytesToHex(new TextEncoder().encode(text)).slice(0, 66);
}

/**
 * Normalize a route-param address into the two forms a member-page or checkout surface
 * needs together: `lower` (lowercased, for comparisons + keys) and `typed`
 * (the `0x`-typed form, or `undefined` when the param is no address).
 */
export function normalizeAddressParam(raw: string): {
    lower: string;
    typed: `0x${string}` | undefined;
} {
    const lower = raw.toLowerCase();
    const typed = isValidAddress(lower) ? lower : undefined;
    return { lower, typed };
}