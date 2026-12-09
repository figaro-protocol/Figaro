/**
 * Every scan reads through the page's scan client, never a wallet's provider.
 *
 * With a wallet connected, the wallet library's client asks the wallet's own
 * provider first (`connectorFirstTransport`). A history read through it would
 * be answered by a service the page cannot name, sub-range by sub-range, and
 * the event cache keeps nothing for it. So the order readers take no client:
 * the event cache reads through the page's standalone client on the page's
 * endpoint (`scanClient`). Here the wallet leg is the injected test double, as
 * in `connectorFirstTransport.test.ts`, and the page's endpoint is a transport
 * that records what it is asked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { createPublicClient, type Chain, type Transport } from "viem";
import { orderCommittedLog, word, type FixtureLog } from "./__fixtures__/coreLogs";

const { CORE, VERIFIER, BUYER, SELLER, SCAN_URL, chain, scan, wallet } = vi.hoisted(() => ({
    CORE: "0x1111111111111111111111111111111111111111",
    VERIFIER: "0x2222222222222222222222222222222222222222",
    BUYER: "0x00000000000000000000000000000000000000b1" as const,
    SELLER: "0x00000000000000000000000000000000000000a1" as const,
    SCAN_URL: "https://scan.example/rpc",
    // The logs the chain holds, served by every endpoint that answers.
    chain: { logs: [] as FixtureLog[] },
    // The methods the page's endpoint was asked, in order.
    scan: { methods: [] as string[] },
    // The methods the wallet's provider was asked, in order.
    wallet: { methods: [] as string[] },
}));

const hex = (n: bigint | number) => `0x${BigInt(n).toString(16)}`;

/** One node's answers: the chain id, the head at block 100, and the logs of
 *  `chain.logs` that match the address and first topic asked. */
async function answer(method: string, params: unknown): Promise<unknown> {
    if (method === "eth_chainId") return hex(31337);
    if (method === "eth_blockNumber") return hex(100);
    if (method === "eth_getLogs") {
        const [filter] = params as [{ address?: string | string[]; topics?: (string | string[] | null)[] }];
        const addresses = (Array.isArray(filter.address) ? filter.address : [filter.address]).map((a) => a?.toLowerCase());
        const topic0 = filter.topics?.[0];
        const topics0 = topic0 == null ? null : Array.isArray(topic0) ? topic0 : [topic0];
        return chain.logs
            .filter((l) => addresses.includes(l.address.toLowerCase()) && (topics0 === null || topics0.includes(l.topics[0])))
            .map((l) => ({
                address: l.address, topics: l.topics, data: l.data, blockHash: l.blockHash,
                blockNumber: hex(l.blockNumber), logIndex: hex(l.logIndex), transactionHash: l.transactionHash,
                transactionIndex: "0x0", removed: false,
            }));
    }
    throw new Error(`unexpected method ${method}`);
}

vi.mock("@/lib/shared/publicClient", async (importOriginal) => {
    const real = await importOriginal<typeof import("@/lib/shared/publicClient")>();
    const { createPublicClient: create } = await import("viem");
    // The page's endpoint: an http-keyed transport with an address, so the
    // event cache names it (`scanService`) and keeps its scans.
    const request = async ({ method, params }: { method: string; params?: unknown }) => {
        scan.methods.push(method);
        return answer(method, params);
    };
    const transport = (() => ({
        config: { key: "http", name: "HTTP JSON-RPC", request, retryCount: 0, retryDelay: 0, timeout: 0, type: "http" },
        request,
        value: { url: SCAN_URL },
    })) as unknown as Transport;
    return { ...real, publicClient: create({ transport }) };
});

/** The wallet library's client while a wallet is connected: the wallet's own
 *  provider first, the page's endpoint after it. */
const walletFirstClient = vi.hoisted(() => ({ client: null as unknown }));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock(
    { address: () => BUYER, client: () => walletFirstClient.client },
    { useWatchContractEvent: () => undefined },
));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { contracts: { core: CORE, batchVerifier: VERIFIER } }));

import { connectorFirstTransport } from "@/lib/shared/connectors";
import { useWalletProcessRows } from "@/lib/core/walletProcessQueries";

function fakeWalletTransport(): Transport {
    const request = async ({ method, params }: { method: string; params?: unknown }) => {
        wallet.methods.push(method);
        return answer(method, params);
    };
    return (() => ({
        config: { key: "fake", name: "Fake", request, retryCount: 0, retryDelay: 0, timeout: 0, type: "fake" },
        request,
        value: undefined,
    })) as unknown as Transport;
}

const PROCESS = word(0x51);

describe("the order readers scan through the page's endpoint, never the wallet's provider", () => {
    beforeEach(() => {
        window.sessionStorage.clear();
        chain.logs.length = 0;
        scan.methods.length = 0;
        wallet.methods.length = 0;
        // The wallet's provider answers every read it is asked; the page's
        // endpoint behind it is never reached through this client.
        vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("the wallet client's http leg is not reached"); }));
        walletFirstClient.client = createPublicClient({
            chain: { id: 31337, name: "Devnet", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [SCAN_URL] } } } as Chain,
            transport: connectorFirstTransport(SCAN_URL, undefined, fakeWalletTransport()),
        });
    });

    it("useWalletProcessRows reads its rows with no eth_getLogs to the wallet leg", async () => {
        chain.logs.push(orderCommittedLog({ address: CORE, blockNumber: 7n, orderHash: word(0x50), processId: PROCESS, buyer: BUYER, seller: SELLER }));
        const { result } = renderHook(() => useWalletProcessRows("buyer"));
        await waitFor(() => expect(result.current.read.status).toBe("present"));
        if (result.current.read.status !== "present") throw new Error("unreachable");
        expect(result.current.read.value.map((r) => r.processId)).toEqual([PROCESS]);
        expect(scan.methods).toContain("eth_getLogs");
        expect(wallet.methods).not.toContain("eth_getLogs");
        expect(wallet.methods).toEqual([]);
    });
});
