import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodeFunctionData, encodeFunctionData, getAddress } from "viem";
import { SWAP_ROUTER_02_ABI } from "@figaro-protocol/sdk/uniswap-v3";
import { mockSwapVenueSwapAbi } from "../support/mockSwapVenueAbi";

// The pool arithmetic is the SDK's, tested against QuoterV2 there
// (sdk/tests/uniswapV3Quote.test.ts); here the venue's use of it.
const poolQuote = vi.fn();
vi.mock("@figaro-protocol/sdk/uniswap-v3", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@figaro-protocol/sdk/uniswap-v3")>()),
    quoteExactOutputFromPools: (...args: unknown[]) => poolQuote(...args),
}));

import { _resetSwapVenueCache_TESTING_ONLY, capWithSlippage, MAX_SLIPPAGE_BPS, detectSwapVenue, formatSlippagePercent, parseSlippagePercent } from "@/lib/composability/swapVenue";

const ROUTER = ("0x" + "d0".repeat(20)) as `0x${string}`;
const WETH = ("0x" + "11".repeat(20)) as `0x${string}`;
const USDC = ("0x" + "22".repeat(20)) as `0x${string}`;
const COORD = getAddress("0x" + "c0".repeat(20));
const MOCK_ABI = mockSwapVenueSwapAbi();

/** A publicClient whose router answers as SwapRouter02: factory() answers,
 *  rateNumerator() reverts. */
function uniswapClient() {
    return {
        readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
            if (functionName === "factory") return ("0x" + "f0".repeat(20));
            throw new Error(`no such function ${functionName}`);
        }),
    } as never;
}
function mockClient(num: bigint, den: bigint) {
    return {
        readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
            if (functionName === "rateNumerator") return num;
            if (functionName === "rateDenominator") return den;
            throw new Error(`no such function ${functionName}`);
        }),
    } as never;
}

describe("swapVenue — the venue is DERIVED from the router; two siblings behind one seam", () => {
    beforeEach(() => { _resetSwapVenueCache_TESTING_ONLY(); poolQuote.mockReset(); });
    afterEach(() => vi.clearAllMocks());

    it("Uniswap v3: prices from the pools the router's factory names, at the tier they answer, and routes exactOutputSingle with the signed cap as amountInMaximum", async () => {
        poolQuote.mockResolvedValue({ fee: 100, pool: "0x" + "9a".repeat(20), amountIn: 1_242n, blockNumber: 7n });
        const client = uniswapClient();
        const venue = (await detectSwapVenue(client, ROUTER))!;
        expect(venue.kind).toBe("uniswap-v3");
        expect(venue.slippageBps).toBe(100);
        const quote = (await venue.quote(WETH, USDC, 3_000_000n))!;
        expect(poolQuote).toHaveBeenCalledWith(client, { router: ROUTER, tokenIn: WETH, tokenOut: USDC, amountOut: 3_000_000n, readCap: 256 });
        expect(quote.amountIn).toBe(1_242n);
        const maxInput = capWithSlippage(quote.amountIn, venue.slippageBps);
        expect(maxInput).toBe(1_255n); // 1242 + ceil(1242·1%) = 1242 + 13
        const calldata = quote.route(maxInput, COORD);
        const { functionName, args } = decodeFunctionData({ abi: SWAP_ROUTER_02_ABI, data: calldata });
        expect(functionName).toBe("exactOutputSingle");
        expect(args[0]).toMatchObject({ tokenIn: WETH, tokenOut: USDC, fee: 100, recipient: COORD, amountOut: 3_000_000n, amountInMaximum: 1_255n });
        // Cross-surface lockstep: route() must equal what an integrator encodes
        // from the SDK's canonical ABI for the same parameters — byte for byte.
        expect(calldata).toBe(encodeFunctionData({
            abi: SWAP_ROUTER_02_ABI,
            functionName: "exactOutputSingle",
            args: [{ tokenIn: WETH, tokenOut: USDC, fee: 100, recipient: COORD, amountOut: 3_000_000n, amountInMaximum: 1_255n, sqrtPriceLimitX96: 0n }],
        }));
        // The golden vector frozen in sdk/tests/permit2RouterAbis.test.ts, same
        // parameters — regenerate both from a fresh encode if the ABI ever
        // legitimately changes, never by editing one side's hex.
        expect(calldata).toBe(
            "0x5023b4df" +
            "0000000000000000000000001111111111111111111111111111111111111111" +
            "0000000000000000000000002222222222222222222222222222222222222222" +
            "0000000000000000000000000000000000000000000000000000000000000064" +
            "000000000000000000000000c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0" +
            "00000000000000000000000000000000000000000000000000000000002dc6c0" +
            "00000000000000000000000000000000000000000000000000000000000004e7" +
            "0000000000000000000000000000000000000000000000000000000000000000",
        );
    });

    it("Uniswap v3 needs no quoter: the venue is found from the router alone", async () => {
        const venue = await detectSwapVenue(uniswapClient(), ROUTER);
        expect(venue?.kind).toBe("uniswap-v3");
    });

    it("Uniswap v3 with no price for the pair gives no quote, never an error", async () => {
        poolQuote.mockResolvedValue(null);
        const venue = (await detectSwapVenue(uniswapClient(), ROUTER))!;
        await expect(venue.quote(WETH, USDC, 1n)).resolves.toBeNull();
    });

    it("devnet mock: exact input from the global rate, no headroom, the mock's own swap() route", async () => {
        const venue = (await detectSwapVenue(mockClient(1n, 2n), ROUTER))!; // out = in/2 ⇒ in = 2·out
        expect(venue.kind).toBe("devnet-mock");
        const quote = (await venue.quote(WETH, USDC, 500n))!;
        expect(quote.amountIn).toBe(1_000n);
        expect(capWithSlippage(quote.amountIn, venue.slippageBps)).toBe(1_000n);
        const { functionName, args } = decodeFunctionData({ abi: MOCK_ABI, data: quote.route(1_000n, COORD) });
        expect(functionName).toBe("swap");
        expect(args).toEqual([WETH, USDC, 1_000n, COORD]);
    });

    it("a router that is neither venue gives no venue, never an error, and is probed again next time", async () => {
        const readContract = vi.fn(async () => { throw new Error("revert"); });
        const client = { readContract } as never;
        await expect(detectSwapVenue(client, ROUTER)).resolves.toBeNull();
        await expect(detectSwapVenue(client, ROUTER)).resolves.toBeNull();
        expect(readContract).toHaveBeenCalledTimes(4);
    });
});

