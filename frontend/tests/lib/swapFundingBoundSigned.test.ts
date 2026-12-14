import { beforeEach, describe, expect, it, vi } from "vitest";

// The pool arithmetic is the SDK's (sdk/tests/uniswapV3Quote.test.ts); here
// the leg's use of it: the quote the venue gives, and what the party signs.
const poolQuote = vi.fn();
vi.mock("@figaro-protocol/sdk/uniswap-v3", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@figaro-protocol/sdk/uniswap-v3")>()),
    quoteExactOutputFromPools: (...args: unknown[]) => poolQuote(...args),
}));
vi.mock("@/lib/composability/contracts", () => ({
    getWitnessSwapAndCommitCoordinator: () => "0x" + "c0".repeat(20),
}));
vi.mock("@figaro-protocol/sdk", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@figaro-protocol/sdk")>()),
    readSwapCoordinatorContracts: async () => ({ permit2: "0x" + "a2".repeat(20), router: "0x" + "d0".repeat(20) }),
}));

import { decodeFunctionData, keccak256 } from "viem";
import { SWAP_ROUTER_02_ABI } from "@figaro-protocol/sdk/uniswap-v3";
import type { Commitment } from "@figaro-protocol/sdk";
import { quoteFundingLeg, signFundingLeg } from "@/lib/composability/swapFunding";
import { _resetSwapVenueCache_TESTING_ONLY, capWithSlippage } from "@/lib/composability/swapVenue";

const COMMITMENT: Commitment = {
    processId: `0x${"00".repeat(32)}`,
    buyer: `0x${"0b".repeat(20)}`,
    seller: `0x${"05".repeat(20)}`,
    token: `0x${"22".repeat(20)}`,
    payment: 2500n,
    runningTotal: 2500n,
    checkoutHash: `0x${"c4".repeat(32)}`,
    salt: 1n,
    commitDeadline: 9_999_999_999n,
};

/** A router that answers as SwapRouter02 (factory() answers). */
const publicClient = {
    readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
        if (functionName === "factory") return "0x" + "f0".repeat(20);
        throw new Error(`no such function ${functionName}`);
    }),
} as never;

/**
 * The reference tooling signs a tight bound on the swap leg. The route is
 * exact-output (`exactOutputSingle`), so the bound that protects the party is
 * the input maximum, `amountInMaximum`: the venue's quote plus the stated
 * slippage, never looser. The expected values below are written out by hand
 * from the quote and the margin (ceil rounding), so a loosened cap fails.
 */
describe("the signed swap leg carries the quote plus the stated slippage as its input maximum", () => {
    beforeEach(() => { _resetSwapVenueCache_TESTING_ONLY(); poolQuote.mockReset(); vi.clearAllMocks(); });

    const cases = [
        { amountIn: 1_000n, slippageBps: 50, bound: 1_005n },
        { amountIn: 1_000n, slippageBps: 250, bound: 1_025n },
        { amountIn: 1_242n, slippageBps: 100, bound: 1_255n },  // 1242 + ceil(12.42)
        { amountIn: 1_242n, slippageBps: 1_000, bound: 1_367n }, // 1242 + ceil(124.2)
    ];

    for (const c of cases) {
        it(`quote ${c.amountIn} at ${c.slippageBps} bps: amountInMaximum = maxInput = ${c.bound}`, async () => {
            poolQuote.mockResolvedValue({ fee: 500, pool: "0x" + "9a".repeat(20), amountIn: c.amountIn, blockNumber: 7n });
            const quote = await quoteFundingLeg({
                publicClient,
                chainId: 31337,
                inputToken: ("0x" + "11".repeat(20)) as `0x${string}`,
                currency: COMMITMENT.token,
                bondAmount: 5000n,
                deadline: 9_999_999_999n,
                slippageBps: c.slippageBps,
            });
            expect(capWithSlippage(c.amountIn, c.slippageBps)).toBe(c.bound);
            expect(quote.maxInput).toBe(c.bound);

            let permitted: bigint | null = null;
            let witnessSwapDataHash: unknown;
            const leg = await signFundingLeg(quote, { commitment: COMMITMENT, role: "buyer" }, async (typedData) => {
                const m = typedData.message as { permitted: { amount: bigint }; witness: { swapDataHash?: unknown } };
                permitted = m.permitted.amount;
                witnessSwapDataHash = m.witness.swapDataHash;
                return ("0x" + "ab".repeat(65)) as `0x${string}`;
            });

            // What the router receives: the signed swapData, decoded with the router's ABI.
            const { functionName, args } = decodeFunctionData({ abi: SWAP_ROUTER_02_ABI, data: leg.swapData });
            expect(functionName).toBe("exactOutputSingle");
            const params = args?.[0];
            if (params === undefined) throw new Error("the swap call decoded with no argument");
            expect(params.amountInMaximum).toBe(c.bound);
            expect(params.amountOut).toBe(5000n);
            // The Permit2 maximum the party signs is the same bound, no looser.
            expect(permitted).toBe(c.bound);
            expect(leg.maxInput).toBe(c.bound);
            // The witness binds exactly these bytes.
            expect(witnessSwapDataHash).toBe(keccak256(leg.swapData));
        });
    }
});
