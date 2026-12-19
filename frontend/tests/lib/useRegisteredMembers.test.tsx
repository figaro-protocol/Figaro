/**
 * The one reader of the member list, from the members registry's own logs:
 * the shared registry scan, the SDK's liveness fold, the lazy profile read
 * with its content retry, and the re-read when the tab regains focus. The
 * stand-ins are the node's log read and the IPFS transport; the retry
 * schedule is shortened to the next turn of the event loop.
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const deployment = vi.hoisted(() => ({ members: true }));

vi.mock("@/lib/core/eventCache", async () => ({
    ...(await import("../support/historyViewMock")).historyViewMock(),
    ...(await import("../support/registryNet")).logReads(),
}));
vi.mock("@/lib/registries/contracts", async (importOriginal) => {
    const { MEMBERS_REGISTRY, registryContracts } = await import("../support/registryNet");
    return {
        ...registryContracts(await importOriginal<typeof import("@/lib/registries/contracts")>()),
        getMembersRegistry: () => (deployment.members ? MEMBERS_REGISTRY : null),
    };
});
vi.mock("@/lib/shared/ipfsService", async (importOriginal) => {
    const { pinnedDocuments } = await import("../support/registryNet");
    return {
        ...pinnedDocuments(await importOriginal<typeof import("@/lib/shared/ipfsService")>(), 504),
        scheduleContentRetry: (timers: Set<ReturnType<typeof setTimeout>>, _attempt: number, retry: () => void) => {
            const timer = setTimeout(() => { timers.delete(timer); retry(); }, 0);
            timers.add(timer);
        },
    };
});

import { useRegisteredMembers } from "@/lib/registries/useRegisteredMembers";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";
import { clearNet, memberLeaving, memberRegistered, memberUpdated, net, pin, uriOf } from "../support/registryNet";

const STANDING = ANVIL_ACCOUNTS[1];
const LEFT = ANVIL_ACCOUNTS[2];
const RETURNED = ANVIL_ACCOUNTS[3];

describe("useRegisteredMembers — the one reader of the member list", () => {
    beforeEach(() => {
        clearNet();
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
    });

    it("surfaces from the live stake alone: a withdrawal request ends it, a later registration starts it again", async () => {
        memberRegistered(STANDING, pin({ name: "Standing" }), 100n);
        memberRegistered(LEFT, pin({ name: "Left" }), 110n);
        memberLeaving(LEFT, 200n);
        memberRegistered(RETURNED, pin({ name: "Returned" }), 120n);
        memberLeaving(RETURNED, 130n);
        memberRegistered(RETURNED, pin({ name: "Returned Again" }), 140n);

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
        memberRegistered(STANDING, pin({ name: "First" }), 100n);
        memberUpdated(STANDING, pin({ name: "Latest" }), 200n);

        const { result } = renderHook(() => useRegisteredMembers());
        await waitFor(() => expect(result.current.read.status === "present" && result.current.read.value[0].profile?.name).toBe("Latest"));
    });

    it("reads again a profile no gateway has served yet, and the member names itself once it is served", async () => {
        const later = { name: "Pinned Late" };
        memberRegistered(STANDING, uriOf(later), 100n);

        const { result } = renderHook(() => useRegisteredMembers());
        await waitFor(() => expect(result.current.read.status === "present" && !result.current.read.value[0].profilePending).toBe(true));
        const first = result.current.read.status === "present" ? result.current.read.value[0] : null;
        expect(first?.profile).toBeNull();

        pin(later);
        await waitFor(() => expect(result.current.read.status === "present" && result.current.read.value[0].profile?.name).toBe("Pinned Late"));
    });

    it("re-reads the registry when the tab regains focus", async () => {
        memberRegistered(STANDING, pin({ name: "Standing" }), 100n);
        const { result } = renderHook(() => useRegisteredMembers());
        await waitFor(() => expect(result.current.read.status).toBe("present"));

        memberRegistered(LEFT, pin({ name: "Newcomer" }), 110n);
        act(() => { window.dispatchEvent(new Event("focus")); });

        await waitFor(() => expect(result.current.read.status === "present" && result.current.read.value.map((r) => r.address)).toEqual([STANDING, LEFT]));
    });

    it("is absent when no members registry is configured, and reads nothing", async () => {
        deployment.members = false;
        try {
            const { result } = renderHook(() => useRegisteredMembers());
            await waitFor(() => expect(result.current.read).toEqual({ status: "absent" }));
            expect(net.reads).toEqual([]);
        } finally {
            deployment.members = true;
        }
    });
});
