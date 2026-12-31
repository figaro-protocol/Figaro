/**
 * The input an exact-output swap takes, computed from the pool
 * (`quoteExactOutputFromPools`, `@figaro-protocol/sdk/uniswap-v3`), against
 * QuoterV2's answer at the same block.
 *
 * The fixture (`fixtures/uniswap-v3-pools.json`) holds every read the
 * computation made on Sepolia and on mainnet through a public endpoint, at one
 * block per chain, and QuoterV2's `quoteExactOutputSingle` at that block for
 * each tier. Here those reads are served back by a client that answers only a
 * read naming that block, so no test reads a network.
 *
 * The recorded pools do not have every shape a pool can have, so the later
 * blocks use made-up pools (a real fee and its spacing, positions on its
 * ticks). Their expected figures are not this code's answers: they come from
 * the constant-liquidity formulas of one range, written out below.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
    amountInForExactOutput,
    computeExactOutputStep,
    getSqrtRatioAtTick,
    getTickAtSqrtRatio,
    MAX_SQRT_RATIO,
    MAX_TICK,
    MIN_SQRT_RATIO,
    MIN_TICK,
    PoolArithmeticRefused,
    quoteExactOutputFromPools,
    type PoolStart,
    type TickSource,
    type UniswapV3ReadClient,
} from "../src/uniswap-v3/index.js";
import { reviveBigints } from "../../test/fixtures/reviveBigints.js";

type Address = `0x${string}`;

interface Case {
    id: string;
    tokenIn: Address;
    tokenOut: Address;
    amountOut: bigint;
    readCap: number;
    feeTiers?: number[];
    perTier: Record<string, { quoter: bigint | null; quoterTicksCrossed: number | null }>;
}
interface Recording {
    blockNumber: bigint;
    router: Address;
    cases: Case[];
    reads: Array<{ address: string; functionName: string; args: unknown[]; result: unknown }>;
}

const fixture = JSON.parse(readFileSync(path.resolve(__dirname, "fixtures/uniswap-v3-pools.json"), "utf8")) as { sepolia: unknown; mainnet: unknown };
const sepolia = reviveBigints(fixture.sepolia) as Recording;
const mainnet = reviveBigints(fixture.mainnet) as Recording;
const caseOf = (r: Recording, id: string) => r.cases.find((c) => c.id === id)!;

/** Serves the captured reads. A read that names another block, or that was
 *  not captured, fails as a read of the chain fails. `served` counts a read
 *  when it is asked, answered or not, so "was not read" can fail. */
function replay(r: Recording) {
    const answers = new Map(r.reads.map((x) => [`${x.address}|${x.functionName}|${JSON.stringify(x.args)}`, x.result]));
    const served: string[] = [];
    let blockReads = 0;
    const client = {
        getBlockNumber: async () => { blockReads += 1; return r.blockNumber; },
        readContract: async (p: { address: string; functionName: string; args?: unknown[]; blockNumber?: bigint }) => {
            if (p.blockNumber !== r.blockNumber) throw new Error(`${p.functionName} read at block ${p.blockNumber}, not ${r.blockNumber}`);
            const key = `${p.address.toLowerCase()}|${p.functionName}|${JSON.stringify(p.args ?? [])}`;
            served.push(p.functionName);
            if (!answers.has(key)) throw new Error(`uncaptured read ${key}`);
            return answers.get(key);
        },
    } as unknown as UniswapV3ReadClient;
    return { client, served, blockReads: () => blockReads };
}

const run = (r: Recording, c: Case, over: { feeTiers?: number[]; readCap?: number } = {}) => {
    const { client, served, blockReads } = replay(r);
    const quote = quoteExactOutputFromPools(client, {
        router: r.router,
        tokenIn: c.tokenIn,
        tokenOut: c.tokenOut,
        amountOut: c.amountOut,
        readCap: over.readCap ?? c.readCap,
        feeTiers: over.feeTiers ?? c.feeTiers,
    });
    return { quote, served, blockReads };
};

