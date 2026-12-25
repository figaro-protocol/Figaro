/**
 * The designer view page (`/processes/designer/view`) shows the image the
 * pinned process design document names, through the component the cards use
 * (`ProcessDesignImageView`). A document that names none shows nothing, and
 * an image that fails to load leaves nothing in its place.
 *
 * Stood in: the registry's event read and the gateway fetch of the pinned
 * document (`fetchHydratedProcessDesign`), and the list of keys' `bindings` read.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../support/clauseSpecsLoaded";
import { AUTHOR, SLUG, publishedBy, view } from "../support/designerViewPage";
import { fireEvent, render, screen } from "@testing-library/react";

const CID = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";

const CLIENT = { chain: { id: 31337 }, readContract: async () => [AUTHOR, 1n, false, "ipfs://a"] };

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => undefined, client: () => CLIENT }));
vi.mock("@/components/runtime/TopologyCanvas", () => ({ TopologyCanvas: () => null }));

import { ViewProcessDesignClient } from "@/app/(tools)/processes/designer/view/ViewProcessDesignClient";

beforeEach(() => {
    view.doc = {};
});

describe("the designer view page — the process design's image", () => {
    it("shows the image the pinned document names, with the designer's words as alt", async () => {
        view.doc = { imageURI: `ipfs://${CID}`, imageAlt: "A harbor at dawn" };
        render(<ViewProcessDesignClient slug={SLUG} />);
        const img = await screen.findByAltText("A harbor at dawn", undefined, { timeout: 15_000 });
        expect(img.getAttribute("src")).toContain(CID);
    }, 30_000);

    it("shows no image when the document names none", async () => {
        const { container } = render(<ViewProcessDesignClient slug={SLUG} />);
        await screen.findByText("Point of sale", undefined, { timeout: 15_000 });
        expect(container.querySelector("img")).toBeNull();
    }, 30_000);

    it("the registration is read again while the document is being fetched: the first fetch's answer is dropped and the page shows the document once", async () => {
        view.doc = { imageURI: `ipfs://${CID}`, imageAlt: "A harbor at dawn" };
        const page = render(<ViewProcessDesignClient slug={SLUG} />);
        // A new read of the same registration, before the first fetch has answered.
        view.published = publishedBy(AUTHOR);
        page.rerender(<ViewProcessDesignClient slug={SLUG} />);
        await screen.findByAltText("A harbor at dawn", undefined, { timeout: 15_000 });
        expect(screen.getAllByAltText("A harbor at dawn")).toHaveLength(1);
        expect(screen.getAllByText("Point of sale").length).toBeGreaterThan(0);
    }, 30_000);

    it("leaves nothing in its place when the image fails to load", async () => {
        view.doc = { imageURI: `ipfs://${CID}`, imageAlt: "A harbor at dawn" };
        const { container } = render(<ViewProcessDesignClient slug={SLUG} />);
        const img = await screen.findByAltText("A harbor at dawn", undefined, { timeout: 15_000 });
        fireEvent.error(img);
        expect(container.querySelector("img")).toBeNull();
    }, 30_000);
});
