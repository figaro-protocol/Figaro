/**
 * The pages of `app/(app)` and `app/(tools)` whose view is a client component:
 * each one's link card rides on a pass-through layout (or, for /contracts, on
 * the page). The card must be the page's own words, with the site name and
 * the card image a hand-written block would drop, and the layout must add
 * nothing around the page.
 */
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { ogCard } from "@/lib/shared/pageMetadata";

vi.mock("@/app/(app)/contracts/_components/ContractsView", () => ({ ContractsView: () => <p>the contracts view</p> }));

type RouteModule = { metadata: Metadata; default: (props: { children: ReactNode }) => ReactNode };

const LAYOUTS: [string, () => Promise<RouteModule>, string][] = [
    ["/evidence-display", () => import("@/app/(app)/evidence-display/layout"), "Process evidence"],
    ["/orders/view", () => import("@/app/(app)/orders/view/layout"), "Order status"],
    ["/s/checkout", () => import("@/app/(app)/s/checkout/layout"), "Checkout"],
    ["/s/view", () => import("@/app/(app)/s/view/layout"), "Member catalog"],
    ["/sign", () => import("@/app/(app)/sign/layout"), "Counter-sign"],
    ["/processes/designer/edit", () => import("@/app/(tools)/processes/designer/edit/layout"), "Edit process design"],
    ["/processes/designer/view", () => import("@/app/(tools)/processes/designer/view/layout"), "Process design"],
];

/** The metadata of a page named `name`: its own words in the card `withOg` builds. */
const ownCard = (name: string, description: string): Metadata => ({ title: `${name} — Figaro`, description, ...ogCard(name, description) });

describe.each(LAYOUTS)("the %s layout", (_route, load, name) => {
    it("carries the page's own link card, with the site name and the card image", async () => {
        const { metadata } = await load();
        expect(metadata).toEqual(ownCard(name, metadata.description as string));
        expect((metadata.description as string).length).toBeGreaterThan(20);
    });

    it("renders the page and nothing around it", async () => {
        const { default: Layout } = await load();
        const { container } = render(<Layout><p>the page</p></Layout>);
        expect(container.innerHTML).toBe("<p>the page</p>");
    });
});

describe("the link cards of these routes", () => {
    it("are each a different title and a different description", async () => {
        const all = await Promise.all(LAYOUTS.map(([, load]) => load()));
        expect(new Set(all.map((mod) => mod.metadata.title)).size).toBe(LAYOUTS.length);
        expect(new Set(all.map((mod) => mod.metadata.description)).size).toBe(LAYOUTS.length);
    });
});

describe("the /contracts page", () => {
    it("is the contracts view, under its own link card", async () => {
        const page = await import("@/app/(app)/contracts/page");
        expect(page.metadata).toEqual(ownCard("The code at these addresses", page.metadata.description as string));
        render(<page.default />);
        expect(screen.getByText("the contracts view")).toBeInTheDocument();
    });
});

describe("the /evidence-display loading state", () => {
    it("claims nothing while the page loads: no words, no link, no control", async () => {
        const { default: Loading } = await import("@/app/(app)/evidence-display/loading");
        const { container } = render(<Loading />);
        expect(container.firstElementChild).not.toBeNull();
        expect(container.textContent).toBe("");
        expect(container.querySelector("a, button, input")).toBeNull();
    });
});
