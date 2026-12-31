// @ts-nocheck
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within, cleanup } from "@testing-library/react";
import { MobileNav } from "@/components/shared/MobileNav";
import {
    MARKETING_MAP,
    NAV_LINKS_APP_DRAWER,
    NAV_LINKS_APP_PRIMARY,
    NAV_LINKS_MARKETING_DRAWER,
    WALLET_MENU,
} from "@/components/shared/navLinks";

// Mock next/navigation. `pathnameMock` is reassigned per test: the drawer's
// second level (which groups show, which is pre-expanded) derives from the route.
let pathnameMock = "/";
vi.mock("next/navigation", async () => (await import("../support/navigationMock")).navigationMock(() => pathnameMock));

const openDrawer = () => fireEvent.click(screen.getByLabelText(/toggle mobile menu/i));
const doorButton = (name: string) => screen.getByRole("button", { name });

describe("MobileNav", () => {
    beforeEach(() => {
        pathnameMock = "/";
    });

    it("applies active class to current route", () => {
        // A flat list (no section headers) stays flat — the accordion only
        // groups what the list itself marks as a section.
        render(<MobileNav links={[{ label: "Home", href: "/" }, { label: "Mechanism", href: "/kernel" }]} />);
        openDrawer();
        expect(screen.getByRole("link", { name: "Home" })).toHaveAttribute("aria-current", "page");
    });

    // The three doors, every one on every page, as an accordion: the door holding
    // the route open and marked current, every other collapsed.
    it("lists the three doors as an accordion and marks the reader's own", () => {
        pathnameMock = "/clauses/";
        render(<MobileNav links={NAV_LINKS_MARKETING_DRAWER} />);
        openDrawer();

        expect(MARKETING_MAP.map((g) => g.section)).toEqual(["Participate", "Build", "Research"]);
        expect(doorButton("Build")).toHaveAttribute("aria-expanded", "true");
        expect(doorButton("Build")).toHaveAttribute("aria-current", "true");
        for (const group of MARKETING_MAP.filter((g) => g.section !== "Build")) {
            const trigger = doorButton(group.section);
            expect(trigger).toHaveAttribute("aria-expanded", "false");
            expect(trigger).not.toHaveAttribute("aria-current");
        }
    });

    // The home page is in no door: the drawer there is the three doors, all shut.
    it("on the home page the drawer holds the three doors, all collapsed", () => {
        render(<MobileNav links={NAV_LINKS_MARKETING_DRAWER} />);
        openDrawer();

        // The marketing drawer's groups: the three doors plus the Your wallet
        // group the drawer spreads from the wallet's menu.
        const groupCount = NAV_LINKS_MARKETING_DRAWER.filter((l) => l.isSectionHeader).length;
        const drawer = within(screen.getByRole("dialog", { name: "Mobile navigation" }));
        expect(drawer.getAllByRole("button", { expanded: false })).toHaveLength(groupCount);
        expect(drawer.queryAllByRole("button", { expanded: true })).toHaveLength(0);
    });

    // A collapsed door renders no page link until it is expanded.
    it("opens with every door collapsed except the one holding the route", () => {
        pathnameMock = "/clauses/";
        render(<MobileNav links={NAV_LINKS_MARKETING_DRAWER} />);
        openDrawer();

        const open = MARKETING_MAP.find((g) => g.section === "Build")!;
        expect(doorButton("Build")).toHaveAttribute("aria-expanded", "true");
        for (const group of MARKETING_MAP.filter((g) => g.section !== "Build")) {
            const trigger = doorButton(group.section);
            expect(trigger).toHaveAttribute("aria-expanded", "false");
            expect(document.getElementById(trigger.getAttribute("aria-controls"))).toBeNull();
            // A link the open door also lists is on screen from that door's
            // panel; every other link of a closed door is absent.
            for (const link of group.links) {
                if (open.links.some((l) => l.href === link.href)) continue;
                expect(screen.queryByRole("link", { name: link.label })).toBeNull();
            }
        }
    });

    // Disclosure semantics: the trigger controls a panel that is labeled by
    // the trigger, so the group name announces with its own page list.
    it("wires aria-controls to the panel the group trigger opens", () => {
        pathnameMock = "/kernel/";
        render(<MobileNav links={NAV_LINKS_MARKETING_DRAWER} />);
        openDrawer();

        // Participate does not hold this route, so it opens closed.
        const trigger = doorButton("Participate");
        const panelId = trigger.getAttribute("aria-controls");
        expect(panelId).toBeTruthy();
        expect(document.getElementById(panelId)).toBeNull();

        fireEvent.click(trigger);
        expect(trigger).toHaveAttribute("aria-expanded", "true");
        const panel = document.getElementById(panelId);
        expect(panel).not.toBeNull();
        expect(panel).toHaveAttribute("aria-labelledby", trigger.id);
        expect(within(panel).getByRole("link", { name: "What you can trade" })).toBeInTheDocument();

        // Collapsing puts the panel away again; focus never leaves the trigger.
        fireEvent.click(trigger);
        expect(trigger).toHaveAttribute("aria-expanded", "false");
        expect(document.getElementById(panelId)).toBeNull();
    });

    // One group open at a time — the closed height is what makes the drawer
    // fit a small phone.
    it("opening a second group closes the first", () => {
        pathnameMock = "/kernel/";
        render(<MobileNav links={NAV_LINKS_MARKETING_DRAWER} />);
        openDrawer();

        expect(doorButton("Research")).toHaveAttribute("aria-expanded", "true");
        fireEvent.click(doorButton("Build"));

        expect(doorButton("Research")).toHaveAttribute("aria-expanded", "false");
        expect(doorButton("Build")).toHaveAttribute("aria-expanded", "true");
    });

    // The reader lands where they already are: the group holding the route
    // is open on arrival, and carries aria-current="true" (the doorway rule).
    it("pre-expands the group holding the current route", () => {
        pathnameMock = "/invariants/";
        render(<MobileNav links={NAV_LINKS_MARKETING_DRAWER} />);
        openDrawer();

        const research = doorButton("Research");
        expect(research).toHaveAttribute("aria-expanded", "true");
        expect(research).toHaveAttribute("aria-current", "true");
        expect(screen.getByRole("link", { name: "Invariants" })).toHaveAttribute("aria-current", "page");
        // Every other group stays shut.
        expect(doorButton("Build")).toHaveAttribute("aria-expanded", "false");
    });

    // A page no menu lists sits behind a listed entry; the section map still
    // gives it its door, which opens and is marked.
    it("opens the door owning a page that sits behind a listed entry", () => {
        pathnameMock = "/dao/";
        render(<MobileNav links={NAV_LINKS_MARKETING_DRAWER} />);
        openDrawer();

        expect(doorButton("Research")).toHaveAttribute("aria-expanded", "true");
        expect(doorButton("Research")).toHaveAttribute("aria-current", "true");
        expect(doorButton("Participate")).not.toHaveAttribute("aria-current");
        expect(doorButton("Build")).not.toHaveAttribute("aria-current");
    });

    // The section map decides by the longest prefix: /agents is Build's, the
    // worked example beneath it is Participate's.
    it("marks the door the section map gives the route, by its longest prefix", () => {
        pathnameMock = "/agents/worked-example/";
        render(<MobileNav links={NAV_LINKS_MARKETING_DRAWER} />);
        openDrawer();

        expect(doorButton("Participate")).toHaveAttribute("aria-expanded", "true");
        expect(doorButton("Participate")).toHaveAttribute("aria-current", "true");
        expect(doorButton("Build")).toHaveAttribute("aria-expanded", "false");
        expect(doorButton("Build")).not.toHaveAttribute("aria-current");
    });

    // The builder documentation is the docs-site, a separate build: a plain
    // anchor, so the browser loads it as a page.
    it("renders the external entry as a plain link to /docs/", () => {
        pathnameMock = "/terms/";
        render(<MobileNav links={NAV_LINKS_MARKETING_DRAWER} />);
        openDrawer();

        const docs = screen.getByRole("link", { name: "Builder manual" });
        expect(docs).toHaveAttribute("href", "/docs/");
        expect(docs).not.toHaveAttribute("aria-current");
    });

    // Wayfinding is comprehension: on mobile the drawer is the only way in, so
    // every page on the marketing map must be reachable from it.
    it("the marketing drawer exposes every page on the marketing map", () => {
        for (const group of MARKETING_MAP) {
            pathnameMock = "/";
            render(<MobileNav links={NAV_LINKS_MARKETING_DRAWER} />);
            openDrawer();

            const trigger = doorButton(group.section);
            fireEvent.click(trigger);
            const panel = document.getElementById(trigger.getAttribute("aria-controls"));
            // On a phone no bar carries the door's link, so its group opens on it.
            expect(within(panel).getAllByRole("link")[0]).toHaveAttribute("href", group.door);
            for (const link of group.links) {
                expect(within(panel).getByRole("link", { name: link.label })).toHaveAttribute("href", link.href);
            }
            cleanup();
        }
    });

    // Both drawers' Your wallet group is the wallet's menu restated for mobile.
    // It SPREADS NAV_LINKS_APP_PRIMARY; this fails if anyone hand-copies it again
    // and the two surfaces drift (which is how /discover went missing from one of them).
    it("both drawers carry every page of the Your wallet menu, open and marked on one of them", () => {
        for (const links of [NAV_LINKS_APP_DRAWER, NAV_LINKS_MARKETING_DRAWER]) {
            pathnameMock = "/orders/";
            render(<MobileNav links={links} />);
            openDrawer();

            // /orders is in the Your wallet group, so the group is open on arrival,
            // marked current, and no door is.
            expect(doorButton(WALLET_MENU)).toHaveAttribute("aria-expanded", "true");
            expect(doorButton(WALLET_MENU)).toHaveAttribute("aria-current", "true");
            for (const group of MARKETING_MAP) {
                expect(screen.queryByRole("button", { name: group.section })?.getAttribute("aria-current") ?? null).toBeNull();
            }
            for (const link of NAV_LINKS_APP_PRIMARY) {
                expect(screen.getByRole("link", { name: link.label })).toHaveAttribute("href", link.href);
            }
            cleanup();
        }
    });
});
