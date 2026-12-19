/**
 * MemberEditCatalog into the real save and publish.
 *
 * The join under test: the editor's save → the real `publishMemberCatalog`
 * → the real `useUpdateMemberProfile.save` (merge, validate, pin) → the real
 * `useUpdateProfile` write of `MembersRegistry.updateProfile` → the unpin of
 * what the save superseded. The profile the editor starts from is read by the
 * real `useMemberProfileEditor` from the members registry's logs and the
 * pinned documents. The stand-ins are the node's log read, the IPFS pin,
 * unpin and fetch, and the wallet's write with its simulation and receipt.
 * The form child hands its items to `onSave`, as in
 * `MemberEditCatalogZeroItems.test.tsx`; its own validation is its tests'.
 *
 * What differs on a network differs here: the profile, the old catalog and
 * the new catalog are three documents under three CIDs, and the profile
 * carries fields the catalog editor never touches.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Hex } from "@figaro-protocol/sdk";
import type { CatalogItemMetadata, UnitSystem } from "@/lib/registries/memberCatalogMetadata";

const SELLER = ANVIL_ACCOUNTS[2] as Hex;
const CURRENCY = `0x${"ab".repeat(20)}` as Hex;
const DESIGN = `0x${"d5".repeat(32)}` as Hex;

const OLD_ITEM: CatalogItemMetadata = { id: "bread", name: "Bread", description: "", price: "2", available: true };
const NEW_ITEMS: CatalogItemMetadata[] = [
    { id: "bread", name: "Bread", description: "", price: "3", available: true },
    { id: "jam", name: "Jam", description: "", price: "4", available: true },
];

type Call = { address: string; functionName: string; args: readonly unknown[]; account: string };

const page = vi.hoisted(() => ({
    /** The CIDs pinned and unpinned by the page, in order. */
    pinned: [] as string[],
    unpinned: [] as string[],
    /** The calls the wallet was asked to simulate and to send. */
    simulated: [] as Call[],
    written: [] as Call[],
    replaced: [] as string[],
}));

vi.mock("next/navigation", () => ({
    useRouter: () => ({ replace: (to: string) => { page.replaced.push(to); }, push: () => undefined }),
}));
vi.mock("wagmi", () => {
    const client = {
        chain: { id: 31337 },
        simulateContract: async (call: Call) => { page.simulated.push(call); },
        waitForTransactionReceipt: async () => ({ status: "success" }),
    };
    return {
        useAccount: () => ({ address: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC", isConnected: true }),
        useChainId: () => 31337,
        usePublicClient: () => client,
        useWriteContract: () => ({
            writeContractAsync: async (call: Call) => {
                page.written.push(call);
                return `0x${"7a".repeat(32)}`;
            },
            data: undefined, isPending: false, error: null,
        }),
        useWaitForTransactionReceipt: () => ({ isLoading: false, isSuccess: false, data: undefined }),
    };
});
vi.mock("@/lib/shared/useMounted", () => ({ useMounted: () => true }));
vi.mock("@/lib/core/eventCache", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/core/eventCache")>()),
    ...(await import("../support/registryNet")).logReads(),
}));
vi.mock("@/lib/registries/contracts", async (importOriginal) =>
    (await import("../support/registryNet")).registryContracts(await importOriginal<typeof import("@/lib/registries/contracts")>()));
vi.mock("@/lib/shared/ipfsService", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/shared/ipfsService")>();
    const { cidOf, net, pinnedDocuments } = await import("../support/registryNet");
    // The pin transport: the node stores the bytes under their CID, and drops them on unpin.
    Object.assign(actual.DEFAULT_IPFS_SERVICE, {
        pinJSON: async (data: unknown) => {
            const text = JSON.stringify(data);
            const cid = cidOf(text);
            net.served.set(cid, text);
            page.pinned.push(cid);
            return cid;
        },
        unpin: async (cid: string) => {
            page.unpinned.push(cid);
            net.served.delete(cid);
        },
    });
    return pinnedDocuments(actual);
});
// The form's own validation is its tests'; here it hands the items to onSave.
vi.mock("@/components/members/OnboardingCatalogForm", () => ({
    OnboardingCatalogForm: ({ onSave, externalError }: {
        onSave: (items: CatalogItemMetadata[], unitSystem: UnitSystem) => Promise<void>; externalError?: string | null;
    }) => (
        <div data-testid="catalog-form">
            <button type="button" onClick={() => void onSave([], "metric").catch(() => undefined)}>save no items</button>
            <button type="button" onClick={() => void onSave(NEW_ITEMS, "metric").catch(() => undefined)}>save two items</button>
            {externalError && <p data-testid="form-error">{externalError}</p>}
        </div>
    ),
}));

import { MemberEditCatalog } from "@/components/members/MemberEditCatalog";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";
import { MEMBERS_REGISTRY, clearNet, memberRegistered, net, pin } from "../support/registryNet";

