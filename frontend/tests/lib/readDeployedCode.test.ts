/**
 * readDeployedCode: the code at an address and the words at its three
 * ERC-1967 locations, as the `/contracts` page reads them.
 *
 * The three locations are read at one block, by number, through the SDK's
 * reader of a storage word; an answer that is no word is a failed read.
 */
import { describe, expect, it, vi } from "vitest";
import type { Hex } from "viem";
import { readDeployedCode, type CodeReader } from "@/lib/shared/readDeployedCode";
import { CORE } from "../support/parties";

const word = (hex: string): Hex => `0x${hex.padStart(64, "0")}`;

/** A chain at block 16 whose storage answers `stored` for every location. */
function chainAnswering(stored: unknown) {
    const request = vi.fn(async ({ method }: { method: string; params?: unknown[] }) => (method === "eth_blockNumber" ? "0x10" : stored));
    return { request, client: { getCode: async () => "0x6080", request } as unknown as CodeReader };
}

describe("readDeployedCode", () => {
    it("reads the three locations at one numbered block, each as a whole word", async () => {
        const { client, request } = chainAnswering("0x0");
        const { code, proxy } = await readDeployedCode(client, CORE);
        expect(code).toEqual({ status: "present", value: "0x6080" });
        expect(proxy).toEqual({ status: "present", value: { implementation: word("0"), admin: word("0"), beacon: word("0") } });
        const slots = request.mock.calls.map(([asked]) => asked).filter((asked) => asked.method === "eth_getStorageAt");
        expect(slots.map((asked) => asked.params?.[2])).toEqual(["0x10", "0x10", "0x10"]);
    });

    it.each([["no data", "0x"], ["null", null]])("reads a location answered with %s as a failed read, and the code all the same", async (_name, stored) => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const { code, proxy } = await readDeployedCode(chainAnswering(stored).client, CORE);
        expect(code.status).toBe("present");
        expect(proxy.status).toBe("failed");
    });
});
