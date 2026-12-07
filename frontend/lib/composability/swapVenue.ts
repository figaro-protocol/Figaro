/**
 * lib/composability/swapVenue.ts — THE swap venue seam behind the funding leg
 * (`WitnessSwapAndCommitCoordinator`, sixth-noun composition).
 *
 * The coordinator forwards the party's witness-signed calldata to an
 * immutable router after approving it for the input token, then requires the
 * swap to have delivered at least the bond to itself. So a VENUE is anything
 * that (a) quotes how much input yields an exact output and (b) builds ONE
 * router call that pulls ≤ maxInput by ERC-20 allowance and delivers ≥ the
 * output to a recipient. Two venues exist as siblings behind this interface:
 *
 * - the DEVNET mock (`MockSwapVenue`: `swap(tokenIn, tokenOut, amountIn,
 *   recipient)` at one settable global rate) — Anvil only;
 * - Uniswap v3 through SwapRouter02 (`exactOutputSingle`, pulls by allowance)
 *   — Sepolia and mainnet. The amount in is computed from the pools the
 *   router's factory names (`quoteExactOutputFromPools`,
 *   `@figaro-protocol/sdk/uniswap-v3`), and the route is encoded against that
 *   module's `SWAP_ROUTER_02_ABI`, so this seam and an integrator building
 *   `swapData` by hand share one source.
 *
 * Which venue a router IS is DERIVED by probing the router (the mock answers
 * `rateNumerator()`, SwapRouter02 answers `factory()`), never configured —
 * the same router address could not be both. Growth is another sibling here,
 * never a clause. A router that is neither, a pair no venue can price and a
 * read that fails give no price and no swap, never an error and never a
 * figure in place of one.
 */
import { encodeFunctionData, parseAbi, type PublicClient } from "viem";
import type { Hex } from "@figaro-protocol/sdk";
import { quoteExactOutputFromPools, SWAP_ROUTER_02_ABI } from "@figaro-protocol/sdk/uniswap-v3";

export type SwapVenueKind = "devnet-mock" | "uniswap-v3";

/** Whether a venue's route is exact-input, spending the whole cap the party
 *  signs (the mock venue's `swap`), rather than exact-output, which takes at
 *  most the cap and leaves the rest for the coordinator to return. */
export function spendsWholeCap(kind: SwapVenueKind | null): boolean {
    return kind === "devnet-mock";
}

/** A live quote for one exact-output swap and the route that executes it. */
interface SwapQuote {
    /** Input the venue needs NOW to yield exactly `amountOut` of the output token. */
    amountIn: bigint;
    /** The router calldata the coordinator forwards: spend ≤ `maxInput` of the
     *  input token, deliver ≥ the quoted output to `recipient`. */
    route(maxInput: bigint, recipient: Hex): Hex;
}

export interface SwapVenue {
    kind: SwapVenueKind;
    router: Hex;
    /** The venue's own headroom of the signed cap (`maxInput`) over the
     *  quote, in basis points — the margin the party's chooser starts from;
     *  the party may set another within [0, MAX_SLIPPAGE_BPS]. 0 on the
     *  fixed-rate mock; on a live pool the price can move
     *  between quote and execution, and a swap that would exceed the cap
     *  reverts inside the coordinator (`SwapCallFailed`) — the party keeps
     *  every token, the commit simply does not happen. */
    slippageBps: number;
    /** Quote exactly `amountOut` of `tokenOut`: the input the venue needs now,
     *  or null when it gives no price for the pair. */
    quote(tokenIn: Hex, tokenOut: Hex, amountOut: bigint): Promise<SwapQuote | null>;
}

/** The hard ceiling on the headroom the signed input cap may carry. The party
 *  signs `maxInput`, so a loose cap is a window a sandwiching MEV bot extracts,
 *  not just a price-move buffer. A live pool needs ~1% (`UNISWAP_SLIPPAGE_BPS`);
 *  10% is the refusal line — beyond it the cap is a misconfiguration, not a
 *  slippage tolerance. */
export const MAX_SLIPPAGE_BPS = 1_000;

/** Add the venue's headroom to a quoted input (rounded up). Refuses a headroom
 *  outside [0, MAX_SLIPPAGE_BPS] so a loose, MEV-extractable cap can never be
 *  built into the signed `maxInput`. */
export function capWithSlippage(amountIn: bigint, slippageBps: number): bigint {
    if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > MAX_SLIPPAGE_BPS) {
        throw new Error(
            `slippageBps ${slippageBps} is out of range [0, ${MAX_SLIPPAGE_BPS}] — a loose input cap is MEV-extractable`,
        );
    }
    if (slippageBps === 0) return amountIn;
    return amountIn + (amountIn * BigInt(slippageBps) + 9_999n) / 10_000n;
}

/** The margin as the party types it — a percent with at most two decimals, a
 *  basis point being the finest step — read into basis points. A margin
 *  below 0, above MAX_SLIPPAGE_BPS or not a plain decimal is refused (null),
 *  never clamped: the margin decides the cap the party signs, and a clamp
 *  would sign a figure the party did not type. */
