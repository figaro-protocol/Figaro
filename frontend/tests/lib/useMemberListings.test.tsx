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

import { useMemberListings } from "@/lib/registries/useMemberListings";

const ASM = `0x${"aa".repeat(32)}`;
const UNPUBLISHED = `0x${"bb".repeat(32)}`;
const assemblies = { read: { status: "present", value: [{ processDesignHash: ASM }] } };
/** A member profile as the profile reader returns it, binding the given process designs. */
const profileBinding = (processDesignHash: string, n: number) => ({ bindingId: `b-${n}`, subjectAddress: "0xabc", processDesignHash });
const profileOf = (name: string, ...hashes: string[]) => ({ name, processBindings: hashes.map(profileBinding) });

describe("useMemberListings — a failed registry read is failed, never resolved-empty", () => {
    beforeEach(() => { vi.spyOn(console, "warn").mockImplementation(() => undefined); });
    afterEach(() => { vi.clearAllMocks(); });

    it("well-formed: a member with an anchored binding lists", async () => {
        assembliesMock.mockReturnValue(assemblies);
        activeMembersMock.mockResolvedValue([{ address: "0xabc", metadataURI: "ipfs://p" }]);
        profileMock.mockResolvedValue(profileOf("Mara", ASM));
        const { result } = renderHook(() => useMemberListings());
        await waitFor(() => expect(result.current.read.status).toBe("present"));
        const r = result.current.read;
        expect(r.status === "present" && r.value).toEqual([
            expect.objectContaining({ address: "0xabc", name: "Mara", bindings: [{ assemblyHash: ASM }] }),
        ]);
    });

    it("a member whose profile claims only a binding the list of keys does not hold lists, with no binding", async () => {
        assembliesMock.mockReturnValue(assemblies);
        activeMembersMock.mockResolvedValue([{ address: "0xabc", metadataURI: "ipfs://p" }]);
        profileMock.mockResolvedValue(profileOf("Claimant", UNPUBLISHED));
        const { result } = renderHook(() => useMemberListings());
        await waitFor(() => expect(result.current.read.status).toBe("present"));
        const r = result.current.read;
        expect(r.status === "present" && r.value).toEqual([
            expect.objectContaining({ address: "0xabc", name: "Claimant", bindings: [] }),
        ]);
    });

    it("a member whose profile has only a buyer side lists", async () => {
        assembliesMock.mockReturnValue(assemblies);
        activeMembersMock.mockResolvedValue([{ address: "0xabc", metadataURI: "ipfs://p" }]);
        profileMock.mockResolvedValue({ name: "Buyer Only", buyerAssemblies: [{ processDesignHash: ASM }] });
        const { result } = renderHook(() => useMemberListings());
        await waitFor(() => expect(result.current.read.status).toBe("present"));
        const r = result.current.read;
        expect(r.status === "present" && r.value.map((l) => l.name)).toEqual(["Buyer Only"]);
    });

    it("a member with one anchored and one claimed-only binding lists with the anchored one alone", async () => {
        assembliesMock.mockReturnValue(assemblies);
        activeMembersMock.mockResolvedValue([{ address: "0xabc", metadataURI: "ipfs://p" }]);
        profileMock.mockResolvedValue(profileOf("Mixed", UNPUBLISHED, ASM));
        const { result } = renderHook(() => useMemberListings());
        await waitFor(() => expect(result.current.read.status).toBe("present"));
        const r = result.current.read;
        expect(r.status === "present" && r.value.map((l) => l.bindings)).toEqual([[{ assemblyHash: ASM }]]);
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
        profileMock.mockResolvedValue(profileOf("Mara", ASM));
        const { result } = renderHook(() => useMemberListings());
        await waitFor(() => expect(result.current.read.status).toBe("failed"));
        expect(activeMembersMock).not.toHaveBeenCalled();
    });

    it("one member's profile no gateway answered with: that member is left out, and the others list", async () => {
        assembliesMock.mockReturnValue(assemblies);
        activeMembersMock.mockResolvedValue([{ address: "0xabc", metadataURI: "ipfs://p" }, { address: "0xdef", metadataURI: "ipfs://q" }]);
        profileMock.mockRejectedValueOnce(new Error("no gateway answered")).mockResolvedValue(profileOf("Dee", ASM));
        const { result } = renderHook(() => useMemberListings());
        await waitFor(() => expect(result.current.read.status).toBe("present"));
        const r = result.current.read;
        expect(r.status === "present" && r.value.map((l) => l.address)).toEqual(["0xdef"]);
    });
});
