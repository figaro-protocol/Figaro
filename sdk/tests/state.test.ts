import { describe, it, expect } from "vitest";
import { reconstruct, Topology, isProcessRoot } from "../src/state.js";
import type { CoreEvents } from "../src/state.js";
import { OrderState } from "../src/types.js";
import { keccak256, toHex } from "viem";
import { computeCommitmentProcessId, computeOrderHash } from "../src/commitments.js";
import type {
    Commitment,
    Hex,
    Address,
    OrderCommittedEvent,
    OrderResolvedEvent,
    ProcessResolvedEvent,
} from "../src/types.js";

const BUYER = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as Address;
const SELLER = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as Address;
const OTHER_BUYER = "0xdddddddddddddddddddddddddddddddddddddddd" as Address;
const TOKEN = "0xcccccccccccccccccccccccccccccccccccccccc" as Address;
const CORE = "0x1111111111111111111111111111111111111111" as Address;
const CHAIN_ID = 31337;

function mkEvents(overrides: Partial<CoreEvents> = {}): CoreEvents {
    return {
        orderCommitted: [],
        orderResolved: [],
        processResolved: [],
        ...overrides,
    };
}

/** The OrderCommitted events FigaroCore emits for one process whose orders
 *  pay `payments` in turn: one buyer, a running total that is the prefix
 *  sum of the payments, the process id and order hashes derived as the
 *  Core derives them (`commit`), and a bytes32 checkout hash per order. */
function commitSequence(buyer: Address, payments: bigint[], salt: bigint, firstBlock: number): OrderCommittedEvent[] {
    let processId: Hex = `0x${"00".repeat(32)}`;
    let runningTotal = 0n;
    return payments.map((payment, i) => {
        runningTotal += payment;
        const commitment: Commitment = {
            processId, buyer, seller: SELLER, token: TOKEN, payment, runningTotal,
            checkoutHash: keccak256(toHex(`checkout ${salt} ${i}`)),
            salt: salt + BigInt(i), commitDeadline: 999999999n,
        };
        const id = computeCommitmentProcessId(commitment, CHAIN_ID, CORE);
        const event: OrderCommittedEvent = {
            ...commitment,
            processId: id,
            orderHash: computeOrderHash(commitment, CHAIN_ID, CORE),
            blockNumber: firstBlock + i,
            transactionHash: null,
        };
        processId = id;
        return event;
    });
}

const [FIRST, SECOND] = commitSequence(BUYER, [100n, 150n], 1n, 1);
const PID = FIRST.processId;
const OHASH = FIRST.orderHash;
const OHASH2 = SECOND.orderHash;
const [OTHER] = commitSequence(OTHER_BUYER, [70n], 9n, 2);

describe("reconstruct", () => {
    it("returns empty map for no events", () => {
        const result = reconstruct(mkEvents());
        expect(result.size).toBe(0);
    });

    it("builds a process from a single commit", () => {
        const events = mkEvents({
            orderCommitted: [FIRST],
        });
        const processes = reconstruct(events);
        expect(processes.size).toBe(1);
        const proc = processes.get(PID)!;
        expect(proc.orders.size).toBe(1);
        expect(proc.orders.get(OHASH)!.state).toBe(OrderState.Active);
    });

    it("applies resolution to orders", () => {
        const events = mkEvents({
            orderCommitted: [FIRST],
            processResolved: [
                { processId: PID, buyer: BUYER, orderCount: 1n, blockNumber: 2 } as ProcessResolvedEvent,
            ],
            orderResolved: [
                {
                    orderHash: OHASH,
                    processId: PID,
                    sellerPayout: 300n,
                    buyerPayout: 100n,
                    blockNumber: 2,
                } as OrderResolvedEvent,
            ],
        });
        const processes = reconstruct(events);
        const order = processes.get(PID)!.orders.get(OHASH)!;
        expect(order.state).toBe(OrderState.Resolved);
        expect(order.sellerPayout).toBe(300n);
        expect(order.buyerPayout).toBe(100n);
    });
});

