/**
 * The site's endpoint for each chain comes from one build setting, a map from
 * a chain's number to an address (`NEXT_PUBLIC_RPC_URL_BY_CHAIN`), and from no
 * deployment record.
 *
 * Proves: the page's read client takes the site's endpoint from the map by the
 * page's chain, for the build's own deployment and for a published deployment
 * on another chain, and a published record names no endpoint; where the map has no
 * entry for the page's chain, every read is refused and no request leaves the
 * browser, so no library's default endpoint is asked; on such a chain the
 * visitor's own endpoint still serves, and a connected wallet still serves the
 * reads that go through it; a chain's entry may be a list, read in its order,
 * a point read moving to the next when one refuses, and the visitor's own
 * endpoint is never mixed with it. Does not prove: what an endpoint answers.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Transport } from "viem";
import { PUBLISHED_RECORDS } from "@/lib/shared/deploymentRecords";

const SEPOLIA = 11155111;
const MAP_SEPOLIA = "https://sepolia-from-the-map.example";
const OWN = "https://visitors-own.example";
const SECOND = "https://second-from-the-map.example";

function answeringFetch() {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x2a" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
}

/** The page's read module, loaded as a page load would: with the build's
 *  settings and the URL the page was loaded at. */
async function loadPage(env: Record<string, string>, search = "") {
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
    window.history.replaceState({}, "", `/registries/${search}`);
    vi.resetModules();
    return import("@/lib/shared/publicClient");
}

// The shared setup's first hook loads the checkout's preview module, which is
// slow to transform cold; load it once here, with room.
beforeAll(async () => {
    await import("@/lib/checkout/orderPreview");
}, 120_000);
beforeEach(() => window.localStorage.clear());
afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    window.history.replaceState({}, "", "/");
});

describe("siteRpcUrlsFor — the build's map, by chain", () => {
    it("names the map's entry for the chain, and nothing for a chain the map leaves out", async () => {
        const { siteRpcUrlsFor } = await import("@/lib/shared/publicClient");
        const map = JSON.stringify({ [SEPOLIA]: `${MAP_SEPOLIA}/` });
        expect(siteRpcUrlsFor(SEPOLIA, map)).toEqual([MAP_SEPOLIA]);
        expect(siteRpcUrlsFor(1, map)).toEqual([]);
        expect(siteRpcUrlsFor(1, undefined)).toEqual([]);
    });

    it("names a list in its order", async () => {
        const { siteRpcUrlsFor } = await import("@/lib/shared/publicClient");
        const map = JSON.stringify({ [SEPOLIA]: [MAP_SEPOLIA, SECOND] });
        expect(siteRpcUrlsFor(SEPOLIA, map)).toEqual([MAP_SEPOLIA, SECOND]);
        expect(siteRpcUrlsFor(SEPOLIA, JSON.stringify({ [SEPOLIA]: MAP_SEPOLIA }))).toEqual([MAP_SEPOLIA]);
        expect(siteRpcUrlsFor(1, map)).toEqual([]);
    });

    it("names the local chain's endpoint from the project's own definition of it", async () => {
        const { siteRpcUrlsFor } = await import("@/lib/shared/publicClient");
        expect(siteRpcUrlsFor(31337, undefined)).toEqual(["http://127.0.0.1:8545"]);
    });

    it("names nothing that is not an http(s) address, and nothing from a map it cannot read", async () => {
        const { siteRpcUrlsFor } = await import("@/lib/shared/publicClient");
        expect(siteRpcUrlsFor(SEPOLIA, JSON.stringify({ [SEPOLIA]: "ws://x.example" }))).toEqual([]);
        expect(siteRpcUrlsFor(SEPOLIA, "not json")).toEqual([]);
    });
});

