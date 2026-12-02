import { afterEach, describe, expect, it, vi } from "vitest";
import { generateSalt } from "../src/commitments.js";

describe("generateSalt", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("returns 32 random bytes from Web Crypto", () => {
        // Web Crypto fills the buffer it is handed with 0x01, 0x02, … 0x20:
        // the salt is those 32 bytes read big-endian, nothing more or less.
        const lengths: number[] = [];
        vi.stubGlobal("crypto", {
            getRandomValues: (buf: Uint8Array) => {
                lengths.push(buf.length);
                buf.forEach((_, i) => { buf[i] = i + 1; });
                return buf;
            },
        });
        expect(generateSalt()).toBe(BigInt(`0x${Array.from({ length: 32 }, (_, i) => (i + 1).toString(16).padStart(2, "0")).join("")}`));
        expect(lengths).toEqual([32]);
    });

    it("throws when Web Crypto is absent, never a guessable salt", () => {
        vi.stubGlobal("crypto", undefined);
        const random = vi.spyOn(Math, "random");
        expect(() => generateSalt()).toThrow();
        expect(random).not.toHaveBeenCalled();
    });
});
