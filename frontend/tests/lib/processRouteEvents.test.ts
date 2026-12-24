/**
 * The route's rows as one page reads them (`readProcessRouteEvents`): from
 * the process's direct commits in the scan every order page shares, with the
 * amounts in the token's units and the rows in block order. A process with no
 * direct commit, or one no route made, reads nothing more.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { encodeEventTopics, type Hex } from "viem";
import { ROUTE_DEPOSITS_ABI, computeOrderHash, type Commitment } from "@figaro-protocol/sdk";

const { CORE, VERIFIER, ROUTE } = vi.hoisted(() => ({
    CORE: "0x3333333333333333333333333333333333333333",
    VERIFIER: "0x2222222222222222222222222222222222222222",
    ROUTE: "0x4444444444444444444444444444444444444444",
}));
const h = vi.hoisted(() => ({
    commits: [] as unknown[],
    receipts: 0,
    decimals: 0,
    scans: [] as string[],
    routeLogs: {} as Record<string, unknown[]>,
    receiptLogs: [] as unknown[],
}));
vi.mock("@/lib/core/contracts", () => ({ CONTRACTS: { core: CORE }, getBatchVerifier: () => VERIFIER }));
vi.mock("@/lib/composability/contracts", () => ({ getRouteDeposits: () => ROUTE }));
vi.mock("@/lib/core/indexer", () => ({
    getAllOrderCommitted: async () => h.commits,
    getStringArg: (l: { args: Record<string, string> }, k: string) => l.args[k],
}));
vi.mock("@/lib/core/eventCache", () => ({
    openHistoryView: async () => ({
        client: {
            getTransactionReceipt: async () => { h.receipts++; return { logs: h.receiptLogs }; },
            getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({ timestamp: blockNumber * 100n }),
            readContract: async () => { h.decimals++; return 2; },
        },
    }),
    cachedGetContractEvents: async (_chain: number, p: { address: string; eventName: string }) => {
        h.scans.push(p.eventName);
        return p.address === ROUTE ? (h.routeLogs[p.eventName] ?? []) : [];
    },
}));

import { readProcessRouteEvents } from "@/lib/data/audit/routeEvents";

const CHAIN = 31337;
const word = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
const PROCESS = word(0xab);
const ID = word(0x1d);
const TX = word(0x7a);
const BUYER = "0x00000000000000000000000000000000000000B1" as const;
const SELLER = "0x00000000000000000000000000000000000000A1" as const;
const TOKEN = "0x00000000000000000000000000000000000000C1" as const;
const order: Commitment = {
    processId: word(0), buyer: BUYER, seller: SELLER, token: TOKEN,
    payment: 1_030n, runningTotal: 1_030n, checkoutHash: word(0xc0), salt: 7n, commitDeadline: 99n,
};
const ORDER = computeOrderHash(order, CHAIN, CORE as Hex);
const commit = (address: string, processId: string) => ({ address, transactionHash: TX, args: { processId, orderHash: ORDER, token: TOKEN } });
const log = (blockNumber: bigint, args: Record<string, unknown>) => ({ blockNumber, transactionHash: TX, args });

beforeEach(() => {
    h.commits = [commit(CORE, PROCESS)];
    h.receipts = 0;
    h.decimals = 0;
    h.scans = [];
    h.receiptLogs = [{
        address: ROUTE,
        topics: encodeEventTopics({ abi: ROUTE_DEPOSITS_ABI, eventName: "ProcessCommitted", args: { id: ID, p: 0n } }),
        data: "0x",
    }];
    h.routeLogs = {
        Paid: [log(12n, { id: ID, party: BUYER, amount: 110n })],
        OrderMade: [log(5n, { id: ID, p: 0n, o: 0n, c: order })],
        ProcessCommitted: [log(9n, { id: ID, p: 0n })],
    };
});

describe("readProcessRouteEvents", () => {
    it("reads the route's rows in block order, the amounts in the token's units", async () => {
        const { events, routes, missing } = await readProcessRouteEvents(CHAIN, PROCESS);
        expect(events.map((e) => [e.eventName, e.blockNumber])).toEqual([["OrderMade", 5n], ["ProcessCommitted", 9n], ["Paid", 12n]]);
        expect(events[0].details.payment).toBe("10.3");
        expect(events[2].details.amount).toBe("1.1");
        expect(routes).toEqual([{ address: ROUTE, id: ID, p: "0" }]);
        expect(missing).toEqual([]);
    });

    it("reads nothing for a process with no commit, or with a batched commit alone", async () => {
        h.commits = [commit(CORE, word(0xcd)), commit(VERIFIER, PROCESS)];
        expect(await readProcessRouteEvents(CHAIN, PROCESS)).toEqual({ events: [], routes: [], missing: [] });
        expect(h.receipts).toBe(0);
    });

    it("for a process no route made: one receipt, no scan of any contract, no read of the token", async () => {
        h.receiptLogs = [];
        expect(await readProcessRouteEvents(CHAIN, PROCESS)).toEqual({ events: [], routes: [], missing: [] });
        expect(h.receipts).toBe(1);
        expect(h.scans).toEqual([]);
        expect(h.decimals).toBe(0);
    });
});
