import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, renderHook, screen, waitFor } from "@testing-library/react";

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

vi.mock("@/lib/core/eventCache", async () => ({
    ...(await import("../support/historyViewMock")).historyViewMock(),
    ...(await import("../support/registryNet")).logReads(),
}));

vi.mock("@/lib/registries/contracts", async (importOriginal) =>
    (await import("../support/registryNet")).registryContracts(await importOriginal<typeof import("@/lib/registries/contracts")>()));

const assembliesMock = vi.fn();
vi.mock("@/lib/registries/useProcessRegistry", () => ({
    usePublishedAssemblies: () => assembliesMock(),
    useAllPublishedAssemblies: () => assembliesMock(),
}));

vi.mock("@/lib/shared/ipfsService", async (importOriginal) =>
    (await import("../support/registryNet")).pinnedDocuments(await importOriginal<typeof import("@/lib/shared/ipfsService")>()));

vi.mock("@/lib/shared/useMounted", () => ({ useMounted: () => true }));
vi.mock("@/app/(app)/discover/_components/useDeviceLocation", () => ({
    useDeviceLocation: () => ({ status: "idle", geohash: null, error: null, request: () => undefined, clear: () => undefined }),
}));

import { useMemberListings } from "@/lib/registries/useMemberListings";
import { MemberDiscovery } from "@/app/(app)/discover/_components/MemberDiscovery";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";
import { clearNet, memberLeaving, memberRegistered, pin } from "../support/registryNet";

const BOTH = ANVIL_ACCOUNTS[1];
const NEITHER = ANVIL_ACCOUNTS[2];
const BUYER_ONLY = ANVIL_ACCOUNTS[3];
const LEAVING = ANVIL_ACCOUNTS[4];

const HELD = `0x${"a1".repeat(32)}`;
const NOT_HELD = `0x${"b2".repeat(32)}`;
const ALSO_NOT_HELD = `0x${"c3".repeat(32)}`;

function binding(bindingId: string, subjectAddress: string, processDesignHash: string) {
    return { bindingId, subjectAddress, processDesignHash, coSellerBindings: [] };
}

describe("the member listings read from the registry's logs and each member's own profile", () => {
    beforeEach(() => {
        clearNet();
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
        memberRegistered(BOTH, both, 100n);
        memberRegistered(NEITHER, neither, 110n);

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
        memberRegistered(BUYER_ONLY, buyerOnly, 100n);
        memberRegistered(LEAVING, leaving, 110n);
        memberLeaving(LEAVING, 200n);

        render(<MemberDiscovery />);
        await screen.findByText("1 member shown of 1 total.");

        const cards = document.querySelectorAll('[data-testid="member-card"]');
        expect(cards).toHaveLength(1);
        expect(cards[0].getAttribute("data-seller-address")?.toLowerCase()).toBe(BUYER_ONLY.toLowerCase());
        expect(cards[0].textContent).toContain("Buys Only");
        expect(screen.queryByText("Has Left")).toBeNull();
    });
});
