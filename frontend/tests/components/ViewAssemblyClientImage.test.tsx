/**
 * The designer view page (`/processes/designer/view`) shows the image the
 * pinned process design document names, through the component the cards use
 * (`ProcessDesignImageView`). A document that names none shows nothing, and
 * an image that fails to load leaves nothing in its place.
 *
 * Stood in: the registry's event read and the gateway fetch of the pinned
 * document (`fetchHydratedAssembly`), and the list of keys' `bindings` read.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { deriveProcessDesignSlug } from "@/lib/shared/assembly";

const AUTHOR = ANVIL_ACCOUNTS[1];
const HASH = `0x${"ab".repeat(32)}` as const;
const SLUG = deriveProcessDesignSlug(HASH);
const CID = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";

const mocks = vi.hoisted(() => ({ doc: {} as Record<string, unknown> }));
const CLIENT = { chain: { id: 31337 }, readContract: async () => [AUTHOR, 1n, false, "ipfs://a"] };

vi.mock("next/navigation", () => ({
    useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
    useSearchParams: () => new URLSearchParams(),
}));
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => undefined, client: () => CLIENT }));
vi.mock("@/lib/registries/contracts", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/contracts")>()),
    getKeyRegistry: () => "0x3333333333333333333333333333333333333333",
}));
vi.mock("@/lib/registries/useProcessRegistry", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/useProcessRegistry")>()),
    usePublishedAssemblies: () => ({
        read: { status: "present", value: [{ slug: SLUG, processDesignHash: HASH, contentURI: "ipfs://a", registeredBy: AUTHOR, stakeWithdrawn: false }] },
        refetch: () => undefined,
    }),
    fetchHydratedAssembly: async () => ({ assembly: { name: "Point of sale", agreements: [], ...mocks.doc }, agreements: {} }),
}));
vi.mock("@/lib/registries/useWithdrawStake", () => ({ useWithdrawAssembly: () => ({ withdraw: vi.fn() }) }));
vi.mock("@/lib/registries/withdrawGate", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/registries/withdrawGate")>();
    const gate = { status: "present", value: { canWithdraw: true, inFlightCount: 0, unverifiedCount: 0 } };
    return { ...actual, useWithdrawGate: () => ({ gate }) };
});
vi.mock("@/lib/designer/assemblyToDraft", () => ({ assemblyToOrders: () => [] }));
vi.mock("@/lib/designer/publishAssembly", () => ({ usePublishAssembly: () => ({ publish: vi.fn() }) }));
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => ({ loaded: true, version: 0 }) }));
vi.mock("@/components/runtime/TopologyCanvas", () => ({ TopologyCanvas: () => null }));
vi.mock("@/app/(tools)/processes/designer/_components/AgreementDrawer", () => ({ AgreementDrawer: () => null }));
vi.mock("@/app/(tools)/processes/designer/_components/AssemblyTermsPanel", () => ({ AssemblyTermsPanel: () => null }));
vi.mock("@/app/(tools)/processes/designer/_components/AssemblyIdentity", () => ({ AssemblyIdentity: () => null }));

import { ViewAssemblyClient } from "@/app/(tools)/processes/designer/view/ViewAssemblyClient";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";

beforeEach(() => {
    mocks.doc = {};
});

describe("the designer view page — the process design's image", () => {
    it("shows the image the pinned document names, with the designer's words as alt", async () => {
        mocks.doc = { imageURI: `ipfs://${CID}`, imageAlt: "A harbor at dawn" };
        render(<ViewAssemblyClient slug={SLUG} />);
        const img = await screen.findByAltText("A harbor at dawn", undefined, { timeout: 15_000 });
        expect(img.getAttribute("src")).toContain(CID);
    }, 30_000);

    it("shows no image when the document names none", async () => {
        const { container } = render(<ViewAssemblyClient slug={SLUG} />);
        await screen.findByText("Point of sale", undefined, { timeout: 15_000 });
        expect(container.querySelector("img")).toBeNull();
    }, 30_000);

    it("leaves nothing in its place when the image fails to load", async () => {
        mocks.doc = { imageURI: `ipfs://${CID}`, imageAlt: "A harbor at dawn" };
        const { container } = render(<ViewAssemblyClient slug={SLUG} />);
        const img = await screen.findByAltText("A harbor at dawn", undefined, { timeout: 15_000 });
        fireEvent.error(img);
        expect(container.querySelector("img")).toBeNull();
    }, 30_000);
});
