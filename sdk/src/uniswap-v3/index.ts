/**
 * @figaro-protocol/sdk/uniswap-v3 — Uniswap v3, one venue the swap-funded
 * bond leg can route through.
 *
 * Not a Figaro contract and no part of the protocol: the router's interface
 * a party's `swapData` is encoded against, the factory's and the pool's, and
 * the input an exact-output swap takes, computed from the pool itself.
 *
 * @example
 * ```ts
 * import { quoteExactOutputFromPools } from "@figaro-protocol/sdk/uniswap-v3";
 *
 * const quote = await quoteExactOutputFromPools(publicClient, {
 *   router, tokenIn: weth, tokenOut: usdc, amountOut: 1_000_000n, readCap: 256,
 * });
 * // null: no tier answered, and no swap is offered
 * ```
 */
export { SWAP_ROUTER_02_ABI, UNISWAP_V3_FACTORY_ABI, UNISWAP_V3_POOL_ABI, UNISWAP_V3_FEE_TIERS } from "./abis.js";
export {
    quoteExactOutputFromPools,
    type QuoteExactOutputFromPoolsArgs,
    type UniswapV3ExactOutputQuote,
    type UniswapV3ReadClient,
} from "./quote.js";
export {
    amountInForExactOutput,
    computeExactOutputStep,
    getSqrtRatioAtTick,
    getTickAtSqrtRatio,
    MAX_SQRT_RATIO,
    MAX_TICK,
    MIN_SQRT_RATIO,
    MIN_TICK,
    PoolArithmeticRefused,
    type PoolStart,
    type TickSource,
} from "./math.js";
