/**
 * useMemberProfileDocument — a member's profile document as a read with its
 * states kept apart: pending with no URI and while it is read, failed when
 * the read threw, absent when what answered is no profile, present otherwise.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

const fetchMemberProfile = vi.fn();
vi.mock("@/lib/registries/profileFetcher", () => ({
    fetchMemberProfile: (uri: string) => fetchMemberProfile(uri),
}));

import { useMemberProfileDocument } from "@/lib/registries/useMemberProfileDocument";

describe("useMemberProfileDocument", () => {
    beforeEach(() => { fetchMemberProfile.mockReset(); });

    it.each([null, undefined, ""])("asks nothing and is pending with no URI (%s)", (uri) => {
        const { result } = renderHook(() => useMemberProfileDocument(uri));
        expect(result.current.status).toBe("pending");
        expect(fetchMemberProfile).not.toHaveBeenCalled();
    });

    it("is present with the profile the URI answers with", async () => {
        fetchMemberProfile.mockResolvedValue({ name: "A member" });
        const { result } = renderHook(() => useMemberProfileDocument("ipfs://profile"));
        expect(result.current.status).toBe("pending");
        await waitFor(() => expect(result.current).toEqual({ status: "present", value: { name: "A member" } }));
        expect(fetchMemberProfile).toHaveBeenCalledWith("ipfs://profile");
    });

    it("is absent when what answered is no profile", async () => {
        fetchMemberProfile.mockResolvedValue(null);
        const { result } = renderHook(() => useMemberProfileDocument("ipfs://profile"));
        await waitFor(() => expect(result.current.status).toBe("absent"));
    });

    it("is failed, not absent, when the read threw", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        fetchMemberProfile.mockRejectedValue(new Error("no gateway answered"));
        const { result } = renderHook(() => useMemberProfileDocument("ipfs://profile"));
        await waitFor(() => expect(result.current.status).toBe("failed"));
        warn.mockRestore();
    });

    it("a new URI is pending until its own document answers", async () => {
        fetchMemberProfile.mockImplementation(async (uri: string) => ({ name: uri }));
        const { result, rerender } = renderHook(({ uri }: { uri: string }) => useMemberProfileDocument(uri), { initialProps: { uri: "ipfs://one" } });
        await waitFor(() => expect(result.current).toEqual({ status: "present", value: { name: "ipfs://one" } }));
        rerender({ uri: "ipfs://two" });
        expect(result.current.status).toBe("pending");
        await waitFor(() => expect(result.current).toEqual({ status: "present", value: { name: "ipfs://two" } }));
    });
});
