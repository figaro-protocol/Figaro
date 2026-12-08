/**
 * /evidence-display over the RPC its link names.
 *
 * The join under test: the link's `arbitrableJsonRpcUrl` → the page's own
 * client → the real `buildProcessTimeline` (its `eth_chainId`, its log scan
 * of the core the link names) → the page's chain-mismatch refusal and its
 * timeline. The timeline builder is not doubled. The one stand-in is the
 * node: `fetch` answers the JSON-RPC requests sent to the link's URL, and
 * a request to any other URL fails the test.
 *
 * What differs on a network differs here: the chain the node answers for (5)
 * is not the chain the link may name (7) and is not the site's own, and the
 * core the link names is not the site's.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { orderCommittedLog, word } from "../lib/__fixtures__/coreLogs";

const m = vi.hoisted(() => {
    process.env.NEXT_PUBLIC_FIGARO_CORE = "0x00000000000000000000000000000000000c0e01";
    return { params: new URLSearchParams() };
});

vi.mock("next/navigation", () => ({
    useSearchParams: () => m.params,
    useRouter: () => ({ push: () => undefined, replace: () => undefined }),
    usePathname: () => "/evidence-display",
}));

import EvidenceDisplayPage from "@/app/(app)/evidence-display/page";

const PROCESS = word(0x5e5e);
const ORDER = word(0x0bd1);
const LINK_RPC = "https://rpc.outside.example";
const LINK_CORE = "0x00000000000000000000000000000000000ffe01";
const NODE_CHAIN = 5;

/** Every JSON-RPC request the page sent, and where. */
let asked: Array<{ url: string; method: string; params: unknown[] }> = [];

/** The node behind the link's URL: it answers for `NODE_CHAIN` and holds one
 *  `OrderCommitted` log of the link's core. */
function nodeAnswers() {
    const log = orderCommittedLog({
        address: LINK_CORE, blockNumber: 4n, orderHash: ORDER, processId: PROCESS,
        buyer: "0x00000000000000000000000000000000000000b1", seller: "0x00000000000000000000000000000000000000a1", payment: 300n,
    });
    const rawLog = {
        address: LINK_CORE, topics: log.topics, data: log.data,
        blockNumber: "0x4", blockHash: word(4), transactionHash: word(0xa004), transactionIndex: "0x0", logIndex: "0x0", removed: false,
    };
    const answer = (method: string, params: unknown[]): unknown => {
        switch (method) {
            case "eth_chainId": return `0x${NODE_CHAIN.toString(16)}`;
            case "eth_blockNumber": return "0x64";
            case "eth_getLogs": {
                // A node takes one topic or a list of them in each position.
                const filter = params[0] as { address?: string; topics?: (string | string[] | null)[] };
                const wanted = ([] as (string | null | undefined)[]).concat(filter.topics?.[0]);
                const mine = filter.address?.toLowerCase() === LINK_CORE && wanted.includes(log.topics[0]);
                return mine ? [rawLog] : [];
            }
            case "eth_getBlockByNumber":
            case "eth_getBlockByHash":
                return { number: "0x4", hash: word(4), parentHash: word(3), timestamp: "0x3b9aca00", transactions: [], gasLimit: "0x1", gasUsed: "0x0", size: "0x1", difficulty: "0x0", totalDifficulty: "0x0", nonce: "0x0000000000000000", uncles: [] };
            default: throw new Error(`the node was asked ${method}`);
        }
    };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = JSON.parse(String(init?.body)) as { id: number; method: string; params: unknown[] } | Array<{ id: number; method: string; params: unknown[] }>;
        const one = (r: { id: number; method: string; params: unknown[] }) => {
            asked.push({ url, method: r.method, params: r.params });
            return { jsonrpc: "2.0", id: r.id, result: answer(r.method, r.params) };
        };
        return new Response(JSON.stringify(Array.isArray(body) ? body.map(one) : one(body)), { status: 200, headers: { "content-type": "application/json" } });
    }));
}

function link(params: Record<string, string>) {
    m.params = new URLSearchParams({ processId: PROCESS, arbitrableJsonRpcUrl: LINK_RPC, coreAddress: LINK_CORE, ...params });
}

describe("/evidence-display reads the chain id and the logs from the RPC its link names", () => {
    beforeEach(() => {
        cleanup();
        asked = [];
        nodeAnswers();
    });
    afterEach(() => vi.unstubAllGlobals());

    it("a link naming chain 7 over a node that answers for chain 5: refused with both ids, and no timeline", async () => {
        link({ chainID: "7" });
        render(<EvidenceDisplayPage />);
        await waitFor(() => expect(screen.getByText(`The link names chain 7, but its RPC answers for chain ${NODE_CHAIN}.`)).toBeInTheDocument(), { timeout: 5000 });
        expect(screen.queryByText("Figaro Process Timeline")).toBeNull();
        expect(screen.queryByTestId("evidence-event-backing")).toBeNull();
        expect(asked.some((r) => r.method === "eth_chainId")).toBe(true);
        expect(asked.every((r) => new URL(r.url).origin === LINK_RPC)).toBe(true);
    });

    it("a link naming the chain the node answers for: the timeline shows the order the link's core logged, and the outside warning", async () => {
        link({ chainID: String(NODE_CHAIN) });
        render(<EvidenceDisplayPage />);
        const rows = await waitFor(() => {
            const found = screen.getAllByTestId("evidence-event-backing");
            expect(found.length).toBeGreaterThan(0);
            return found;
        }, { timeout: 5000 });
        expect(rows).toHaveLength(1);
        expect(rows[0]).toHaveTextContent("the OrderCommitted log of FigaroCore");
        expect(screen.queryByText(/The link names chain/)).toBeNull();
        expect(screen.getByTestId("evidence-outside-deployment")).toBeInTheDocument();
        // Every log scan went to the core the link names, never the site's.
        const scans = asked.filter((r) => r.method === "eth_getLogs").map((r) => (r.params[0] as { address: string }).address.toLowerCase());
        expect(scans.length).toBeGreaterThan(0);
        expect(new Set(scans)).toEqual(new Set([LINK_CORE]));
    });
});
