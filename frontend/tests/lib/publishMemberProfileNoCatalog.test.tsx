/**
 * usePublishMemberProfile — a member need not sell anything. A member with no
 * catalog item publishes its profile with no catalog: nothing is pinned for a
 * catalog, the profile carries no `catalogURI`, and the registry is written.
 *
 * The registry write: a wallet not yet registered sends `register(profileURI)`
 * with the registry's stake; a registered one sends `updateProfile(profileURI)`
 * with no value — each simulated before it is sent and held to its receipt.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { TX, CONFIGURED_MEMBERS_REGISTRY as REGISTRY } from "../support/writeSiteMock";
import { STAKE, w } from "../support/membersRegistryWrites";

const catalogPins = vi.hoisted(() => [] as unknown[]);
vi.mock("@/lib/registries/catalogPublisher", () => ({
    publishMemberCatalog: async (catalog: unknown) => {
        catalogPins.push(catalog);
        return { uri: "ipfs://bafycatalog" };
    },
}));

import { SEALING_KEY_SCHEME, generateOrderKeypair } from "@figaro-protocol/sdk/handoff";
import { IMAGE_CID } from "../support/contentAddress";
import { acted } from "../support/readStates";
import { usePublishMemberProfile } from "@/lib/registries/usePublishMemberProfile";

beforeEach(() => { catalogPins.length = 0; });

describe("usePublishMemberProfile — a member with no catalog item", () => {
    it("publishes the profile with no catalog and registers it", async () => {
        const { result } = renderHook(() => usePublishMemberProfile());
        let outcome: Awaited<ReturnType<typeof result.current.publish>> | undefined;
        await act(async () => {
            outcome = await result.current.publish({
                profileMetadata: { subjectAddress: w.wallet, name: "Buyer-only member" },
                items: [],
                wallet: w.wallet,
            });
        });
        expect(catalogPins).toHaveLength(0);
        expect(w.profilePins).toHaveLength(1);
        expect(w.profilePins[0]).not.toHaveProperty("catalogURI");
        expect(w.write).toHaveBeenCalledWith(expect.objectContaining({ functionName: "register", args: ["ipfs://bafyprofile"] }));
        expect(outcome).toMatchObject({ profileURI: "ipfs://bafyprofile" });
        expect(outcome?.catalogURI).toBeUndefined();
    });

    it("a member with items still pins its catalog and links it", async () => {
        const { result } = renderHook(() => usePublishMemberProfile());
        await act(async () => {
            await result.current.publish({
                profileMetadata: { subjectAddress: w.wallet, name: "Seller" },
                items: [{ id: "i", name: "Item", description: "", price: "1", available: true }],
                wallet: w.wallet,
            });
        });
        expect(catalogPins).toHaveLength(1);
        expect(w.profilePins[0]).toMatchObject({ catalogURI: "ipfs://bafycatalog" });
    });
});

describe("usePublishMemberProfile — the registry write", () => {
    async function publish() {
        const { result } = renderHook(() => usePublishMemberProfile());
        await act(async () => {
            await result.current.publish({ profileMetadata: { subjectAddress: w.wallet, name: "Member" }, items: [], wallet: w.wallet });
        });
    }
    const sent = () => w.write.mock.calls.map(([c]) => ({ address: c.address, functionName: c.functionName, args: c.args, value: c.value }));
    const simulated = () => (w.client.simulateContract as ReturnType<typeof vi.fn>).mock.calls.map(([c]) => ({ address: c.address, functionName: c.functionName, args: c.args, value: c.value }));

    it("a wallet not yet registered sends register(profileURI) with the registry's stake, simulated first and held to its receipt", async () => {
        await publish();
        expect(sent()).toEqual([{ address: REGISTRY, functionName: "register", args: ["ipfs://bafyprofile"], value: STAKE }]);
        expect(simulated()).toEqual(sent());
        expect(w.client.waitForTransactionReceipt).toHaveBeenCalledWith({ hash: TX, onReplaced: expect.any(Function) });
    });

    it("a registered wallet sends updateProfile(profileURI) with no value", async () => {
        w.registered = true;
        await publish();
        expect(sent()).toEqual([{ address: REGISTRY, functionName: "updateProfile", args: ["ipfs://bafyprofile"], value: undefined }]);
        expect(simulated()).toEqual(sent());
    });

    it("the call sent for register and for updateProfile is the registry's one builder's, membersRegistryCall, with its revert table", async () => {
        const { membersRegistryCall } = await import("@/lib/registries/useMembersRegistry");
        await publish();
        w.registered = true;
        await publish();
        const built = [
            membersRegistryCall(REGISTRY, w.wallet, "register", ["ipfs://bafyprofile"], STAKE),
            membersRegistryCall(REGISTRY, w.wallet, "updateProfile", ["ipfs://bafyprofile"], undefined),
        ];
        const fields = (c: Record<string, unknown>) => ({ address: c.address, abi: c.abi, functionName: c.functionName, args: c.args, value: c.value, account: c.account });
        expect(w.write.mock.calls.map(([c]) => fields(c))).toEqual(built.map((c) => fields(c as unknown as Record<string, unknown>)));
        // The builder carries the registry's revert table.
        expect(built[0].revertMessage?.("AlreadyRegistered", [])).toMatch(/already registered/);
    });
});

describe("usePublishMemberProfile — a member already registered replaces its profile", () => {
    const SEALING_KEY = { scheme: SEALING_KEY_SCHEME, publicKeyHex: generateOrderKeypair().publicKeyHex };
    const PRIOR = {
        subjectAddress: w.wallet, name: "Member", specialty: "Bread",
        branding: { logoURI: `ipfs://${IMAGE_CID}` },
        catalogURI: "ipfs://bafyoldcatalog", handoffSealingKey: SEALING_KEY,
    };
    const publish = () => {
        const { result } = renderHook(() => usePublishMemberProfile());
        return acted(() => result.current.publish({
            // The wizard names every field it asks for, the empty ones too.
            profileMetadata: { subjectAddress: w.wallet, name: "Member renamed", specialty: undefined, branding: PRIOR.branding },
            items: [], wallet: w.wallet,
        }));
    };
    beforeEach(() => { w.registered = true; w.published.profile = PRIOR; });

    it("keeps the sealing key it published, which the wizard does not ask for, and drops what the draft leaves empty", async () => {
        expect((await publish()).caught).toBeUndefined();
        expect(w.profilePins).toEqual([{
            subjectAddress: w.wallet, name: "Member renamed", branding: PRIOR.branding, handoffSealingKey: SEALING_KEY,
        }]);
    });

    it("unpins the profile and the catalog it replaces, and keeps the logo the new profile still names", async () => {
        expect((await publish()).caught).toBeUndefined();
        expect(w.unpinned).toEqual(["bafypriorprofile", "bafyoldcatalog"]);
    });

    it("keeps the profile pinned when the new one is the same document at the same address", async () => {
        w.published.uri = "ipfs://bafyprofile";
        expect((await publish()).caught).toBeUndefined();
        expect(w.unpinned).toEqual(["bafyoldcatalog"]);
    });

    it.each([
        ["no gateway answers with", new Error("no gateway answered")],
        ["is no profile this site takes", null],
    ])("pins and sends nothing when the published profile is one %s", async (_why, profile) => {
        w.published.profile = profile;
        expect(String((await publish()).caught)).toMatch(/published profile could not be read, so nothing was published/);
        expect(w.profilePins).toEqual([]);
        expect(w.write).not.toHaveBeenCalled();
    });
});
