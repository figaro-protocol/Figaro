/**
 * useRpgfRewards — the periods and the member gate are ONE network read in
 * the one read primitive: `present` with what the chain said, `absent` when a
 * read failed (never an empty period list a surface could take for "no
 * periods"), `pending` while in flight. RewardsView renders nothing on absent.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, renderHook, screen, waitFor } from "@testing-library/react";

const w = vi.hoisted(() => {
    process.env.NEXT_PUBLIC_CLAUSE_REGISTRY = "0x00000000000000000000000000000000000c1a01";
    process.env.NEXT_PUBLIC_MEMBERS_REGISTRY = "0x00000000000000000000000000000000000e3b01";
    process.env.NEXT_PUBLIC_PROCESS_REGISTRY = "0x00000000000000000000000000000000000a5501";
    return {
        address: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" as `0x${string}`,
        key: `0x${"ab".repeat(32)}` as `0x${string}`,
        key2: `0x${"cd".repeat(32)}` as `0x${string}`,
        fail: false,
        /** Two accruing keys in place of one. */
        twoKeys: false,
        /** The keys `claimed(period, kind, key)` answers true for. */
        claimedKeys: new Set<string>(),
        /** A per-key `claimed` read throws. */
        failClaimed: false,
        /** The `periodEnd` read throws, or never answers. */
        failPeriodEnd: false,
        holdPeriodEnd: false,
        /** The counter holds no period. */
        noPeriods: false,
        client: {} as Record<string, unknown>,
    };
});

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => w.address, client: () => w.client }, {
    useWriteContract: () => ({ writeContractAsync: vi.fn() }),
}));
vi.mock("@/lib/rewards/contracts", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/rewards/contracts")>()),
    getRpgfMinter: () => "0x00000000000000000000000000000000000f1001",
    getUsageCounter: () => "0x00000000000000000000000000000000000c0c01",
}));
vi.mock("@/lib/core/eventCache", () => ({
    cachedGetContractEvents: async (_client: unknown, _chainId: number, { eventName }: { eventName: string }) => {
        const keys = w.twoKeys ? [w.key, w.key2] : [w.key];
        if (eventName === "ProcessRegistered") return keys.map((k) => ({ args: { registeredBy: w.address, processDesignHash: k } }));
        if (eventName === "UsageRecorded") return keys.map((k) => ({ args: { processDesignHash: k, period: 0 } }));
        return [];
    },
}));
vi.mock("@/lib/shared/viewedWallet", () => ({ useViewedWallet: (connected: unknown) => connected }));
vi.mock("@/hooks/useTokenDecimals", async () => (await import("../support/tokenDecimalsMock")).tokenDecimalsMock(18));
vi.mock("@/hooks/useTokenBalance", () => ({ default: () => ({ read: { status: "pending" }, refetch: () => undefined }) }));

/** Period 0 runs from GENESIS for LENGTH seconds: it ends at
 *  2030-03-17T17:46:40Z, the chain's own seconds. */
const GENESIS = 1_899_990_000n;
const LENGTH = 10_000n;
const END_0 = GENESIS + LENGTH;

const READS: Record<string, unknown> = {
    periodCount: 256n,
    genesis: GENESIS,
    periodLength: LENGTH,
    ceiling: 10n ** 16n,
    openingCeiling: 10n ** 16n,
    scheduledPeriods: 18n,
    carry: 0n,
    finalizedThrough: 0n,
    maxRelease: 10n ** 25n,
    CEILING_STEP_DIVISOR: 2n,
    amountOf: 1000n,
    allocation: [1000n, 10n],
    minted: 0n,
    claimable: 5n,
    accrualOf: [1n, 3n, 10n],
    scoreOf: 10n,
    registered: true,
    balanceOf: 0n,
};

beforeEach(() => {
    w.twoKeys = false;
    w.claimedKeys = new Set();
    w.failClaimed = false;
    w.failPeriodEnd = false;
    w.holdPeriodEnd = false;
    w.noPeriods = false;
    w.client = {
        // The chain's clock: inside period 0 until a test moves it, and
        // before genesis when the counter holds no open period yet.
        getBlock: vi.fn(async () => ({ timestamp: w.noPeriods ? GENESIS - 1n : END_0 - 100n })),
        // The page waits on the chain's blocks for the open period's end.
        watchBlocks: vi.fn(() => () => undefined),
        readContract: vi.fn(async ({ functionName, args }: { functionName: string; args?: readonly unknown[] }) => {
            if (w.fail && functionName === "allocation") throw new Error("HTTP request failed");
            if (functionName === "periodEnd") {
                if (w.failPeriodEnd) throw new Error("HTTP request failed");
                if (w.holdPeriodEnd) return new Promise(() => undefined);
                return GENESIS + (BigInt(args![0] as number) + 1n) * LENGTH;
            }
            // Period 0 is closed on the counter's word in these reads.
            if (functionName === "periodClosed") return args?.[0] === 0;
            if (functionName === "claimed") {
                if (w.failClaimed) throw new Error("HTTP request failed");
                return w.claimedKeys.has(String(args?.[1]));
            }
            return READS[functionName];
        }),
    };
});

