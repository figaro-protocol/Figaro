/// <reference types="vite/client" />
/**
 * Every marketing page, as the static export prerenders it: what a visitor
 * and a crawler are given before any script runs.
 *
 * The pages are read from the directory tree, never from a kept list: a page
 * added under `app/(marketing)` is held to this the day it is added. For each:
 *
 * - it has one top heading, a page whose subject rides in the address
 *   included, before it reads the address;
 * - every link inside the site names a page the site has (a route of `app/`,
 *   a page of the manual, a file under `public/`, or the SDK reference the
 *   build writes there), and a link to a place on a page names an `id` that
 *   page carries;
 * - a link that opens a new tab cannot reach back into this one, and no link
 *   leaves over plain http;
 * - its link card is its own title and description, with the site name and
 *   the card image.
 *
 * The papers are left out: their pages are not loaded here.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { ReactElement } from "react";
import type { Metadata } from "next";
import { renderToStaticMarkup } from "react-dom/server";
import { withOg } from "@/lib/shared/pageMetadata";
import { pageRouteSegments } from "../lib/__fixtures__/sourceTree";

type Params = Record<string, string>;
interface PageModule {
    default: (props: { params: Promise<Params> }) => ReactElement | Promise<ReactElement>;
    metadata?: Metadata;
    generateMetadata?: (props: { params: Promise<Params> }) => Promise<Metadata>;
    generateStaticParams?: () => Params[];
}

const FRONTEND = path.resolve(process.cwd());
const REPO = path.resolve(FRONTEND, "..");
const MARKETING = "/app/(marketing)/";

const loaders = import.meta.glob<PageModule>(["/app/**/page.tsx", "!**/papers/**"]);
const files = Object.keys(loaders).filter((file) => file.startsWith(MARKETING)).sort();

/** `/app/(marketing)/(build)/terms/faq/page.tsx` -> `/terms/faq`; a `[tag]` segment stays as written. */
const routePattern = (file: string): string =>
    "/" + file.slice("/app/".length, -"/page.tsx".length).split("/").filter((s) => s && !(s.startsWith("(") && s.endsWith(")"))).join("/");

interface Rendered {
    route: string;
    file: string;
    metadata: Metadata;
    root: HTMLElement;
}

/** One entry per URL the export writes: a page with a `[segment]` is one per static param. */
async function renderAll(): Promise<Rendered[]> {
    const out: Rendered[] = [];
    for (const file of files) {
        const mod = await loaders[file]();
        const pattern = routePattern(file).replace(/\/$/, "") || "/";
        const all: Params[] = mod.generateStaticParams ? mod.generateStaticParams() : [{}];
        for (const params of all) {
            const props = { params: Promise.resolve(params) };
            const route = pattern.replace(/\[(\w+)\]/g, (_m, name: string) => params[name]);
            const element = await mod.default(props);
            const metadata = mod.generateMetadata ? await mod.generateMetadata(props) : mod.metadata;
            const root = document.createElement("div");
            root.innerHTML = renderToStaticMarkup(element);
            out.push({ route, file, metadata: metadata ?? {}, root });
        }
    }
    return out;
}

const rendered = await renderAll();
const byRoute = new Map(rendered.map((page) => [page.route, page]));

