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
 *  not captured, fails as a read of the chain fails. */
function replay(r: Recording) {
    const answers = new Map(r.reads.map((x) => [`${x.address}|${x.functionName}|${JSON.stringify(x.args)}`, x.result]));
    const served: string[] = [];
    let blockReads = 0;
    const client = {
        getBlockNumber: async () => { blockReads += 1; return r.blockNumber; },
        readContract: async (p: { address: string; functionName: string; args?: unknown[]; blockNumber?: bigint }) => {
            if (p.blockNumber !== r.blockNumber) throw new Error(`${p.functionName} read at block ${p.blockNumber}, not ${r.blockNumber}`);
            const key = `${p.address.toLowerCase()}|${p.functionName}|${JSON.stringify(p.args ?? [])}`;
            if (!answers.has(key)) throw new Error(`uncaptured read ${key}`);
            served.push(p.functionName);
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
