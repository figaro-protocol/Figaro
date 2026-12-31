/**
 * @figaro-protocol/sdk/uniswap-v3 — the swap arithmetic of a Uniswap v3 pool,
 * exact-output side, in native bigint.
 *
 * A port of the TypeScript of `@uniswap/v3-sdk` (src/utils: tickMath.ts,
 * mostSignificantBit.ts, fullMath.ts, sqrtPriceMath.ts, swapMath.ts,
 * v3swap.ts), from JSBI to bigint, kept to the exact-output branch the
 * amount-in reading needs. Nothing here is taken from Uniswap's Solidity.
 *
 * The ported code is under this notice, which applies to it:
 *
 *   MIT License
 *
 *   Copyright (c) 2021 Uniswap Labs
 *
 *   Permission is hereby granted, free of charge, to any person obtaining a copy
 *   of this software and associated documentation files (the "Software"), to deal
 *   in the Software without restriction, including without limitation the rights
 *   to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 *   copies of the Software, and to permit persons to whom the Software is
 *   furnished to do so, subject to the following conditions:
 *
 *   The above copyright notice and this permission notice shall be included in all
 *   copies or substantial portions of the Software.
 *
 *   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 *   IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 *   FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 *   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 *   LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 *   OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 *   SOFTWARE.
 */

import { maxUint256 } from "viem";

/** The pool's arithmetic refused a step (a price out of range, a liquidity
 *  too small for the amount). The reader turns it into no answer. */
export class PoolArithmeticRefused extends Error {}

function refuseUnless(condition: boolean, what: string): void {
    if (!condition) throw new PoolArithmeticRefused(what);
}

const Q32 = 1n << 32n;
const Q96 = 1n << 96n;
const MAX_FEE = 1_000_000n;

export const MIN_TICK = -887272;
export const MAX_TICK = 887272;
export const MIN_SQRT_RATIO = 4295128739n;
export const MAX_SQRT_RATIO = 1461446703485210103287273052203988822378723970342n;

/** v3-sdk `mostSignificantBit`. */
export function mostSignificantBit(x: bigint): number {
    refuseUnless(x > 0n && x <= maxUint256, "MSB");
    let msb = 0;
    for (const power of [128, 64, 32, 16, 8, 4, 2, 1]) {
        if (x >= 1n << BigInt(power)) {
            x >>= BigInt(power);
            msb += power;
        }
    }
    return msb;
}

const mulShift = (val: bigint, mulBy: bigint): bigint => (val * mulBy) >> 128n;

const TICK_RATIOS: ReadonlyArray<readonly [number, bigint]> = [
    [0x2, 0xfff97272373d413259a46990580e213an],
    [0x4, 0xfff2e50f5f656932ef12357cf3c7fdccn],
    [0x8, 0xffe5caca7e10e4e61c3624eaa0941cd0n],
    [0x10, 0xffcb9843d60f6159c9db58835c926644n],
    [0x20, 0xff973b41fa98c081472e6896dfb254c0n],
    [0x40, 0xff2ea16466c96a3843ec78b326b52861n],
    [0x80, 0xfe5dee046a99a2a811c461f1969c3053n],
    [0x100, 0xfcbe86c7900a88aedcffc83b479aa3a4n],
    [0x200, 0xf987a7253ac413176f2b074cf7815e54n],
    [0x400, 0xf3392b0822b70005940c7a398e4b70f3n],
    [0x800, 0xe7159475a2c29b7443b29c7fa6e889d9n],
    [0x1000, 0xd097f3bdfd2022b8845ad8f792aa5825n],
    [0x2000, 0xa9f746462d870fdf8a65dc1f90e061e5n],
    [0x4000, 0x70d869a156d2a1b890bb3df62baf32f7n],
    [0x8000, 0x31be135f97d08fd981231505542fcfa6n],
    [0x10000, 0x9aa508b5b7a84e1c677de54f3e99bc9n],
    [0x20000, 0x5d6af8dedb81196699c329225ee604n],
    [0x40000, 0x2216e584f5fa1ea926041bedfe98n],
    [0x80000, 0x48a170391f7dc42444e8fa2n],
];

/** v3-sdk `TickMath.getSqrtRatioAtTick`: sqrt(1.0001)^tick as a Q64.96. */
export function getSqrtRatioAtTick(tick: number): bigint {
    refuseUnless(Number.isInteger(tick) && tick >= MIN_TICK && tick <= MAX_TICK, "TICK");
    const absTick = tick < 0 ? -tick : tick;
    let ratio = (absTick & 0x1) !== 0 ? 0xfffcb933bd6fad37aa2d162d1a594001n : 0x100000000000000000000000000000000n;
    for (const [bit, mulBy] of TICK_RATIOS) if ((absTick & bit) !== 0) ratio = mulShift(ratio, mulBy);
    if (tick > 0) ratio = maxUint256 / ratio;
    return ratio % Q32 > 0n ? ratio / Q32 + 1n : ratio / Q32;
}

/** v3-sdk `TickMath.getTickAtSqrtRatio`: the greatest tick whose sqrt ratio is
 *  at most `sqrtRatioX96`. */
