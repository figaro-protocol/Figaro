import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

// One client object across renders, as wagmi returns: the hook's effect is keyed on it.
const client = {};
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ client: () => client }));
vi.mock("@/lib/registries/contracts", () => ({ REGISTRY_CONTRACTS: { membersRegistry: `0x${"11".repeat(20)}` } }));
const assembliesMock = vi.fn();
vi.mock("@/lib/registries/useProcessRegistry", () => ({ usePublishedAssemblies: () => assembliesMock() }));
const activeMembersMock = vi.fn();
vi.mock("@/lib/registries/membersRegistryIndexer", () => ({ getActiveMembers: () => activeMembersMock() }));
const profileMock = vi.fn();
vi.mock("@/lib/registries/profileFetcher", () => ({ fetchMemberProfile: () => profileMock() }));
vi.mock("@/lib/registries/memberListing", () => ({
    profileToListing: (_p: unknown, address: string) => ({ address, name: "m", description: "", bindings: [{ assemblyHash: ASM }] }),
}));

import { useMemberListings } from "@/lib/registries/useMemberListings";

const ASM = `0x${"aa".repeat(32)}`;
const assemblies = { read: { status: "present", value: [{ processDesignHash: ASM }] } };

describe("useMemberListings — a failed registry read is failed, never resolved-empty", () => {
    beforeEach(() => { vi.spyOn(console, "warn").mockImplementation(() => undefined); });
    afterEach(() => { vi.clearAllMocks(); });

    it("well-formed: a member with an anchored binding lists", async () => {
        assembliesMock.mockReturnValue(assemblies);
        activeMembersMock.mockResolvedValue([{ address: "0xabc", metadataURI: "ipfs://p" }]);
        profileMock.mockResolvedValue({});
        const { result } = renderHook(() => useMemberListings());
        await waitFor(() => expect(result.current.read.status).toBe("present"));
        const r = result.current.read;
        expect(r.status === "present" && r.value).toHaveLength(1);
    });

    it("the MembersRegistry read throws: failed", async () => {
        assembliesMock.mockReturnValue(assemblies);
        activeMembersMock.mockRejectedValue(new Error("rate limited: 429 Too Many Requests"));
        const { result } = renderHook(() => useMemberListings());
        await waitFor(() => expect(result.current.read.status).toBe("failed"));
        expect(result.current.read).toEqual({ status: "failed" });
    });

    it("the list of keys (process design kind) read failed: failed — the binding cross-check never rejects every member against an empty set", async () => {
        assembliesMock.mockReturnValue({ read: { status: "failed" } });
        activeMembersMock.mockResolvedValue([{ address: "0xabc", metadataURI: "ipfs://p" }]);
        profileMock.mockResolvedValue({});
        const { result } = renderHook(() => useMemberListings());
        await waitFor(() => expect(result.current.read.status).toBe("failed"));
        expect(activeMembersMock).not.toHaveBeenCalled();
    });

    it("one member's profile no gateway answered with: that member is left out, and the others list", async () => {
        assembliesMock.mockReturnValue(assemblies);
        activeMembersMock.mockResolvedValue([{ address: "0xabc", metadataURI: "ipfs://p" }, { address: "0xdef", metadataURI: "ipfs://q" }]);
        profileMock.mockRejectedValueOnce(new Error("no gateway answered")).mockResolvedValue({});
        const { result } = renderHook(() => useMemberListings());
        await waitFor(() => expect(result.current.read.status).toBe("present"));
        const r = result.current.read;
        expect(r.status === "present" && r.value.map((l) => l.address)).toEqual(["0xdef"]);
    });
});
