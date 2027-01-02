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
import { act, renderHook, waitFor } from "@testing-library/react";
import { computeOrderHash } from "@figaro-protocol/sdk";
import { buyerSignedPayload, madeUpCommitment } from "../support/madeUpCommitment";
import { orderCommittedLog, word, type FixtureLog } from "./__fixtures__/coreLogs";
import { connectedWalletClient, nodeAnswer, walletTransport } from "../support/scanEndpoint";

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


/** The page's endpoint: the head, and the logs of `node.logs` that match the
 *  address, first topic and block range asked. */
const answerNode = nodeAnswer({ head: () => node.head, logs: () => node.logs });
async function answerScan(method: string, params: unknown): Promise<unknown> {
    if (method === "eth_getLogs") {
        if (node.refuseLogs) throw new Error("the endpoint refused eth_getLogs");
        scan.fromBlocks.push(BigInt((params as [{ fromBlock: string }])[0].fromBlock));
    }
    return answerNode(method, params);
}

// The page's endpoint, each method it is asked recorded. A short polling
// interval, so a new head is seen within the test's wait.
vi.mock("@/lib/shared/publicClient", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/shared/publicClient")>()),
    publicClient: (await import("../support/scanEndpoint")).endpointClient(SCAN_URL, (method, params) => (scan.methods.push(method), answerScan(method, params)), { pollingInterval: 20 }),
}));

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
import { useWalletProcessRows } from "@/hooks/useWalletProcessRows";
import { useIsUncommitted } from "@/lib/checkout/orderPendingSellerSignature";
import { useProcessOrders, useWalletOrders } from "@/hooks/useProcessOrders";
import { useWalletProcessIds } from "@/hooks/useWalletProcessIds";
import { getCoreEvents } from "@/lib/core/indexer";
import { useOrderStore } from "@/lib/core/store";
import { mapRead, present } from "@/lib/shared/networkRead";

const PROCESS = word(0x51);
/** A buyer's signed root commitment, not yet on the chain. */
const PAYLOAD = buyerSignedPayload({
    buyer: BUYER, seller: SELLER, token: "0x00000000000000000000000000000000000000d1",
    payment: 10n, runningTotal: 10n, checkoutHash: `0x${"c4".repeat(32)}`, commitDeadline: 2_000_000_000n,
});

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
        walletOrders: useWalletOrders(),
        summaries: useWalletProcessIds(BUYER),
    }));
}

/** Waits until the consumers' reads answered, none of them holding an order. */
const readsAnswerEmpty = (result: ReturnType<typeof renderConsumers>["result"]) => waitFor(() => {
    expect(result.current.rows).toEqual(present([]));
    expect(result.current.orders).toEqual(present([]));
    expect(result.current.walletOrders).toEqual(present([]));
    expect(result.current.pending.known).toBe(true);
});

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
        // The wallet's own provider answers first: it serves filters, and
        // every read it is asked. The client's http leg is never reached.
        walletFirstClient.client = connectedWalletClient(SCAN_URL, connectorFirstTransport(SCAN_URL, undefined, walletTransport(async ({ method, params }) => {
            wallet.methods.push(method);
            if (method === "eth_newFilter") return "0x1";
            if (method === "eth_getFilterChanges") return [];
            return answerScan(method, params);
        })));
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    for (const [path, emitter] of [["direct", CORE], ["batch", VERIFIER]] as const) {
        it(`a ${path}-path commit on the scan service reaches every consumer, with no filter on any leg`, async () => {
            const { result } = renderConsumers();
            await readsAnswerEmpty(result);
            expect(result.current.pending.isUncommitted(PAYLOAD)).toBe(true);

            land(emitter, 11n);
            await waitFor(() => {
                expect(mapRead(result.current.rows, (rows) => rows.map((r) => r.processId))).toEqual(present([PROCESS]));
                expect(mapRead(result.current.orders, (orders) => orders.map((o) => o.path))).toEqual(present([path]));
                expect(result.current.pending.isUncommitted(PAYLOAD)).toBe(false);
                expect(mapRead(result.current.walletOrders, (orders) => orders.map((o) => o.processId))).toEqual(present([PROCESS]));
                expect(mapRead(result.current.summaries, (summaries) => summaries.map((s) => s.processId))).toEqual(present([PROCESS]));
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

    it("an act that landed in this tab has both views of the wallet's orders read again, with no new block", async () => {
        const { result } = renderConsumers();
        await readsAnswerEmpty(result);
        const before = result.current;
        act(() => useOrderStore.getState().bumpProcessReload());
        await waitFor(() => {
            expect(result.current.summaries).not.toBe(before.summaries);
            expect(result.current.rows).not.toBe(before.rows);
        });
    });

    it("while the scan service refuses, the consumers read failed; once it answers, they read again", async () => {
        const { result } = renderConsumers();
        await readsAnswerEmpty(result);

        node.refuseLogs = true;
        node.head = 11n;
        await waitFor(() => {
            expect(result.current.rows).toEqual({ status: "failed" });
            expect(result.current.orders).toEqual({ status: "failed" });
            expect(result.current.walletOrders).toEqual({ status: "failed" });
            expect(result.current.summaries).toEqual({ status: "failed" });
            expect(result.current.pending.known).toBe(false);
        });
        expect(result.current.pending.isUncommitted(PAYLOAD)).toBe(false);

        node.refuseLogs = false;
        land(CORE, 12n);
        await waitFor(() => {
            expect(mapRead(result.current.rows, (rows) => rows.map((r) => r.processId))).toEqual(present([PROCESS]));
            expect(mapRead(result.current.orders, (orders) => orders.length)).toEqual(present(1));
            expect(mapRead(result.current.walletOrders, (orders) => orders.length)).toEqual(present(1));
            expect(result.current.pending.known).toBe(true);
            expect(result.current.pending.isUncommitted(PAYLOAD)).toBe(false);
        });
    });
});
