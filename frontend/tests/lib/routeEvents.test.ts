/**
 * A route's events reach the process timeline's rows.
 *
 * Proves: the route contract is the one the deployment record names, found in
 * the commit's own receipt; it is held to the process by the order hash
 * computed from `OrderMade`; the rows kept are the route's, this process's and
 * this process's parties'; a commit no route sent gains no row; a failed
 * receipt read is named as missing; another contract that emits the route's
 * logs, with a copy of the process's order, gains no row; where the record
 * names no route, no receipt is read.
 */
import { describe, expect, it } from "vitest";
import { encodeAbiParameters, encodeEventTopics, type Hex, type Log } from "viem";
import { ROUTE_DEPOSITS_ABI, computeOrderHash, type Commitment } from "@figaro-protocol/sdk";
import type { Unread } from "@figaro-protocol/sdk/derive";
import { readRouteEvents, type RouteEventsInput, type RouteScanLog } from "@/lib/data/audit/routeEvents";

const CHAIN = 31337;
const CORE = "0x3333333333333333333333333333333333333333" as const;
const ROUTE = "0x4444444444444444444444444444444444444444" as const;
const OTHER = "0x5555555555555555555555555555555555555555" as const;
const SHIPPER = "0x00000000000000000000000000000000000000B1" as const;
const HAULIER = "0x00000000000000000000000000000000000000A1" as const;
const STRANGER = "0x00000000000000000000000000000000000000E1" as const;
const TOKEN = "0x00000000000000000000000000000000000000C1" as const;
const word = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
const ID = word(0x1d);
const OTHER_ID = word(0x2d);
const TX = word(0x7a);

const order: Commitment = {
    processId: word(0),
    buyer: SHIPPER,
    seller: HAULIER,
    token: TOKEN,
    payment: 1_030n,
    runningTotal: 1_030n,
    checkoutHash: word(0xc0),
    salt: 7n,
    commitDeadline: 99n,
};
const ORDER_HASH = computeOrderHash(order, CHAIN, CORE);

/** The route's `ProcessCommitted`, as a receipt carries it. */
function committedLog(address: Hex): Log {
    return {
        address,
        topics: encodeEventTopics({ abi: ROUTE_DEPOSITS_ABI, eventName: "ProcessCommitted", args: { id: ID, p: 3n } }),
        data: encodeAbiParameters([], []),
        blockNumber: 9n,
        transactionHash: TX,
        logIndex: 0,
        blockHash: word(1),
        transactionIndex: 0,
        removed: false,
    } as unknown as Log;
}

const log = (blockNumber: bigint, args: Record<string, unknown>): RouteScanLog => ({ blockNumber, transactionHash: TX, args });

const LOGS: Record<string, RouteScanLog[]> = {
    RouteCreated: [
        log(1n, { id: ID, route: { token: TOKEN, closeAt: 10n, outcomeEnd: 20n, signEnd: 30n, commitEnd: 40n, legs: [{}, {}] } }),
        log(1n, { id: OTHER_ID, route: { token: TOKEN, legs: [] } }),
    ],
    Pledged: [
        log(2n, { id: ID, i: 0n, pledge: { shipper: SHIPPER, q: 10, mask: 1, data: word(0xda) } }),
        log(2n, { id: ID, i: 1n, pledge: { shipper: STRANGER, q: 4, mask: 1, data: word(0xdb) } }),
    ],
    TruckDeposited: [
        log(3n, { id: ID, leg: 0n, j: 0n, haulier: HAULIER, least: 5 }),
        log(3n, { id: ID, leg: 0n, j: 1n, haulier: STRANGER, least: 5 }),
    ],
    OutcomeStands: [log(4n, { id: ID, n: 1n, takers: 1n, loads: 10n, carried: 10n })],
    OrderMade: [
        log(5n, { id: ID, p: 3n, o: 0n, c: order }),
        log(5n, { id: ID, p: 4n, o: 0n, c: { ...order, salt: 8n } }),
    ],
    HandedIn: [
        log(6n, { id: ID, p: 3n, o: 0n, party: SHIPPER }),
        log(6n, { id: ID, p: 4n, o: 0n, party: STRANGER }),
    ],
    NotReady: [log(7n, { id: ID, p: 3n, o: 0n, haulier: true })],
    ProcessCommitted: [log(9n, { id: ID, p: 3n }), log(9n, { id: ID, p: 4n })],
    Paid: [
        log(10n, { id: ID, party: SHIPPER, amount: 110n }),
        log(10n, { id: ID, party: STRANGER, amount: 44n }),
        log(10n, { id: OTHER_ID, party: SHIPPER, amount: 1n }),
    ],
};

function input(over: Partial<RouteEventsInput> = {}): RouteEventsInput & { missing: Unread[]; scanned: string[] } {
    const scanned: string[] = [];
    return {
        client: { getTransactionReceipt: async () => ({ logs: [committedLog(ROUTE)] }) },
        chainId: CHAIN,
        coreAddress: CORE,
        routeContract: ROUTE,
        commits: [{ transactionHash: TX, orderHash: ORDER_HASH }],
        scanEvents: async ({ address, eventName }) => {
            scanned.push(`${address} ${eventName}`);
            return address === ROUTE ? (LOGS[eventName] ?? []) : [];
        },
        timestampOf: async (blockNumber) => Number(blockNumber) * 100,
        amount: (v) => `${String(v)} units`,
        missing: [],
        scanned,
        ...over,
    };
}

