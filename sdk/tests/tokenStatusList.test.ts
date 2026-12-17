/**
 * `statusListValue` over the Token Status List draft's own examples
 * (draft-ietf-oauth-status-list-21): the two byte arrays of § 4.1 in their
 * JSON form of § 4.2, and the 1-bit, 2-bit and 4-bit lists of Appendix C,
 * each of 2^20 entries. The compressed form of § 4.1 is also rebuilt with
 * Node's own ZLIB, as a check that the reader and the draft agree on it.
 */
import { describe, expect, it } from "vitest";
import { deflateSync } from "node:zlib";
import { StatusIndexOutOfBounds, StatusListUnreadable, statusListValue, statusTypeName } from "../src/tokenStatusList.js";
import { b64UrlEncode } from "../src/handoff/ecdh.js";

const ENTRIES = 1 << 20;

// § 4.1 and § 4.2: 16 entries of 1 bit, bytes [0xb9, 0xa3].
const ONE_BIT = { bits: 1, lst: "eNrbuRgAAhcBXQ" };
const ONE_BIT_VALUES = [1, 0, 0, 1, 1, 1, 0, 1, 1, 1, 0, 0, 0, 1, 0, 1];
// § 4.1 and § 4.2: 12 entries of 2 bits, bytes [0xc9, 0x44, 0xf9].
const TWO_BIT = { bits: 2, lst: "eNo76fITAAPfAgc" };
const TWO_BIT_VALUES = [1, 2, 0, 3, 0, 1, 0, 1, 1, 2, 3, 3];

// Appendix C.1 to C.3: every entry not listed is 0.
const C1 = {
    bits: 1,
    lst: "eNrt3AENwCAMAEGogklACtKQPg9LugC9k_ACvreiogEAAKkeCQAAAAAAAAAAAAAAAAAAAIBylgQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAXG9IAAAAAAAAAPwsJAAAAAAAAAAAAAAAvhsSAAAAAAAAAAAA7KpLAAAAAAAAAAAAAAAAAAAAAJsLCQAAAAAAAAAAADjelAAAAAAAAAAAKjDMAQAAAACAZC8L2AEb",
    set: { 0: 1, 1993: 1, 25460: 1, 159495: 1, 495669: 1, 554353: 1, 645645: 1, 723232: 1, 854545: 1, 934534: 1, 1000345: 1 } as Record<number, number>,
};
const C2 = {
    bits: 2,
    lst: "eNrt2zENACEQAEEuoaBABP5VIO01fCjIHTMStt9ovGVIAAAAAABAbiEBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEB5WwIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAID0ugQAAAAAAAAAAAAAAAAAQG12SgAAAAAAAAAAAAAAAAAAAAAAAAAAAOCSIQEAAAAAAAAAAAAAAAAAAAAAAAD8ExIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAwJEuAQAAAAAAAAAAAAAAAAAAAAAAAMB9SwIAAAAAAAAAAAAAAAAAAACoYUoAAAAAAAAAAAAAAEBqH81gAQw",
    set: { 0: 1, 1993: 2, 25460: 1, 159495: 3, 495669: 1, 554353: 1, 645645: 2, 723232: 1, 854545: 1, 934534: 2, 1000345: 3 } as Record<number, number>,
};
const C3 = {
    bits: 4,
    lst: "eNrt0EENgDAQADAIHwImkIIEJEwCUpCEBBQRHOy35Li1EjoOQGabAgAAAAAAAAAAAAAAAAAAACC1SQEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABADrsCAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADoxaEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIIoCgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACArpwKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGhqVkAzlwIAAAAAiGVRAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABx3AoAgLpVAQAAAAAAAAAAAAAAwM89rwMAAAAAAAAAAAjsA9xMBMA",
    set: {
        0: 1, 1993: 2, 35460: 3, 459495: 4, 595669: 5, 754353: 6, 845645: 7, 923232: 8, 924445: 9, 934534: 10,
        1004534: 11, 1000345: 12, 1030203: 13, 1030204: 14, 1030205: 15,
    } as Record<number, number>,
};

