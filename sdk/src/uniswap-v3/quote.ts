/**
 * @figaro-protocol/sdk/uniswap-v3 — the input an exact-output swap takes,
 * computed from the pool itself.
 *
 * The trail is on the chain: the router states its factory, the factory
 * states each enabled tier and the pool of the pair at it, and the pool
 * states its price, its liquidity and its initialized ticks. Every read of
 * one answer names one block, read once. No batching contract and no quoter
 * is asked.
 */
import { getAddress, zeroAddress, type Address, type PublicClient } from "viem";
import { SWAP_ROUTER_02_ABI, UNISWAP_V3_FACTORY_ABI, UNISWAP_V3_POOL_ABI, UNISWAP_V3_FEE_TIERS } from "./abis.js";
import { amountInForExactOutput, mostSignificantBit, type TickSource } from "./math.js";

/** The reads the computation makes. */
export type UniswapV3ReadClient = Pick<PublicClient, "readContract" | "getBlockNumber">;

export interface QuoteExactOutputFromPoolsArgs {
    /** A Uniswap SwapRouter02; its `factory()` is where the pools are found. */
    router: Address;
    tokenIn: Address;
    tokenOut: Address;
    /** The exact output the swap must deliver, in `tokenOut`'s units. */
    amountOut: bigint;
    /** The most reads of one pool's tick bitmap and ticks for one tier. A walk
     *  that needs more gives that tier no answer. */
    readCap: number;
    /** The tiers to try; `UNISWAP_V3_FEE_TIERS` when absent. */
    feeTiers?: readonly number[];
}

/** The cheapest tier's answer, and the block every read named. */
export interface UniswapV3ExactOutputQuote {
    fee: number;
    pool: Address;
    amountIn: bigint;
    blockNumber: bigint;
}

class ReadCapReached extends Error {}

/** The pool's tick bitmap and ticks as a `TickSource`, read at `blockNumber`,
 *  each word and tick at most once, and no more than `readCap` reads. A word
 *  holds 256 bits; bit b of word w marks the tick (256·w + b)·tickSpacing as
 *  initialized. */
function bitmapTicks(client: UniswapV3ReadClient, pool: Address, blockNumber: bigint, readCap: number): TickSource {
    const words = new Map<number, Promise<bigint>>();
    const nets = new Map<number, Promise<bigint>>();
    let reads = 0;
    const counted = () => {
        if (reads >= readCap) throw new ReadCapReached();
        reads += 1;
    };
    const word = (position: number): Promise<bigint> => {
        let read = words.get(position);
        if (!read) {
            counted();
            read = client.readContract({ address: pool, abi: UNISWAP_V3_POOL_ABI, functionName: "tickBitmap", args: [position], blockNumber });
            words.set(position, read);
        }
        return read;
    };
    return {
        async nextInitializedTickWithinOneWord(tick, lte, tickSpacing) {
            const compressed = Math.floor(tick / tickSpacing);
            // At or below the current tick when moving down; strictly above it
            // when moving up. Either way the search stays in one word.
            const from = lte ? compressed : compressed + 1;
            const position = Math.floor(from / 256);
            const bit = BigInt(from - position * 256);
            const bits = await word(position);
            const candidates = lte ? bits & ((2n << bit) - 1n) : (bits >> bit) << bit;
            if (candidates === 0n) {
                return [(position * 256 + (lte ? 0 : 255)) * tickSpacing, false];
            }
            const found = lte ? mostSignificantBit(candidates) : mostSignificantBit(candidates & -candidates);
            return [(position * 256 + found) * tickSpacing, true];
        },
        liquidityNet(tick) {
            let read = nets.get(tick);
            if (!read) {
                counted();
                read = client
                    .readContract({ address: pool, abi: UNISWAP_V3_POOL_ABI, functionName: "ticks", args: [tick], blockNumber })
                    .then((t) => t[1]);
                nets.set(tick, read);
            }
            return read;
        },
    };
}

/** One tier's answer, or null: the tier is not enabled, no pool exists, the
 *  pool was never given a price, its liquidity runs out, the read cap is
 *  reached, or a read fails. */
async function quoteTier(
    client: UniswapV3ReadClient,
    factory: Address,
    blockNumber: bigint,
    fee: number,
    args: QuoteExactOutputFromPoolsArgs,
): Promise<UniswapV3ExactOutputQuote | null> {
    try {
        const [tickSpacing, pool] = await Promise.all([
            client.readContract({ address: factory, abi: UNISWAP_V3_FACTORY_ABI, functionName: "feeAmountTickSpacing", args: [fee], blockNumber }),
            client.readContract({ address: factory, abi: UNISWAP_V3_FACTORY_ABI, functionName: "getPool", args: [args.tokenIn, args.tokenOut, fee], blockNumber }),
        ]);
        if (tickSpacing <= 0 || pool === zeroAddress) return null;
        const [poolState, liquidity] = await Promise.all([
            client.readContract({ address: pool, abi: UNISWAP_V3_POOL_ABI, functionName: "slot0", blockNumber }),
            client.readContract({ address: pool, abi: UNISWAP_V3_POOL_ABI, functionName: "liquidity", blockNumber }),
        ]);
        const [sqrtPriceX96, tick] = poolState;
        if (sqrtPriceX96 === 0n) return null;
        // A pool's token0 is the lower address of its pair.
        const zeroForOne = BigInt(args.tokenIn) < BigInt(args.tokenOut);
        const amountIn = await amountInForExactOutput(
            { sqrtPriceX96, tick, liquidity, tickSpacing, feePips: fee },
            bitmapTicks(client, pool, blockNumber, args.readCap),
            zeroForOne,
            args.amountOut,
        );
        return amountIn === null ? null : { fee, pool, amountIn, blockNumber };
    } catch {
        return null;
    }
}

/**
 * The input that buys exactly `amountOut` of `tokenOut` with `tokenIn` through
 * a Uniswap v3 router, at the cheapest tier, computed from the pools' own
 * state with the pools' own arithmetic. Every read names one block, read once.
 * Each listed tier is confirmed on the factory before use.
 *
 * Resolves to null, never throws and never stands in a figure, when no tier
 * answers: the router names no factory, no pool exists, a pool was never
 * given a price, liquidity runs out, the read cap is reached, or a read fails.
 */
export async function quoteExactOutputFromPools(
    client: UniswapV3ReadClient,
    args: QuoteExactOutputFromPoolsArgs,
): Promise<UniswapV3ExactOutputQuote | null> {
    try {
        if (getAddress(args.tokenIn) === getAddress(args.tokenOut) || args.amountOut < 0n) return null;
        const blockNumber = await client.getBlockNumber();
        const factory = await client.readContract({ address: args.router, abi: SWAP_ROUTER_02_ABI, functionName: "factory", blockNumber });
        const answers = await Promise.all(
            (args.feeTiers ?? UNISWAP_V3_FEE_TIERS).map((fee) => quoteTier(client, factory, blockNumber, fee, args)),
        );
        let best: UniswapV3ExactOutputQuote | null = null;
        for (const a of answers) if (a && (!best || a.amountIn < best.amountIn)) best = a;
        return best;
    } catch {
        return null;
    }
}