describe("the tick arithmetic (v3-sdk TickMath)", () => {
    it("holds its bounds and inverts at the ends and in between", () => {
        expect(getSqrtRatioAtTick(MIN_TICK)).toBe(MIN_SQRT_RATIO);
        expect(getSqrtRatioAtTick(MAX_TICK)).toBe(MAX_SQRT_RATIO);
        expect(getTickAtSqrtRatio(MIN_SQRT_RATIO)).toBe(MIN_TICK);
        expect(getTickAtSqrtRatio(MAX_SQRT_RATIO - 1n)).toBe(MAX_TICK - 1);
        for (const tick of [-200_000, -1, 0, 1, 168_737, 203_487]) {
            const ratio = getSqrtRatioAtTick(tick);
            expect(getTickAtSqrtRatio(ratio)).toBe(tick);
            expect(getTickAtSqrtRatio(ratio - 1n)).toBe(tick - 1);
        }
    });
});

describe("quoteExactOutputFromPools equals QuoterV2 at the same block", () => {
    for (const [chain, r, id] of [
        ["Sepolia", sepolia, "weth-in-usdc-out"],
        ["Sepolia", sepolia, "usdc-in-weth-out"],
        ["mainnet", mainnet, "mainnet-weth-in-usdc-out"],
    ] as const) {
        const c = caseOf(r, id);
        for (const [fee, { quoter, quoterTicksCrossed }] of Object.entries(c.perTier)) {
            it(`${chain} ${id}, tier ${fee} (${quoterTicksCrossed} initialized ticks crossed)`, async () => {
                expect(quoter).not.toBeNull();
                const { quote } = run(r, c, { feeTiers: [Number(fee)] });
                expect((await quote)?.amountIn).toBe(quoter);
            });
        }
    }

    it("crosses many initialized ticks in one case: the walk is exercised, not one range", () => {
        const crossed = [sepolia, mainnet].flatMap((r) => r.cases.flatMap((c) => Object.values(c.perTier).map((t) => t.quoterTicksCrossed ?? 0)));
        expect(Math.max(...crossed)).toBeGreaterThan(50);
    });

    it("takes the cheapest tier, and every read names the one block read once", async () => {
        const c = caseOf(sepolia, "weth-in-usdc-out");
        const { quote, served, blockReads } = run(sepolia, c);
        const answer = await quote;
        const cheapest = Object.entries(c.perTier).reduce((a, b) => (b[1].quoter! < a[1].quoter! ? b : a));
        expect(answer).toMatchObject({ fee: Number(cheapest[0]), amountIn: cheapest[1].quoter, blockNumber: sepolia.blockNumber });
        expect(blockReads()).toBe(1);
        // Each listed tier is confirmed on the factory before it is used.
        expect(served.filter((f) => f === "feeAmountTickSpacing")).toHaveLength(4);
    });
});

