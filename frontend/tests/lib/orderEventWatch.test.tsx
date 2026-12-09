/**
 * The live order watcher runs on the scan service, driven by the chain's
 * blocks: on each new head the page's scan client reports, it scans the event
 * cache from its cursor and delivers the rows it has not delivered. It creates
 * no filter, so no filter can be made on one service and polled on another,
 * or be lost by a service, and stop with no sign.
 *
 * Here a wallet is connected, and the wallet library's client asks the
 * wallet's own provider first (`connectorFirstTransport`, its wallet leg the
 * injected test double), which serves filters. A commit lands on the page's
 * endpoint only. Every consumer sees it with the block that carries it,
 * through the scan service alone; no leg is asked for a filter; and a later
 * read of the history is incremental, from the cursor. While the scan
 * service cannot answer, the consumers read `failed`, and they read again
 * once it answers.
 *
 * Both emitters are watched: FigaroBatchVerifier emits FigaroCore's own order
 * events for every batched order, so a batch-path commit reaches the
 * consumers as a direct one does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { createPublicClient, type Chain, type Transport } from "viem";
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";
import { computeOrderHash } from "@figaro-protocol/sdk";
import { orderCommittedLog, word, type FixtureLog } from "./__fixtures__/coreLogs";

const { CORE, VERIFIER, BUYER, SELLER, SCAN_URL, node, scan, wallet } = vi.hoisted(() => ({
    CORE: "0x1111111111111111111111111111111111111111",
    VERIFIER: "0x2222222222222222222222222222222222222222",
    BUYER: "0x00000000000000000000000000000000000000b1" as const,
    SELLER: "0x00000000000000000000000000000000000000a1" as const,
    SCAN_URL: "https://scan.example/rpc",
    // The chain the page's endpoint serves: its head, its logs, and whether
    // it answers eth_getLogs at all.
    node: { head: 10n, logs: [] as FixtureLog[], refuseLogs: false },
    // Each request the page's endpoint was asked: its method and, for a log
    // read, the block it starts from.
    scan: { methods: [] as string[], fromBlocks: [] as bigint[] },
    // The methods the wallet's provider was asked, in order.
    wallet: { methods: [] as string[] },
}));

const hex = (n: bigint | number) => `0x${BigInt(n).toString(16)}`;

/** The page's endpoint: the head, and the logs of `node.logs` that match the
 *  address, first topic and block range asked. */
async function answerScan(method: string, params: unknown): Promise<unknown> {
    if (method === "eth_chainId") return hex(31337);
    if (method === "eth_blockNumber") return hex(node.head);
    if (method === "eth_getLogs") {
        if (node.refuseLogs) throw new Error("the endpoint refused eth_getLogs");
        const [filter] = params as [{ address?: string | string[]; topics?: (string | string[] | null)[]; fromBlock: string; toBlock: string }];
        const from = BigInt(filter.fromBlock);
        const to = BigInt(filter.toBlock);
        scan.fromBlocks.push(from);
        const addresses = (Array.isArray(filter.address) ? filter.address : [filter.address]).map((a) => a?.toLowerCase());
        const topic0 = filter.topics?.[0];
        const topics0 = topic0 == null ? null : Array.isArray(topic0) ? topic0 : [topic0];
        return node.logs
            .filter((l) => l.blockNumber >= from && l.blockNumber <= to)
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
    // event cache names it (`scanService`) and keeps its scans. A short
    // polling interval, so a new head is seen within the test's wait.
    const request = async ({ method, params }: { method: string; params?: unknown }) => {
        scan.methods.push(method);
        return answerScan(method, params);
    };
    const transport = (() => ({
        config: { key: "http", name: "HTTP JSON-RPC", request, retryCount: 0, retryDelay: 0, timeout: 0, type: "http" },
        request,
        value: { url: SCAN_URL },
    })) as unknown as Transport;
    return { ...real, publicClient: create({ transport, pollingInterval: 20 }) };
});

/** The wallet library's client while a wallet is connected: the wallet's own
 *  provider first, the page's endpoint after it. */
const walletFirstClient = vi.hoisted(() => ({ client: null as unknown }));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock(
    { address: () => BUYER, client: () => walletFirstClient.client },
    { useWatchContractEvent: () => undefined },
));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { contracts: { core: CORE, batchVerifier: VERIFIER }, batchVerifier: () => VERIFIER }));
vi.mock("@/lib/shared/e2e", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/shared/e2e")>()),
    isE2EMockSession: () => false,
}));

import { connectorFirstTransport } from "@/lib/shared/connectors";
import { useWalletProcessRows } from "@/lib/core/walletProcessQueries";
import { useIsUncommitted } from "@/lib/checkout/orderPendingSellerSignature";
import { useProcessOrders } from "@/hooks/useProcessOrders";
import { useWalletProcessIds } from "@/hooks/useWalletProcessIds";
import { getCoreEvents } from "@/lib/core/indexer";
import { mapRead, present } from "@/lib/shared/networkRead";

/** The wallet's own provider: it serves filters, and every read it is asked. */
function fakeWalletTransport(): Transport {
    const request = async ({ method, params }: { method: string; params?: unknown }) => {
        wallet.methods.push(method);
        if (method === "eth_newFilter") return "0x1";
        if (method === "eth_getFilterChanges") return [];
        return answerScan(method, params);
    };
    return (() => ({
        config: { key: "fake", name: "Fake", request, retryCount: 0, retryDelay: 0, timeout: 0, type: "fake" },
        request,
        value: undefined,
    })) as unknown as Transport;
}