import { useRpgfRewards } from "@/lib/rewards/useRpgfRewards";
import { RewardsView } from "@/app/(app)/rewards/_components/RewardsView";

describe("useRpgfRewards — one NetworkRead", () => {
    it("a read the chain answers is present, with the periods and the member gate", async () => {
        w.fail = false;
        const { result } = renderHook(() => useRpgfRewards());
        await waitFor(() => expect(result.current.read.status).toBe("present"));
        const read = result.current.read;
        if (read.status !== "present") throw new Error("unreachable");
        expect(read.value.periods.map((p) => p.periodId)).toEqual([0]);
        expect(read.value.periods[0].myScore).toBe(10n);
        expect(read.value.memberLive).toBe(true);
    });

    it("reads claimed per process design, and a period is claimed once every accruing one is", async () => {
        w.fail = false;
        const { result } = renderHook(() => useRpgfRewards());
        await waitFor(() => expect(result.current.read.status).toBe("present"));
        expect(w.client.readContract as ReturnType<typeof vi.fn>).toHaveBeenCalledWith(
            expect.objectContaining({ functionName: "claimed", args: [0, w.key] }),
        );
        const read = result.current.read;
        if (read.status !== "present") throw new Error("unreachable");
        expect(read.value.periods[0].accruals[0].claimed).toBe(false);
        expect(read.value.periods[0].claimed).toBe(false);
    });

    it("a failed read is absent — never an empty period list", async () => {
        w.fail = true;
        const { result } = renderHook(() => useRpgfRewards());
        await waitFor(() => expect(result.current.read.status).toBe("absent"));
        expect(result.current).not.toHaveProperty("periods");
    });
});

describe("RewardsView — renders on the read's state", () => {
    it("absent: no loading line, no 'no periods' sentence, no period card", async () => {
        w.fail = true;
        render(<RewardsView />);
        await waitFor(() => expect((w.client.readContract as ReturnType<typeof vi.fn>)).toHaveBeenCalledWith(
            expect.objectContaining({ functionName: "allocation" }),
        ));
        await waitFor(() => expect(screen.queryByTestId("rewards-loading")).toBeNull());
        expect(screen.queryByTestId("rewards-no-periods")).toBeNull();
        expect(screen.queryByTestId("period-card-0")).toBeNull();
    });

    it("present: the period card", async () => {
        w.fail = false;
        render(<RewardsView />);
        expect(await screen.findByTestId("period-card-0")).toBeInTheDocument();
        expect(screen.getByTestId("period-claimable-0")).toBeInTheDocument();
    });

    it("some process designs claimed and others not: the period is claimable, with the unclaimed share", async () => {
        w.fail = false;
        w.twoKeys = true;
        w.claimedKeys = new Set([w.key]);
        render(<RewardsView />);
        expect(await screen.findByTestId("period-card-0")).toBeInTheDocument();
        expect(screen.getByTestId("period-claimable-0")).toBeInTheDocument();
        expect(screen.queryByTestId("period-claimed-0")).toBeNull();
    });

    it("every process design claimed: the period shows claimed and no claimable figure", async () => {
        w.fail = false;
        w.twoKeys = true;
        w.claimedKeys = new Set([w.key, w.key2]);
        render(<RewardsView />);
        expect(await screen.findByTestId("period-claimed-0")).toBeInTheDocument();
        expect(screen.queryByTestId("period-claimable-0")).toBeNull();
    });

    it("a failed per-process-design claimed read leaves the place empty", async () => {
        w.fail = false;
        w.failClaimed = true;
        render(<RewardsView />);
        await waitFor(() => expect((w.client.readContract as ReturnType<typeof vi.fn>)).toHaveBeenCalledWith(
            expect.objectContaining({ functionName: "claimed" }),
        ));
        await waitFor(() => expect(screen.queryByTestId("rewards-loading")).toBeNull());
        expect(screen.queryByTestId("period-card-0")).toBeNull();
        expect(screen.queryByTestId("period-claimed-0")).toBeNull();
    });
});

