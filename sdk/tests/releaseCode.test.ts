/**
 * The pure reading of runtime code the scripts and the website compare with a
 * release's build (src/releaseCode.ts).
 *
 * Each test names the change to the code it fails on.
 */
import { describe, expect, it } from "vitest";
import type { Hex } from "viem";
import { codeDigests, linkExpectation, maskImmutables, splitMetadata, statedValue } from "../src/index.js";
import fixture from "../../test/fixtures/release-code-artifact.json" with { type: "json" };
import { upperHex } from "./hex.js";

const code = fixture.deployedBytecode.object as Hex;

/** Replace the byte at `at` with `value`. */
const withByte = (hex: Hex, at: number, value: string): Hex =>
    `0x${hex.slice(2, 2 + at * 2)}${value}${hex.slice(2 + at * 2 + 2)}`;
const byteAt = (hex: Hex, at: number) => hex.slice(2 + at * 2, 2 + at * 2 + 2);

describe("maskImmutables", () => {
    // Fails if start+length is off by one either way, or if the mask is skipped.
    it("zeroes exactly the bytes of each range and no other", () => {
        const ones = `0x${"ff".repeat(10)}` as Hex;
        expect(maskImmutables(ones, [{ start: 2, length: 3 }, { start: 8, length: 1 }]))
            .toBe(`0x${"ffff"}${"000000"}${"ffffff"}${"00"}${"ff"}`);
    });

    it("refuses a range outside the code, since a partial mask hashes other bytes", () => {
        expect(() => maskImmutables(`0x${"ff".repeat(4)}`, [{ start: 2, length: 3 }])).toThrow(/outside 4 bytes/);
    });
});

describe("splitMetadata", () => {
    // Fails if the two length bytes are read little-endian, or the tail is not found.
    it("reads the tail of a real build: the ipfs multihash and solc 0.8.39", () => {
        const split = splitMetadata(code);
        expect(split).not.toBeNull();
        expect(split!.solc).toBe("0.8.39");
        expect(fixture.compiler.startsWith(`${split!.solc}+`)).toBe(true);
        expect(split!.ipfs).toMatch(/^0x1220[0-9a-f]{64}$/);
        expect(`${split!.body}${split!.cbor.slice(2)}0033`).toBe(code.toLowerCase());
    });

    // Fails if the parser accepts a map that is not the two-entry ipfs/solc map.
    it("refuses a CBOR map of another size, another key or another length", () => {
        const tailAt = (code.length - 2) / 2 - 2 - 51;
        expect(byteAt(code, tailAt)).toBe("a2");
        expect(splitMetadata(withByte(code, tailAt, "a3"))).toBeNull();
        expect(splitMetadata(withByte(code, tailAt + 2, "71"))).toBeNull(); // "ipfs" → "qpfs"
        expect(splitMetadata(withByte(code, (code.length - 2) / 2 - 1, "34"))).toBeNull();
        expect(splitMetadata(`0x${code.slice(2, -4)}`)).toBeNull();
        expect(splitMetadata("0x")).toBeNull();
        // Shorter than the tail's stated length, another compiler key, a longer version.
        expect(splitMetadata("0x0033")).toBeNull();
        expect(splitMetadata(withByte(code, tailAt + 42, "78"))).toBeNull();
        expect(splitMetadata(withByte(code, tailAt + 47, "44"))).toBeNull();
    });

    it("reads uppercase hex as the same code", () => {
        expect(splitMetadata(upperHex(code))).toEqual(splitMetadata(code));
    });
});

