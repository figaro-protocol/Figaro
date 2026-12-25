import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

// The join under test: the members registry's three streams → the one member
// read (`useRegisteredMembers`, the shared registry scan and the SDK's
// liveness fold) → each member's profile and catalog, read through the cached
// document fetchers → the catalog projection (`useRegisteredCatalogs`), checked
// against the process designs the list of keys holds. The stand-ins are the
// node's log read, the IPFS transport (documents served under the CID of their
// own bytes) and the list of keys' read of the process design kind.

vi.mock("@/lib/core/eventCache", async () => ({
    ...(await import("../support/historyViewMock")).historyViewMock(),
    ...(await import("../support/registryNet")).logReads(),
}));

vi.mock("@/lib/registries/contracts", async (importOriginal) =>
    (await import("../support/registryNet")).registryContracts(await importOriginal<typeof import("@/lib/registries/contracts")>()));

const ANCHORED_HASH = `0x${"a1".repeat(32)}`;
const UNANCHORED_HASH = `0x${"b2".repeat(32)}`;
vi.mock("@/lib/registries/useProcessDesignRegistry", () => {
    const published = { read: { status: "present", value: [{ processDesignHash: `0x${"a1".repeat(32)}` }] }, refetch: () => undefined };
    return { usePublishedProcessDesigns: () => published };
});

vi.mock("@/lib/shared/ipfsService", async (importOriginal) =>
    (await import("../support/registryNet")).pinnedDocuments(await importOriginal<typeof import("@/lib/shared/ipfsService")>(), 504));

import { useRegisteredCatalogs } from "@/lib/registries/useRegisteredCatalogs";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";
import { clearNet, memberLeaving, memberRegistered, memberUpdated, net, pin } from "../support/registryNet";

const STANDING = ANVIL_ACCOUNTS[1];
const LEAVING = ANVIL_ACCOUNTS[2];
const UNBOUND = ANVIL_ACCOUNTS[3];

function profile(name: string, subjectAddress: string, processDesignHash: string, extra: Record<string, unknown> = {}) {
    return {
        name,
        processDesignBindings: [{ bindingId: "binding-1", subjectAddress, processDesignHash, coSellerBindings: [] }],
        ...extra,
    };
}

function catalog(subjectAddress: string, itemName: string) {
    return {
        subjectAddress,
        version: "1",
        items: [{ id: "item-1", name: itemName, price: "0.05", category: "Goods", available: true }],
    };
}

async function catalogsRead() {
    const { result } = renderHook(() => useRegisteredCatalogs());
    await waitFor(() => expect(result.current.read.status).not.toBe("pending"));
    return result.current.read;
}

async function catalogs() {
    const read = await catalogsRead();
    if (read.status !== "present") throw new Error(`the catalogs read is ${read.status}`);
    return read.value;
}