describe("quoteExactOutputFromPools gives no answer, never an error", () => {
    it("when no pool exists for the pair at any tier", async () => {
        const c = caseOf(sepolia, "no-pool");
        expect(Object.values(c.perTier).every((t) => t.quoter === null)).toBe(true);
        const { quote, served } = run(sepolia, c);
        expect(await quote).toBeNull();
        expect(served).not.toContain("slot0");
    });

    it("when the only pool was never given a price (sqrtPriceX96 = 0)", async () => {
        const c = caseOf(sepolia, "never-priced");
        const { quote, served } = run(sepolia, c);
        expect(await quote).toBeNull();
        expect(served).toContain("slot0");
        expect(served).not.toContain("tickBitmap");
    });

    it("when the pool's liquidity runs out before the amount is met", async () => {
        const c = caseOf(sepolia, "liquidity-exhausted");
        expect(c.perTier["10000"].quoter).toBeNull();
        const { quote, served } = run(sepolia, c);
        expect(await quote).toBeNull();
        // The walk ran to the end of the price range, under the read cap.
        const walked = served.filter((f) => f === "tickBitmap" || f === "ticks").length;
        expect(walked).toBeGreaterThan(0);
        expect(walked).toBeLessThan(c.readCap);
    });

    it("when the read cap is reached, and it reads no further", async () => {
        const c = caseOf(sepolia, "weth-in-usdc-out");
        expect(c.perTier["100"].quoter).not.toBeNull();
        const { quote, served } = run(sepolia, c, { feeTiers: [100], readCap: 10 });
        expect(await quote).toBeNull();
        expect(served.filter((f) => f === "tickBitmap" || f === "ticks")).toHaveLength(10);
    });

    it("when a read fails, or the router names no factory", async () => {
        const c = caseOf(sepolia, "weth-in-usdc-out");
        const failing = { getBlockNumber: async () => sepolia.blockNumber, readContract: async () => { throw new Error("endpoint down"); } } as unknown as UniswapV3ReadClient;
        await expect(quoteExactOutputFromPools(failing, { router: sepolia.router, tokenIn: c.tokenIn, tokenOut: c.tokenOut, amountOut: c.amountOut, readCap: 256 })).resolves.toBeNull();
        const { client } = replay(sepolia);
        await expect(quoteExactOutputFromPools(client, { router: c.tokenIn, tokenIn: c.tokenIn, tokenOut: c.tokenOut, amountOut: c.amountOut, readCap: 256 })).resolves.toBeNull();
    });
});