describe("codeDigests", () => {
    const ranges = Object.values(fixture.deployedBytecode.immutableReferences).flat();
    const tailAt = (code.length - 2) / 2 - 2 - 51;

    // Fails if maskedKeccak and executableKeccak are swapped, or one hash is computed for both.
    it("a changed metadata byte moves maskedKeccak and leaves executableKeccak", () => {
        const base = codeDigests(code, ranges);
        const otherSource = codeDigests(withByte(code, tailAt + 10, byteAt(code, tailAt + 10) === "00" ? "01" : "00"), ranges);
        expect(otherSource.executableKeccak).toBe(base.executableKeccak);
        expect(otherSource.maskedKeccak).not.toBe(base.maskedKeccak);
        expect(base.length).toBe((code.length - 2) / 2);
    });

    it("a changed instruction moves both", () => {
        const base = codeDigests(code, ranges);
        const other = codeDigests(withByte(code, 0, "61"), ranges);
        expect(other.executableKeccak).not.toBe(base.executableKeccak);
        expect(other.maskedKeccak).not.toBe(base.maskedKeccak);
    });

    // Fails if the immutables are not zeroed before hashing.
    it("an immutable's value moves neither", () => {
        const filled = ranges.reduce<Hex>((c, r) => `0x${c.slice(2, 2 + r.start * 2)}${"ab".repeat(r.length)}${c.slice(2 + (r.start + r.length) * 2)}`, code);
        expect(filled).not.toBe(code);
        expect(codeDigests(filled, ranges)).toEqual(codeDigests(code, ranges));
    });

    it("hashes uppercase hex as the same code, and gives no hash without the tail where there is none", () => {
        expect(codeDigests(upperHex(code), ranges)).toEqual(codeDigests(code, ranges));
        expect(codeDigests("0x6080", [])).toMatchObject({ length: 2, executableKeccak: null, metadata: null });
    });
});

describe("linkExpectation", () => {
    const link = (expected: unknown) => linkExpectation("attestationCoordinator", "core", expected);

    it("is the record's address where the file states nothing for the link", () => {
        for (const expected of [undefined, null, {}, { links: {} }, { links: { "attestationCoordinator.other": "0x" } }]) {
            expect(link(expected)).toEqual({ kind: "record", key: "figaroCore" });
        }
    });

    // Fails if a stated value of another form falls back to the record.
    it("is whatever the file states in its place, an address or not, and absent only for that word", () => {
        for (const value of ["0xabc", "Absent", "", null, 7]) {
            expect(link({ links: { "attestationCoordinator.core": value } })).toEqual({ kind: "stated", value });
        }
        expect(link({ links: { "attestationCoordinator.core": "absent" } })).toEqual({ kind: "absent" });
    });

    it("is null for a getter the deploy wires to nothing", () => {
        expect(linkExpectation("attestationCoordinator", "owner", {})).toBeNull();
    });
});

describe("statedValue", () => {
    const record = { figaroCore: "0xc0", daoTreasury: "" };
    const expected = { wallets: {
        founder: "0xf0", dao: null, vault: { code: "Vault" }, core: { record: "figaroCore" }, lost: { record: "nowhere" },
        itself: { wallet: "itself" }, other: { wallet: "founder" }, odd: { key: 1 },
    } };
    const wallet = (name: string) => statedValue({ wallet: name }, record, expected);

    it("reads each form of a value, and follows a name into the record and the wallets", () => {
        expect(statedValue("7", record, expected)).toEqual({ kind: "value", value: "7" });
        expect(statedValue({ record: "figaroCore" }, record, expected)).toEqual({ kind: "value", value: "0xc0" });
        expect(statedValue({ code: "Vault" }, record, expected)).toEqual({ kind: "code", contract: "Vault" });
        expect(wallet("founder")).toEqual({ kind: "value", value: "0xf0" });
        expect(wallet("core")).toEqual({ kind: "value", value: "0xc0" });
        expect(wallet("vault")).toEqual({ kind: "code", contract: "Vault" });
    });

    it("says that a value is not decided apart from one that cannot be read", () => {
        for (const spec of [null, undefined, { wallet: "dao" }]) expect(statedValue(spec, record, expected)).toEqual({ kind: "undecided" });
        for (const spec of [{ record: "nowhere" }, { record: "daoTreasury" }, { wallet: "nobody" }, { wallet: "lost" }, { wallet: "odd" }, { key: 1 }, 7]) {
            expect(statedValue(spec, record, expected).kind).toBe("error");
        }
        expect(wallet("lost")).toEqual({ kind: "error", why: 'wallet "lost": the record has no "nowhere"' });
    });

    // Fails by never returning if a wallet naming itself is followed.
    it("refuses a wallet that names a wallet, itself included", () => {
        expect(wallet("itself").kind).toBe("error");
        expect(wallet("other").kind).toBe("error");
    });
});