const PROCESS = word(0x51);
/** A buyer's signed root commitment, not yet on the chain. */
const PAYLOAD = {
    commitment: {
        processId: `0x${"00".repeat(32)}`,
        buyer: BUYER,
        seller: SELLER,
        token: "0x00000000000000000000000000000000000000d1",
        payment: 10n,
        runningTotal: 10n,
        checkoutHash: `0x${"c4".repeat(32)}`,
        salt: 1n,
        commitDeadline: 2_000_000_000n,
    },
    agreement: { clauses: [] },
    buyerSig: "0xdeadbeef",
} as unknown as CommitmentPayload;

/** The payload's order, committed at `emitter` in block `block`: the head moves to it. */
function land(emitter: string, block: bigint) {
    node.logs.push(orderCommittedLog({
        address: emitter, blockNumber: block, orderHash: computeOrderHash(PAYLOAD.commitment, 31337, emitter as `0x${string}`),
        processId: PROCESS, buyer: BUYER, seller: SELLER,
    }));
    node.head = block;
}

function renderConsumers() {
    return renderHook(() => ({
        rows: useWalletProcessRows("buyer").read,
        pending: useIsUncommitted(),
        orders: useProcessOrders(PROCESS),
        summaries: useWalletProcessIds(BUYER),
    }));
}

const FILTER_METHODS = ["eth_newFilter", "eth_newBlockFilter", "eth_getFilterChanges", "eth_getFilterLogs", "eth_uninstallFilter"];

describe("the order watcher runs on the scan service, driven by blocks", () => {
    beforeEach(() => {
        // A head below every cursor an earlier test left, so the cache starts
        // again from the deployment's first block (its chain-reset rule).
        node.head = 10n;
        node.logs.length = 0;
        node.refuseLogs = false;
        scan.methods.length = 0;
        scan.fromBlocks.length = 0;
        wallet.methods.length = 0;
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        // The wallet client's http leg is never reached: the wallet's
        // provider answers first.
        vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("the wallet client's http leg is not reached"); }));
        walletFirstClient.client = createPublicClient({
            chain: { id: 31337, name: "Devnet", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [SCAN_URL] } } } as Chain,
            transport: connectorFirstTransport(SCAN_URL, undefined, fakeWalletTransport()),
        });
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    for (const [path, emitter] of [["direct", CORE], ["batch", VERIFIER]] as const) {
        it(`a ${path}-path commit on the scan service reaches every consumer, with no filter on any leg`, async () => {
            const { result } = renderConsumers();
            await waitFor(() => {
                expect(result.current.rows).toEqual(present([]));
                expect(result.current.orders).toEqual(present([]));
                expect(result.current.pending.known).toBe(true);
            });
            expect(result.current.pending.isUncommitted(PAYLOAD)).toBe(true);

            land(emitter, 11n);
            await waitFor(() => {
                expect(mapRead(result.current.rows, (rows) => rows.map((r) => r.processId))).toEqual(present([PROCESS]));
                expect(mapRead(result.current.orders, (orders) => orders.map((o) => o.path))).toEqual(present([path]));
                expect(result.current.pending.isUncommitted(PAYLOAD)).toBe(false);
                expect(result.current.summaries.map((s) => s.processId)).toEqual([PROCESS]);
            });

            for (const method of FILTER_METHODS) {
                expect(scan.methods).not.toContain(method);
                expect(wallet.methods).not.toContain(method);
            }
            expect(wallet.methods).not.toContain("eth_getLogs");
        });
    }

    it("a later read of the history is incremental, from the cursor, never a whole scan again", async () => {
        const { result } = renderConsumers();
        await waitFor(() => expect(result.current.rows).toEqual(present([])));
        land(CORE, 11n);
        await waitFor(() => expect(mapRead(result.current.rows, (rows) => rows.length)).toEqual(present(1)));
        scan.fromBlocks.length = 0;

        const { events } = await getCoreEvents(31337);
        expect(events.orderCommitted.map((e) => e.processId)).toEqual([PROCESS]);
        // Every log read since the commit was seen starts past block 10, the
        // cursor the first scan left: none starts from the deployment's block.
        expect(scan.fromBlocks.every((from) => from >= 11n)).toBe(true);
    });

    it("while the scan service refuses, the consumers read failed; once it answers, they read again", async () => {
        const { result } = renderConsumers();
        await waitFor(() => {
            expect(result.current.rows).toEqual(present([]));
            expect(result.current.orders).toEqual(present([]));
            expect(result.current.pending.known).toBe(true);
        });

        node.refuseLogs = true;
        node.head = 11n;
        await waitFor(() => {
            expect(result.current.rows).toEqual({ status: "failed" });
            expect(result.current.orders).toEqual({ status: "failed" });
            expect(result.current.pending.known).toBe(false);
        });
        expect(result.current.pending.isUncommitted(PAYLOAD)).toBe(false);

        node.refuseLogs = false;
        land(CORE, 12n);
        await waitFor(() => {
            expect(mapRead(result.current.rows, (rows) => rows.map((r) => r.processId))).toEqual(present([PROCESS]));
            expect(mapRead(result.current.orders, (orders) => orders.length)).toEqual(present(1));
            expect(result.current.pending.known).toBe(true);
            expect(result.current.pending.isUncommitted(PAYLOAD)).toBe(false);
        });
    });
});