describe("quoteExactOutputFromPools — the edges of each check", () => {
    const c = caseOf(sepolia, "weth-in-usdc-out");
    const tiers = Object.entries(c.perTier).map(([fee, t]) => ({ fee: Number(fee), quoter: t.quoter! })).sort((a, b) => (a.quoter < b.quoter ? -1 : 1));
    const cheapest = tiers[0]!;
    const dearest = tiers[tiers.length - 1]!;

    /** The replay client, which also keeps every read asked of it, answered or
     *  not, and answers a read `over` names with `over`'s value. */
    function asking(r: Recording, over: (p: { address: string; functionName: string; args?: unknown[] }) => unknown = () => undefined) {
        const { client: inner, blockReads } = replay(r);
        const asked: string[] = [];
        const client = {
            getBlockNumber: inner.getBlockNumber,
            readContract: async (p: { address: string; functionName: string; args?: unknown[]; blockNumber?: bigint }) => {
                asked.push(`${p.address.toLowerCase()}|${p.functionName}|${JSON.stringify(p.args ?? [])}`);
                const forced = over(p);
                if (forced !== undefined) return forced;
                return (inner.readContract as unknown as (q: typeof p) => Promise<unknown>)(p);
            },
        } as unknown as UniswapV3ReadClient;
        return { client, asked, blockReads };
    }
    const quoteOf = (client: UniswapV3ReadClient, k: Case, over: Partial<{ feeTiers: number[]; readCap: number; amountOut: bigint; tokenOut: Address }> = {}) =>
        quoteExactOutputFromPools(client, {
            router: sepolia.router, tokenIn: k.tokenIn, tokenOut: over.tokenOut ?? k.tokenOut,
            amountOut: over.amountOut ?? k.amountOut, readCap: over.readCap ?? k.readCap, feeTiers: over.feeTiers ?? k.feeTiers,
        });

    it("takes the cheapest tier wherever it stands in the list", async () => {
        expect(cheapest.quoter).toBeLessThan(dearest.quoter);
        for (const feeTiers of [[cheapest.fee, dearest.fee], [dearest.fee, cheapest.fee]]) {
            expect(await quoteOf(replay(sepolia).client, c, { feeTiers })).toMatchObject({ fee: cheapest.fee, amountIn: cheapest.quoter });
        }
    });

    it("of two tiers that ask the same input, takes the first listed", async () => {
        for (const feeTiers of [[cheapest.fee, dearest.fee], [dearest.fee, cheapest.fee]]) {
            expect(await quoteOf(replay(sepolia).client, c, { feeTiers, amountOut: 0n })).toMatchObject({ fee: feeTiers[0], amountIn: 0n });
        }
    });

    it("a tier that gives no answer does not take the other tiers' answers with it", async () => {
        const capped = await quoteOf(replay(sepolia).client, c, { feeTiers: [100], readCap: 10 });
        expect(capped).toBeNull();
        const { client } = asking(sepolia, (p) => {
            if (p.functionName === "feeAmountTickSpacing" && p.args?.[0] === 100) throw new Error("endpoint down");
            return undefined;
        });
        const answer = await quoteOf(client, c);
        expect(answer).not.toBeNull();
        expect(answer!.fee).not.toBe(100);
    });

    it("reads each word of the bitmap and each tick once", async () => {
        const { client, asked } = asking(sepolia);
        expect(await quoteOf(client, c, { feeTiers: [100] })).not.toBeNull();
        const walked = asked.filter((k) => k.includes("|tickBitmap|") || k.includes("|ticks|"));
        expect(walked.length).toBeGreaterThan(10);
        expect(new Set(walked).size).toBe(walked.length);
    });

    it("asks nothing of the chain for one token on both sides, in any case, or for a negative amount", async () => {
        for (const over of [{ tokenOut: c.tokenIn }, { tokenOut: c.tokenIn.toLowerCase() as Address }, { tokenOut: c.tokenIn.toUpperCase().replace("0X", "0x") as Address }, { amountOut: -1n }]) {
            const { client, asked, blockReads } = asking(sepolia);
            expect(await quoteOf(client, c, over)).toBeNull();
            expect(blockReads()).toBe(0);
            expect(asked).toEqual([]);
        }
    });

    it("asks nothing of a pool the factory does not name", async () => {
        const { client, asked } = asking(sepolia);
        expect(await quoteOf(client, caseOf(sepolia, "no-pool"))).toBeNull();
        expect(asked.filter((k) => k.includes("|slot0|") || k.includes("|liquidity|"))).toEqual([]);
    });

    it("asks nothing of a pool whose tier the factory does not enable, at a spacing of zero or below it", async () => {
        for (const spacing of [0, -1]) {
            const { client, asked } = asking(sepolia, (p) => (p.functionName === "feeAmountTickSpacing" ? spacing : undefined));
            expect(await quoteOf(client, c)).toBeNull();
            expect(asked.filter((k) => k.includes("|getPool|"))).toHaveLength(4);
            expect(asked.filter((k) => k.includes("|slot0|") || k.includes("|liquidity|"))).toEqual([]);
        }
    });

    it("asks no word of the bitmap of a pool that was never given a price", async () => {
        const { client, asked } = asking(sepolia);
        expect(await quoteOf(client, caseOf(sepolia, "never-priced"))).toBeNull();
        expect(asked.some((k) => k.includes("|slot0|"))).toBe(true);
        expect(asked.filter((k) => k.includes("|tickBitmap|") || k.includes("|ticks|"))).toEqual([]);
    });
});

// Made-up pools and the figures a single range of liquidity gives.

const ONE_X96 = 2n ** 96n;
/** More steps than any walk here takes: the widest, a fee 3000 pool from
 *  price 1 to an end of the range, takes about 60. */
const STEP_BOUND = 2_000;

interface Position { lower: number; upper: number; liquidity: bigint }

/** A pool priced `above` units over tick `tick`'s square-root price. Its walk
 *  is called directly, and its tick source throws past `STEP_BOUND`: a walk
 *  that never ends only ever awaits settled promises, which no timer stops. */