describe("capWithSlippage refuses a loose, MEV-extractable input cap", () => {
    it("caps within range and refuses beyond MAX_SLIPPAGE_BPS", () => {
        expect(capWithSlippage(1_000n, 0)).toBe(1_000n);
        expect(capWithSlippage(1_000n, 100)).toBe(1_010n); // 1%
        expect(capWithSlippage(1_000n, MAX_SLIPPAGE_BPS)).toBe(1_100n); // 10%, the ceiling
        expect(() => capWithSlippage(1_000n, MAX_SLIPPAGE_BPS + 1)).toThrow(/out of range/);
        expect(() => capWithSlippage(1_000n, 5_000)).toThrow(/MEV-extractable/);
        expect(() => capWithSlippage(1_000n, -1)).toThrow(/out of range/);
    });
});

// The party types its slippage margin as a percent; the cap is built in basis
// points. A margin outside [0, 10%] or finer than a basis point is REFUSED
// (null), never clamped: the margin sets the cap the party signs, and a clamp
// would sign a figure the party did not type.
describe("parseSlippagePercent — the party's margin, as typed, into basis points", () => {
    it("reads 0% to 10% in steps of a basis point", () => {
        expect(parseSlippagePercent("0")).toBe(0);
        expect(parseSlippagePercent("1")).toBe(100);
        expect(parseSlippagePercent("0.25")).toBe(25);
        expect(parseSlippagePercent(" 2.5 ")).toBe(250);
        expect(parseSlippagePercent("10")).toBe(MAX_SLIPPAGE_BPS);
    });

    it("refuses a margin below 0, above the 10% cap, finer than a basis point, or not a number", () => {
        for (const text of ["-1", "-0.01", "10.01", "11", "1.005", "", "abc", "1e1"]) {
            expect(parseSlippagePercent(text)).toBeNull();
        }
    });

    it("writes basis points back as the percent the party reads", () => {
        expect(formatSlippagePercent(0)).toBe("0");
        expect(formatSlippagePercent(100)).toBe("1");
        expect(formatSlippagePercent(25)).toBe("0.25");
        expect(formatSlippagePercent(MAX_SLIPPAGE_BPS)).toBe("10");
    });
});
