/**
 * The banner on the pages that load a wallet, about the endpoint a page reads
 * the chain through. It has two messages and chooses between them from the
 * settings, never from its test read.
 *
 * Proves: with no endpoint named for the page's chain and none entered, it
 * names the missing endpoint and links to `/endpoints`, whether the test read
 * fails (no wallet) or a connected wallet answers it; with an endpoint named
 * that does not answer, it keeps the message that the endpoint is unreachable;
 * on the endpoints form itself the first message does not show; with an
 * endpoint that answers, nothing shows. Does not prove: where the banner sits
 * on a page, which the suites that run a whole page against a stand-in do not
 * see either.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

const m = vi.hoisted(() => ({
    pageRpcUrl: undefined as string | undefined,
    pathname: "/orders",
    blockNumber: (async () => 1n) as () => Promise<bigint>,
}));

vi.mock("next/navigation", () => ({
    usePathname: () => m.pathname,
    useRouter: () => ({ push: () => undefined }),
}));
vi.mock("wagmi", () => ({
    usePublicClient: () => ({ getBlockNumber: () => m.blockNumber() }),
}));
vi.mock("@/lib/shared/publicClient", () => ({
    get pageRpcUrl() {
        return m.pageRpcUrl;
    },
}));

import { RpcBanner } from "@/components/runtime/RpcBanner";

const refused = async (): Promise<bigint> => {
    throw new Error("No chain endpoint");
};

beforeEach(() => {
    m.pageRpcUrl = undefined;
    m.pathname = "/orders";
    m.blockNumber = refused;
});

describe("RpcBanner — no endpoint named for the page's chain, none entered", () => {
    it("with no wallet, names the missing endpoint and links to where the visitor enters its own", () => {
        render(<RpcBanner />);
        const banner = screen.getByTestId("rpc-banner-no-endpoint");
        expect(banner).toHaveTextContent("This site names no endpoint for this chain");
        expect(banner.querySelector("a")?.getAttribute("href")).toBe("/endpoints");
        expect(screen.queryByTestId("rpc-banner-unreachable")).toBeNull();
    });

    it("with a wallet connected that answers the test read, still names the missing endpoint", async () => {
        m.blockNumber = async () => 7n;
        render(<RpcBanner />);
        expect(screen.getByTestId("rpc-banner-no-endpoint")).toBeInTheDocument();
        await new Promise((r) => setTimeout(r, 50));
        expect(screen.getByTestId("rpc-banner-no-endpoint")).toBeInTheDocument();
    });

    it("does not show on the endpoints form, at /endpoints or the member step, with or without the slash", () => {
        for (const path of ["/endpoints", "/endpoints/", "/members/endpoints/"]) {
            m.pathname = path;
            const { unmount } = render(<RpcBanner />);
            expect(screen.queryByTestId("rpc-banner-no-endpoint")).toBeNull();
            unmount();
        }
    });
});

describe("RpcBanner — an endpoint named", () => {
    it("that does not answer: keeps the message that it is unreachable", async () => {
        m.pageRpcUrl = "https://named.example";
        render(<RpcBanner />);
        await waitFor(() => expect(screen.getByTestId("rpc-banner-unreachable")).toHaveTextContent("RPC unreachable"));
        expect(screen.queryByTestId("rpc-banner-no-endpoint")).toBeNull();
    });

    it("that answers: shows nothing", async () => {
        m.pageRpcUrl = "https://named.example";
        m.blockNumber = async () => 1n;
        render(<RpcBanner />);
        await new Promise((r) => setTimeout(r, 50));
        expect(screen.queryByTestId("rpc-banner-unreachable")).toBeNull();
        expect(screen.queryByTestId("rpc-banner-no-endpoint")).toBeNull();
    });
});
