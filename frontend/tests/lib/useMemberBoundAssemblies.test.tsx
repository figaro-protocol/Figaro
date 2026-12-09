/**
 * useMemberBoundAssemblies — the member's profile is read IPFS-only, through
 * `resolveMemberDocumentUri`: an http(s) metadataURI reads as absent and no request
 * leaves for the host the member chose; an ipfs:// one is read through the
 * viewer's gateway and its bindings matched against the registry.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { renderHook, waitFor } from "@testing-library/react";

const SELLER = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" as const;
const memberProfile = vi.hoisted(() => ({ uri: "" }));
const fetchCappedBinaryMock = vi.hoisted(() => vi.fn());
// Stable references: the hook's effect keys on the registry reads' identity.
const reads = vi.hoisted(() => ({
    published: {
        // The slug is derived from the assembly hash (`deriveProcessDesignSlug`).
        read: { status: "present", value: [{ slug: "asm-0101010101010101", contentURI: "ipfs://QmAssembly", processDesignHash: "0x0101010101010101010101010101010101010101010101010101010101010101" }] },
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
vi.mock("@/lib/registries/useProcessRegistry", () => ({
    getAssemblyLoadError: () => undefined,
    useAllPublishedAssemblies: () => reads.published,
    fetchHydratedAssembly: async () => ({ assembly: { name: "Anchored", agreements: [] }, agreements: {} }),
}));
vi.mock("@/lib/shared/ipfsService", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/shared/ipfsService")>()),
    fetchCappedBinary: (...args: unknown[]) => fetchCappedBinaryMock(...args),
}));

import { useMemberBoundAssemblies } from "@/lib/registries/useMemberBoundAssemblies";

const PROFILE = {
    name: "Seller",
    processBindings: [{ bindingId: "b1", subjectAddress: SELLER, processDesignHash: `0x${"01".repeat(32)}`, coSellerBindings: [] }],
};

/** The URI a member records for `text`: its raw CIDv1 in base16, the form the fetcher recomputes. */
function uriOf(text: string): string {
    return `ipfs://f01551220${createHash("sha256").update(text).digest("hex")}`;
}
const PROFILE_TEXT = JSON.stringify(PROFILE);

describe("useMemberBoundAssemblies", () => {
    beforeEach(() => {
        fetchCappedBinaryMock.mockReset();
        fetchCappedBinaryMock.mockResolvedValue({ ok: true, status: 200, statusText: "OK", bytes: new TextEncoder().encode(PROFILE_TEXT) });
    });

    it("reads an http(s) metadataURI as absent and sends no request", async () => {
        memberProfile.uri = "https://member-chosen.example/profile.json";
        const direct = vi.fn(async () => new Response(PROFILE_TEXT));
        vi.stubGlobal("fetch", direct);
        try {
            const { result } = renderHook(() => useMemberBoundAssemblies(SELLER));
            await waitFor(() => expect(result.current.status).toBe("absent"));
            expect(fetchCappedBinaryMock).not.toHaveBeenCalled();
            expect(direct).not.toHaveBeenCalled();
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it("reads an ipfs:// metadataURI through the gateway and matches its bindings", async () => {
        memberProfile.uri = uriOf(PROFILE_TEXT);
        const { result } = renderHook(() => useMemberBoundAssemblies(SELLER));
        await waitFor(() => expect(result.current.status).toBe("present"));
        expect(fetchCappedBinaryMock).toHaveBeenCalledTimes(1);
        expect(String(fetchCappedBinaryMock.mock.calls[0][0])).toMatch(new RegExp(`/ipfs/${memberProfile.uri.slice("ipfs://".length)}$`));
        const r = result.current;
        expect(r.status === "present" && r.value.map((a) => a.slug)).toEqual(["asm-0101010101010101"]);
    });
});
