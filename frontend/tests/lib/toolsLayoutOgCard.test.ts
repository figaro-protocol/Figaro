/**
 * The (tools) layout's Open Graph block replaces the root layout's wholesale,
 * so it must carry the site name and the card image itself: it is built by
 * `ogCard`, the builder `withOg` uses, and keeps its own title and description.
 */
import { describe, expect, it, vi } from "vitest";
import { ogCard, withOg } from "@/lib/shared/pageMetadata";

vi.mock("@/app/providers", () => ({ Providers: () => null }));
vi.mock("@/components/shared/ToolsHeader", () => ({ ToolsHeader: () => null }));
vi.mock("@/components/shared/WalletTierFooter", () => ({ WalletTierFooter: () => null }));

const IMAGE = { url: "/opengraph-image", width: 1200, height: 630, alt: "My word is my bond" };

describe("the Open Graph card", () => {
    it("ogCard sets the site name, the image and the twitter card around the given words", () => {
        expect(ogCard("A title", "A description")).toEqual({
            openGraph: { title: "A title", description: "A description", siteName: "Figaro", type: "website", images: [IMAGE] },
            twitter: { card: "summary_large_image", title: "A title", description: "A description", images: [IMAGE.url] },
        });
    });

    it("withOg is the page's own words in that card, the site suffix dropped from the card's title", () => {
        expect(withOg({ title: "Clauses — Figaro", description: "D" })).toEqual({
            title: "Clauses — Figaro",
            description: "D",
            ...ogCard("Clauses", "D"),
        });
    });

    it("the tools layout's card has the site name and the image, and its own words", async () => {
        const { metadata } = await import("@/app/(tools)/layout");
        expect(metadata.title).toBe("Build on Figaro — Trade Infrastructure");
        expect(metadata.openGraph).toEqual(ogCard(
            "Build on Figaro",
            "Design a trade workflow from protocol components. The protocol handles enforcement.",
        ).openGraph);
        expect(metadata.twitter).toMatchObject({ card: "summary_large_image", title: "Build on Figaro", images: [IMAGE.url] });
    });
});