describe("readRouteEvents", () => {
    it("finds the route from the commit's receipt and holds it to the process by the order's hash", async () => {
        const { routes } = await readRouteEvents(input());
        expect(routes).toEqual([{ address: ROUTE, id: ID, p: "3" }]);
    });

    it("keeps the route's rows, this process's rows and its parties' rows, and no other's", async () => {
        const { events } = await readRouteEvents(input());
        expect(events.map((e) => e.eventName)).toEqual([
            "RouteCreated", "Pledged", "TruckDeposited", "OutcomeStands", "OrderMade", "HandedIn", "NotReady", "ProcessCommitted", "Paid",
        ]);
        expect(events.every((e) => e.emitter?.contract === "RouteDeposits" && e.emitter.address === ROUTE)).toBe(true);
        expect(JSON.stringify(events.map((e) => e.details))).not.toContain(STRANGER);
    });

    it("states each row's figures: the order's hash, the amount in the token's units, the side not ready", async () => {
        const { events } = await readRouteEvents(input());
        const by = (name: string) => events.find((e) => e.eventName === name)!;
        expect(by("OrderMade")).toMatchObject({ orderHash: ORDER_HASH, blockNumber: 5n, timestamp: 500, details: { route: ID, process: "3", order: "0", buyer: SHIPPER, seller: HAULIER, payment: "1030 units" } });
        expect(by("HandedIn")).toMatchObject({ orderHash: ORDER_HASH, details: { party: SHIPPER } });
        expect(by("NotReady").details.side).toBe("haulier");
        expect(by("Paid").details).toEqual({ route: ID, party: SHIPPER, amount: "110 units" });
        expect(by("RouteCreated").details).toMatchObject({ currency: TOKEN, legs: "2", commitEnd: "40" });
    });

    it("adds nothing for a commit no route sent, and scans no contract", async () => {
        const given = input({ client: { getTransactionReceipt: async () => ({ logs: [] }) } });
        expect(await readRouteEvents(given)).toEqual({ events: [], routes: [] });
        expect(given.scanned).toEqual([]);
    });

    it("adds nothing from the route when its orders are not this process's", async () => {
        const given = input({ commits: [{ transactionHash: TX, orderHash: word(0xee) }] });
        expect(await readRouteEvents(given)).toEqual({ events: [], routes: [] });
        expect(given.scanned).toEqual([`${ROUTE} OrderMade`]);
    });

    // Any contract can emit logs of the route's shape. This one emits
    // `ProcessCommitted` in the commit's transaction, copies the process's
    // public order into `OrderMade`, and invents a haulier named not ready and
    // a payment. Only its address tells it from the route.
    const FORGED: Record<string, RouteScanLog[]> = {
        OrderMade: [log(5n, { id: ID, p: 3n, o: 0n, c: order })],
        NotReady: [log(7n, { id: ID, p: 3n, o: 0n, haulier: true })],
        Paid: [log(10n, { id: ID, party: SHIPPER, amount: 999_999n })],
    };
    const forgedScan = (scanned: string[]): RouteEventsInput["scanEvents"] => async ({ address, eventName }) => {
        scanned.push(`${address} ${eventName}`);
        return address === OTHER ? (FORGED[eventName] ?? []) : address === ROUTE ? (LOGS[eventName] ?? []) : [];
    };

    it("shows no row of another contract that emits the route's logs with a copy of the process's order", async () => {
        const scanned: string[] = [];
        const given = input({ client: { getTransactionReceipt: async () => ({ logs: [committedLog(OTHER)] }) }, scanEvents: forgedScan(scanned) });
        expect(await readRouteEvents(given)).toEqual({ events: [], routes: [] });
        expect(scanned).toEqual([]);
    });

    it("shows the route's rows alone when another contract emits the same logs in the same transaction", async () => {
        const scanned: string[] = [];
        const given = input({ client: { getTransactionReceipt: async () => ({ logs: [committedLog(OTHER), committedLog(ROUTE)] }) }, scanEvents: forgedScan(scanned) });
        const { events, routes } = await readRouteEvents(given);
        expect(routes).toEqual([{ address: ROUTE, id: ID, p: "3" }]);
        expect(events.every((e) => e.emitter?.address === ROUTE)).toBe(true);
        expect(JSON.stringify(events.map((e) => e.details))).not.toContain("999999");
        expect(scanned.some((s) => s.startsWith(OTHER))).toBe(false);
    });

    it("reads no receipt and shows no row where the deployment record names no route", async () => {
        let reads = 0;
        const given = input({ routeContract: null, client: { getTransactionReceipt: async () => { reads++; return { logs: [committedLog(ROUTE)] }; } } });
        expect(await readRouteEvents(given)).toEqual({ events: [], routes: [] });
        expect(reads).toBe(0);
        expect(given.scanned).toEqual([]);
        expect(given.missing).toEqual([]);
    });

    it("names a failed receipt read as missing", async () => {
        const given = input({ client: { getTransactionReceipt: async () => { throw new Error("rpc"); } } });
        expect(await readRouteEvents(given)).toEqual({ events: [], routes: [] });
        expect(given.missing).toHaveLength(1);
        expect(given.missing[0].reason).toContain(TX);
    });

    it("reads each commit transaction's receipt once", async () => {
        let reads = 0;
        const given = input({
            client: { getTransactionReceipt: async () => { reads++; return { logs: [committedLog(ROUTE)] }; } },
            commits: [{ transactionHash: TX, orderHash: ORDER_HASH }, { transactionHash: TX, orderHash: word(0xee) }],
        });
        await readRouteEvents(given);
        expect(reads).toBe(1);
    });
});
