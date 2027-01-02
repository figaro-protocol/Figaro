/**
 * documentParse.ts — strict validation primitives for the seller-family
 * off-chain document parsers (`memberProfile.ts`, `memberCatalog.ts`).
 *
 * These are the SDK-local `as*` primitives. The SDK is a standalone
 * package whose only runtime dependency is `viem`, so it cannot import
 * the frontend leaf;
 * an address is checked by its form alone (`isAddressHex`: lowercase, valid
 * checksum, and mixed-case-with-bad-checksum all pass). Error messages are byte-identical to the
 * frontend primitives so a document that parsed there parses here.
 *
 * Each helper raises `Error("<path> must be …")` on failure, where `path`
 * is a JSON-pointer-style breadcrumb passed by the caller.
 */

import { isAddressHex, isBytes32Hex, isPlainRecord } from "./types.js";

export type UnknownRecord = Record<string, unknown>;

export function asRecord(value: unknown, path: string): UnknownRecord {
    if (!isPlainRecord(value)) {
        throw new Error(`${path} must be an object.`);
    }
    return value;
}

/** An array whose every element `parseEntry` parses, element `i` at `path[i]`. */
export function asArrayOf<T>(value: unknown, path: string, parseEntry: (entry: unknown, entryPath: string) => T): T[] {
    if (!Array.isArray(value)) {
        throw new Error(`${path} must be an array.`);
    }
    return value.map((entry, index) => parseEntry(entry, `${path}[${index}]`));
}

export function asString(value: unknown, path: string): string {
    if (typeof value !== "string") {
        throw new Error(`${path} must be a string.`);
    }
    return value;
}

export function asOptionalString(value: unknown, path: string): string | undefined {
    if (value === undefined) return undefined;
    return asString(value, path);
}

export function asBoolean(value: unknown, path: string): boolean {
    if (typeof value !== "boolean") {
        throw new Error(`${path} must be a boolean.`);
    }
    return value;
}

function asNumber(value: unknown, path: string): number {
    if (typeof value !== "number" || Number.isNaN(value)) {
        throw new Error(`${path} must be a number.`);
    }
    return value;
}

/** `asNumber`, but `undefined` passes through. */
export function asOptionalNumber(value: unknown, path: string): number | undefined {
    if (value === undefined) return undefined;
    return asNumber(value, path);
}

function asEnum<T extends string>(value: unknown, allowed: Set<T>, path: string): T {
    const stringValue = asString(value, path);
    if (!allowed.has(stringValue as T)) {
        throw new Error(`${path} must be one of: ${[...allowed].join(", ")}.`);
    }
    return stringValue as T;
}

/** `asEnum`, but `undefined` passes through. */
export function asOptionalEnum<T extends string>(value: unknown, allowed: Set<T>, path: string): T | undefined {
    if (value === undefined) return undefined;
    return asEnum(value, allowed, path);
}

export function asAddress(value: unknown, path: string): `0x${string}` {
    const address = asString(value, path);
    if (!isAddressHex(address)) {
        throw new Error(`${path} must be a 20-byte hex address.`);
    }
    return address;
}

export function asOptionalAddress(value: unknown, path: string): `0x${string}` | undefined {
    if (value === undefined) return undefined;
    return asAddress(value, path);
}

/** A 32-byte value as 0x hex; `noun` names it in the refusal. */
export function asBytes32(value: unknown, path: string, noun: string): `0x${string}` {
    if (!isBytes32Hex(value)) {
        throw new Error(`${path} must be a 32-byte ${noun}.`);
    }
    return value;
}

/** A clause key — the 32-byte keccak digest of the clause's canonical spec
 *  without `block` (`computeClauseKey`). An authored document's clause NAMES resolve to keys
 *  through `resolveAuthoredClauseKeys` before the document is published. */
export function asClauseKey(value: unknown, path: string): `0x${string}` {
    return asBytes32(value, path, "clause key");
}
