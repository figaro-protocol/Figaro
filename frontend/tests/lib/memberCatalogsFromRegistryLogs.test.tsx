import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { encodeAbiParameters, encodeEventTopics } from "viem";
import { MEMBERS_REGISTRY_ABI } from "@figaro-protocol/sdk";

// The join under test: the members registry's three streams → the one member
// read (`useRegisteredMembers`, the shared registry scan and the SDK's
// liveness fold) → each member's profile and catalog, read through the cached
// document fetchers → the catalog projection (`useRegisteredCatalogs`), checked
// against the process designs the list of keys holds. The stand-ins are the
// node's log read, the IPFS transport (documents served under the CID of their
// own bytes) and the list of keys' read of the process design kind.

const net = vi.hoisted(() => ({
    logs: new Map<string, unknown[]>(),
    logsFail: false,
    served: new Map<string, string>(),
    requested: [] as string[],
}));

vi.mock("@/lib/core/eventCache", async () => ({
    ...(await import("../support/historyViewMock")).historyViewMock(),
    cachedGetContractEvents: async (_chainId: unknown, params: { eventName: string }) => {
        if (net.logsFail) throw new Error("the node refused the log read");
        return net.logs.get(params.eventName) ?? [];
    },
}));

vi.mock("@/lib/registries/contracts", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/contracts")>()),
    getMembersRegistry: () => `0x${"11".repeat(20)}`,
}));

const ANCHORED_HASH = `0x${"a1".repeat(32)}`;
const UNANCHORED_HASH = `0x${"b2".repeat(32)}`;
vi.mock("@/lib/registries/useProcessRegistry", () => {
    const published = { read: { status: "present", value: [{ processDesignHash: `0x${"a1".repeat(32)}` }] }, refetch: () => undefined };
    return { usePublishedAssemblies: () => published };
});

vi.mock("@/lib/shared/ipfsService", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/shared/ipfsService")>();
    return {
        ...actual,
        fetchCappedBinary: (url: string, options?: Parameters<typeof actual.fetchCappedBinary>[1]) =>
            actual.fetchCappedBinary(url, {
                ...options,
                fetch: async (u: string) => {
                    net.requested.push(u);
                    for (const [cid, body] of net.served) {
                        if (u.includes(cid)) return new Response(body, { status: 200 });
                    }
                    return new Response("", { status: 504 });
                },
            }),
    };
});

import { useRegisteredCatalogs } from "@/lib/registries/useRegisteredCatalogs";

