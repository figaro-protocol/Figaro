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
import "../support/clauseSpecsLoaded";
import { SLUG, publishedBy } from "../support/designerViewPage";
import { fireEvent, render, screen } from "@testing-library/react";

const AUTHOR = ANVIL_ACCOUNTS[1];
const CID = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";

const mocks = vi.hoisted(() => ({ doc: {} as Record<string, unknown> }));
const CLIENT = { chain: { id: 31337 }, readContract: async () => [AUTHOR, 1n, false, "ipfs://a"] };

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => undefined, client: () => CLIENT }));
vi.mock("@/lib/registries/useProcessRegistry", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/useProcessRegistry")>()),
    usePublishedAssemblies: () => publishedBy(AUTHOR),
    fetchHydratedAssembly: async () => ({ assembly: { name: "Point of sale", agreements: [], ...mocks.doc }, agreements: {} }),
}));
vi.mock("@/lib/registries/useWithdrawStake", () => ({ useWithdrawAssembly: () => ({ withdraw: vi.fn() }) }));
vi.mock("@/lib/registries/withdrawGate", async (importOriginal) =>
    (await import("../support/designerRegistriesMock")).openWithdrawGate(await importOriginal<typeof import("@/lib/registries/withdrawGate")>()));
vi.mock("@/components/runtime/TopologyCanvas", () => ({ TopologyCanvas: () => null }));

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
