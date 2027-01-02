/**
 * The second step of getting a stake back, for an entry of the list of keys
 * (`useStakeClaim`) and for a member (`useWithdrawalStatus`): whether the
 * stake can be claimed is the chain's `withdrawable` answer alone, asked
 * again every five seconds. The release time is shown, and a failed read of
 * it withholds no claim the chain says is due.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { CONFIGURED_KEY_REGISTRY, CONFIGURED_MEMBERS_REGISTRY, MEMBER_WALLET } from "../support/writeSiteMock";

type Query = { status: "pending" | "error" | "success"; data?: unknown };
type Read = { address?: string; functionName: string; args?: readonly unknown[]; query?: { enabled?: boolean; refetchInterval?: number } };
const chain = vi.hoisted(() => {
    process.env.NEXT_PUBLIC_KEY_REGISTRY = "0x00000000000000000000000000000000000c1a01";
    process.env.NEXT_PUBLIC_MEMBERS_REGISTRY = "0x00000000000000000000000000000000000e3b01";
    return { answers: {} as Record<string, Query>, asked: [] as Read[] };
});
vi.mock("wagmi", async () => {
    const { wagmiMock, writeHooks } = await import("../support/wagmiMock");
    return wagmiMock({}, {
        ...writeHooks(() => async () => "0x"),
        useReadContract: (read: Read) => {
            chain.asked.push(read);
            return { ...(read.query?.enabled ? chain.answers[read.functionName] : { status: "pending" }), refetch: () => {} };
        },
    });
});

import { useStakeClaim } from "@/lib/registries/useWithdrawStake";
import { useWithdrawalStatus } from "@/lib/registries/useMembersRegistry";

const KEY = `0x${"a1".repeat(32)}` as const;
const success = (data: unknown): Query => ({ status: "success", data });
const releaseOf = (enabled = true) => renderHook(() => useStakeClaim({ kind: "clause", clauseKey: KEY }, enabled)).result.current.release;

beforeEach(() => {
    chain.asked = [];
    chain.answers = { releaseAt: success(1_800_000_000n), withdrawable: success(false), pendingDeposit: success(5n) };
});

describe("the claim of a stake the registry still holds", () => {
    it("is due when the chain says so, though the release time could not be read", () => {
        chain.answers = { ...chain.answers, releaseAt: { status: "error" }, withdrawable: success(true) };
        expect(releaseOf()).toEqual({ status: "present", value: { due: true, releaseAt: null } });
        const { result } = renderHook(() => useWithdrawalStatus(MEMBER_WALLET));
        expect(result.current.withdrawable).toEqual({ status: "present", value: true });
        expect(result.current.releaseAt).toEqual({ status: "failed" });
    });

    it("is not due, with its release time, while the wait runs", () => {
        expect(releaseOf()).toEqual({ status: "present", value: { due: false, releaseAt: 1_800_000_000n } });
    });

    it("is not known while the wait runs and the release time could not be read, or when the chain did not say whether it is due", () => {
        chain.answers.releaseAt = { status: "error" };
        expect(releaseOf()).toEqual({ status: "failed" });
        chain.answers = { releaseAt: success(1_800_000_000n), withdrawable: { status: "error" } };
        expect(releaseOf()).toEqual({ status: "failed" });
    });

    it("is not read while the entry is live", () => {
        expect(releaseOf(false)).toEqual({ status: "absent" });
        expect(chain.asked.every((read) => !read.query?.enabled)).toBe(true);
    });

    it("is asked of each registry under its own key, again every five seconds", () => {
        releaseOf();
        renderHook(() => useWithdrawalStatus(MEMBER_WALLET));
        const due = chain.asked.filter((read) => read.functionName === "withdrawable");
        expect(due.map((read) => [read.address, read.args?.at(-1), read.query?.refetchInterval])).toEqual([
            [CONFIGURED_KEY_REGISTRY, KEY, 5_000],
            [CONFIGURED_MEMBERS_REGISTRY, MEMBER_WALLET, 5_000],
        ]);
    });
});