describe("a chain the map leaves out", () => {
    it("refuses every read, and no request leaves the browser for a library's default", async () => {
        const fetchMock = answeringFetch();
        const page = await loadPage({ NEXT_PUBLIC_CHAIN: "sepolia", NEXT_PUBLIC_RPC_URL_BY_CHAIN: JSON.stringify({ 1: "https://mainnet.example" }) });
        expect(page.pageRpcUrls).toEqual([]);
        expect(page.pageRpcUrl).toBeUndefined();
        await expect(page.publicClient.getBlockNumber()).rejects.toThrow(/No chain endpoint/);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("still reads through the visitor's own endpoint for that chain", async () => {
        const fetchMock = answeringFetch();
        window.localStorage.setItem("figaro.user-endpoints", JSON.stringify({ rpcUrls: { [SEPOLIA]: OWN } }));
        const page = await loadPage({ NEXT_PUBLIC_CHAIN: "sepolia", NEXT_PUBLIC_RPC_URL_BY_CHAIN: "" });
        expect(page.pageRpcUrls).toEqual([OWN]);
        expect(page.pageRpcUrl).toBe(OWN);
        await expect(page.publicClient.getBlockNumber()).resolves.toBe(42n);
        expect(fetchMock.mock.calls.map(([url]) => new URL(String(url)).origin)).toEqual([new URL(OWN).origin]);
    });

    it("still reads through a connected wallet, and refuses what the wallet does not answer", async () => {
        const fetchMock = answeringFetch();
        const { connectorFirstTransport } = await import("@/lib/shared/connectors");
        const wallet = vi.fn(async ({ method }: { method: string }) => {
            if (method === "eth_blockNumber") return "0x7";
            throw new Error("the wallet does not serve this");
        });
        const walletTransport = (() => ({
            config: { key: "fake", name: "Fake", request: vi.fn(), retryCount: 0, retryDelay: 0, timeout: 0, type: "fake" },
            request: wallet,
            value: undefined,
        })) as unknown as Transport;
        const transport = connectorFirstTransport(undefined, undefined, walletTransport)({});
        await expect(transport.request({ method: "eth_blockNumber" })).resolves.toBe("0x7");
        await expect(transport.request({ method: "eth_getLogs" })).rejects.toThrow(/No chain endpoint/);
        expect(fetchMock).not.toHaveBeenCalled();
    });
});

describe("a chain the map names", () => {
    it("reads the build's own deployment through the map's entry for its chain", async () => {
        const fetchMock = answeringFetch();
        const page = await loadPage({ NEXT_PUBLIC_CHAIN: "sepolia", NEXT_PUBLIC_RPC_URL_BY_CHAIN: JSON.stringify({ [SEPOLIA]: MAP_SEPOLIA }) });
        expect(page.pageRpcUrl).toBe(MAP_SEPOLIA);
        await page.publicClient.getBlockNumber();
        expect(fetchMock.mock.calls.map(([url]) => new URL(String(url)).origin)).toEqual([new URL(MAP_SEPOLIA).origin]);
    });

    it("with a list, answers a point read from the second when the first refuses it", async () => {
        const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) =>
            new URL(String(input)).origin === new URL(MAP_SEPOLIA).origin
                ? new Response("unavailable", { status: 503 })
                : new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x2a" }), {
                    status: 200,
                    headers: { "Content-Type": "application/json" },
                }),
        );
        vi.stubGlobal("fetch", fetchMock);
        const page = await loadPage({ NEXT_PUBLIC_CHAIN: "sepolia", NEXT_PUBLIC_RPC_URL_BY_CHAIN: JSON.stringify({ [SEPOLIA]: [MAP_SEPOLIA, SECOND] }) });
        expect(page.pageRpcUrls).toEqual([MAP_SEPOLIA, SECOND]);
        expect(page.pageRpcUrl).toBe(MAP_SEPOLIA);
        await expect(page.publicClient.getBlockNumber()).resolves.toBe(42n);
        const origins = fetchMock.mock.calls.map(([url]) => new URL(String(url)).origin);
        expect(origins[0]).toBe(new URL(MAP_SEPOLIA).origin);
        expect(origins.at(-1)).toBe(new URL(SECOND).origin);
    });

    it("never mixes the visitor's own endpoint with the site's list", async () => {
        answeringFetch();
        window.localStorage.setItem("figaro.user-endpoints", JSON.stringify({ rpcUrls: { [SEPOLIA]: OWN } }));
        const page = await loadPage({ NEXT_PUBLIC_CHAIN: "sepolia", NEXT_PUBLIC_RPC_URL_BY_CHAIN: JSON.stringify({ [SEPOLIA]: [MAP_SEPOLIA, SECOND] }) });
        expect(page.pageRpcUrls).toEqual([OWN]);
    });

    it("reads a published deployment on another chain through the map's entry for that chain, never the record's", async () => {
        const record = PUBLISHED_RECORDS.find((r) => r.chainId === SEPOLIA);
        expect(record).toBeDefined();
        const fetchMock = answeringFetch();
        const page = await loadPage(
            { NEXT_PUBLIC_CHAIN: "mainnet", NEXT_PUBLIC_FIGARO_CORE: "", NEXT_PUBLIC_RPC_URL_BY_CHAIN: JSON.stringify({ 1: "https://mainnet.example", [SEPOLIA]: MAP_SEPOLIA }) },
            `?chainID=${SEPOLIA}`,
        );
        const chains = await import("@/lib/shared/chains");
        expect(chains.pageDeployment.kind).toBe("published");
        expect(chains.activeChain.id).toBe(SEPOLIA);
        expect(page.pageRpcUrl).toBe(MAP_SEPOLIA);
        expect(Object.keys(record!)).not.toContain("rpcUrl");
        await page.publicClient.getBlockNumber();
        expect(fetchMock.mock.calls.map(([url]) => new URL(String(url)).origin)).toEqual([new URL(MAP_SEPOLIA).origin]);
    });
});
