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
 * endpoint that answers, nothing shows; once the event cache finds that the
 * connected wallet's service returns other events than the page's endpoint,
 * it names the event and its contract, says the page cannot tell which is
 * complete, names neither as right, links to `/endpoints` for the page's
 * endpoint and names the wallet's own way out, and it goes when the wallet's
 * service goes; at `/evidence-display`, which reads through an outside
 * endpoint and compares nothing, it does not show. Does not prove: where the banner sits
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
    scan: null as unknown,
}));

vi.mock("next/navigation", () => ({
    usePathname: () => m.pathname,
    useRouter: () => ({ push: () => undefined }),
}));
vi.mock("wagmi", () => ({
    usePublicClient: () => ({ getBlockNumber: () => m.blockNumber() }),
}));
// How the wallet's service is wired in is `useSecondHistoryReading.test.tsx`'s;
// here the second reader is set directly, as that hook sets it.
vi.mock("@/lib/core/useSecondHistoryReading", () => ({ useSecondHistoryReading: () => undefined }));
vi.mock("@/lib/shared/publicClient", () => ({
    get pageRpcUrl() {
        return m.pageRpcUrl;
    },
    get publicClient() {
        return m.scan;
    },
}));

import { RpcBanner } from "@/components/runtime/RpcBanner";
import { cachedGetLogs, historyRead, setSecondHistoryReader, type SecondHistoryReaderClient } from "@/lib/core/eventCache";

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

    /** A service that answers `blocks` for `address`, finalized at its head. */
    const service = (address: `0x${string}`, blocks: bigint[]) => ({
        transport: { key: "http", url: "https://named.example" },
        getBlockNumber: async () => 100n,
        getBlock: async () => ({ number: 100n }),
        getChainId: async () => 9201,
        getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) =>
            blocks.filter((b) => b >= fromBlock && b <= toBlock)
                .map((b) => ({ address, blockNumber: b, transactionHash: `0x${b.toString(16)}`, logIndex: 0 })),
    });
    const disagreeOn = async (address: `0x${string}`) => {
        m.scan = service(address, [20n]);
        setSecondHistoryReader({ id: "wallet", client: service(address, [10n, 20n]) as unknown as SecondHistoryReaderClient });
        await expect(cachedGetLogs(9201, { address, event: { type: "event", name: "OrderCommitted", inputs: [] }, eventName: "OrderCommitted" }, await historyRead())).rejects.toThrow();
    };

    it("whose history the wallet's service disagrees with: names the event, names neither as right, and gives both ways out", async () => {
        m.pageRpcUrl = "https://named.example";
        m.blockNumber = async () => 1n;
        render(<RpcBanner />);
        expect(screen.queryByTestId("rpc-banner-disagreement")).toBeNull();
        await disagreeOn("0x000000000000000000000000000000000000b4e1");
        const banner = await screen.findByTestId("rpc-banner-disagreement");
        expect(banner).toHaveTextContent("Your wallet's service and this page's endpoint return different events from this chain's history: OrderCommitted of 0x0000…b4e1.");
        expect(banner).toHaveTextContent("This page cannot tell which of the two is complete.");
        expect(banner).toHaveTextContent("A view that only displays these events does not display them.");
        expect(banner).toHaveTextContent("What you need in order to act on a process or an order is still shown as this page's endpoint returned it.");
        expect(banner).toHaveTextContent("change your wallet's network endpoint or disconnect your wallet");
        expect(banner).not.toHaveTextContent(/does not show what rests/);
        expect(banner.querySelector("a")?.getAttribute("href")).toBe("/endpoints");
        expect(screen.queryByTestId("rpc-banner-unreachable")).toBeNull();
        setSecondHistoryReader(null);
        await waitFor(() => expect(screen.queryByTestId("rpc-banner-disagreement")).toBeNull());
    });

    it("does not show a disagreement at /evidence-display, which compares nothing", async () => {
        m.pageRpcUrl = "https://named.example";
        m.blockNumber = async () => 1n;
        m.pathname = "/evidence-display/";
        render(<RpcBanner />);
        await disagreeOn("0x000000000000000000000000000000000000b4e2");
        await new Promise((r) => setTimeout(r, 50));
        expect(screen.queryByTestId("rpc-banner-disagreement")).toBeNull();
        setSecondHistoryReader(null);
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
