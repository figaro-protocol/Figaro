import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { Header } from "@/components/shared/Header";
import { MARKETING_MAP } from "@/components/shared/navLinks";

// The header marks the door holding the route: /orders is under Participate.
vi.mock("next/navigation", () => ({
    usePathname: () => "/orders/",
}));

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
    });

    it("renders the logo, a link per door and one inert menu button beside it, the reader's own marked current", () => {
        useWalletConnectedMock.mockReturnValue(false);
        render(<Header />);
        expect(screen.getByText("Figaro")).toBeInTheDocument();
        const nav = screen.getByTestId("desktop-nav");
        for (const group of MARKETING_MAP) {
            // The door's name links to its door page; the chevron beside it is the menu.
            const link = within(nav).getByRole("link", { name: group.section });
            expect(link).toHaveAttribute("href", group.links[0].href);
            const button = within(nav).getByRole("button", { name: `${group.section} menu` });
            expect(button).toHaveAttribute("aria-expanded", "false");
        }
        // The current page's door is marked current, and no other door is.
        const current = MARKETING_MAP.filter((group) =>
            within(nav).getByRole("link", { name: group.section }).getAttribute("aria-current") === "true");
        expect(current.map((group) => group.section)).toEqual(["Participate"]);
        for (const group of MARKETING_MAP.filter((g) => g.section !== "Participate")) {
            expect(within(nav).getByRole("link", { name: group.section })).not.toHaveAttribute("aria-current");
        }
    });

    it("renders the three doors, Participate, Build and Research, in that order", () => {
        useWalletConnectedMock.mockReturnValue(false);
        render(<Header />);
        const nav = screen.getByTestId("desktop-nav");
        const doors = within(nav).getAllByRole("button").map((b) => b.textContent);
        expect(doors).toEqual(["Participate menu", "Build menu", "Research menu"]);
        expect(MARKETING_MAP.map((g) => g.links[0].href)).toEqual(["/participate", "/terms", "/research"]);
        for (const group of MARKETING_MAP) expect(group.links.length).toBeLessThanOrEqual(7);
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
