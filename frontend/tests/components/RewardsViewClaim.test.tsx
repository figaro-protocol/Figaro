/**
 * RewardsView — the florin claim path at /rewards. A closed, unclaimed period
 * with a claimable share offers "Claim my share", which claims that period
 * (`useRpgfRewards.claim(periodId)`, whose write `contractWriteSites.test.tsx`
 * pins) and stands at "Claiming…" while the claim is in flight; a refused
 * claim shows its reason. The claim is held while nothing is claimable or the
 * wallet holds no live member stake (the minter's gate), and the page says
 * why for the latter. A claimed period offers no claim.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { RpgfPeriodState, RpgfRewardsState } from "@/lib/rewards/useRpgfRewards";

const WALLET = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" as const;
const DESIGN = `0x${"ab".repeat(32)}` as const;

const m = vi.hoisted(() => {
    const m = {
        rewards: undefined as unknown,
        claim: (async () => undefined) as (periodId: number) => Promise<unknown>,
        /** Each call the page's public client was asked to estimate. */
        estimated: [] as Array<{ functionName: string; args: unknown[] }>,
        // The page's public client, one object as wagmi's is: it prices the claim at 80,000 gas at 1 gwei.
        client: {
            chain: { id: 31337 },
            estimateContractGas: (config: { functionName: string; args: unknown[] }) => {
                m.estimated.push(config);
                return Promise.resolve(80_000n);
            },
            getGasPrice: () => Promise.resolve(1_000_000_000n),
        },
    };
    return m;
});
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => WALLET, client: () => m.client }));
vi.mock("@/lib/shared/viewedWallet", () => ({ useViewedWallet: (connected: unknown) => connected }));
vi.mock("@/lib/rewards/useRpgfRewards", () => ({ useRpgfRewards: () => m.rewards }));
vi.mock("@/lib/core/useTokenDecimals", async () => (await import("../support/tokenDecimalsMock")).tokenDecimalsMock(18));
vi.mock("@/lib/core/useTokenBalance", () => ({ default: () => ({ read: { status: "present", value: 0n }, refetch: () => {} }) }));

import { RewardsView } from "@/app/(app)/rewards/_components/RewardsView";

const MINTER = { reserve: 6n * 10n ** 26n, divisor: 32n, released: 1000n, finalizedThrough: 4 };

function period(overrides: Partial<RpgfPeriodState> = {}): RpgfPeriodState {
    return {
        periodId: 3, minted: 0n, periodClosed: true, totalTally: 10n,
        periodEnd: { status: "present", value: 1_900_000_000n },
        finalized: true, allocation: 1000n, released: { status: "present", value: 1000n },
        accruals: [{ processDesignHash: DESIGN, label: "0xabababab", tally: 3n, claimed: false }],
        myTally: 3n, claimable: 5n * 10n ** 18n, claimed: false,
        ...overrides,
    };
}

function showing(periods: RpgfPeriodState[], memberLive: boolean | null = true, seller: RpgfRewardsState["seller"] = null) {
    m.rewards = {
        available: true, account: WALLET,
        read: { status: "present", value: { periods, memberLive, genesis: 0n, minter: MINTER, seller } },
        claim: (periodId: number) => m.claim(periodId),
        // The claim's call as the hook builds it (`tests/lib/contractWriteSites.test.tsx` holds the hook).
        claimCall: (periodId: number) => ({ address: "0x00000000000000000000000000000000000000f1", abi: [], functionName: "claim", args: [periodId, [DESIGN]], account: WALLET }),
        refresh: () => {},
    };
}

beforeEach(() => {
    m.claim = vi.fn(async () => `0x${"77".repeat(32)}`);
    m.estimated = [];
    showing([period()]);
});

