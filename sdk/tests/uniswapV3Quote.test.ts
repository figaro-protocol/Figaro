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
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
    getSqrtRatioAtTick,
    getTickAtSqrtRatio,
    MAX_SQRT_RATIO,
    MAX_TICK,
    MIN_SQRT_RATIO,
    MIN_TICK,
    quoteExactOutputFromPools,
    type UniswapV3ReadClient,
} from "../src/uniswap-v3/index.js";

type Address = `0x${string}`;

const revive = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(revive);
    if (v && typeof v === "object") {
        if ("bigint" in v) return BigInt((v as { bigint: string }).bigint);
        return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, revive(x)]));
    }
    return v;
};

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
const sepolia = revive(fixture.sepolia) as Recording;
const mainnet = revive(fixture.mainnet) as Recording;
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
