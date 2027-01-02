/**
 * useMemberBoundProcessDesigns — the member's profile is read IPFS-only, through
 * `resolveMemberDocumentUri`: an http(s) metadataURI reads as absent and no request
 * leaves for the host the member chose; an ipfs:// one is read through the
 * viewer's gateway and its bindings matched against the registry.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

const memberProfile = vi.hoisted(() => ({ uri: "" }));
const fetchCappedBinaryMock = vi.hoisted(() => vi.fn());
/** The design's document as its registry entry's address answers it. */
const hydrated = vi.hoisted(() => ({ processDesign: { name: "Anchored", agreements: [] } as { name?: string; agreements: unknown[] }, agreements: {} }));
// Stable references: the hook's effect keys on the registry reads' identity.
const reads = vi.hoisted(() => ({
    published: {
        // The slug is derived from the process design hash (`deriveProcessDesignSlug`).
        read: { status: "present", value: [{ slug: "process-design-0101010101010101", contentURI: "ipfs://QmProcessDesign", processDesignHash: "0x0101010101010101010101010101010101010101010101010101010101010101" }] },
    },
    profile: { read: { status: "present", value: { registered: true, metadataURI: "", registeredBlock: 1n } } },
}));

vi.mock("@/lib/registries/useMembersRegistry", () => ({
    useMemberProfile: () => {
        if (reads.profile.read.value.metadataURI !== memberProfile.uri) {
            reads.profile = { read: { status: "present", value: { registered: true, metadataURI: memberProfile.uri, registeredBlock: 1n } } };
        }
        return reads.profile;
    },
}));
vi.mock("@/lib/registries/useProcessDesignRegistry", () => ({
    getProcessDesignLoadError: () => undefined,
    useAllPublishedProcessDesigns: () => reads.published,
    fetchHydratedProcessDesign: async () => ({ ...hydrated }),
}));
vi.mock("@/lib/shared/ipfsService", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/shared/ipfsService")>()),
    fetchCappedBinary: (...args: unknown[]) => fetchCappedBinaryMock(...args),
}));

import { useMemberBoundProcessDesigns } from "@/lib/registries/useMemberBoundProcessDesigns";
import { expectGatewayRead, expectNoRequest, servedBytes, uriOfText } from "../support/contentAddress";
import { WALLET as SELLER } from "../support/parties";

const PROFILE = {
    name: "Seller",
    processDesignBindings: [{ bindingId: "b1", subjectAddress: SELLER, processDesignHash: `0x${"01".repeat(32)}`, coSellerBindings: [] }],
};

const PROFILE_TEXT = JSON.stringify(PROFILE);

describe("useMemberBoundProcessDesigns", () => {
    beforeEach(() => {
        fetchCappedBinaryMock.mockReset();
        fetchCappedBinaryMock.mockResolvedValue(servedBytes(PROFILE_TEXT));
    });

    it("reads an http(s) metadataURI as absent and sends no request", async () => {
        memberProfile.uri = "https://member-chosen.example/profile.json";
        await expectNoRequest(fetchCappedBinaryMock, PROFILE_TEXT, async () => {
            const { result } = renderHook(() => useMemberBoundProcessDesigns(SELLER));
            await waitFor(() => expect(result.current.status).toBe("absent"));
        });
    });

    it("reads an ipfs:// metadataURI through the gateway and matches its bindings", async () => {
        memberProfile.uri = uriOfText(PROFILE_TEXT);
        const { result } = renderHook(() => useMemberBoundProcessDesigns(SELLER));
        await waitFor(() => expect(result.current.status).toBe("present"));
        expectGatewayRead(fetchCappedBinaryMock, memberProfile.uri);
        const r = result.current;
        expect(r.status === "present" && r.value.map((a) => a.slug)).toEqual(["process-design-0101010101010101"]);
    });

    it("names each design as its designer named it, and by its slug when the designer gave no name", async () => {
        memberProfile.uri = uriOfText(PROFILE_TEXT);
        const names = async () => {
            const { result } = renderHook(() => useMemberBoundProcessDesigns(SELLER));
            await waitFor(() => expect(result.current.status).toBe("present"));
            return result.current.status === "present" && result.current.value.map((a) => a.name);
        };
        expect(await names()).toEqual(["Anchored"]);
        hydrated.processDesign = { agreements: [] };
        expect(await names()).toEqual(["process-design-0101010101010101"]);
    });
});
