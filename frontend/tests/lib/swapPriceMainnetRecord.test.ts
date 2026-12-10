/**
 * A page built from a deployment record in the mainnet deploy script's shape
 * (`scripts/deploy-mainnet.sh`: a coordinator, and no router, Permit2 or
 * quoter, which the coordinator states on the chain) gets a swap price in all three places the app asks for one: the
 * bond's margin before signing, a seller's listed price in the process token,
 * and the leg at signing.
 *
 * The chain is the SDK's captured mainnet state (`sdk/tests/fixtures/
 * uniswap-v3-pools.json`: every pool read at one block, beside QuoterV2's
 * answer there), served back with no network; the coordinator's own reads
 * are answered here.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { COORDINATOR, MAINNET_ROUTER, PERMIT2, MAINNET_SHAPED_RECORD } = vi.hoisted(() => {
const COORDINATOR = ("0x" + "c0".repeat(20)) as `0x${string}`;
const MAINNET_ROUTER = "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45" as `0x${string}`;
const PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3";

// The record the mainnet deploy script writes: Figaro's own contracts, and no
// outside contract.
const MAINNET_SHAPED_RECORD = {
    chainId: 1,
    figaroCore: "0x" + "01".repeat(20),
    attestationCoordinator: "0x" + "02".repeat(20),
    keyRegistry: "0x" + "03".repeat(20),
    membersRegistry: "0x" + "04".repeat(20),
    florinToken: "0x" + "05".repeat(20),
    daoTreasury: "0x" + "06".repeat(20),
    usageCounter: "0x" + "07".repeat(20),
    rpgfMinter: "0x" + "08".repeat(20),
    batchVerifier: "0x" + "09".repeat(20),
    programVKey: "0x" + "0a".repeat(32),
    witnessSwapAndCommitCoordinator: COORDINATOR,
    deploymentBlock: 1,
    releaseCommit: "0".repeat(40),
};
return { COORDINATOR, MAINNET_ROUTER, PERMIT2, MAINNET_SHAPED_RECORD };
});
vi.mock("@/lib/shared/chains", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/shared/chains")>()), pageRecord: () => MAINNET_SHAPED_RECORD }));

import type { PublicClient } from "viem";
import { quoteFundingInput, quoteFundingLeg, translateListedPrice } from "@/lib/composability/swapFunding";
import { _resetSwapVenueCache_TESTING_ONLY } from "@/lib/composability/swapVenue";

type Recorded = { blockNumber: { bigint: string }; cases: Array<Record<string, unknown>>; reads: Array<{ address: string; functionName: string; args: unknown[]; result: unknown }> };
const revive = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(revive);
    if (v && typeof v === "object") {
        if ("bigint" in v) return BigInt((v as { bigint: string }).bigint);
        return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, revive(x)]));
    }
    return v;
};
// Vitest cwd = frontend/; the fixture is the SDK's.
const mainnet = (JSON.parse(readFileSync(path.resolve(process.cwd(), "../sdk/tests/fixtures/uniswap-v3-pools.json"), "utf8")) as { mainnet: Recorded }).mainnet;
const block = BigInt(mainnet.blockNumber.bigint);
const captured = revive(mainnet.cases.find((c) => c.id === "mainnet-weth-in-usdc-out")) as {
    tokenIn: `0x${string}`; tokenOut: `0x${string}`; amountOut: bigint; perTier: Record<string, { quoter: bigint }>;
};
const QUOTER_ANSWER = captured.perTier["500"].quoter;
const answers = new Map(mainnet.reads.map((r) => [`${r.address}|${r.functionName}|${JSON.stringify(r.args)}`, revive(r.result)]));

const publicClient = {
    getBlockNumber: async () => block,
    readContract: async (p: { address: string; functionName: string; args?: unknown[]; blockNumber?: bigint }) => {
        if (p.address === COORDINATOR) {
            if (p.functionName === "router") return MAINNET_ROUTER;
            if (p.functionName === "permit2") return PERMIT2;
        }
        if (p.functionName === "decimals") return 6;
        if (p.functionName === "rateNumerator") throw new Error("execution reverted");
        // Every pool read names the captured block; a read that was not
        // captured fails as a read of the chain fails.
        const key = `${p.address.toLowerCase()}|${p.functionName}|${JSON.stringify(p.args ?? [])}`;
        // The venue's probe of the router (`factory()`) names no block.
        if (p.functionName === "factory" && p.blockNumber === undefined) return answers.get(key);
        if (p.blockNumber !== block || !answers.has(key)) throw new Error(`no answer for ${key} at ${p.blockNumber}`);
        return answers.get(key);
    },
} as unknown as PublicClient;

describe("a mainnet-shaped deployment record, with no quoter, gets a swap price", () => {
    beforeEach(() => _resetSwapVenueCache_TESTING_ONLY());

    it("for the bond's margin before signing, equal to QuoterV2's at the same block", async () => {
        const quote = await quoteFundingInput(publicClient, MAINNET_ROUTER, { inputToken: captured.tokenIn, currency: captured.tokenOut, bondAmount: captured.amountOut });
        expect(quote).toEqual({ venue: "uniswap-v3", slippageBps: 100, quotedInput: QUOTER_ANSWER });
    });

    it("for a seller's listed price in the process token", async () => {
        const translation = await translateListedPrice(publicClient, MAINNET_ROUTER, {
            denomination: captured.tokenIn,
            listedToken: captured.tokenOut,
            listedPrice: (captured.amountOut / 1_000_000n).toString(), // 6 decimals
        });
        expect(translation).toEqual({ listedAmount: captured.amountOut, amount: QUOTER_ANSWER, source: { venue: "uniswap-v3", router: MAINNET_ROUTER } });
    });

    it("for the leg at signing, through the router the coordinator states", async () => {
        const leg = await quoteFundingLeg({
            publicClient,
            chainId: 1,
            inputToken: captured.tokenIn,
            currency: captured.tokenOut,
            bondAmount: captured.amountOut,
            deadline: 9_999_999_999n,
            slippageBps: 0,
        });
        expect(leg).toMatchObject({ router: MAINNET_ROUTER, coordinator: COORDINATOR, permit2: PERMIT2, maxInput: QUOTER_ANSWER });
    });
});