export function getTickAtSqrtRatio(sqrtRatioX96: bigint): number {
    refuseUnless(sqrtRatioX96 >= MIN_SQRT_RATIO && sqrtRatioX96 < MAX_SQRT_RATIO, "SQRT_RATIO");
    const sqrtRatioX128 = sqrtRatioX96 << 32n;
    const msb = mostSignificantBit(sqrtRatioX128);
    let r = msb >= 128 ? sqrtRatioX128 >> BigInt(msb - 127) : sqrtRatioX128 << BigInt(127 - msb);
    let log2 = BigInt(msb - 128) << 64n;
    for (let i = 0; i < 14; i++) {
        r = (r * r) >> 127n;
        const f = r >> 128n;
        log2 |= f << BigInt(63 - i);
        r >>= f;
    }
    const logSqrt10001 = log2 * 255738958999603826347141n;
    const tickLow = Number((logSqrt10001 - 3402992956809132418596140100660247210n) >> 128n);
    const tickHigh = Number((logSqrt10001 + 291339464771989622907027621153398088495n) >> 128n);
    if (tickLow === tickHigh) return tickLow;
    return getSqrtRatioAtTick(tickHigh) <= sqrtRatioX96 ? tickHigh : tickLow;
}

/** v3-sdk `FullMath.mulDivRoundingUp`. */
function mulDivRoundingUp(a: bigint, b: bigint, denominator: bigint): bigint {
    const product = a * b;
    const result = product / denominator;
    return product % denominator !== 0n ? result + 1n : result;
}

/** v3-sdk `SqrtPriceMath.getAmount0Delta`. */
export function getAmount0Delta(sqrtRatioAX96: bigint, sqrtRatioBX96: bigint, liquidity: bigint, roundUp: boolean): bigint {
    if (sqrtRatioAX96 > sqrtRatioBX96) [sqrtRatioAX96, sqrtRatioBX96] = [sqrtRatioBX96, sqrtRatioAX96];
    const numerator1 = liquidity << 96n;
    const numerator2 = sqrtRatioBX96 - sqrtRatioAX96;
    return roundUp
        ? mulDivRoundingUp(mulDivRoundingUp(numerator1, numerator2, sqrtRatioBX96), 1n, sqrtRatioAX96)
        : (numerator1 * numerator2) / sqrtRatioBX96 / sqrtRatioAX96;
}

/** v3-sdk `SqrtPriceMath.getAmount1Delta`. */
export function getAmount1Delta(sqrtRatioAX96: bigint, sqrtRatioBX96: bigint, liquidity: bigint, roundUp: boolean): bigint {
    if (sqrtRatioAX96 > sqrtRatioBX96) [sqrtRatioAX96, sqrtRatioBX96] = [sqrtRatioBX96, sqrtRatioAX96];
    return roundUp
        ? mulDivRoundingUp(liquidity, sqrtRatioBX96 - sqrtRatioAX96, Q96)
        : (liquidity * (sqrtRatioBX96 - sqrtRatioAX96)) / Q96;
}

/** v3-sdk `SqrtPriceMath.getNextSqrtPriceFromOutput`, with the two private
 *  helpers it calls in their removing (`add = false`) form. */
function getNextSqrtPriceFromOutput(sqrtPX96: bigint, liquidity: bigint, amountOut: bigint, zeroForOne: boolean): bigint {
    refuseUnless(sqrtPX96 > 0n, "PRICE");
    refuseUnless(liquidity > 0n, "LIQUIDITY");
    if (zeroForOne) {
        // getNextSqrtPriceFromAmount1RoundingDown, add = false
        const quotient = mulDivRoundingUp(amountOut, Q96, liquidity);
        refuseUnless(sqrtPX96 > quotient, "PRICE_UNDERFLOW");
        return sqrtPX96 - quotient;
    }
    // getNextSqrtPriceFromAmount0RoundingUp, add = false
    if (amountOut === 0n) return sqrtPX96;
    const numerator1 = liquidity << 96n;
    const product = (amountOut * sqrtPX96) & maxUint256;
    refuseUnless(product / amountOut === sqrtPX96, "PRODUCT_OVERFLOW");
    refuseUnless(numerator1 > product, "PRICE_OVERFLOW");
    return mulDivRoundingUp(numerator1, sqrtPX96, numerator1 - product);
}

/** One step of an exact-output swap: v3-sdk `SwapMath.computeSwapStep` with
 *  `amountRemaining < 0`. `amountWanted` is the output still owed. */