describe("statusListValue: the draft's examples", () => {
    it("§ 4.1: the 1-bit and 2-bit lists read back entry by entry", async () => {
        for (const [i, v] of ONE_BIT_VALUES.entries()) expect(await statusListValue(ONE_BIT, i)).toBe(v);
        for (const [i, v] of TWO_BIT_VALUES.entries()) expect(await statusListValue(TWO_BIT, i)).toBe(v);
    });

    it("§ 4.1: Node's ZLIB at its highest level compresses the 1-bit bytes to the draft's hex", () => {
        expect(Buffer.from(deflateSync(Uint8Array.from([0xb9, 0xa3]), { level: 9 })).toString("hex")).toBe("78dadbb918000217015d");
        expect(b64UrlEncode(deflateSync(Uint8Array.from([0xb9, 0xa3]), { level: 9 }))).toBe(ONE_BIT.lst);
    });

    it("Appendix C: each listed entry of the 1-, 2- and 4-bit lists, and 0 beside them", async () => {
        for (const vector of [C1, C2, C3]) {
            for (const [idx, value] of Object.entries(vector.set)) {
                expect(await statusListValue(vector, Number(idx))).toBe(value);
                // The entry beside a listed one, wrapped to stay in the list: its listed value, or 0.
                const beside = (Number(idx) + 1) % ENTRIES;
                expect(await statusListValue(vector, beside)).toBe(vector.set[beside] ?? 0);
            }
            expect(await statusListValue(vector, ENTRIES - 1)).toBe(0);
        }
    });

    it("an index beyond the list is out of bounds (§ 8.3 step 6)", async () => {
        await expect(statusListValue(ONE_BIT, 16)).rejects.toBeInstanceOf(StatusIndexOutOfBounds);
        await expect(statusListValue(TWO_BIT, 12)).rejects.toBeInstanceOf(StatusIndexOutOfBounds);
        await expect(statusListValue(C1, ENTRIES)).rejects.toBeInstanceOf(StatusIndexOutOfBounds);
    });

    it("a list that breaks § 4.2, or does not decompress, is unreadable", async () => {
        for (const list of [
            { bits: 3, lst: ONE_BIT.lst }, { bits: 1 }, { bits: 1, lst: "eNrbuRgAAhcBXQ==" }, { bits: 1, lst: "AAAA" },
            null, [1], { bits: 1, lst: "eNrbuRgAAhcBXR" },
        ]) {
            await expect(statusListValue(list, 0)).rejects.toBeInstanceOf(StatusListUnreadable);
        }
        await expect(statusListValue(ONE_BIT, -1)).rejects.toBeInstanceOf(StatusListUnreadable);
        await expect(statusListValue(ONE_BIT, 1.5)).rejects.toBeInstanceOf(StatusListUnreadable);
    });

    it("§ 7.1 names the status types", () => {
        expect([0, 1, 2, 3, 0x0c, 0x0f, 4, 0x10].map(statusTypeName)).toEqual([
            "VALID", "INVALID", "SUSPENDED", "application-specific", "application-specific", "application-specific", "reserved", "reserved",
        ]);
    });
});

describe("statusListValue — the edges of each check", () => {
    const refusedAsUnreadable = async (list: unknown, idx: number, message: string) => {
        const error = await statusListValue(list, idx).then(() => null, (e: unknown) => e);
        expect(error, JSON.stringify(list) ?? String(list)).toBeInstanceOf(StatusListUnreadable);
        expect((error as Error).message).toBe(message);
    };

    it("a list that is no object is refused as no JSON object, whatever its type", async () => {
        for (const list of [undefined, null, "text", 5, true, [ONE_BIT]]) {
            await refusedAsUnreadable(list, 0, "the status list is not a JSON object");
        }
    });

    it("bits is the number 1, 2, 4 or 8, and nothing else", async () => {
        for (const bits of [0, 3, 5, 16, -1, "1", "2", "4", "8", undefined]) {
            await refusedAsUnreadable({ bits, lst: ONE_BIT.lst }, 0, "the status list's bits is not 1, 2, 4 or 8");
        }
    });

    it("lst is a string of base64url characters whose length leaves no single character over", async () => {
        for (const lst of [12345678, "eNrb!RgAAhcBXQ", "eNrbuRgAAhcBXQ==", "A", "eNrbu", "eNrbuRgAA", undefined]) {
            await refusedAsUnreadable({ bits: 1, lst }, 0, "the status list's lst is not base64url");
        }
    });

    it("lst whose last character carries bits past the bytes is not canonical, whichever way it sorts", async () => {
        // The bytes [0x03, 0xa3] compress to a string that ends in "w". "x"
        // sorts after it and "0" before it, and each carries one unused bit.
        const canonical = b64UrlEncode(deflateSync(Uint8Array.from([0x03, 0xa3]), { level: 9 }));
        expect(canonical).toBe("eNpjXgwAAKsApw");
        expect(await statusListValue({ bits: 8, lst: canonical }, 0)).toBe(3);
        for (const last of ["x", "0"]) {
            await refusedAsUnreadable({ bits: 8, lst: canonical.slice(0, -1) + last }, 0, "the status list's lst is not canonical base64url");
        }
    });

    it("an index two or more bytes past the list is out of bounds", async () => {
        await expect(statusListValue(ONE_BIT, 24)).rejects.toBeInstanceOf(StatusIndexOutOfBounds);
        await expect(statusListValue(ONE_BIT, 800)).rejects.toBeInstanceOf(StatusIndexOutOfBounds);
        await expect(statusListValue(TWO_BIT, 16)).rejects.toBeInstanceOf(StatusIndexOutOfBounds);
    });

    it("refuses an index at 2^26 bytes or past it as beyond its size, and reads up to the byte before", async () => {
        const LIMIT = 1 << 26;
        const beyond = "the index lies beyond the size of list this verifier decompresses";
        await refusedAsUnreadable(ONE_BIT, LIMIT * 8, beyond);
        await refusedAsUnreadable(ONE_BIT, (LIMIT + 1) * 8, beyond);
        await refusedAsUnreadable({ bits: 8, lst: ONE_BIT.lst }, LIMIT, beyond);
        await expect(statusListValue(ONE_BIT, LIMIT * 8 - 1)).rejects.toBeInstanceOf(StatusIndexOutOfBounds);
    });

    it("reads an entry at the start of a long list without reading the checksum at its end", async () => {
        const bytes = new Uint8Array(1 << 17);
        bytes[0] = 1;
        bytes[100_000] = 1;
        const compressed = Uint8Array.from(deflateSync(bytes, { level: 9 }));
        compressed[compressed.length - 1]! ^= 0xff;
        const list = { bits: 1, lst: b64UrlEncode(compressed) };
        expect(await statusListValue(list, 0)).toBe(1);
        expect(await statusListValue(list, 8)).toBe(0);
        await refusedAsUnreadable(list, bytes.length * 8 - 1, "the status list's lst is not a ZLIB stream");
    });
});