function madeUpPool(feePips: number, tickSpacing: number, tick: number, above: bigint, positions: Position[]) {
    const nets = new Map<number, bigint>();
    for (const p of positions) {
        nets.set(p.lower, (nets.get(p.lower) ?? 0n) + p.liquidity);
        nets.set(p.upper, (nets.get(p.upper) ?? 0n) - p.liquidity);
    }
    const sqrtPriceX96 = getSqrtRatioAtTick(tick) + above;
    const liquidity = positions.filter((p) => p.lower <= tick && tick < p.upper).reduce((sum, p) => sum + p.liquidity, 0n);
    const start: PoolStart = { sqrtPriceX96, tick, liquidity, tickSpacing, feePips };
    const walk = (zeroForOne: boolean, amountOut: bigint, from: Partial<PoolStart> = {}) => {
        let steps = 0;
        const source: TickSource = {
            async nextInitializedTickWithinOneWord(at, lte) {
                if (++steps > STEP_BOUND) throw new Error("the walk does not end");
                const first = Math.floor(at / tickSpacing) + (lte ? 0 : 1);
                const word = Math.floor(first / 256);
                const found = [...nets.keys()]
                    .map((t) => t / tickSpacing)
                    .filter((t) => Math.floor(t / 256) === word && (lte ? t <= first : t >= first))
                    .sort((a, b) => (lte ? b - a : a - b))[0];
                return [(found ?? word * 256 + (lte ? 0 : 255)) * tickSpacing, found !== undefined];
            },
            liquidityNet: async (t) => nets.get(t)!,
        };
        return amountInForExactOutput({ ...start, ...from }, source, zeroForOne, amountOut);
    };
    return { start, walk };
}

/** The widest position a spacing allows. */
const fullRange = (tickSpacing: number, liquidity: bigint): Position => {
    const upper = Math.floor(MAX_TICK / tickSpacing) * tickSpacing;
    return { lower: -upper, upper, liquidity };
};

const divUp = (n: bigint, d: bigint) => (n + d - 1n) / d;
/** The fee is taken on top of the input, rounded up. */
const withFee = (input: bigint, feePips: number) => input + divUp(input * BigInt(feePips), 1_000_000n - BigInt(feePips));

/** The input, before the fee, that buys `out` from one range of liquidity L at
 *  square-root price X/2^96, as one exact fraction rounded up once. Token0 in:
 *  the price falls by out/L and costs L·Δ(1/√P). Token1 in: 1/√P falls by
 *  out/L and costs L·Δ√P. */
const rangeInput = (zeroForOne: boolean, x: bigint, liquidity: bigint, out: bigint) =>
    zeroForOne
        ? divUp(out * liquidity * ONE_X96 * ONE_X96, x * (x * liquidity - out * ONE_X96))
        : divUp(out * liquidity * x * x, ONE_X96 * (liquidity * ONE_X96 - out * x));

/** What `rangeInput` leaves out, all of it against the buyer: the pool's price
 *  ends on a whole unit of X (one unit of it costs `priceUnit`), and each of
 *  the walk's steps, three at most here, rounds its input and its fee up and
 *  its output down, so one unit of output may be bought again. */
function roundingBound(zeroForOne: boolean, x: bigint, liquidity: bigint, out: bigint): bigint {
    const outputUnit = rangeInput(zeroForOne, x, liquidity, out + 1n) - rangeInput(zeroForOne, x, liquidity, out) + 1n;
    const xEnd = zeroForOne ? x - divUp(out * ONE_X96, liquidity) : 0n;
    const priceUnit = zeroForOne ? divUp(liquidity * ONE_X96, (xEnd - 1n) * xEnd) : divUp(liquidity, ONE_X96);
    return priceUnit + 3n * (2n + outputUnit);
}

/** The least one range asks for `out` with the fee, and the most the walk's
 *  rounding can add to it. */