export function parseSlippagePercent(text: string): number | null {
    const t = text.trim();
    if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
    const [whole, frac = ""] = t.split(".");
    const bps = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
    return bps <= MAX_SLIPPAGE_BPS ? bps : null;
}

/** Basis points written back as the percent the party reads ("2.5" for 250). */
export function formatSlippagePercent(bps: number): string {
    const whole = Math.trunc(bps / 100);
    const frac = String(bps % 100).padStart(2, "0").replace(/0+$/, "");
    return frac ? `${whole}.${frac}` : String(whole);
}

// ── Devnet venue: MockSwapVenue ─────────────────────────────────────────────

const MOCK_VENUE_ABI = parseAbi([
    "function swap(address tokenIn, address tokenOut, uint256 amountIn, address recipient) returns (uint256)",
    "function rateNumerator() view returns (uint256)",
    "function rateDenominator() view returns (uint256)",
]);

// The mock's route is EXACT-INPUT: `swap()` spends the whole `maxInput` it is
// handed and delivers its rate's worth of output, so a margin above 0 here
// spends more input (and the coordinator forwards the larger output to the
// party). Its own margin is 0 because its rate does not move.
function mockVenue(publicClient: PublicClient, router: Hex): SwapVenue {
    return {
        kind: "devnet-mock",
        router,
        slippageBps: 0,
        async quote(tokenIn, tokenOut, amountOut) {
            const [num, den] = await Promise.all([
                publicClient.readContract({ address: router, abi: MOCK_VENUE_ABI, functionName: "rateNumerator" }),
                publicClient.readContract({ address: router, abi: MOCK_VENUE_ABI, functionName: "rateDenominator" }),
            ]);
            if (num === 0n) return null; // a rate of zero prices nothing
            // amountOut = amountIn·num/den ⇒ amountIn = ceil(amountOut·den/num)
            const amountIn = (amountOut * den + num - 1n) / num;
            return {
                amountIn,
                route: (maxInput, recipient) => encodeFunctionData({
                    abi: MOCK_VENUE_ABI,
                    functionName: "swap",
                    args: [tokenIn, tokenOut, maxInput, recipient],
                }),
            };
        },
    };
}

// ── Uniswap v3 venue: SwapRouter02, priced from its factory's pools ───────

// The venue prices every tier of the SDK's list for the exact amount, from
// the pools' own state at one block, and takes the cheapest input.
/** Live-pool headroom between quote and execution. */
const UNISWAP_SLIPPAGE_BPS = 100;
/** The most reads of one pool's tick bitmap and ticks for one tier of one
 *  price. A price that needs more is not shown for that tier. */
const UNISWAP_READ_CAP = 256;

function uniswapV3Venue(publicClient: PublicClient, router: Hex): SwapVenue {
    return {
        kind: "uniswap-v3",
        router,
        slippageBps: UNISWAP_SLIPPAGE_BPS,
        async quote(tokenIn, tokenOut, amountOut) {
            const best = await quoteExactOutputFromPools(publicClient, { router, tokenIn, tokenOut, amountOut, readCap: UNISWAP_READ_CAP });
            if (!best) return null;
            return {
                amountIn: best.amountIn,
                route: (maxInput, recipient) => encodeFunctionData({
                    abi: SWAP_ROUTER_02_ABI,
                    functionName: "exactOutputSingle",
                    args: [{ tokenIn, tokenOut, fee: best.fee, recipient, amountOut, amountInMaximum: maxInput, sqrtPriceLimitX96: 0n }],
                }),
            };
        },
    };
}

// ── Detection ───────────────────────────────────────────────────────────────

const VENUE_CACHE = new Map<string, Promise<SwapVenue | null>>();

/** Which venue the coordinator's router IS — probed once per router: the
 *  devnet mock answers `rateNumerator()`, SwapRouter02 answers `factory()`.
 *  A router that answers neither gives no venue (null): no price is shown and
 *  no swap offered, since the coordinator would forward calldata a stranger
 *  contract cannot execute. */
export function detectSwapVenue(publicClient: PublicClient, router: Hex): Promise<SwapVenue | null> {
    const key = router.toLowerCase();
    let pending = VENUE_CACHE.get(key);
    if (!pending) {
        pending = (async () => {
            const answers = async (abi: typeof MOCK_VENUE_ABI | typeof SWAP_ROUTER_02_ABI, functionName: "rateNumerator" | "factory") => {
                try {
                    await publicClient.readContract({ address: router, abi, functionName } as never);
                    return true;
                } catch {
                    return false;
                }
            };
            if (await answers(MOCK_VENUE_ABI, "rateNumerator")) return mockVenue(publicClient, router);
            if (await answers(SWAP_ROUTER_02_ABI, "factory")) return uniswapV3Venue(publicClient, router);
            return null;
        })();
        // A probe that found no venue may have met a read that failed: it is
        // asked again next time.
        void pending.then((venue) => { if (!venue) VENUE_CACHE.delete(key); });
        VENUE_CACHE.set(key, pending);
    }
    return pending;
}

/** Test-only — forget probed venues. @internal */
export function _resetSwapVenueCache_TESTING_ONLY(): void {
    VENUE_CACHE.clear();
}
