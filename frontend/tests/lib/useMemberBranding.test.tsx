/**
 * useMemberBranding: the logo and the cover a member's page shows come from
 * the member's profile as every other reader takes it (`fetchMemberProfile`).
 * A document that reader refuses is no profile, so nothing of it is shown.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { IMAGE_CID, gatewayServes, uriOfText } from "../support/contentAddress";
import { BUYER, SELLER, TOKEN } from "../support/parties";

const registry = vi.hoisted(() => ({ uris: {} as Record<string, string> }));
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock());
vi.mock("@/lib/registries/membersRegistryIndexer", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/membersRegistryIndexer")>()),
    getMemberMetadataURI: async (_chainId: number, member: string) => {
        if (registry.uris[member] === "unread") throw new Error("the node did not answer");
        return registry.uris[member] ?? null;
    },
}));

import { useMemberBranding } from "@/lib/registries/useMemberBranding";

const BRANDING = { logoURI: `ipfs://${IMAGE_CID}`, coverImageURI: `ipfs://${IMAGE_CID}`, coverImageAlt: "Two cranes on the quay" };

/** The registry names `doc` as `member`'s profile, and every gateway serves it. */
function publishes(member: string, doc: object) {
    const text = JSON.stringify(doc);
    registry.uris[member] = uriOfText(text);
    return gatewayServes(text);
}

afterEach(() => {
    vi.restoreAllMocks();
    registry.uris = {};
});

async function brandingOf(member: `0x${string}`) {
    const { result } = renderHook(() => useMemberBranding(member));
    expect(result.current).toMatchObject({ branding: null, isLoading: true });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    return result.current.branding;
}

describe("useMemberBranding", () => {
    it("is the branding of the member's profile", async () => {
        publishes(SELLER, { name: "Harbor Crane Co", branding: BRANDING });
        expect(await brandingOf(SELLER)).toEqual(BRANDING);
    });

    it.each([
        ["has no name", {}],
        ["accepts tokens and names no default one", { name: "Harbor Crane Co", acceptedTokens: [{ address: TOKEN, symbol: "TKN" }] }],
    ])("is nothing for a document that %s: no reader takes it as a profile", async (_why, doc) => {
        publishes(SELLER, { ...doc, branding: BRANDING });
        expect(await brandingOf(SELLER)).toBeNull();
    });

    it("is nothing for a profile with no branding, and for a wallet with no profile", async () => {
        publishes(SELLER, { name: "Bare member" });
        expect(await brandingOf(SELLER)).toBeNull();
        registry.uris = {};
        expect(await brandingOf(SELLER)).toBeNull();
    });

    it("reads the document once for every part of the page that shows it", async () => {
        const gateway = publishes(SELLER, { name: "Read once", branding: BRANDING });
        await brandingOf(SELLER);
        const asked = gateway.mock.calls.length;
        expect(asked).toBeGreaterThan(0);
        await brandingOf(SELLER);
        expect(gateway).toHaveBeenCalledTimes(asked);
    });

    it("another wallet's branding goes as the wallet changes, and nothing stands in for a read that fails", async () => {
        publishes(SELLER, { name: "Harbor Crane Co", branding: BRANDING });
        const { result, rerender } = renderHook(({ member }) => useMemberBranding(member), { initialProps: { member: SELLER as `0x${string}` } });
        await waitFor(() => expect(result.current.branding).toEqual(BRANDING));
        registry.uris[BUYER] = "unread";
        rerender({ member: BUYER });
        expect(result.current).toEqual({ branding: null, isLoading: true });
        await waitFor(() => expect(result.current).toEqual({ branding: null, isLoading: false }));
    });

    it("asks nothing and is not loading with no wallet", () => {
        const { result } = renderHook(() => useMemberBranding(undefined));
        expect(result.current).toMatchObject({ branding: null, isLoading: false });
    });
});
