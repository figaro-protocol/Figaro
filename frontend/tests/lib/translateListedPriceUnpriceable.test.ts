/**
 * translateListedPrice — a listed price the listed token cannot carry exactly
 * (`listedPriceInSmallestUnit` returns null) has no translation: the venue is
 * never asked, and no zero or rounded amount stands in for it.
 */
import { describe, expect, it, vi } from "vitest";
import type { PublicClient } from "viem";

const quote = vi.hoisted(() => vi.fn(async () => ({ amountIn: 7n })));
vi.mock("@/lib/composability/swapVenue", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/composability/swapVenue")>()),
    detectSwapVenue: async () => ({ kind: "uniswap-v3", slippageBps: 50, quote }),
}));

import { translateListedPrice } from "@/lib/composability/swapFunding";

const ROUTER = "0x0000000000000000000000000000000000000011" as `0x${string}`;
const LISTED = "0x00000000000000000000000000000000000000aa" as `0x${string}`;
const DENOM = "0x00000000000000000000000000000000000000d2" as `0x${string}`;
const publicClient = { readContract: async () => 6 } as unknown as PublicClient;

describe("translateListedPrice — an unpriceable listed price", () => {
    it.each(["", "1,000", "1.0000005"])("%j at 6 decimals: null, and the venue is not asked", async (listedPrice) => {
        quote.mockClear();
        expect(await translateListedPrice(publicClient, ROUTER, { denomination: DENOM, listedToken: LISTED, listedPrice })).toBeNull();
        expect(quote).not.toHaveBeenCalled();
    });

    it("an exact listed price is quoted for its exact amount", async () => {
        quote.mockClear();
        const t = await translateListedPrice(publicClient, ROUTER, { denomination: DENOM, listedToken: LISTED, listedPrice: "1.5" });
        expect(quote).toHaveBeenCalledWith(DENOM, LISTED, 1_500_000n);
        expect(t).toMatchObject({ listedAmount: 1_500_000n, amount: 7n });
    });
});