/** Pins `body` as a registrant did before the page opened. */
function pinned(body: unknown): { cid: string; uri: string } {
    const uri = pin(body);
    return { cid: uri.slice("ipfs://".length), uri };
}

const servedJson = (cid: string) => JSON.parse(net.served.get(cid)!) as Record<string, unknown>;

describe("MemberEditCatalog — the save, through the real publish and the real profile update", () => {
    let oldCatalog: { cid: string; uri: string };
    let oldProfile: { cid: string; uri: string };
    let seq = 0;

    beforeEach(() => {
        cleanup();
        window.localStorage.clear();
        clearNet();
        page.pinned = [];
        page.unpinned = [];
        page.simulated = [];
        page.written = [];
        page.replaced = [];
        seq += 1;

        // Each case starts from documents of its own, so no cached read of another case answers.
        oldCatalog = pinned({ subjectAddress: SELLER, version: `1.${seq}.0`, items: [OLD_ITEM] });
        oldProfile = pinned({
            name: `Bakery ${seq}`,
            description: "Bread every morning",
            defaultTokenAddress: CURRENCY,
            acceptedTokens: [{ address: CURRENCY, symbol: "DNM", decimals: 18 }],
            processBindings: [{ bindingId: "b1", subjectAddress: SELLER, processDesignHash: DESIGN, coSellerBindings: [] }],
            catalogURI: oldCatalog.uri,
        });
        memberRegistered(SELLER, oldProfile.uri, 50n);
    });

    it("with items: pins the new catalog, pins the profile linking it with every other field kept, writes updateProfile, and unpins what it superseded", async () => {
        render(<MemberEditCatalog />);
        const save = await screen.findByRole("button", { name: "save two items" }, { timeout: 5000 });
        await act(async () => { fireEvent.click(save); });
        await waitFor(() => expect(page.unpinned.length).toBeGreaterThan(0), { timeout: 5000 });

        // Two pins, in order: the catalog, then the profile that names it.
        expect(page.pinned).toHaveLength(2);
        const [catalogCid, profileCid] = page.pinned;
        expect(servedJson(catalogCid)).toEqual({ subjectAddress: SELLER, items: NEW_ITEMS, version: `1.${seq}.0`, unitSystem: "metric" });
        const profile = servedJson(profileCid);
        expect(profile.catalogURI).toBe(`ipfs://${catalogCid}`);
        expect(profile.name).toBe(`Bakery ${seq}`);
        expect(profile.description).toBe("Bread every morning");
        expect(profile.defaultTokenAddress).toBe(CURRENCY);
        expect(profile.processBindings).toEqual([{ bindingId: "b1", subjectAddress: SELLER, processDesignHash: DESIGN, coSellerBindings: [] }]);

        // One write, simulated first: the registry's updateProfile with the new profile's URI, from the member.
        const call = { address: MEMBERS_REGISTRY, functionName: "updateProfile", args: [`ipfs://${profileCid}`], account: SELLER };
        expect(page.simulated).toHaveLength(1);
        expect(page.simulated[0]).toMatchObject(call);
        expect(page.written).toHaveLength(1);
        expect(page.written[0]).toMatchObject(call);

        // The superseded profile and the catalog it named are unpinned; the new ones stay.
        expect([...page.unpinned].sort()).toEqual([oldProfile.cid, oldCatalog.cid].sort());
        expect(net.served.has(catalogCid)).toBe(true);
        expect(net.served.has(profileCid)).toBe(true);
    });

    it("with no item: pins no catalog, pins the profile without a catalog link, and writes updateProfile with it", async () => {
        render(<MemberEditCatalog />);
        const save = await screen.findByRole("button", { name: "save no items" }, { timeout: 5000 });
        await act(async () => { fireEvent.click(save); });
        await waitFor(() => expect(page.unpinned.length).toBeGreaterThan(0), { timeout: 5000 });

        expect(page.pinned).toHaveLength(1);
        const profile = servedJson(page.pinned[0]);
        expect("catalogURI" in profile).toBe(false);
        expect(profile.name).toBe(`Bakery ${seq}`);
        expect(page.written).toHaveLength(1);
        expect(page.written[0]).toMatchObject({ address: MEMBERS_REGISTRY, functionName: "updateProfile", args: [`ipfs://${page.pinned[0]}`], account: SELLER });
        expect([...page.unpinned].sort()).toEqual([oldProfile.cid, oldCatalog.cid].sort());
    });

    it("a wallet the registry does not hold is sent to the member's start page, and no form renders", async () => {
        net.logs.clear();
        render(<MemberEditCatalog />);
        await waitFor(() => expect(page.replaced).toContain("/members/manage"), { timeout: 5000 });
        expect(screen.queryByTestId("catalog-form")).toBeNull();
        expect(page.pinned).toHaveLength(0);
        expect(page.written).toHaveLength(0);
    });
});