describe("the period's end, as the chain holds it", () => {
    it("present: the hook carries UsageCounter.periodEnd and the card shows it in UTC", async () => {
        const { result } = renderHook(() => useRpgfRewards());
        await waitFor(() => expect(result.current.read.status).toBe("present"));
        const read = result.current.read;
        if (read.status !== "present") throw new Error("unreachable");
        expect(read.value.periods[0].periodEnd).toEqual({ status: "present", value: END_0 });
        expect(w.client.readContract as ReturnType<typeof vi.fn>).toHaveBeenCalledWith(
            expect.objectContaining({ functionName: "periodEnd", args: [0] }),
        );
        render(<RewardsView />);
        const end = await screen.findByTestId("period-end-0");
        expect(end.textContent).toContain("2030");
        expect(end.textContent).toContain("UTC");
        // The period is closed on the chain's word (`periodClosed`), so the card says it ended.
        expect(end.textContent).toMatch(/^Ended/);
    });

    it("in flight: the loading line, and no end", async () => {
        w.holdPeriodEnd = true;
        render(<RewardsView />);
        expect(await screen.findByTestId("rewards-loading")).toBeInTheDocument();
        expect(screen.queryByTestId("period-end-0")).toBeNull();
    });

    it("failed: the card shows, and the end's place is empty", async () => {
        w.failPeriodEnd = true;
        const { result } = renderHook(() => useRpgfRewards());
        await waitFor(() => expect(result.current.read.status).toBe("present"));
        const read = result.current.read;
        if (read.status !== "present") throw new Error("unreachable");
        expect(read.value.periods[0].periodEnd).toEqual({ status: "absent" });
        render(<RewardsView />);
        expect(await screen.findByTestId("period-card-0")).toBeInTheDocument();
        expect(screen.queryByTestId("period-end-0")).toBeNull();
    });

    it("an open period reads again once the chain's latest block passes its end", async () => {
        // The counter says the period is open until the chain's clock reaches its end.
        let chainNow = END_0 - 1000n;
        w.client.getBlock = vi.fn(async () => ({ timestamp: chainNow }));
        const readContract = w.client.readContract as ReturnType<typeof vi.fn>;
        type ReadCall = { functionName: string; args?: readonly unknown[] };
        const answer = readContract.getMockImplementation() as (call: ReadCall) => Promise<unknown>;
        readContract.mockImplementation(async (call: ReadCall) =>
            call.functionName === "periodClosed" ? chainNow >= GENESIS + (BigInt(call.args![0] as number) + 1n) * LENGTH : answer(call));
        let onBlock: ((block: { timestamp: bigint }) => void) | undefined;
        w.client.watchBlocks = vi.fn((params: { onBlock: (block: { timestamp: bigint }) => void }) => {
            onBlock = params.onBlock;
            return () => { onBlock = undefined; };
        });
        const genesisReads = () => readContract.mock.calls.filter(([c]) => c.functionName === "genesis").length;

        const { result } = renderHook(() => useRpgfRewards());
        await waitFor(() => expect(result.current.read.status).toBe("present"));
        const first = result.current.read;
        if (first.status !== "present") throw new Error("unreachable");
        expect(first.value.periods.map((p) => p.periodClosed)).toEqual([false]);
        await waitFor(() => expect(onBlock).toBeDefined());
        const readsBefore = genesisReads();

        // A block before the end: no new read.
        act(() => onBlock!({ timestamp: chainNow }));
        expect(genesisReads()).toBe(readsBefore);

        // The chain's clock moves past the end: the page reads again, and the
        // new read says period 0 closed and period 1 is open.
        chainNow = END_0 + 1n;
        act(() => onBlock!({ timestamp: chainNow }));
        await waitFor(() => expect(genesisReads()).toBe(readsBefore + 1));
        await waitFor(() => {
            const read = result.current.read;
            expect(read.status === "present" && read.value.periods.map((p) => p.periodClosed)).toEqual([true, false]);
        });
    });

    it("the ceiling each period is allocated under: the present one, walked forward by the minter's rule", async () => {
        w.client.getBlock = vi.fn(async () => ({ timestamp: END_0 + 1n }));
        const { result } = renderHook(() => useRpgfRewards());
        await waitFor(() => expect(result.current.read.status).toBe("present"));
        const read = result.current.read;
        if (read.status !== "present") throw new Error("unreachable");
        // 1000 florin-wei over a score of 10 is a realized rate of 100, far
        // below half the ceiling: the next ceiling falls by half.
        expect(read.value.periods.map((p) => p.ceiling)).toEqual([
            { status: "present", value: 10n ** 16n },
            { status: "present", value: 5n * 10n ** 15n },
        ]);
        expect(read.value.periods[0].carry).toEqual({ status: "present", value: 0n });
        expect(read.value.minter).toEqual({ ceiling: 10n ** 16n, openingCeiling: 10n ** 16n, carry: 0n, finalizedThrough: 0, maxRelease: 10n ** 25n, scheduledPeriods: 18 });
        render(<RewardsView />);
        expect((await screen.findByTestId("minter-state")).textContent).toContain("10000 FLORIN per unit of score");
        expect((await screen.findByTestId("period-allocation-1")).textContent).toContain("ceiling 5000 FLORIN per unit of score");
    });

    it("resolved empty: no period, so no end is read or shown", async () => {
        w.noPeriods = true;
        render(<RewardsView />);
        expect(await screen.findByTestId("rewards-no-periods")).toBeInTheDocument();
        expect(screen.queryByTestId("period-end-0")).toBeNull();
        expect(w.client.readContract as ReturnType<typeof vi.fn>).not.toHaveBeenCalledWith(
            expect.objectContaining({ functionName: "periodEnd" }),
        );
    });
});
