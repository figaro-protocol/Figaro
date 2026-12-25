/**
 * The root layout, the error page, the not-found page and the link card
 * (`app/layout.tsx`, `app/error.tsx`, `app/not-found.tsx`,
 * `app/opengraph-image.tsx`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { ogCard } from "@/lib/shared/pageMetadata";
import { siteUrl } from "@/lib/shared/siteUrl";
import { colorTokens } from "@/lib/shared/designTokenValues";

const m = vi.hoisted(() => ({ images: [] as { element: unknown; options: unknown }[] }));

vi.mock("next/font/local", () => ({
    default: (options: { variable: string }) => ({ variable: `font${options.variable}` }),
}));
vi.mock("next/og", () => ({
    ImageResponse: class {
        constructor(element: unknown, options: unknown) {
            m.images.push({ element, options });
        }
    },
}));

afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

describe("the root layout", () => {
    async function load() {
        vi.resetModules();
        return import("@/app/layout");
    }

    it("is an English document whose first link skips to the main content, with the page inside", async () => {
        const { default: RootLayout } = await load();
        const markup = renderToStaticMarkup(<RootLayout><main id="main-content">the page</main></RootLayout>);
        expect(markup).toMatch(/^<html lang="en"/);
        const firstLink = /<a\b[^>]*href="([^"]+)"[^>]*>([^<]*)<\/a>/.exec(markup);
        expect(firstLink?.[1]).toBe("#main-content");
        expect(firstLink?.[2]).toBe("Skip to content");
        expect(markup.indexOf("Skip to content")).toBeLessThan(markup.indexOf("the page"));
    });

    it("puts each of its three typefaces' variables on the document", async () => {
        const { default: RootLayout } = await load();
        const markup = renderToStaticMarkup(<RootLayout>the page</RootLayout>);
        const classes = /^<html[^>]*class="([^"]*)"/.exec(markup)?.[1].split(" ");
        expect(classes).toEqual(["font--font-inter", "font--font-noto-sans-jp", "font--font-jetbrains-mono"]);
    });

    it("shows the error's message in place of a page that throws, never a blank document", async () => {
        const { default: RootLayout } = await load();
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        function Broken(): ReactElement {
            throw new Error("the page failed to render");
        }
        // The document's own <html> and <body> are rendered inside the test page's body.
        render(<RootLayout><Broken /></RootLayout>, { container: document.documentElement, baseElement: document.documentElement });
        expect(screen.getByText("the page failed to render")).toBeInTheDocument();
        expect(errors).toHaveBeenCalled();
    });

    it("asks crawlers not to index the site, and describes it for a link preview", async () => {
        const { metadata, viewport } = await load();
        expect(metadata.robots).toEqual({ index: false, follow: false });
        expect(metadata.title).toBe("Figaro — The Figaro Ecosystem");
        expect(metadata.openGraph).toMatchObject({ title: "The Figaro Ecosystem", siteName: "Figaro", type: "website", description: metadata.description });
        expect(metadata.twitter).toMatchObject({ card: "summary_large_image", title: "The Figaro Ecosystem", description: metadata.description });
        expect(viewport).toEqual({ width: "device-width", initialScale: 1, viewportFit: "cover" });
    });

    it("resolves preview URLs against the deploying host, its trailing slash dropped", async () => {
        vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://figaro.host.example/");
        const { metadata } = await load();
        expect(String(metadata.metadataBase)).toBe("https://figaro.host.example/");
        expect((metadata.metadataBase as URL).origin).toBe("https://figaro.host.example");
        // A URL reads the same with or without the slash, so the drop is read where it is made.
        expect(siteUrl()).toBe("https://figaro.host.example");
    });

    it("resolves them against the placeholder host when the build names none", async () => {
        vi.stubEnv("NEXT_PUBLIC_SITE_URL", "");
        const { metadata } = await load();
        expect((metadata.metadataBase as URL).origin).toBe("https://figaro.example");
    });
});

describe("the error page", () => {
    const reset = vi.fn();
    let logged: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        reset.mockReset();
        logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    });

    async function show(error: Error & { digest?: string }) {
        const { default: ErrorPage } = await import("@/app/error");
        return render(<ErrorPage error={error} reset={reset} />);
    }

    it("says something went wrong, and offers to try again and to go home by a full page load", async () => {
        await show(new Error("the registry did not answer"));
        expect(screen.getByRole("heading", { name: "Something went wrong" })).toBeInTheDocument();
        expect(screen.getByText(/An unexpected error occurred while loading this page\./)).toBeInTheDocument();
        expect(screen.getByRole("link", { name: "Go home" })).toHaveAttribute("href", "/");
        expect(reset).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: "Try again" }));
        expect(reset).toHaveBeenCalledTimes(1);
    });

    it("reports the error on the console", async () => {
        const error = new Error("the registry did not answer");
        await show(error);
        expect(logged).toHaveBeenCalledWith("Page error:", error);
    });

    it("shows the error's id when it has one, and no id line when it has none", async () => {
        const first = await show(Object.assign(new Error("failed"), { digest: "abc123" }));
        expect(screen.getByText("Error ID: abc123")).toBeInTheDocument();
        first.unmount();
        await show(new Error("failed"));
        expect(screen.queryByText(/Error ID/)).toBeNull();
    });

    it("keeps the error's message and stack off the page outside development", async () => {
        await show(new Error("a secret detail"));
        expect(screen.queryByText(/a secret detail/)).toBeNull();
        expect(screen.queryByText("Error details (dev only)")).toBeNull();
    });

    it("shows the message and the stack in development", async () => {
        vi.stubEnv("NODE_ENV", "development");
        const error = new Error("a detail for the developer");
        error.stack = "Error: a detail for the developer\n    at Page (page.tsx:1:1)";
        await show(error);
        expect(screen.getByText("Error details (dev only)")).toBeInTheDocument();
        const details = screen.getByText(/a detail for the developer/);
        expect(details.tagName).toBe("PRE");
        expect(details).toHaveTextContent("at Page (page.tsx:1:1)");
    });
});

describe("the not-found page", () => {
    it("says the page was not found and links home", async () => {
        const { default: NotFound } = await import("@/app/not-found");
        render(<NotFound />);
        expect(screen.getByRole("heading", { level: 1, name: "404" })).toBeInTheDocument();
        expect(screen.getByRole("heading", { level: 2, name: "Page not found" })).toBeInTheDocument();
        expect(screen.getByRole("link", { name: "Back to home" })).toHaveAttribute("href", "/");
    });
});

describe("the link card image", () => {
    /** Every string drawn in the card, in order. */
    function words(node: unknown): string[] {
        if (typeof node === "string") return [node];
        if (Array.isArray(node)) return node.flatMap(words);
        const children = (node as { props?: { children?: unknown } } | null)?.props?.children;
        return children === undefined ? [] : words(children);
    }

    it("is rendered once at build time, as a PNG of the size and alt text every page's card names", async () => {
        const card = await import("@/app/opengraph-image");
        expect(card.dynamic).toBe("force-static");
        expect(card.contentType).toBe("image/png");
        const named = (ogCard("t", "d").openGraph as { images: { url: string; width: number; height: number; alt: string }[] }).images[0];
        expect(card.size).toEqual({ width: named.width, height: named.height });
        expect(card.alt).toBe(named.alt);
    });

    it("draws the site's name, the motto its alt text states and the one-line description, at the declared size", async () => {
        const card = await import("@/app/opengraph-image");
        m.images.length = 0;
        const made = await card.default();
        expect(m.images).toHaveLength(1);
        expect(made).toBeInstanceOf(Object);
        expect(m.images[0].options).toEqual({ width: 1200, height: 630 });
        expect(words(m.images[0].element)).toEqual([
            "Figaro",
            card.alt,
            "Agreements between strangers, made good before the trade — on a public blockchain.",
        ]);
    });

    it("takes its colors from the palette, not from values of its own", async () => {
        const card = await import("@/app/opengraph-image");
        m.images.length = 0;
        await card.default();
        const root = m.images[0].element as { props: { style: { background: string; borderBottom: string }; children: { props: { style: { color: string } } }[] } };
        expect(root.props.style.background).toBe(colorTokens.canvas);
        expect(root.props.style.borderBottom).toBe(`16px solid ${colorTokens.ink.heading}`);
        expect(root.props.children.map((c) => c.props.style.color)).toEqual([colorTokens.ink.heading, colorTokens.ink.primary, colorTokens.ink.muted]);
    });
});