describe("Topology", () => {
    it("incrementally applies events", () => {
        const topology = new Topology();

        // First batch: commit
        topology.applyEvents(mkEvents({
            orderCommitted: [FIRST],
        }));
        expect(topology.getProcess(PID)).toBeDefined();
        expect(topology.getOrder(OHASH)?.state).toBe(OrderState.Active);

        // Second batch: another order in same process
        topology.applyEvents(mkEvents({
            orderCommitted: [SECOND],
        }));
        expect(topology.getProcess(PID)!.orders.size).toBe(2);
        // The second order joins the first one's process at its running total.
        expect(topology.getOrder(OHASH2)?.runningTotal).toBe(250n);
    });

    it("getActiveProcesses returns only unresolved", () => {
        const topology = new Topology();
        topology.applyEvents(mkEvents({
            orderCommitted: [FIRST],
        }));
        expect(topology.getActiveProcesses().length).toBe(1);

        topology.applyEvents(mkEvents({
            processResolved: [
                { processId: PID, buyer: BUYER, orderCount: 1n, blockNumber: 2 } as ProcessResolvedEvent,
            ],
            orderResolved: [
                { orderHash: OHASH, processId: PID, sellerPayout: 300n, buyerPayout: 100n, blockNumber: 2 } as OrderResolvedEvent,
            ],
        }));
        expect(topology.getActiveProcesses().length).toBe(0);
    });

    it("getProcessesByBuyer filters correctly", () => {
        const topology = new Topology();
        topology.applyEvents(mkEvents({
            orderCommitted: [FIRST, OTHER],
        }));
        expect(topology.getProcessesByBuyer(BUYER).map((p) => p.processId)).toEqual([PID]);
        expect(topology.getProcessesByBuyer(OTHER_BUYER).map((p) => p.processId)).toEqual([OTHER.processId]);
    });

    it("getOrdersBySeller filters correctly", () => {
        const topology = new Topology();
        topology.applyEvents(mkEvents({
            orderCommitted: [FIRST],
        }));
        expect(topology.getOrdersBySeller(SELLER).length).toBe(1);
        expect(topology.getOrdersBySeller(BUYER).length).toBe(0);
    });

    it("buildAgentContext returns structured data", () => {
        const topology = new Topology();
        topology.applyEvents(mkEvents({
            orderCommitted: [FIRST],
        }));
        const ctx = topology.buildAgentContext(PID);
        expect(ctx).not.toBeNull();
        expect(ctx!.processId).toBe(PID);
        expect(ctx!.orders).toHaveLength(1);
        expect(ctx!.orders[0].orderHash).toBe(OHASH);
    });

    it("buildAgentContext returns null for unknown process", () => {
        const topology = new Topology();
        const ctx = topology.buildAgentContext(PID);
        expect(ctx).toBeNull();
    });
});

describe("isProcessRoot — the root read from OrderCommitted alone", () => {
    it("names the order whose cumulative value is its own payment, on either path's event", () => {
        // The two paths emit the same OrderCommitted fields; the test reads only those.
        expect(isProcessRoot({ payment: 100n, runningTotal: 100n })).toBe(true);
        expect(isProcessRoot({ payment: 50n, runningTotal: 150n })).toBe(false);
    });
});

describe("Topology — the edges of each check", () => {
    const hash = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
    /** Three commits of one process in blocks 1, 2 and 3, with running totals 100, 300 and 200. */
    const THREE: OrderCommittedEvent[] = [
        { ...FIRST, blockNumber: 1 },
        { ...SECOND, orderHash: hash(2), runningTotal: 300n, blockNumber: 2 },
        { ...SECOND, orderHash: hash(3), runningTotal: 200n, blockNumber: 3, buyer: OTHER_BUYER },
    ];
    const order = (indexes: number[]) => indexes.map((i) => THREE[i]);

    it("an order whose running total is below its payment is no root", () => {
        expect(isProcessRoot({ payment: 5n, runningTotal: 3n })).toBe(false);
    });

    it("replays one batch's commits in block order, whatever order they arrive in", () => {
        for (const arrival of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
            const process = reconstruct(mkEvents({ orderCommitted: order(arrival) })).get(PID)!;
            expect([...process.orders.keys()], String(arrival)).toEqual([FIRST.orderHash, hash(2), hash(3)]);
            expect(process.rootBuyer, String(arrival)).toBe(BUYER);
        }
    });

    it("keeps the largest running total of a process, wherever it stands", () => {
        expect(reconstruct(mkEvents({ orderCommitted: THREE })).get(PID)!.runningTotal).toBe(300n);
        const rising = [THREE[0], { ...THREE[2], blockNumber: 2 }, { ...THREE[1], blockNumber: 3 }];
        expect(reconstruct(mkEvents({ orderCommitted: rising })).get(PID)!.runningTotal).toBe(300n);
    });

    it("finds no order for a seller whose address sorts after every seller's", () => {
        const topology = new Topology();
        topology.applyEvents(mkEvents({ orderCommitted: [FIRST] }));
        expect(topology.getOrdersBySeller(`0x${"ff".repeat(20)}` as Address)).toEqual([]);
    });

    it("the briefing names each order's state and counts the active ones alone", () => {
        const topology = new Topology();
        topology.applyEvents(mkEvents({
            orderCommitted: THREE,
            orderResolved: [{ orderHash: hash(2), processId: PID, sellerPayout: 300n, buyerPayout: 0n } as OrderResolvedEvent],
        }));
        const briefing = topology.buildAgentContext(PID)!;
        expect(briefing.orders.map((o) => o.state)).toEqual(["Active", "Resolved", "Active"]);
        expect(briefing.activeOrderCount).toBe(2);
    });

    it("passes over a resolution of an order or a process it never saw", () => {
        const topology = new Topology();
        topology.applyEvents(mkEvents({
            orderCommitted: [FIRST],
            orderResolved: [{ orderHash: hash(9), processId: hash(8), sellerPayout: 1n, buyerPayout: 0n } as OrderResolvedEvent],
            processResolved: [{ processId: hash(8) } as ProcessResolvedEvent],
        }));
        expect(topology.getOrder(OHASH)!.state).toBe(OrderState.Active);
        expect(topology.getProcess(PID)!.resolved).toBe(false);
        expect(topology.getProcess(hash(8))).toBeUndefined();
    });
});
