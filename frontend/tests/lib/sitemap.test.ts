/**
 * Every page on disk is in the site map or in the set left out on purpose. The
 * reason each is left out is beside the list in `app/sitemap.ts`.
 */

import { readdirSync } from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";
import sitemap from "@/app/sitemap";

const APP = path.resolve(__dirname, "../../app");

const LEFT_OUT = [
    "/orders/view", "/audit/view", "/s/view", "/s/checkout", "/sign", "/communities/agreements",
    "/processes/designer/edit", "/processes/designer/view", "/processes/designer/new",
    "/members/identity", "/members/catalog", "/members/processes", "/members/buyer",
    "/members/endpoints", "/members/agents", "/members/review",
    "/members/edit/identity", "/members/edit/catalog", "/members/edit/processes",
    "/members/edit/buyer", "/members/edit/agents",
    "/evidence-display",
];

/** The route of each `page.tsx`; a folder in parentheses is no part of it. */
const PAGES = readdirSync(APP, { recursive: true, encoding: "utf8" })
    .filter((file) => path.basename(file) === "page.tsx")
    .map((file) => `/${path.dirname(file).split(path.sep).filter((part) => part !== "." && !part.startsWith("(")).join("/")}`);

const LISTED = sitemap().map(({ url }) => new URL(url).pathname.replace(/(.)\/$/, "$1"));

describe("the site map", () => {
    it("lists every page, or the page is left out on purpose", () => {
        const fixed = PAGES.filter((route) => !route.includes("["));
        expect(fixed.length).toBeGreaterThan(50);
        expect(fixed.filter((route) => !LISTED.includes(route) && !LEFT_OUT.includes(route))).toEqual([]);
    });

    it("lists no page that does not exist, and none twice", () => {
        const fixed = LISTED.filter((route) => !/^\/working-groups\/(for|on)\//.test(route));
        expect(fixed.filter((route) => !PAGES.includes(route))).toEqual([]);
        expect(new Set(LISTED).size).toBe(LISTED.length);
    });

    it("leaves out only pages that exist and are not listed", () => {
        expect(LEFT_OUT.filter((route) => !PAGES.includes(route) || LISTED.includes(route))).toEqual([]);
    });
});