function pin(body: unknown): string {
    const bytes = JSON.stringify(body);
    const cid = `f01551220${createHash("sha256").update(bytes).digest("hex")}`;
    net.served.set(cid, bytes);
    return `ipfs://${cid}`;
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
const LEAVING = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const UNBOUND = "0x90F79bf6EB2c4f870365E785982E1f101E93b906";

function profile(name: string, subjectAddress: string, processDesignHash: string, extra: Record<string, unknown> = {}) {
    return {
        name,
        processBindings: [{ bindingId: "binding-1", subjectAddress, processDesignHash, coSellerBindings: [] }],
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
        net.logs.clear();
        net.served.clear();
        net.requested.length = 0;
        net.logsFail = false;
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
    });

    it("lists a member under the profile its latest update records, and follows that profile's catalog", async () => {
        const first = pin(profile("First Name", STANDING, ANCHORED_HASH, { catalogURI: pin(catalog(STANDING, "Old Item")) }));
        const latest = pin(profile("Latest Name", STANDING, ANCHORED_HASH, { catalogURI: pin(catalog(STANDING, "New Item")) }));
        emit("MemberRegistered", STANDING, 100n, first);
        emit("MemberProfileUpdated", STANDING, 200n, latest);

        const listed = await catalogs();

        expect(listed.map((c) => c.name)).toEqual(["Latest Name"]);
        expect(listed[0].address.toLowerCase()).toBe(STANDING.toLowerCase());
        expect(listed[0].items.map((i) => i.name)).toEqual(["New Item"]);
    });

    it("lists no member that has requested its stake back, and keeps the one still standing", async () => {
        emit("MemberRegistered", STANDING, 100n, pin(profile("Standing", STANDING, ANCHORED_HASH)));
        emit("MemberRegistered", LEAVING, 110n, pin(profile("Leaving", LEAVING, ANCHORED_HASH)));
        emit("MemberWithdrawalRequested", LEAVING, 300n);

        expect((await catalogs()).map((c) => c.name)).toEqual(["Standing"]);
    });

    it("lists a member that binds only a process design the list of keys does not hold, with no binding carried", async () => {
        emit("MemberRegistered", STANDING, 100n, pin(profile("Standing", STANDING, ANCHORED_HASH)));
        emit("MemberRegistered", UNBOUND, 120n, pin(profile("Unbound", UNBOUND, UNANCHORED_HASH)));

        const listed = await catalogs();

        expect(listed.map((c) => c.name)).toEqual(["Standing", "Unbound"]);
        expect(listed[0].processBindings?.map((b) => b.processDesignHash)).toEqual([ANCHORED_HASH]);
        expect(listed[1].processBindings).toEqual([]);
    });

    it("lists a member whose catalog does not parse, with no items", async () => {
        const badCatalog = pin({ items: [{ id: "x", name: "No Price", available: true }] });
        emit("MemberRegistered", STANDING, 100n, pin(profile("Kitchen", STANDING, ANCHORED_HASH, { catalogURI: badCatalog })));

        const listed = await catalogs();

        expect(listed.map((c) => c.name)).toEqual(["Kitchen"]);
        expect(listed[0].items).toEqual([]);
    });

    it("lists a member whose profile names no catalog, with no items, and reads no catalog", async () => {
        emit("MemberRegistered", STANDING, 100n, pin(profile("Ghost Kitchen", STANDING, ANCHORED_HASH)));

        const listed = await catalogs();

        expect(listed.map((c) => c.name)).toEqual(["Ghost Kitchen"]);
        expect(listed[0].items).toEqual([]);
        expect(net.requested).toHaveLength(1);
    });

    it("leaves out a member whose catalog no gateway answered with, never listing it with no items", async () => {
        const unserved = `ipfs://f01551220${"cd".repeat(32)}`;
        emit("MemberRegistered", STANDING, 100n, pin(profile("Kitchen", STANDING, ANCHORED_HASH, { catalogURI: unserved })));
        emit("MemberRegistered", UNBOUND, 120n, pin(profile("Other", UNBOUND, ANCHORED_HASH)));

        expect((await catalogs()).map((c) => c.name)).toEqual(["Other"]);
    });

    it("leaves out a member whose profile does not parse, or that no gateway answered with", async () => {
        emit("MemberRegistered", STANDING, 100n, pin({ processBindings: [] }));
        emit("MemberRegistered", LEAVING, 110n, `ipfs://f01551220${"ef".repeat(32)}`);
        emit("MemberRegistered", UNBOUND, 120n, pin(profile("Other", UNBOUND, ANCHORED_HASH)));

        expect((await catalogs()).map((c) => c.name)).toEqual(["Other"]);
    });

    it("reads an http(s) profile or catalog pointer as absent: no request leaves for the member-chosen host", async () => {
        emit("MemberRegistered", STANDING, 100n, "https://member-chosen.example/profile.json");
        emit("MemberRegistered", UNBOUND, 120n, pin(profile("Other", UNBOUND, ANCHORED_HASH, {
            catalogURI: "https://member-chosen.example/catalog.json",
        })));

        const listed = await catalogs();

        expect(listed.map((c) => c.name)).toEqual(["Other"]);
        expect(listed[0].items).toEqual([]);
        expect(net.requested.every((u) => /\/ipfs\/f01551220/.test(u))).toBe(true);
    });

    it("shows an ipfs:// logo and reads an http(s) logo as absent", async () => {
        const ipfsLogo = "ipfs://Qmaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        emit("MemberRegistered", STANDING, 100n, pin(profile("Ipfs Logo", STANDING, ANCHORED_HASH, { branding: { logoURI: ipfsLogo } })));
        emit("MemberRegistered", UNBOUND, 120n, pin(profile("Http Logo", UNBOUND, ANCHORED_HASH, { branding: { logoURI: "https://example.com/logo.png" } })));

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