describe("the member catalogs read from the members registry's own logs", () => {
    beforeEach(() => {
        clearNet();
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
    });

    it("lists a member under the profile its latest update records, and follows that profile's catalog", async () => {
        const first = pin(profile("First Name", STANDING, ANCHORED_HASH, { catalogURI: pin(catalog(STANDING, "Old Item")) }));
        const latest = pin(profile("Latest Name", STANDING, ANCHORED_HASH, { catalogURI: pin(catalog(STANDING, "New Item")) }));
        memberRegistered(STANDING, first, 100n);
        memberUpdated(STANDING, latest, 200n);

        const listed = await catalogs();

        expect(listed.map((c) => c.name)).toEqual(["Latest Name"]);
        expect(listed[0].address.toLowerCase()).toBe(STANDING.toLowerCase());
        expect(listed[0].items.map((i) => i.name)).toEqual(["New Item"]);
    });

    it("lists no member that has requested its stake back, and keeps the one still standing", async () => {
        memberRegistered(STANDING, pin(profile("Standing", STANDING, ANCHORED_HASH)), 100n);
        memberRegistered(LEAVING, pin(profile("Leaving", LEAVING, ANCHORED_HASH)), 110n);
        memberLeaving(LEAVING, 300n);

        expect((await catalogs()).map((c) => c.name)).toEqual(["Standing"]);
    });

    it("lists a member that binds only a process design the list of keys does not hold, with no binding carried", async () => {
        memberRegistered(STANDING, pin(profile("Standing", STANDING, ANCHORED_HASH)), 100n);
        memberRegistered(UNBOUND, pin(profile("Unbound", UNBOUND, UNANCHORED_HASH)), 120n);

        const listed = await catalogs();

        expect(listed.map((c) => c.name)).toEqual(["Standing", "Unbound"]);
        expect(listed[0].processDesignBindings?.map((b) => b.processDesignHash)).toEqual([ANCHORED_HASH]);
        expect(listed[1].processDesignBindings).toEqual([]);
    });

    it("lists a member whose catalog does not parse, with no items", async () => {
        const badCatalog = pin({ items: [{ id: "x", name: "No Price", available: true }] });
        memberRegistered(STANDING, pin(profile("Kitchen", STANDING, ANCHORED_HASH, { catalogURI: badCatalog })), 100n);

        const listed = await catalogs();

        expect(listed.map((c) => c.name)).toEqual(["Kitchen"]);
        expect(listed[0].items).toEqual([]);
    });

    it("lists a member whose profile names no catalog, with no items, and reads no catalog", async () => {
        memberRegistered(STANDING, pin(profile("Ghost Kitchen", STANDING, ANCHORED_HASH)), 100n);

        const listed = await catalogs();

        expect(listed.map((c) => c.name)).toEqual(["Ghost Kitchen"]);
        expect(listed[0].items).toEqual([]);
        expect(net.requested).toHaveLength(1);
    });

    it("leaves out a member whose catalog no gateway answered with, never listing it with no items", async () => {
        const unserved = `ipfs://f01551220${"cd".repeat(32)}`;
        memberRegistered(STANDING, pin(profile("Kitchen", STANDING, ANCHORED_HASH, { catalogURI: unserved })), 100n);
        memberRegistered(UNBOUND, pin(profile("Other", UNBOUND, ANCHORED_HASH)), 120n);

        expect((await catalogs()).map((c) => c.name)).toEqual(["Other"]);
    });

    it("leaves out a member whose profile does not parse, or that no gateway answered with", async () => {
        memberRegistered(STANDING, pin({ processDesignBindings: [] }), 100n);
        memberRegistered(LEAVING, `ipfs://f01551220${"ef".repeat(32)}`, 110n);
        memberRegistered(UNBOUND, pin(profile("Other", UNBOUND, ANCHORED_HASH)), 120n);

        expect((await catalogs()).map((c) => c.name)).toEqual(["Other"]);
    });

    it("reads an http(s) profile or catalog pointer as absent: no request leaves for the member-chosen host", async () => {
        memberRegistered(STANDING, "https://member-chosen.example/profile.json", 100n);
        memberRegistered(UNBOUND, pin(profile("Other", UNBOUND, ANCHORED_HASH, {
            catalogURI: "https://member-chosen.example/catalog.json",
        })), 120n);

        const listed = await catalogs();

        expect(listed.map((c) => c.name)).toEqual(["Other"]);
        expect(listed[0].items).toEqual([]);
        expect(net.requested.every((u) => /\/ipfs\/f01551220/.test(u))).toBe(true);
    });

    it("shows an ipfs:// logo and reads an http(s) logo as absent", async () => {
        const ipfsLogo = "ipfs://Qmaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        memberRegistered(STANDING, pin(profile("Ipfs Logo", STANDING, ANCHORED_HASH, { branding: { logoURI: ipfsLogo } })), 100n);
        memberRegistered(UNBOUND, pin(profile("Http Logo", UNBOUND, ANCHORED_HASH, { branding: { logoURI: "https://example.com/logo.png" } })), 120n);

        const listed = await catalogs();

        expect(listed.map((c) => [c.name, c.image])).toEqual([["Ipfs Logo", ipfsLogo], ["Http Logo", undefined]]);
    });

    it("is failed when the members registry read fails, never an empty list of members", async () => {
        net.logsFail = true;

        expect(await catalogsRead()).toEqual({ status: "failed" });
    });

    it("is present and empty when the registry holds no member", async () => {
        expect(await catalogs()).toEqual([]);
    });
});