function oneRangeAsks(pool: PoolStart, zeroForOne: boolean, out: bigint): [least: bigint, most: bigint] {
    const { sqrtPriceX96: x, liquidity, feePips } = pool;
    const least = withFee(rangeInput(zeroForOne, x, liquidity, out), feePips);
    // The fee adds at most its own share to the bound: under 1.02 times.
    return [least, least + (roundingBound(zeroForOne, x, liquidity, out) * 102n) / 100n];
}

describe("a range wider than a doubling of the square-root price", () => {
    const wide = (tick: number) => madeUpPool(3000, 60, tick, 9n, [fullRange(60, 10n ** 21n)]);

    it.each([
        ["1% of its token1, token0 in", 13_900, true, 20036394509020603113n],
        ["55% of its token1, token0 in", 13_900, true, 1102001697996133171255n],
        ["1% of its token0, token1 in", 1_400, false, 9323970830724858146n],
        ["55% of its token0, token1 in", 1_400, false, 512818395689867198066n],
    ] as const)("asks what one range asks: %s", async (_name, tick, zeroForOne, out) => {
        const { start, walk } = wide(tick);
        const [least, most] = oneRangeAsks(start, zeroForOne, out);
        const answer = await walk(zeroForOne, out);
        expect(answer).toBeGreaterThanOrEqual(least);
        expect(answer).toBeLessThanOrEqual(most);
    });
});

describe("a very cheap token in a full-range pool", () => {
    const x = getSqrtRatioAtTick(-207_300) + 9n;

    it.each([
        ["token1 in", false, 3n * 10n ** 26n, 10n ** 29n],
        ["token1 in, a larger amount", false, 3n * 10n ** 26n, 10n ** 30n],
        ["token1 in, where a step of the price is worth more than a unit of output", false, 3n * 10n ** 26n, 10n ** 28n],
        ["token0 in", true, (x * 95n) / 100n, 3741956200047813725n],
    ] as const)("asks what one range asks: %s", async (_name, zeroForOne, liquidity, out) => {
        const { start, walk } = madeUpPool(3000, 60, -207_300, 9n, [fullRange(60, liquidity)]);
        const [least, most] = oneRangeAsks(start, zeroForOne, out);
        const answer = await walk(zeroForOne, out);
        expect(answer).toBeGreaterThanOrEqual(least);
        expect(answer).toBeLessThanOrEqual(most);
    });
});

describe("a walk that runs out of liquidity", () => {
    it.each([
        ["upward", 3000, 60, false],
        ["upward", 10_000, 200, false],
        ["downward", 3000, 60, true],
    ] as const)("ends with no answer %s, fee %i", async (_name, fee, spacing, zeroForOne) => {
        const { walk } = madeUpPool(fee, spacing, 0, 0n, [fullRange(spacing, 10n ** 18n)]);
        await expect(walk(zeroForOne, 10n ** 40n)).resolves.toBeNull();
    });
});

describe("an amount in a pool so deep that the price moves by one unit", () => {
    it("pays for a whole unit of the price, and buys no more than was asked", async () => {
        const liquidity = 10n ** 33n;
        const { walk } = madeUpPool(100, 1, 0, 0n, [{ lower: -10, upper: 10, liquidity }]);
        // From price 1 the price falls one unit of X, which costs L/(2^96 - 1) of token0.
        await expect(walk(true, 1n)).resolves.toBe(withFee(divUp(liquidity, ONE_X96 - 1n), 100));
    });

    it("is not charged a unit more where the unit's cost divides exactly", async () => {
        const liquidity = 2n ** 113n;
        const { walk } = madeUpPool(100, 1, MIN_TICK, 0n, [fullRange(1, liquidity)]);
        // At the lowest price one unit of X costs L/2^96 = 2^17 of token1, exactly.
        await expect(walk(false, 1n, { sqrtPriceX96: MIN_SQRT_RATIO + 1n })).resolves.toBe(withFee(liquidity / ONE_X96, 100));
    });

    it("asks 3 for one unit at price 1: an input of 2 and a fee of 1", async () => {
        const { start, walk } = madeUpPool(100, 1, 0, 0n, [fullRange(1, 10n ** 21n)]);
        expect(getSqrtRatioAtTick(0)).toBe(ONE_X96);
        const expected = withFee(rangeInput(true, ONE_X96, start.liquidity, 1n), 100);
        expect(expected).toBe(3n);
        await expect(walk(true, 1n)).resolves.toBe(expected);
    });
});

