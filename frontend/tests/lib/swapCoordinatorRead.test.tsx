/**
 * The swap composition is read from the coordinator. The page's deployment
 * record names the coordinator; the Permit2 the party approves and signs for
 * and the router its witness binds are what that coordinator answers
 * (`permit2()`, `router()`, immutable in `WitnessSwapAndCommitCoordinator`).
 * A deployment record names neither; an older record that still carries
 * `permit2` or `swapRouter` keys is never read for them. While the read is in flight or after
 * it failed, no swap is offered: no candidate, no approval read, no quote.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

const COORDINATOR = `0x${"c0".repeat(20)}` as `0x${string}`;
// What the coordinator states.
const COORD_PERMIT2 = `0x${"a2".repeat(20)}` as `0x${string}`;
const COORD_ROUTER = `0x${"d0".repeat(20)}` as `0x${string}`;
// What an older record's keys say: different, and never read.
const RECORD_PERMIT2 = `0x${"b2".repeat(20)}` as `0x${string}`;
const RECORD_ROUTER = `0x${"e0".repeat(20)}` as `0x${string}`;

const m = vi.hoisted(() => ({
    fails: false,
    asked: [] as { address: string; functionName: string }[],
    readConfigs: [] as { args?: unknown[]; query?: { enabled?: boolean } }[],
    venueRouters: [] as string[],
}));

vi.mock("@/lib/shared/chains", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/shared/chains")>();
    return {
        ...actual,
        pageRecord: () => ({
            ...(actual.pageRecord() ?? {}),
            witnessSwapAndCommitCoordinator: `0x${"c0".repeat(20)}`,
            permit2: `0x${"b2".repeat(20)}`,
            swapRouter: `0x${"e0".repeat(20)}`,
        }),
    };
});

const client = {
    chain: { id: 31337 },
    readContract: async ({ address, functionName }: { address: string; functionName: string }) => {
        m.asked.push({ address, functionName });
        if (m.fails) throw new Error("execution reverted");
        if (functionName === "permit2") return COORD_PERMIT2;
        if (functionName === "router") return COORD_ROUTER;
        throw new Error(`unexpected read ${functionName}`);
    },
};

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ client: () => client }, {
    useReadContract: (config: { args?: unknown[]; query?: { enabled?: boolean } }) => {
        m.readConfigs.push(config);
        return { data: undefined, isFetched: false, isRefetching: false, refetch: () => {} };
    },
    useWriteContract: () => ({ writeContract: () => {}, data: undefined, isPending: false, isError: false }),
    useWaitForTransactionReceipt: () => ({ data: undefined, isLoading: false, isSuccess: false, isError: false }),
}));

vi.mock("@/lib/composability/swapVenue", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/composability/swapVenue")>()),
    detectSwapVenue: async (_client: unknown, router: string) => {
        m.venueRouters.push(router.toLowerCase());
        return {
            kind: "mock",
            slippageBps: 0,
            quote: async () => ({ amountIn: 100n, route: () => "0x1234" }),
        };
    },
}));

import { useSwapFunding } from "@/lib/composability/useSwapFunding";
import { quoteFundingLeg } from "@/lib/composability/swapFunding";
import { _resetSwapComposition_TESTING_ONLY } from "@/lib/composability/useSwapComposition";
import type { PublicClient } from "viem";

const PARTY = `0x${"0a".repeat(20)}` as `0x${string}`;
const CURRENCY = `0x${"cc".repeat(20)}` as `0x${string}`;
const TOKEN = `0x${"1a".repeat(20)}` as `0x${string}`;

const renderFunding = () =>
    renderHook(() => useSwapFunding({ party: PARTY, currency: CURRENCY, acceptedTokens: [{ address: TOKEN, symbol: "AAA" }] }));

const leg = {
    publicClient: client as unknown as PublicClient,
    chainId: 31337,
    inputToken: TOKEN,
    currency: CURRENCY,
    bondAmount: 1_000n,
    deadline: 9_999_999_999n,
};

beforeEach(() => {
    m.fails = false;
    m.asked = [];
    m.readConfigs = [];
    m.venueRouters = [];
    _resetSwapComposition_TESTING_ONLY();
});

describe("the swap composition is the coordinator's own", () => {
    it("uses the router and the Permit2 the coordinator states, not the deployment record's", async () => {
        const { result } = renderFunding();
        await waitFor(() => expect(result.current.contractsRead.status).toBe("present"));
        expect(result.current.contracts?.router.toLowerCase()).toBe(COORD_ROUTER);
        expect(result.current.contracts?.permit2.toLowerCase()).toBe(COORD_PERMIT2);
        expect(result.current.contracts?.router.toLowerCase()).not.toBe(RECORD_ROUTER);
        // It asked the coordinator the record names.
        expect(m.asked.every((a) => a.address === COORDINATOR)).toBe(true);
        // The candidates are offered once the read is in.
        expect(result.current.candidates.map((t) => t.address)).toEqual([TOKEN]);
        // The approval is read against the coordinator's Permit2.
        const spenders = m.readConfigs.filter((c) => c.query?.enabled).map((c) => String(c.args?.[1]).toLowerCase());
        result.current.setFundingToken(TOKEN);
        await waitFor(() => expect(m.readConfigs.some((c) => c.query?.enabled)).toBe(true));
        const enabled = m.readConfigs.filter((c) => c.query?.enabled).map((c) => String(c.args?.[1]).toLowerCase());
        expect([...spenders, ...enabled].every((s) => s === COORD_PERMIT2)).toBe(true);
        expect(enabled).not.toContain(RECORD_PERMIT2);
    });

    it("binds the coordinator's router and Permit2 into the funding leg it quotes", async () => {
        const quote = await quoteFundingLeg(leg);
        expect(quote.router.toLowerCase()).toBe(COORD_ROUTER);
        expect(quote.permit2.toLowerCase()).toBe(COORD_PERMIT2);
        expect(quote.coordinator).toBe(COORDINATOR);
        expect(m.venueRouters).toEqual([COORD_ROUTER]);
    });
});

describe("while the coordinator's read is in flight or failed, no swap is offered", () => {
    it("offers no candidate and reads no approval when the coordinator does not answer", async () => {
        m.fails = true;
        const { result } = renderFunding();
        // In flight: nothing offered yet.
        expect(result.current.contracts).toBeNull();
        expect(result.current.candidates).toEqual([]);
        await waitFor(() => expect(result.current.contractsRead.status).toBe("failed"));
        expect(result.current.contracts).toBeNull();
        expect(result.current.candidates).toEqual([]);
        // No approval is read against any stored address.
        expect(m.readConfigs.every((c) => !c.query?.enabled)).toBe(true);
        expect(m.readConfigs.map((c) => String(c.args?.[1]).toLowerCase())).not.toContain(RECORD_PERMIT2);
    });

    it("quotes no funding leg when the coordinator does not answer", async () => {
        m.fails = true;
        await expect(quoteFundingLeg(leg)).rejects.toThrow();
        expect(m.venueRouters).toEqual([]);
    });
});