/** Every route of `app/`, a `[segment]` matching any one segment. */
const siteRoutes = pageRouteSegments(path.join(FRONTEND, "app")).map((segments) =>
    new RegExp("^/" + segments.map((s) => (/^\[.+\]$/.test(s) ? "[^/]+" : s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).join("/") + "$"));

/** The folder under `public/` the SDK's reference is written to by the build (`sdk/typedoc.json`). */
const sdkReference = (() => {
    const { out } = JSON.parse(readFileSync(path.join(REPO, "sdk/typedoc.json"), "utf8")) as { out: string };
    return "/" + path.relative(path.join(FRONTEND, "public"), path.resolve(REPO, "sdk", out)) + "/";
})();

/** Why a link inside the site leads nowhere, or null when it leads somewhere. */
function deadEnd(href: string): string | null {
    const [beforeHash, hash] = href.split("#");
    const pathname = beforeHash.split("?")[0].replace(/\/$/, "") || "/";
    if (pathname.startsWith("/docs/")) {
        const page = path.join(REPO, "docs-site/site", pathname.slice("/docs/".length));
        return [".mdx", ".md", "/index.mdx"].some((ext) => existsSync(page + ext)) ? null : "no page of the manual";
    }
    if (beforeHash.startsWith(sdkReference)) return null;
    if (/\.[a-z0-9]+$/i.test(pathname)) return existsSync(path.join(FRONTEND, "public", pathname)) ? null : "no file under public/";
    const target = byRoute.get(pathname);
    if (target) return hash === undefined || target.root.querySelector(`[id="${hash}"]`) ? null : `no id "${hash}" on ${pathname}`;
    return siteRoutes.some((route) => route.test(pathname)) ? null : "no page at this route";
}

const hrefsOf = (page: Rendered) => [...page.root.querySelectorAll("a[href]")].map((a) => a.getAttribute("href") as string);

describe("the marketing pages the export prerenders", () => {
    it("are read from the tree: the home page, the three doors and the tag pages are among them", () => {
        expect(files.length).toBeGreaterThan(20);
        for (const route of ["/", "/participate", "/terms", "/research", "/faq", "/kernel"]) {
            expect(byRoute.has(route), route).toBe(true);
        }
        expect(rendered.some((page) => page.route.startsWith("/working-groups/for/"))).toBe(true);
        expect(rendered.some((page) => page.route.startsWith("/working-groups/on/"))).toBe(true);
        expect(files.filter((file) => file.includes("/papers/"))).toEqual([]);
    });

    it("each have one top heading, with words in it", () => {
        const wrong = rendered
            .map((page) => ({ route: page.route, headings: [...page.root.querySelectorAll("h1")].map((h) => h.textContent?.trim() ?? "") }))
            .filter(({ headings }) => headings.length !== 1 || headings[0] === "");
        expect(wrong).toEqual([]);
    });

    // `/communities` links to this page with no design named, so the page
    // is read as it stands then: its own title above the line that says its
    // address names none.
    it("a page whose subject rides in the address has its own title as its top heading with no subject named", () => {
        const bare = rendered.filter((page) => page.root.querySelector('[data-testid="query-param-none"]') !== null);
        expect(bare.map((page) => page.route)).toEqual(["/communities/agreements"]);
        expect(bare.map((page) => page.root.querySelector("h1")?.textContent)).toEqual(["The agreements of a process."]);
    });

    it("never have two top headings", () => {
        expect(rendered.filter((page) => page.root.querySelectorAll("h1").length > 1).map((page) => page.route)).toEqual([]);
    });

    it("link, inside the site, only to pages, files and places that exist", () => {
        const dead = rendered.flatMap((page) =>
            hrefsOf(page)
                .filter((href) => href.startsWith("/"))
                .map((href) => ({ on: page.route, href, why: deadEnd(href) }))
                .filter((link) => link.why !== null));
        expect(dead).toEqual([]);
    });

    it("link to a place on the same page only where the page carries that id", () => {
        const dead = rendered.flatMap((page) =>
            hrefsOf(page)
                .filter((href) => href.startsWith("#"))
                .filter((href) => !page.root.querySelector(`[id="${href.slice(1)}"]`))
                .map((href) => ({ on: page.route, href })));
        expect(dead).toEqual([]);
    });

    it("carry no id twice on one page, so a link to a place names one place", () => {
        const twice = rendered.flatMap((page) => {
            const ids = [...page.root.querySelectorAll("[id]")].map((e) => e.id);
            return [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))].map((id) => ({ on: page.route, id }));
        });
        expect(twice).toEqual([]);
    });

    it("leave the site only over https, to a mail address or not at all", () => {
        const other = rendered.flatMap((page) =>
            hrefsOf(page)
                .filter((href) => !href.startsWith("/") && !href.startsWith("#") && !href.startsWith("https://") && !href.startsWith("mailto:"))
                .map((href) => ({ on: page.route, href })));
        expect(other).toEqual([]);
    });

    it("give a page opened in a new tab no handle on this one", () => {
        const open = rendered.flatMap((page) =>
            [...page.root.querySelectorAll('a[target="_blank"]')]
                .filter((a) => !(a.getAttribute("rel") ?? "").split(" ").includes("noopener"))
                .map((a) => ({ on: page.route, href: a.getAttribute("href") })));
        expect(open).toEqual([]);
    });

    it("each carry their own title and description in the link card, with the site name and the card image", () => {
        const wrong = rendered.filter((page) => {
            const { title, description } = page.metadata;
            if (typeof title !== "string" || typeof description !== "string" || description.length < 20) return true;
            return JSON.stringify(page.metadata) !== JSON.stringify(withOg({ title, description }));
        });
        expect(wrong.map((page) => page.route)).toEqual([]);
    });

    it("each have a title no other page has, ending in the site's name", () => {
        const titles = rendered.map((page) => page.metadata.title as string);
        const shared = [...new Set(titles.filter((title, i) => titles.indexOf(title) !== i))];
        expect(shared).toEqual([]);
        expect(titles.filter((title) => title !== "Figaro" && !title.endsWith(" — Figaro"))).toEqual([]);
    });
});
