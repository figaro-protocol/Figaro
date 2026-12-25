/**
 * fetchHydratedProcessDesign — the process design a view, a member profile and the
 * process design choices read, with every agreement it composes. A gateway
 * that did not answer with the design or with one of its agreements is a read
 * that failed: the read rejects, so a caller's `readNetwork` reads it
 * `failed`. A document that was served and is not the one its key anchors is
 * absence: null.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { canonicalize, processDesignHashOf, type Hex } from "@figaro-protocol/sdk";

const net = vi.hoisted(() => ({
    /** What each pinned URI serves: the text, or "unanswered" for a gateway that did not answer. */
    served: new Map<string, string | "unanswered">(),
}));

vi.mock("@/lib/shared/ipfsService", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/shared/ipfsService")>();
    return {
        ...actual,
        DEFAULT_IPFS_SERVICE: { ...actual.DEFAULT_IPFS_SERVICE, resolveFetchUrl: (uri: string) => uri },
        fetchCappedContent: async (url: string) => {
            const body = net.served.get(url);
            if (body === undefined || body === "unanswered") throw new TypeError("fetch failed");
            return { ok: true, status: 200, statusText: "", text: async () => body };
        },
    };
});
vi.mock("@/lib/registries/contracts", async (importOriginal) =>
    (await import("../support/registryNet")).keyRegistryAt(await importOriginal<typeof import("@/lib/registries/contracts")>(), "0x3333333333333333333333333333333333333333"));
// The list of keys binds every agreement key to the URI this test pins it under.
vi.mock("@/lib/shared/publicClient", () => ({
    publicClient: {
        readContract: async ({ args }: { args: readonly [Hex, Hex] }) =>
            ["0x0000000000000000000000000000000000005e11", 1n, false, `ipfs://agreement-${args[1].toLowerCase()}`],
    },
}));

import { fetchHydratedProcessDesign } from "@/lib/registries/useProcessDesignRegistry";
import { primeClauseSpecs, referenceProcessDesign } from "./primeClauseSpecs";

const DESIGN_URI = "ipfs://design";
let designHash: Hex;
let agreementKeys: Hex[];

beforeAll(async () => {
    await primeClauseSpecs();
    const { processDesign, agreements } = referenceProcessDesign("pos.json");
    designHash = processDesignHashOf(processDesign);
    net.served.set(DESIGN_URI, canonicalize(processDesign));
    agreementKeys = Object.keys(agreements) as Hex[];
    for (const [key, doc] of Object.entries(agreements)) net.served.set(`ipfs://agreement-${key.toLowerCase()}`, canonicalize(doc));
});

describe("fetchHydratedProcessDesign: a gateway that did not answer is failed, a document that is not the anchor's is absent", () => {
    it("the design's gateway did not answer: the read rejects", async () => {
        const served = net.served.get(DESIGN_URI)!;
        net.served.set(DESIGN_URI, "unanswered");
        try {
            await expect(fetchHydratedProcessDesign(DESIGN_URI, designHash)).rejects.toThrow();
        } finally {
            net.served.set(DESIGN_URI, served);
        }
    });

    it("the design verifies and one agreement's gateway did not answer: the read rejects", async () => {
        const uri = `ipfs://agreement-${agreementKeys[0].toLowerCase()}`;
        const served = net.served.get(uri)!;
        net.served.set(uri, "unanswered");
        try {
            await expect(fetchHydratedProcessDesign(DESIGN_URI, designHash)).rejects.toThrow();
        } finally {
            net.served.set(uri, served);
        }
    });

    it("a served design that is not the one its key anchors: null", async () => {
        await expect(fetchHydratedProcessDesign(DESIGN_URI, `0x${"77".repeat(32)}`)).resolves.toBeNull();
    });

    it("every document answers and verifies: the hydrated design, once the gateways answer again", async () => {
        const hydrated = await fetchHydratedProcessDesign(DESIGN_URI, designHash);
        expect(hydrated?.processDesign.agreements.length).toBeGreaterThan(0);
        expect(Object.keys(hydrated?.agreements ?? {}).sort()).toEqual(agreementKeys.map((k) => k.toLowerCase()).sort());
    });
});
