/**
 * The swap composition is read from the coordinator. The page's deployment
 * record names the coordinator; the Permit2 the party approves and signs for
 * and the router its witness binds are what that coordinator answers
 * (`permit2()`, `router()`, immutable in `WitnessSwapAndCommitCoordinator`).
 * A deployment record names neither; an older record that still carries
 * `permit2` or `swapRouter` keys is never read for them. While the read is in flight or after
 * it failed, no swap is offered: no candidate, no approval read, no quote.
 *
 * A party may name another coordinator in its own browser
 * (`writeSwapCoordinatorSetting`). Its funding leg is then built against that
 * one, with the router that one states, and its `swapAndCommit` goes there.
 * The page approves the party's token to the Permit2 the coordinator names,
 * so a named coordinator must name the Permit2 the record's coordinator
 * states, read from it; one that names another is refused, and no approval
 * is read against its Permit2. A named coordinator whose router answers as no
 * known venue gives no swap.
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
// A second coordinator a party names in its own browser: the record
// coordinator's Permit2, and a router of its own.
const SECOND = `0x${"c1".repeat(20)}` as `0x${string}`;
const SECOND_ROUTER = `0x${"d1".repeat(20)}` as `0x${string}`;
// A third whose router answers as no known venue.
const NO_VENUE = `0x${"c2".repeat(20)}` as `0x${string}`;
const NO_VENUE_ROUTER = `0x${"dd".repeat(20)}` as `0x${string}`;
// A fourth that names a Permit2 of its own: the approval would go to it.
const FAKE = `0x${"c3".repeat(20)}` as `0x${string}`;
const FAKE_PERMIT2 = `0x${"f2".repeat(20)}` as `0x${string}`;
const STATED: Record<string, { permit2: `0x${string}`; router: `0x${string}` }> = {
    [COORDINATOR]: { permit2: COORD_PERMIT2, router: COORD_ROUTER },
    [SECOND]: { permit2: COORD_PERMIT2, router: SECOND_ROUTER },
    [NO_VENUE]: { permit2: COORD_PERMIT2, router: NO_VENUE_ROUTER },
    [FAKE]: { permit2: FAKE_PERMIT2, router: SECOND_ROUTER },
};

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
        const stated = STATED[address.toLowerCase()];
        if (!stated) throw new Error("execution reverted");
        if (functionName === "permit2") return stated.permit2;
        if (functionName === "router") return stated.router;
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
        if (router.toLowerCase() === `0x${"dd".repeat(20)}`) return null;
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
import { writeSwapCoordinatorSetting } from "@/lib/composability/swapCoordinatorSetting";
import { swapAndCommitCall } from "@/lib/composability/useSwapAndCommitActions";
import type { Commitment } from "@figaro-protocol/sdk";
import type { PublicClient } from "viem";

const PARTY = `0x${"0a".repeat(20)}` as `0x${string}`;
const BOND_TOKEN = `0x${"cc".repeat(20)}` as `0x${string}`;
const TOKEN = `0x${"1a".repeat(20)}` as `0x${string}`;

const renderFunding = () =>
    renderHook(() => useSwapFunding({ party: PARTY, currency: BOND_TOKEN, acceptedTokens: [{ address: TOKEN, symbol: "AAA" }] }));

const leg = {
    publicClient: client as unknown as PublicClient,
    chainId: 31337,
    inputToken: TOKEN,
    currency: BOND_TOKEN,
    bondAmount: 1_000n,
    deadline: 9_999_999_999n,
};

beforeEach(() => {
    m.fails = false;
    m.asked = [];
    m.readConfigs = [];
    m.venueRouters = [];
    window.localStorage.clear();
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

describe("a coordinator the party names in its own browser", () => {
    const commitment = {} as Commitment;

    it("builds the funding leg against the named coordinator, with the router it states and the record coordinator's Permit2", async () => {
        expect(writeSwapCoordinatorSetting(SECOND)).toBe(true);
        const quote = await quoteFundingLeg(leg);
        expect(quote.coordinator).toBe(SECOND);
        expect(quote.permit2.toLowerCase()).toBe(COORD_PERMIT2);
        expect(quote.router.toLowerCase()).toBe(SECOND_ROUTER);
        expect(m.venueRouters).toEqual([SECOND_ROUTER]);
        // The record's coordinator is asked its Permit2 alone, to hold the
        // named one's against it.
        expect(m.asked.filter((a) => a.address !== SECOND)).toEqual([{ address: COORDINATOR, functionName: "permit2" }, { address: COORDINATOR, functionName: "router" }]);
        // The broadcast goes to the named coordinator.
        expect(swapAndCommitCall(commitment, "0x", "0x")?.address).toBe(SECOND);
    });

    it("reads the named coordinator's Permit2 for the funding surface", async () => {
        writeSwapCoordinatorSetting(SECOND);
        const { result } = renderFunding();
        await waitFor(() => expect(result.current.contractsRead.status).toBe("present"));
        expect(result.current.contracts?.coordinator).toBe(SECOND);
        expect(result.current.contracts?.permit2.toLowerCase()).toBe(COORD_PERMIT2);
        expect(result.current.contracts?.router.toLowerCase()).toBe(SECOND_ROUTER);
    });

    it("refuses a named coordinator whose router answers as no known venue, and uses no other in its place", async () => {
        writeSwapCoordinatorSetting(NO_VENUE);
        await expect(quoteFundingLeg(leg)).rejects.toThrow(/no price/);
        expect(m.venueRouters).toEqual([NO_VENUE_ROUTER]);
        expect(m.asked.every((a) => a.address === NO_VENUE || a.address === COORDINATOR)).toBe(true);
    });

    it("refuses a named coordinator whose Permit2 is not the record coordinator's: no swap, no quote, and no approval read against its Permit2", async () => {
        writeSwapCoordinatorSetting(FAKE);
        await expect(quoteFundingLeg(leg)).rejects.toThrow(/as its Permit2, not 0xa2a2/i);
        expect(m.venueRouters).toEqual([]);
        const { result } = renderFunding();
        await waitFor(() => expect(result.current.contractsRead.status).toBe("failed"));
        expect(result.current.contracts).toBeNull();
        expect(result.current.candidates).toEqual([]);
        result.current.setFundingToken(TOKEN);
        expect(m.readConfigs.every((c) => !c.query?.enabled)).toBe(true);
        expect(m.readConfigs.map((c) => String(c.args?.[1]).toLowerCase())).not.toContain(FAKE_PERMIT2);
    });

    it("uses the deployment record's coordinator again once the setting is cleared", async () => {
        writeSwapCoordinatorSetting(SECOND);
        writeSwapCoordinatorSetting(null);
        const quote = await quoteFundingLeg(leg);
        expect(quote.coordinator).toBe(COORDINATOR);
        expect(swapAndCommitCall(commitment, "0x", "0x")?.address).toBe(COORDINATOR);
    });
});