describe("a pool with a stretch that holds no liquidity", () => {
    it("is walked across it to the position beyond", async () => {
        const liquidity = 10n ** 21n;
        const { start, walk } = madeUpPool(100, 1, -150, 3n, [
            { lower: -200, upper: -100, liquidity },
            { lower: 100, upper: 200, liquidity },
        ]);
        const [a, b, c] = [start.sqrtPriceX96, getSqrtRatioAtTick(-100), getSqrtRatioAtTick(100)];
        const out = 5n * 10n ** 18n;
        // All the token0 of the first position, then the rest from the second.
        const first = (liquidity * ONE_X96 * (b - a)) / (a * b);
        expect(out).toBeGreaterThan(first);
        const least = withFee(divUp(liquidity * (b - a), ONE_X96), 100) + withFee(rangeInput(false, c, liquidity, out - first), 100);
        const answer = await walk(false, out);
        expect(answer).not.toBeNull();
        // Two ranges, each rounding its input, its fee and its output by a unit.
        expect(answer! - least).toBeGreaterThanOrEqual(0n);
        expect(answer! - least).toBeLessThanOrEqual(6n);
    });
});

describe("an amount at the edge of what a range holds", () => {
    const liquidity = 10n ** 16n;
    const { start, walk } = madeUpPool(3000, 60, -200_010, 3n, [{ lower: -200_040, upper: -199_980, liquidity }, fullRange(60, 1n)]);
    const [x, lower] = [start.sqrtPriceX96, getSqrtRatioAtTick(-200_040)];
    // Below the position, one unit of liquidity holds less than one unit of token1.
    const held = ((liquidity + 1n) * (x - lower)) / ONE_X96;

    it("asks the whole way to the next tick for exactly what it holds", async () => {
        const cost = divUp((liquidity + 1n) * ONE_X96 * (x - lower), x * lower);
        await expect(walk(true, held)).resolves.toBe(withFee(cost, 3000));
    });

    it("gives no answer for one unit more than the pool holds", async () => {
        await expect(walk(true, held + 1n)).resolves.toBeNull();
    });
});

describe("a bitmap word with all 256 ticks initialized", () => {
    it("is read, and the quote comes from the range above its top tick", async () => {
        const c = caseOf(sepolia, "weth-in-usdc-out");
        const [token0, token1] = [c.tokenIn, c.tokenOut].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1)) as [Address, Address];
        const [x, liquidity, out] = [getSqrtRatioAtTick(255) + 10n ** 20n, 10n ** 18n, 10n ** 9n];
        const read = (functionName: string, result: unknown, args: unknown[] = []) => ({ address: sepolia.router.toLowerCase(), functionName, args, result });
        const { client } = replay({
            ...sepolia,
            reads: [
                read("factory", sepolia.router),
                read("feeAmountTickSpacing", 1, [100]),
                read("getPool", sepolia.router, [token0, token1, 100]),
                read("slot0", [x, 255]),
                read("liquidity", liquidity),
                read("tickBitmap", 2n ** 256n - 1n, [0]),
            ],
        });
        const quote = await quoteExactOutputFromPools(client, { router: sepolia.router, tokenIn: token0, tokenOut: token1, amountOut: out, readCap: 2, feeTiers: [100] });
        // One step inside one range: the price falls out/L, rounded up to a unit of X.
        const next = x - divUp(out * ONE_X96, liquidity);
        expect(next).toBeGreaterThan(getSqrtRatioAtTick(255));
        expect(quote?.amountIn).toBe(withFee(divUp(liquidity * ONE_X96 * (x - next), x * next), 100));
    });
});