export function computeExactOutputStep(
    sqrtRatioCurrentX96: bigint,
    sqrtRatioTargetX96: bigint,
    liquidity: bigint,
    amountWanted: bigint,
    feePips: number,
): { sqrtRatioNextX96: bigint; amountIn: bigint; amountOut: bigint; feeAmount: bigint } {
    const fee = BigInt(feePips);
    const zeroForOne = sqrtRatioCurrentX96 >= sqrtRatioTargetX96;
    let amountOut = zeroForOne
        ? getAmount1Delta(sqrtRatioTargetX96, sqrtRatioCurrentX96, liquidity, false)
        : getAmount0Delta(sqrtRatioCurrentX96, sqrtRatioTargetX96, liquidity, false);
    const sqrtRatioNextX96 = amountWanted >= amountOut
        ? sqrtRatioTargetX96
        : getNextSqrtPriceFromOutput(sqrtRatioCurrentX96, liquidity, amountWanted, zeroForOne);
    const max = sqrtRatioTargetX96 === sqrtRatioNextX96;
    let amountIn: bigint;
    if (zeroForOne) {
        amountIn = getAmount0Delta(sqrtRatioNextX96, sqrtRatioCurrentX96, liquidity, true);
        if (!max) amountOut = getAmount1Delta(sqrtRatioNextX96, sqrtRatioCurrentX96, liquidity, false);
    } else {
        amountIn = getAmount1Delta(sqrtRatioCurrentX96, sqrtRatioNextX96, liquidity, true);
        if (!max) amountOut = getAmount0Delta(sqrtRatioCurrentX96, sqrtRatioNextX96, liquidity, false);
    }
    if (amountOut > amountWanted) amountOut = amountWanted;
    const feeAmount = mulDivRoundingUp(amountIn, fee, MAX_FEE - fee);
    return { sqrtRatioNextX96, amountIn, amountOut, feeAmount };
}

/** Where the walk learns of initialized ticks: v3-sdk's `TickDataProvider`. */
export interface TickSource {
    /** The next initialized tick at or below (`lte`) or above `tick`, within
     *  one word of the pool's tick bitmap, else that word's last tick; and
     *  whether the tick returned is initialized. */
    nextInitializedTickWithinOneWord(tick: number, lte: boolean, tickSpacing: number): Promise<[number, boolean]>;
    /** The liquidity that enters the range when the price crosses `tick` upward. */
    liquidityNet(tick: number): Promise<bigint>;
}

/** The pool state a walk starts from. */
export interface PoolStart {
    sqrtPriceX96: bigint;
    tick: number;
    liquidity: bigint;
    tickSpacing: number;
    feePips: number;
}

/** The input an exact-output swap takes from `start`, walking the ticks it
 *  crosses: v3-sdk `v3Swap` with a negative `amountSpecified` and no price
 *  limit. Null when the pool runs out of liquidity before `amountOut` is met.
 *  Each step ends the walk or moves the tick on, so a walk takes at most one
 *  step for each tick; a source that names no tick further on is refused
 *  (`PoolArithmeticRefused`). */
export async function amountInForExactOutput(
    start: PoolStart,
    ticks: TickSource,
    zeroForOne: boolean,
    amountOut: bigint,
): Promise<bigint | null> {
    const limit = zeroForOne ? MIN_SQRT_RATIO + 1n : MAX_SQRT_RATIO - 1n;
    refuseUnless(zeroForOne ? limit < start.sqrtPriceX96 : limit > start.sqrtPriceX96, "RATIO_CURRENT");
    let sqrtPriceX96 = start.sqrtPriceX96;
    let tick = start.tick;
    let liquidity = start.liquidity;
    let wanted = amountOut;
    let amountIn = 0n;
    while (wanted !== 0n && sqrtPriceX96 !== limit) {
        const sqrtPriceStartX96 = sqrtPriceX96;
        const tickStart = tick;
        let [tickNext, initialized] = await ticks.nextInitializedTickWithinOneWord(tick, zeroForOne, start.tickSpacing);
        if (tickNext < MIN_TICK) tickNext = MIN_TICK;
        else if (tickNext > MAX_TICK) tickNext = MAX_TICK;
        const sqrtPriceNextX96 = getSqrtRatioAtTick(tickNext);
        const target = (zeroForOne ? sqrtPriceNextX96 < limit : sqrtPriceNextX96 > limit) ? limit : sqrtPriceNextX96;
        const step = computeExactOutputStep(sqrtPriceX96, target, liquidity, wanted, start.feePips);
        sqrtPriceX96 = step.sqrtRatioNextX96;
        wanted -= step.amountOut;
        amountIn += step.amountIn + step.feeAmount;
        if (sqrtPriceX96 === sqrtPriceNextX96) {
            if (initialized) {
                const net = await ticks.liquidityNet(tickNext);
                liquidity += zeroForOne ? -net : net;
                refuseUnless(liquidity >= 0n, "LIQUIDITY_DELTA");
            }
            tick = zeroForOne ? tickNext - 1 : tickNext;
        } else if (sqrtPriceX96 !== sqrtPriceStartX96) {
            // Kept from `v3Swap`, which returns the tick it ends on. Here a
            // step that stops short of the next tick has met `amountOut`, so
            // the walk is over and the tick is not read again.
            tick = getTickAtSqrtRatio(sqrtPriceX96);
        }
        const ended = wanted === 0n || sqrtPriceX96 === limit;
        refuseUnless(ended || (zeroForOne ? tick < tickStart : tick > tickStart), "TICK_ORDER");
    }
    return wanted === 0n ? amountIn : null;
}
