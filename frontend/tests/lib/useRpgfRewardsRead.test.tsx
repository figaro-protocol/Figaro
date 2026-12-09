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
    process.env.NEXT_PUBLIC_MEMBERS_REGISTRY = "0x00000000000000000000000000000000000e3b01";
    process.env.NEXT_PUBLIC_KEY_REGISTRY = "0x00000000000000000000000000000000000a5501";
    return {
        address: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" as `0x${string}`,
        key: `0x${"ab".repeat(32)}` as `0x${string}`,
        key2: `0x${"cd".repeat(32)}` as `0x${string}`,
        fail: false,
        /** Two accruing keys in place of one. */
        twoKeys: false,
        /** The keys `claimed(period, design)` answers true for. */
        claimedKeys: new Set<string>(),
        /** A per-key `claimed` read throws. */
        failClaimed: false,
        /** The `periodEnd` read throws, or never answers. */
        failPeriodEnd: false,
        holdPeriodEnd: false,
        /** The counter holds no period. */
        noPeriods: false,
        /** Period 0 finalized on the minter, its release in `PeriodFinalized`. */
        finalizedOne: false,
        /** The `PeriodFinalized` read throws. */
        failFinalizedEvent: false,
        client: {} as Record<string, unknown>,
        /** The wallet library's client, when a test sets one apart from the
         *  scan client; unset, the two are one client. */
        walletClient: null as Record<string, unknown> | null,
    };
});

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => w.address, client: () => w.walletClient ?? w.client }, {
    useWriteContract: () => ({ writeContractAsync: vi.fn() }),
}));
vi.mock("@/lib/rewards/contracts", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/rewards/contracts")>()),
    getRpgfMinter: () => "0x00000000000000000000000000000000000f1001",
    getUsageCounter: () => "0x00000000000000000000000000000000000c0c01",
}));
vi.mock("@/lib/core/eventCache", async () => ({
    ...(await import("../support/historyViewMock")).historyViewMock(() => w.client),
    scanClient: () => w.client,
    cachedGetContractEvents: async (_chainId: number, { eventName }: { eventName: string }) => {
        const keys = w.twoKeys ? [w.key, w.key2] : [w.key];
        // The list's entries of the process design kind, keccak256("figaro:process-design").
        if (eventName === "Registered") return keys.map((k) => ({ args: { kind: "0xe1e691c201cae3f35548b0c75c754b477c10410859b8ac3e7aba2cb16327d617", registeredBy: w.address, key: k } }));
        if (eventName === "UsageRecorded") {
            const periods = w.finalizedOne ? [0, 1] : [0];
            return periods.flatMap((period) => keys.map((k) => ({ args: { processDesignHash: k, period } })));
        }
        if (eventName === "PeriodFinalized") {
            if (w.failFinalizedEvent) throw new Error("HTTP request failed");
            return w.finalizedOne ? [{ args: { periodId: 0, alloc: RELEASE_0, totalTally: 40n, released: RELEASE_0 } }] : [];
        }
        return [];
    },
}));
vi.mock("@/lib/shared/viewedWallet", () => ({ useViewedWallet: (connected: unknown) => connected }));
vi.mock("@/lib/core/useTokenDecimals", async () => (await import("../support/tokenDecimalsMock")).tokenDecimalsMock(18));
vi.mock("@/lib/core/useTokenBalance", () => ({ default: () => ({ read: { status: "pending" }, refetch: () => undefined }) }));

/** Period 0 runs from GENESIS for LENGTH seconds: it ends at
 *  2030-03-17T17:46:40Z, the chain's own seconds. */
const GENESIS = 1_899_990_000n;
const LENGTH = 10_000n;
const END_0 = GENESIS + LENGTH;
/** The designers' reserve, and the rule: each half-year with a counted use
 *  releases a thirty-second of what is left, shared by tally. */
const RESERVE = 6n * 10n ** 26n;
const RELEASE_0 = RESERVE / 32n;
const RELEASE_1 = (RESERVE - RELEASE_0) / 32n;