describe("RewardsView — the claim", () => {
    it("claims the closed period's share by its id, and shows Claiming… while the claim is in flight", async () => {
        let settle: (v: unknown) => void = () => {};
        m.claim = vi.fn(() => new Promise((r) => { settle = r; }));
        render(<RewardsView />);
        expect(screen.getByTestId("period-claimable-3").textContent).toBe("Claimable: 5 FLORIN");
        fireEvent.click(screen.getByTestId("claim-3"));
        expect(m.claim).toHaveBeenCalledWith(3);
        expect(screen.getByTestId("claim-3").textContent).toBe("Claiming…");
        expect((screen.getByTestId("claim-3") as HTMLButtonElement).disabled).toBe(true);
        await act(async () => { settle(`0x${"77".repeat(32)}`); });
        expect(screen.getByTestId("claim-3").textContent).toBe("Claim my share");
        expect(screen.queryByTestId("rewards-error")).toBeNull();
    });

    it("prices the exact claim before it is sent: the gas cost line beside the button", async () => {
        render(<RewardsView />);
        // 80,000 gas at 1 gwei: 0.00008 tokens of the native token.
        expect((await screen.findByTestId("claim-gas-cost-3-figure")).textContent).toBe("0.00008");
        expect(m.estimated.at(-1)).toMatchObject({ functionName: "claim", args: [3, [DESIGN]] });
        expect(m.claim).not.toHaveBeenCalled();
    });

    it("prices no claim the page holds: nothing claimable, or no live member stake", async () => {
        showing([period({ claimable: 0n })]);
        const { unmount } = render(<RewardsView />);
        await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
        expect(screen.queryByTestId("claim-gas-cost-3")).toBeNull();
        unmount();
        showing([period()], false);
        render(<RewardsView />);
        await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
        expect(screen.queryByTestId("claim-gas-cost-3")).toBeNull();
        expect(m.estimated).toEqual([]);
    });

    it("a refused claim shows its reason", async () => {
        m.claim = vi.fn(async () => { throw new Error("NothingToClaim"); });
        render(<RewardsView />);
        await act(async () => { fireEvent.click(screen.getByTestId("claim-3")); });
        expect(screen.getByTestId("rewards-error").textContent).toBe("NothingToClaim");
    });

    it("holds the claim while nothing is claimable", () => {
        showing([period({ claimable: 0n })]);
        render(<RewardsView />);
        expect((screen.getByTestId("claim-3") as HTMLButtonElement).disabled).toBe(true);
    });

    it("holds the claim, and says why, while the wallet holds no live member stake", () => {
        showing([period()], false);
        render(<RewardsView />);
        expect((screen.getByTestId("claim-3") as HTMLButtonElement).disabled).toBe(true);
        expect(screen.getByTestId("member-stake-note-3").textContent).toMatch(/A claim needs a live member stake/);
    });

    it("offers no claim for a claimed period, nor for one still accruing", () => {
        showing([period({ claimed: true, claimable: 0n }), period({ periodId: 4, periodClosed: false })]);
        render(<RewardsView />);
        expect(screen.queryByTestId("claim-3")).toBeNull();
        expect(screen.getByTestId("period-claimed-3")).toBeTruthy();
        expect(screen.queryByTestId("claim-4")).toBeNull();
    });
});

describe("RewardsView — the wallet as a seller", () => {
    const P1 = `0x${"01".repeat(32)}` as const;
    const P2 = `0x${"02".repeat(32)}` as const;
    const P3 = `0x${"03".repeat(32)}` as const;

    it("says when its sales count, and each resolved sale not yet counted, read from the chain", () => {
        showing([period()], true, {
            status: "present",
            value: {
                liveSince: 1_900_000_000n, seasoning: 7_776_000n, countableAt: 1_907_776_000n, seasoned: false,
                uncounted: [
                    { processId: P1, processDesignHash: DESIGN, state: "deferred", deferral: { seller: WALLET, reason: "seller-not-seasoned", countableAt: 1_907_776_000n } },
                    { processId: P2, processDesignHash: null, state: "unattributed" },
                    { processId: P3, processDesignHash: DESIGN, state: "too-late" },
                ],
            },
        });
        render(<RewardsView />);
        expect(screen.getByTestId("seller-seasoning").textContent).toMatch(/Your sales count from .*2030.* UTC, once your member stake has stood the seasoning time/);
        expect(screen.getByTestId(`seller-uncounted-${P1}`).textContent).toMatch(/not yet countable, until .*2030/);
        expect(screen.getByTestId(`seller-uncounted-${P2}`).textContent).toMatch(/waits for its first order to name its process design/);
        expect(screen.getByTestId(`seller-uncounted-${P3}`).textContent).toMatch(/its period has closed/);
    });

    it("a seller read that failed leaves its place empty", () => {
        showing([period()], true, { status: "absent" });
        render(<RewardsView />);
        expect(screen.queryByTestId("seller-seasoning")).toBeNull();
    });
});
