import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { Header } from "@/components/shared/Header";
import { MARKETING_MAP, NAV_LINKS_APP_PRIMARY, WALLET_MENU } from "@/components/shared/navLinks";

// The header marks the menu holding the route. `pathnameMock` is reassigned per
// test: /orders is a page of the "Your wallet" menu, /clauses a page of Build.
let pathnameMock = "/orders/";
vi.mock("next/navigation", async () => (await import("../support/navigationMock")).navigationMock(() => pathnameMock));

// Mock YourTurnBadge to test conditional rendering
vi.mock("@/components/shared/YourTurnBadge", () => ({
    YourTurnBadge: () => React.createElement("div", { "data-testid": "your-turn-badge" }),
}));

// Mock useWalletConnected
const useWalletConnectedMock = vi.fn();
vi.mock("@/hooks/useWalletConnected", () => ({
    useWalletConnected: () => useWalletConnectedMock(),
}));

describe("Header", () => {
    beforeEach(() => {
        useWalletConnectedMock.mockReset();
        pathnameMock = "/orders/";
    });

    it("renders the logo, a link per door and one inert menu button beside it, the reader's own marked current", () => {
        pathnameMock = "/clauses/";
        useWalletConnectedMock.mockReturnValue(false);
        render(<Header />);
        expect(screen.getByText("Figaro")).toBeInTheDocument();
        const nav = screen.getByTestId("desktop-nav");
        for (const group of MARKETING_MAP) {
            // The door's name links to its door page; the chevron beside it is the menu.
            const link = within(nav).getByRole("link", { name: group.section });
            expect(link).toHaveAttribute("href", group.door);
            const button = within(nav).getByRole("button", { name: `${group.section} menu` });
            expect(button).toHaveAttribute("aria-expanded", "false");
        }
        // The current page's door is marked current, and no other door is.
        const doors = MARKETING_MAP.map((group) => group.section);
        const current = doors.filter((door) =>
            within(nav).getByRole("link", { name: door }).getAttribute("aria-current") === "true");
        expect(current).toEqual(["Build"]);
        expect(within(nav).getByRole("button", { name: WALLET_MENU })).not.toHaveAttribute("aria-current");
    });

    it("renders the three doors, Participate, Build and Research, then the Your wallet menu", () => {
        useWalletConnectedMock.mockReturnValue(false);
        render(<Header />);
        const nav = screen.getByTestId("desktop-nav");
        const menus = within(nav).getAllByRole("button").map((b) => b.textContent);
        expect(menus).toEqual(["Participate menu", "Build menu", "Research menu", WALLET_MENU]);
        expect(MARKETING_MAP.map((g) => g.door)).toEqual(["/participate", "/terms", "/research"]);
        for (const group of MARKETING_MAP) {
            expect(group.links.length).toBeLessThanOrEqual(7);
            // A menu never repeats its door page: the door's name already links it.
            expect(group.links.map((l) => l.href)).not.toContain(group.door);
            // App pages are the wallet's menu, never a door's.
            for (const link of NAV_LINKS_APP_PRIMARY) expect(group.links.map((l) => l.href)).not.toContain(link.href);
        }
    });

    it("on a page of the Your wallet menu marks that menu current and no door", () => {
        useWalletConnectedMock.mockReturnValue(false);
        render(<Header />);
        const nav = screen.getByTestId("desktop-nav");
        const wallet = within(nav).getByRole("button", { name: WALLET_MENU });
        expect(wallet).toHaveAttribute("aria-current", "true");
        for (const group of MARKETING_MAP) {
            expect(within(nav).getByRole("link", { name: group.section })).not.toHaveAttribute("aria-current");
        }
        // The menu opens on its pages, the current one marked as the page.
        fireEvent.click(wallet);
        expect(wallet).toHaveAttribute("aria-expanded", "true");
        const panel = screen.getByTestId("nav-tree-panel-your-wallet");
        expect(within(panel).getAllByRole("link").map((a) => a.textContent)).toEqual(NAV_LINKS_APP_PRIMARY.map((l) => l.label));
        expect(within(panel).getByRole("link", { name: "Your orders" })).toHaveAttribute("aria-current", "page");
        // Escape closes it, and focus stays where it was.
        fireEvent.keyDown(document, { key: "Escape" });
        expect(wallet).toHaveAttribute("aria-expanded", "false");
    });

    it("shows the your-turn badge only when wallet is connected", () => {
        useWalletConnectedMock.mockReturnValue(true);
        render(<Header />);
        expect(screen.getByTestId("your-turn-badge")).toBeInTheDocument();
    });

    it("does not show the your-turn badge when wallet is not connected", () => {
        useWalletConnectedMock.mockReturnValue(false);
        render(<Header />);
        expect(screen.queryByTestId("your-turn-badge")).not.toBeInTheDocument();
    });

    it("logo is a link", () => {
        useWalletConnectedMock.mockReturnValue(false);
        render(<Header />);
        const logo = screen.getByText("Figaro");
        expect(logo.closest("a")).toBeTruthy();
    });
});
