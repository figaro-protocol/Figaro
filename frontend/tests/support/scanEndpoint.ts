/**
 * A JSON-RPC endpoint a test answers: the public client the page scans
 * through, and what `eth_getLogs` answers over a set of fixture logs.
 */
import { createPublicClient, type PublicClient, type Transport } from "viem";
import type { FixtureLog } from "../lib/__fixtures__/coreLogs";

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