const READS: Record<string, unknown> = {
    periodCount: 256n,
    genesis: GENESIS,
    periodLength: LENGTH,
    reserve: 6n * 10n ** 26n,
    divisor: 32n,
    released: 0n,
    finalizedThrough: 0n,
    allocation: [1000n, 10n],
    minted: 0n,
    claimable: 5n,
    tallyOf: 10n,
    registered: true,
    balanceOf: 0n,
};

beforeEach(() => {
    w.walletClient = null;
    w.twoKeys = false;
    w.claimedKeys = new Set();
    w.failClaimed = false;
    w.failPeriodEnd = false;
    w.holdPeriodEnd = false;
    w.noPeriods = false;
    w.finalizedOne = false;
    w.failFinalizedEvent = false;
    w.client = {
        // The chain's clock: inside period 0 until a test moves it, and
        // before genesis when the counter holds no open period yet.
        getBlock: vi.fn(async () => ({ timestamp: w.noPeriods ? GENESIS - 1n : END_0 - 100n })),
        // The page waits on the chain's blocks for the open period's end.
        watchBlocks: vi.fn(() => () => undefined),
        readContract: vi.fn(async ({ functionName, args }: { functionName: string; args?: readonly unknown[] }) => {
            if (w.fail && functionName === "allocation") throw new Error("HTTP request failed");
            if (w.finalizedOne) {
                // Period 0 is finalized: released through it a thirty-second
                // of the reserve, its tally 40 across all process designs, 10
                // of them this wallet's, so its share is 10/40 of the release.
                // Period 1 is open: allocated now, a thirty-second of what is
                // left, over a tally of 8.
                if (functionName === "finalizedThrough") return 1n;
                if (functionName === "released") return RELEASE_0;
                if (functionName === "allocation") return args?.[0] === 0 ? [RELEASE_0, 40n] : [RELEASE_1, 8n];
                if (functionName === "claimable") return args?.[0] === 0 ? (RELEASE_0 * 10n) / 40n : 0n;
            }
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
        expect(read.value.periods[0].myTally).toBe(10n);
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

    it("a failed read is failed — never an empty period list", async () => {
        w.fail = true;
        const { result } = renderHook(() => useRpgfRewards());
        await waitFor(() => expect(result.current.read.status).toBe("failed"));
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
        expect(read.value.periods[0].periodEnd).toEqual({ status: "failed" });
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

    it("the clock reads the scan client's blocks, never the wallet's; a clock that cannot read leaves the read failed until a block is read again", async () => {
        // The wallet library's client is another client, with blocks of its own.
        const walletWatch = vi.fn(() => () => undefined);
        w.walletClient = { ...w.client, watchBlocks: walletWatch };
        let onBlock: ((block: { timestamp: bigint }) => void) | undefined;
        let onError: ((err: Error) => void) | undefined;
        w.client.watchBlocks = vi.fn((params: { onBlock: (block: { timestamp: bigint }) => void; onError: (err: Error) => void }) => {
            onBlock = params.onBlock;
            onError = params.onError;
            return () => { onBlock = undefined; onError = undefined; };
        });
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        // Period 0 is open: the clock waits on its end.
        const readContract = w.client.readContract as ReturnType<typeof vi.fn>;
        type ReadCall = { functionName: string; args?: readonly unknown[] };
        const answer = readContract.getMockImplementation() as (call: ReadCall) => Promise<unknown>;
        readContract.mockImplementation(async (call: ReadCall) => (call.functionName === "periodClosed" ? false : answer(call)));
        const genesisReads = () => readContract.mock.calls.filter(([c]) => c.functionName === "genesis").length;

        const { result } = renderHook(() => useRpgfRewards());
        await waitFor(() => expect(result.current.read.status).toBe("present"));
        await waitFor(() => expect(onError).toBeDefined());
        expect(walletWatch).not.toHaveBeenCalled();
        const readsBefore = genesisReads();

        // The block poll reaches no answer: the page cannot tell whether the
        // period closed, so the read is failed, and nothing stands in for it.
        act(() => onError!(new Error("HTTP request failed")));
        expect(result.current.read).toEqual({ status: "failed" });

        // A block is read again, still before the end: the page reads again.
        act(() => onBlock!({ timestamp: END_0 - 50n }));
        await waitFor(() => expect(genesisReads()).toBe(readsBefore + 1));
        await waitFor(() => expect(result.current.read.status).toBe("present"));
    });

    it("the sum released through each period: the minter's present sum, walked forward by its rule", async () => {
        w.client.getBlock = vi.fn(async () => ({ timestamp: END_0 + 1n }));
        const { result } = renderHook(() => useRpgfRewards());
        await waitFor(() => expect(result.current.read.status).toBe("present"));
        const read = result.current.read;
        if (read.status !== "present") throw new Error("unreachable");
        // Each period counted use (a total tally of 10): period 0 releases a
        // thirty-second of the 600M reserve, period 1 a thirty-second of what is left.
        const reserve = 6n * 10n ** 26n;
        const first = reserve / 32n;
        expect(read.value.periods.map((p) => p.released)).toEqual([
            { status: "present", value: first },
            { status: "present", value: first + (reserve - first) / 32n },
        ]);
        expect(read.value.minter).toEqual({ reserve, divisor: 32n, released: 0n, finalizedThrough: 0 });
        render(<RewardsView />);
        expect((await screen.findByTestId("minter-state")).textContent).toContain("releases 1/32");
        expect((await screen.findByTestId("period-allocation-0")).textContent).toContain("released through it 18750000 FLORIN");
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

    it("a finalized period: the release its PeriodFinalized event holds, its allocation and the wallet's share, as the rule gives them", async () => {
        w.finalizedOne = true;
        w.client.getBlock = vi.fn(async () => ({ timestamp: END_0 + 1n }));
        const { result } = renderHook(() => useRpgfRewards());
        await waitFor(() => expect(result.current.read.status).toBe("present"));
        const read = result.current.read;
        if (read.status !== "present") throw new Error("unreachable");
        const [p0, p1] = read.value.periods;
        // 600M / 32 = 18,750,000 florins released through period 0; the
        // wallet's 10 of 40 counts claim a quarter of it, 4,687,500.
        expect(p0).toMatchObject({ finalized: true, allocation: RELEASE_0, totalTally: 40n, claimable: 4_687_500n * 10n ** 18n });
        expect(p0.released).toEqual({ status: "present", value: 18_750_000n * 10n ** 18n });
        // Period 1, open, walked by the rule from the minter's present sum:
        // 18,750,000 + (600M - 18,750,000) / 32 = 36,914,062.5 florins.
        expect(p1).toMatchObject({ finalized: false, allocation: RELEASE_1, totalTally: 8n });
        expect(p1.released).toEqual({ status: "present", value: 36_914_062_500_000_000_000_000_000n });
        render(<RewardsView />);
        expect((await screen.findByTestId("period-allocation-0")).textContent).toBe("Allocated: 18750000 FLORIN · released through it 18750000 FLORIN");
        expect(screen.getByTestId("period-claimable-0").textContent).toBe("Claimable: 4687500 FLORIN");
        expect(screen.getByTestId("period-allocation-1").textContent).toContain("released through it 36914062.5 FLORIN");
    });

    it("a finalized period whose PeriodFinalized read failed: its release is failed, never 0", async () => {
        w.finalizedOne = true;
        w.failFinalizedEvent = true;
        w.client.getBlock = vi.fn(async () => ({ timestamp: END_0 + 1n }));
        const { result } = renderHook(() => useRpgfRewards());
        await waitFor(() => expect(result.current.read.status).toBe("present"));
        const read = result.current.read;
        if (read.status !== "present") throw new Error("unreachable");
        expect(read.value.periods[0].released).toEqual({ status: "failed" });
        render(<RewardsView />);
        expect((await screen.findByTestId("period-allocation-0")).textContent).toBe("Allocated: 18750000 FLORIN");
    });
});
