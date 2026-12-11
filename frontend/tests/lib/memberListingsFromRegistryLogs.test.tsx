import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, renderHook, screen, waitFor } from "@testing-library/react";
import { encodeAbiParameters, encodeEventTopics } from "viem";
import { MEMBERS_REGISTRY_ABI } from "@figaro-protocol/sdk";

// The join under test: the members registry's logs → the one member read
// (`useRegisteredMembers`) → the real profile read and parse
// (`fetchMemberProfile`) → the real projection (`profileToListing`) → the
// cross-check of each claimed binding against the list of keys → the
// `/discover` listing's cards. The
// stand-ins are the node's log read, the IPFS transport (documents served under
// the CID of their own bytes) and the list of keys' read of the process design
// kind.

const client = {};
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ client: () => client }));

const cachedGetLogsMock = vi.fn();
vi.mock("@/lib/core/eventCache", async () => ({
    ...(await import("../support/historyViewMock")).historyViewMock(),
    cachedGetContractEvents: (...args: unknown[]) => cachedGetLogsMock(...args),
}));

vi.mock("@/lib/registries/contracts", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/contracts")>()),
    getMembersRegistry: () => `0x${"11".repeat(20)}`,
}));

const assembliesMock = vi.fn();
vi.mock("@/lib/registries/useProcessRegistry", () => ({
    usePublishedAssemblies: () => assembliesMock(),
    useAllPublishedAssemblies: () => assembliesMock(),
}));

const served = new Map<string, string>();
vi.mock("@/lib/shared/ipfsService", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/shared/ipfsService")>();
    return {
        ...actual,
        fetchCappedBinary: (url: string, options?: Parameters<typeof actual.fetchCappedBinary>[1]) =>
            actual.fetchCappedBinary(url, {
                ...options,
                fetch: async (u: string) => {
                    for (const [cid, body] of served) {
                        if (u.includes(cid)) return new Response(body, { status: 200 });
                    }
                    return new Response("not found", { status: 404 });
                },
            }),
    };
});

vi.mock("@/lib/shared/useMounted", () => ({ useMounted: () => true }));
vi.mock("@/app/(app)/discover/_components/useDeviceLocation", () => ({
    useDeviceLocation: () => ({ status: "idle", geohash: null, error: null, request: () => undefined, clear: () => undefined }),
}));

import { useMemberListings } from "@/lib/registries/useMemberListings";
import { MemberDiscovery } from "@/app/(app)/discover/_components/MemberDiscovery";

function pin(body: unknown): string {
    const bytes = JSON.stringify(body);
    const cid = `f01551220${createHash("sha256").update(bytes).digest("hex")}`;
    served.set(cid, bytes);
    return `ipfs://${cid}`;
}

function registeredLog(member: string, blockNumber: bigint, metadataURI: string) {
    const topics = encodeEventTopics({
        abi: MEMBERS_REGISTRY_ABI,
        eventName: "MemberRegistered",
        args: { member: member as `0x${string}` },
    } as Parameters<typeof encodeEventTopics>[0]);
    return { blockNumber, logIndex: 0, data: encodeAbiParameters([{ type: "string" }], [metadataURI]), topics };
}

function withdrawalRequestedLog(member: string, blockNumber: bigint) {
    const topics = encodeEventTopics({
        abi: MEMBERS_REGISTRY_ABI,
        eventName: "MemberWithdrawalRequested",
        args: { member: member as `0x${string}` },
    } as Parameters<typeof encodeEventTopics>[0]);
    return { blockNumber, logIndex: 0, data: encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [1n, 2n]), topics };
}

const BOTH = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const NEITHER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const BUYER_ONLY = "0x90F79bf6EB2c4f870365E785982E1f101E93b906";
const LEAVING = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65";

const HELD = `0x${"a1".repeat(32)}`;
const NOT_HELD = `0x${"b2".repeat(32)}`;
const ALSO_NOT_HELD = `0x${"c3".repeat(32)}`;

function binding(bindingId: string, subjectAddress: string, processDesignHash: string) {
    return { bindingId, subjectAddress, processDesignHash, coSellerBindings: [] };
}

describe("the member listings read from the registry's logs and each member's own profile", () => {
    beforeEach(() => {
        cachedGetLogsMock.mockReset();
        served.clear();
        assembliesMock.mockReturnValue({ read: { status: "present", value: [{ processDesignHash: HELD }] } });
    });

    it("keeps only the bindings the list of keys holds, and lists a member left with none", async () => {
        const both = pin({
            name: "Binds Two",
            processBindings: [binding("held", BOTH, HELD), binding("claimed", BOTH, NOT_HELD)],
        });
        const neither = pin({
            name: "Binds None Held",
            processBindings: [binding("claimed", NEITHER, ALSO_NOT_HELD)],
        });
        cachedGetLogsMock.mockImplementation((_id: unknown, opts: { eventName: string }) =>
            Promise.resolve(opts.eventName === "MemberRegistered"
                ? [registeredLog(BOTH, 100n, both), registeredLog(NEITHER, 110n, neither)]
                : []));

        const { result } = renderHook(() => useMemberListings());
        await waitFor(() => expect(result.current.read.status).toBe("present"));

        const read = result.current.read;
        const listings = read.status === "present" ? read.value : [];
        expect(listings.map((l) => l.name)).toEqual(["Binds Two", "Binds None Held"]);
        expect(listings[0].address.toLowerCase()).toBe(BOTH.toLowerCase());
        expect(listings[0].bindings.map((b) => b.assemblyHash)).toEqual([HELD]);
        expect(listings[1].bindings).toEqual([]);
    });

    it("/discover shows a card for a member with only a buyer side, and none for a member that requested its stake back", async () => {
        const buyerOnly = pin({ name: "Buys Only", buyerProcessDesigns: [{ processDesignHash: HELD }] });
        const leaving = pin({ name: "Has Left", processBindings: [binding("held", LEAVING, HELD)] });
        cachedGetLogsMock.mockImplementation((_id: unknown, opts: { eventName: string }) => {
            switch (opts.eventName) {
                case "MemberRegistered": return Promise.resolve([registeredLog(BUYER_ONLY, 100n, buyerOnly), registeredLog(LEAVING, 110n, leaving)]);
                case "MemberWithdrawalRequested": return Promise.resolve([withdrawalRequestedLog(LEAVING, 200n)]);
                default: return Promise.resolve([]);
            }
        });

        render(<MemberDiscovery />);
        await screen.findByText("1 member shown of 1 total.");

        const cards = document.querySelectorAll('[data-testid="member-card"]');
        expect(cards).toHaveLength(1);
        expect(cards[0].getAttribute("data-seller-address")?.toLowerCase()).toBe(BUYER_ONLY.toLowerCase());
        expect(cards[0].textContent).toContain("Buys Only");
        expect(screen.queryByText("Has Left")).toBeNull();
    });
});
