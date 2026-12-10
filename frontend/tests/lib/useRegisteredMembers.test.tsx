/**
 * The one reader of the member list, from the members registry's own logs:
 * the shared registry scan, the SDK's liveness fold, the lazy profile read
 * with its content retry, and the re-read when the tab regains focus. The
 * stand-ins are the node's log read and the IPFS transport; the retry
 * schedule is shortened to the next turn of the event loop.
 */
import { createHash } from "node:crypto";
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { encodeAbiParameters, encodeEventTopics } from "viem";
import { MEMBERS_REGISTRY_ABI } from "@figaro-protocol/sdk";

const net = vi.hoisted(() => ({
    logs: new Map<string, unknown[]>(),
    served: new Map<string, string>(),
    reads: [] as string[],
    registry: `0x${"11".repeat(20)}` as `0x${string}` | null,
}));

vi.mock("@/lib/core/eventCache", async () => ({
    ...(await import("../support/historyViewMock")).historyViewMock(),
    cachedGetContractEvents: async (_chainId: unknown, params: { eventName: string }) => {
        net.reads.push(params.eventName);
        return net.logs.get(params.eventName) ?? [];
    },
}));
vi.mock("@/lib/registries/contracts", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/contracts")>()),
    getMembersRegistry: () => net.registry,
}));
vi.mock("@/lib/shared/ipfsService", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/shared/ipfsService")>();
    return {
        ...actual,
        scheduleContentRetry: (timers: Set<ReturnType<typeof setTimeout>>, _attempt: number, retry: () => void) => {
            const timer = setTimeout(() => { timers.delete(timer); retry(); }, 0);
            timers.add(timer);
        },
        fetchCappedBinary: (url: string, options?: Parameters<typeof actual.fetchCappedBinary>[1]) =>
            actual.fetchCappedBinary(url, {
                ...options,
                fetch: async (u: string) => {
                    for (const [cid, body] of net.served) {
                        if (u.includes(cid)) return new Response(body, { status: 200 });
                    }
                    return new Response("", { status: 504 });
                },
            }),
    };
});

import { useRegisteredMembers } from "@/lib/registries/useRegisteredMembers";

/** The URI a member records for `body`; `serve` puts the bytes on the network. */
function uriOf(body: unknown, serve = true): string {
    const bytes = JSON.stringify(body);
    const cid = `f01551220${createHash("sha256").update(bytes).digest("hex")}`;
    if (serve) net.served.set(cid, bytes);
    return `ipfs://${cid}`;
}
function serve(body: unknown) {
    uriOf(body, true);
}

type EventName = "MemberRegistered" | "MemberProfileUpdated" | "MemberWithdrawalRequested";
function emit(eventName: EventName, member: string, blockNumber: bigint, metadataURI = "") {
    const topics = encodeEventTopics({
        abi: MEMBERS_REGISTRY_ABI,
        eventName,
        args: { member: member as `0x${string}` },
    } as Parameters<typeof encodeEventTopics>[0]);
    const data = eventName === "MemberWithdrawalRequested"
        ? encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [1n, 2n])
        : encodeAbiParameters([{ type: "string" }], [metadataURI]);
    net.logs.set(eventName, [...(net.logs.get(eventName) ?? []), { blockNumber, logIndex: 0, data, topics }]);
}

const STANDING = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const LEFT = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const RETURNED = "0x90F79bf6EB2c4f870365E785982E1f101E93b906";

describe("useRegisteredMembers — the one reader of the member list", () => {
    beforeEach(() => {
        net.logs.clear();
        net.served.clear();
        net.reads.length = 0;
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
    });

    it("surfaces from the live stake alone: a withdrawal request ends it, a later registration starts it again", async () => {
        emit("MemberRegistered", STANDING, 100n, uriOf({ name: "Standing" }));
        emit("MemberRegistered", LEFT, 110n, uriOf({ name: "Left" }));
        emit("MemberWithdrawalRequested", LEFT, 200n);
        emit("MemberRegistered", RETURNED, 120n, uriOf({ name: "Returned" }));
        emit("MemberWithdrawalRequested", RETURNED, 130n);
        emit("MemberRegistered", RETURNED, 140n, uriOf({ name: "Returned Again" }));

        const live = renderHook(() => useRegisteredMembers()).result;
        await waitFor(() => expect(live.current.read.status).toBe("present"));
        const rows = live.current.read.status === "present" ? live.current.read.value : [];
        expect(rows.map((r) => [r.address, r.stakeWithdrawn, r.blockNumber])).toEqual([[STANDING, false, 100n], [RETURNED, false, 140n]]);

        const archival = renderHook(() => useRegisteredMembers({ includeWithdrawn: true })).result;
        await waitFor(() => expect(archival.current.read.status).toBe("present"));
        const all = archival.current.read.status === "present" ? archival.current.read.value : [];
        expect(all.map((r) => [r.address, r.stakeWithdrawn])).toEqual([[STANDING, false], [LEFT, true], [RETURNED, false]]);
    });

    it("reads the profile a member's latest update points to", async () => {
        emit("MemberRegistered", STANDING, 100n, uriOf({ name: "First" }));
        emit("MemberProfileUpdated", STANDING, 200n, uriOf({ name: "Latest" }));

        const { result } = renderHook(() => useRegisteredMembers());
        await waitFor(() => expect(result.current.read.status === "present" && result.current.read.value[0].profile?.name).toBe("Latest"));
    });

    it("reads again a profile no gateway has served yet, and the member names itself once it is served", async () => {
        const later = { name: "Pinned Late" };
        emit("MemberRegistered", STANDING, 100n, uriOf(later, false));

        const { result } = renderHook(() => useRegisteredMembers());
        await waitFor(() => expect(result.current.read.status === "present" && !result.current.read.value[0].profilePending).toBe(true));
        const first = result.current.read.status === "present" ? result.current.read.value[0] : null;
        expect(first?.profile).toBeNull();

        serve(later);
        await waitFor(() => expect(result.current.read.status === "present" && result.current.read.value[0].profile?.name).toBe("Pinned Late"));
    });

    it("re-reads the registry when the tab regains focus", async () => {
        emit("MemberRegistered", STANDING, 100n, uriOf({ name: "Standing" }));
        const { result } = renderHook(() => useRegisteredMembers());
        await waitFor(() => expect(result.current.read.status).toBe("present"));

        emit("MemberRegistered", LEFT, 110n, uriOf({ name: "Newcomer" }));
        act(() => { window.dispatchEvent(new Event("focus")); });

        await waitFor(() => expect(result.current.read.status === "present" && result.current.read.value.map((r) => r.address)).toEqual([STANDING, LEFT]));
    });

    it("is absent when no members registry is configured, and reads nothing", async () => {
        net.registry = null;
        try {
            const { result } = renderHook(() => useRegisteredMembers());
            await waitFor(() => expect(result.current.read).toEqual({ status: "absent" }));
            expect(net.reads).toEqual([]);
        } finally {
            net.registry = `0x${"11".repeat(20)}`;
        }
    });
});
