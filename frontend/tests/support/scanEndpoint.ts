/**
 * A JSON-RPC endpoint a test answers: the public client the page scans
 * through, what a node answers over a set of fixture logs, the wallet's own
 * provider as a transport, and a `fetch` that answers as an endpoint.
 */
import { vi } from "vitest";
import { createPublicClient, type Chain, type PublicClient, type Transport } from "viem";
import { selectorOf, type FixtureLog } from "../lib/__fixtures__/coreLogs";
import { CHAIN_ID } from "./parties";

/** The local chain's own endpoint. */
export const LOCAL_RPC = "http://127.0.0.1:8545";

/** A tab with nothing kept and nothing stood in: call it before each test of a transport. */
export function freshTab() {
    window.sessionStorage.clear();
    vi.unstubAllGlobals();
}

export const rpcHex = (n: bigint | number) => `0x${BigInt(n).toString(16)}`;

export interface LogFilter {
    address?: string | string[];
    topics?: (string | string[] | null)[];
}

/** The logs of `logs` that match the address and first topic of `filter`, as a node returns them. */
export function matchingLogs(logs: readonly FixtureLog[], filter: LogFilter) {
    const addresses = (Array.isArray(filter.address) ? filter.address : [filter.address]).map((a) => a?.toLowerCase());
    const topic0 = filter.topics?.[0];
    const topics0 = topic0 == null ? null : Array.isArray(topic0) ? topic0 : [topic0];
    return logs
        .filter((l) => addresses.includes(l.address.toLowerCase()) && (topics0 === null || topics0.includes(l.topics[0])))
        .map((l) => ({
            address: l.address, topics: l.topics, data: l.data, blockHash: l.blockHash,
            blockNumber: rpcHex(l.blockNumber), logIndex: rpcHex(l.logIndex), transactionHash: l.transactionHash,
            transactionIndex: "0x0", removed: false,
        }));
}

/**
 * What one node answers a client: its chain id, its head and, to
 * `eth_getLogs`, the logs of `logs()` that match the address, first topic and
 * block range asked. Any other method is refused.
 */
export function nodeAnswer(node: { head: () => bigint | number; logs: () => readonly FixtureLog[]; chainId?: number }) {
    return async (method: string, params: unknown): Promise<unknown> => {
        if (method === "eth_chainId") return rpcHex(node.chainId ?? CHAIN_ID);
        if (method === "eth_blockNumber") return rpcHex(node.head());
        if (method === "eth_getLogs") {
            const [filter] = params as [LogFilter & { fromBlock: string; toBlock: string }];
            const [from, to] = [BigInt(filter.fromBlock), BigInt(filter.toBlock)];
            return matchingLogs(node.logs().filter((l) => l.blockNumber >= from && l.blockNumber <= to), filter);
        }
        throw new Error(`unexpected method ${method}`);
    };
}

type Request = (args: { method: string; params?: unknown }) => Promise<unknown>;

/** A viem transport whose every request goes to `request`: of `kind`, at `url` when it has an address. */
function transportOf(request: Request, kind: "http" | "fake", url?: string): Transport {
    return (() => ({
        config: { key: kind, name: kind === "http" ? "HTTP JSON-RPC" : "Fake", request, retryCount: 0, retryDelay: 0, timeout: 0, type: kind },
        request,
        value: url === undefined ? undefined : { url },
    })) as unknown as Transport;
}

/** The wallet's own provider as a transport: it names no endpoint, so the event cache never scans through it. */
export const walletTransport = (request: Request): Transport => transportOf(request, "fake");

/**
 * A public client on the endpoint at `url`, every request answered by
 * `answer`: an http-keyed transport with an address, so the event cache
 * names it (`scanService`) and keeps its scans.
 */
export function endpointClient(url: string, answer: (method: string, params: unknown) => Promise<unknown>, options: { pollingInterval?: number } = {}): PublicClient {
    return createPublicClient({ transport: transportOf(async ({ method, params }) => answer(method, params), "http", url), ...options });
}

/**
 * The wallet library's client on the local chain while a wallet is connected:
 * `transport` is the site's wallet-first transport over `walletTransport`, and
 * `url` the endpoint the chain names behind it. `fetch` is stood in to refuse,
 * so the client's http leg is seen never to be reached.
 */
export function connectedWalletClient(url: string, transport: Transport): PublicClient {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("the wallet client's http leg is not reached"); }));
    return createPublicClient({
        chain: { id: CHAIN_ID, name: "Devnet", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [url] } } } as Chain,
        transport,
    });
}

/** An endpoint's answer of `result` to one JSON-RPC request made with `fetch`. */
export const rpcResponse = (result: unknown) =>
    new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200, headers: { "Content-Type": "application/json" } });

/** Stands in for `fetch` with an endpoint that answers every request `result`, and returns the stand-in. */
export function answeringFetch(result: unknown = "0x2a") {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => rpcResponse(result));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
}

/**
 * A log service as the event cache reads one, client-shaped: named by its
 * http endpoint, finalized at its head (block 1 500), on `chain()`, and
 * answering `getLogs` with the logs of `logs()` that match the address, the
 * block range and the event asked. The page's endpoint and the wallet's
 * second reader of the history-disagreement tests are each one of these.
 */
export function logService(logs: () => readonly unknown[], chain: () => number) {
    const head = 1_500n;
    return {
        transport: { key: "http", url: "https://scan.example/rpc" },
        getBlockNumber: async () => head,
        getBlock: async () => ({ number: head }),
        getChainId: async () => chain(),
        getLogs: async (params: { address: string; event?: unknown; fromBlock: bigint; toBlock: bigint }) =>
            (logs() as { address: string; blockNumber: bigint; topics: string[] }[]).filter((l) =>
                l.address.toLowerCase() === params.address.toLowerCase()
                && l.blockNumber >= params.fromBlock && l.blockNumber <= params.toBlock
                && (!params.event || l.topics[0] === selectorOf(params.event))),
    };
}