describe("a pool at an end of the price range", () => {
    it.each([
        ["at the lowest price, token0 in", MIN_SQRT_RATIO, true, 1n],
        ["one unit above it, token0 in", MIN_SQRT_RATIO + 1n, true, 1n],
        ["one unit below the highest price, token1 in", MAX_SQRT_RATIO - 1n, false, 0n],
        ["at the highest price, token1 in", MAX_SQRT_RATIO, false, 0n],
    ] as const)("is refused %s", async (_name, sqrtPriceX96, zeroForOne, out) => {
        const { walk } = madeUpPool(100, 1, 0, 0n, [fullRange(1, 2n ** 113n)]);
        await expect(walk(zeroForOne, out, { sqrtPriceX96 })).rejects.toThrow(PoolArithmeticRefused);
    });
});

describe("the exported functions, called directly", () => {
    it.each([MIN_TICK - 1, MAX_TICK + 1, 1.5])("getSqrtRatioAtTick refuses the tick %s", (tick) => {
        expect(() => getSqrtRatioAtTick(tick)).toThrow(PoolArithmeticRefused);
    });

    it.each([MIN_SQRT_RATIO - 1n, MAX_SQRT_RATIO, MAX_SQRT_RATIO + 1n])("getTickAtSqrtRatio refuses the price %s", (price) => {
        expect(() => getTickAtSqrtRatio(price)).toThrow(PoolArithmeticRefused);
    });

    it.each([
        ["just below a tick's price", (): bigint => getSqrtRatioAtTick(-17_459) - 1n, -17_460],
        ["inside a tick", (): bigint => 4509449700137274327753651301n, -57_326],
    ] as const)("getTickAtSqrtRatio gives the greatest tick at or under a price %s", (_name, price, tick) => {
        const p = price();
        expect(getSqrtRatioAtTick(tick)).toBeLessThanOrEqual(p);
        expect(getSqrtRatioAtTick(tick + 1)).toBeGreaterThan(p);
        expect(getTickAtSqrtRatio(p)).toBe(tick);
    });

    it("computeExactOutputStep moves nothing when nothing is wanted", () => {
        const [from, to] = [getSqrtRatioAtTick(0), getSqrtRatioAtTick(60)];
        expect(computeExactOutputStep(from, to, 10n ** 18n, 0n, 3000)).toEqual({ sqrtRatioNextX96: from, amountIn: 0n, amountOut: 0n, feeAmount: 0n });
    });

    it("amountInForExactOutput refuses ticks that take away more liquidity than there is", async () => {
        const { walk } = madeUpPool(3000, 60, 0, 0n, [{ lower: -60, upper: 60, liquidity: 10n ** 18n }]);
        await expect(walk(false, 10n ** 18n, { liquidity: 1n })).rejects.toThrow(PoolArithmeticRefused);
    });
});

describe("a tick source that names no tick further on", () => {
    it("the refusal is a class the package exports, so a caller can tell it from another error", () => {
        expect(PoolArithmeticRefused).toBeTypeOf("function");
    });

    it.each([["upward", false, 0], ["downward", true, 60]] as const)("ends the walk %s with the package's own refusal", async (_name, zeroForOne, named) => {
        const { start } = madeUpPool(3000, 60, 0, 0n, []);
        let asked = 0;
        const stuck: TickSource = {
            async nextInitializedTickWithinOneWord() {
                if (++asked > 5) throw new Error("the walk does not end");
                return [named, false];
            },
            liquidityNet: async () => 0n,
        };
        await expect(amountInForExactOutput(start, stuck, zeroForOne, 1n)).rejects.toThrow(PoolArithmeticRefused);
    });
});
