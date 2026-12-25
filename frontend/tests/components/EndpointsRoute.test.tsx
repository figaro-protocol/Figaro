/**
 * /endpoints — a visitor's own endpoints, easy to find.
 *
 * The footer of every page that loads a wallet (the `(app)` and `(tools)`
 * layouts pass `ownEndpoints`) links `/endpoints`, a route outside the member
 * pages. There a visitor with no wallet and no registration enters its own
 * chain RPC; on the next load of a page, the page's reads go through it
 * (`publicClient.ts` reads the endpoint once, at module load). A marketing
 * page's footer carries no such link.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

vi.mock("next/navigation", async () => (await import("../support/navigationMock")).navigationMock("/orders"));

import { Footer } from "@/components/shared/Footer";
import { WalletTierFooter } from "@/components/shared/WalletTierFooter";
import EndpointsPage from "@/app/(app)/endpoints/page";

const OWN_RPC = "https://my-own-rpc.example.com";

beforeEach(() => window.localStorage.clear());

describe("/endpoints — the visitor's own endpoints, outside the member pages", () => {
    it("a visitor with no wallet and no registration reaches the form from a page outside the member pages, enters an endpoint, reloads, and the page reads through it", async () => {
        // 1. The page's footer links the route; no wallet is connected and nothing is registered.
        const footer = render(<Footer ownEndpoints />);
        const link = screen.getByTestId("footer-own-endpoints");
        expect(link.getAttribute("href")).toBe("/endpoints");
        expect(link.getAttribute("href")!.startsWith("/members")).toBe(false);
        footer.unmount();

        // 2. The route renders the form, and the visitor enters its own chain RPC.
        render(<EndpointsPage />);
        // The card that names the message transport asked first sits on the same page.
        expect(screen.getByTestId("message-transport-setting")).toBeTruthy();
        fireEvent.change(screen.getByTestId("endpoints-rpcUrl"), { target: { value: OWN_RPC } });
        fireEvent.click(screen.getByTestId("endpoints-save"));
        expect(screen.getByTestId("endpoints-saved").textContent).toBe("Saved.");

        // 3. A reload: the page's read client is built anew, and reads through the visitor's endpoint.
        vi.resetModules();
        const reloaded = await import("@/lib/shared/publicClient");
        expect(reloaded.userRpcOverride).toBe(OWN_RPC);
        expect(reloaded.pageRpcUrl).toBe(OWN_RPC);
    });

    it("a footer without the flag, a marketing page's, carries no link to the route", () => {
        render(<Footer />);
        expect(screen.queryByTestId("footer-own-endpoints")).toBeNull();
    });

    it("both layouts that load a wallet pass the flag, and the marketing layout does not", () => {
        const layout = (group: string) => readFileSync(path.resolve(process.cwd(), `app/(${group})/layout.tsx`), "utf8");
        // The two wallet layouts render the one shell, which renders the footer
        // through a wrapper of its own, so the marketing layout shares no
        // client reference with them.
        expect(layout("app")).toMatch(/<WalletTierShell>/);
        expect(layout("tools")).toMatch(/<WalletTierShell /);
        expect(readFileSync(path.resolve(process.cwd(), "components/shared/WalletTierShell.tsx"), "utf8")).toMatch(/<WalletTierFooter \/>/);
        expect(layout("marketing")).not.toMatch(/ownEndpoints|WalletTierFooter/);
        render(<WalletTierFooter />);
        expect(screen.getByTestId("footer-own-endpoints")).toBeTruthy();
    });
});
