import { describe, it, expect } from "vitest";
import { reconstruct, Topology, isProcessRoot } from "../src/state.js";
import { buildAgentContext } from "../src/agent/context.js";
import { parseOrderCommittedLogs, parseOrderResolvedLogs, parseProcessResolvedLogs } from "../src/events.js";
import { coreEvents, oneOrderResolved, orderCommittedLog, orderResolvedLog, processResolvedLog } from "./coreLogs.js";
import { KERNEL_SCENARIO_COUNT, KERNEL_SCENARIOS, type KernelScenario } from "./kernelVectors.js";
import { OrderState } from "../src/types.js";
import { computeCommitmentProcessId, computeOrderHash } from "../src/commitments.js";
import type {
    Commitment,
    Hex,
    Address,
    OrderCommittedEvent,
    OrderResolvedEvent,
    ProcessResolvedEvent,
} from "../src/types.js";
import { BUYER, SELLER, TOKEN, CORE, CHAIN_ID } from "./parties.js";
import { labelHash, word } from "./hex.js";

const OTHER_BUYER = "0xdddddddddddddddddddddddddddddddddddddddd" as Address;

/** The OrderCommitted events FigaroCore emits for one process whose orders
 *  pay `payments` in turn: one buyer, a running total that is the prefix
 *  sum of the payments, the process id and order hashes derived as the
 *  Core derives them (`commit`), and a bytes32 checkout hash per order. */
function commitSequence(buyer: Address, payments: bigint[], salt: bigint, firstBlock: number): OrderCommittedEvent[] {
    let processId: Hex = word(0);
    let runningTotal = 0n;
    return payments.map((payment, i) => {
        runningTotal += payment;
        const commitment: Commitment = {
            processId, buyer, seller: SELLER, token: TOKEN, payment, runningTotal,
            checkoutHash: labelHash(`checkout ${salt} ${i}`),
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

/** The events of the process's resolution: its one order's payouts. */
const RESOLVED = oneOrderResolved(PID, OHASH, 300n, 100n);

describe("reconstruct", () => {
    it("returns empty map for no events", () => {
        const result = reconstruct(coreEvents());
        expect(result.size).toBe(0);
    });

    it("builds a process from a single commit", () => {
        const events = coreEvents({
            orderCommitted: [FIRST],
        });
        const processes = reconstruct(events);
        expect(processes.size).toBe(1);
        const proc = processes.get(PID)!;
        expect(proc.orders.size).toBe(1);
        expect(proc.orders.get(OHASH)!.state).toBe(OrderState.Active);
    });

    it("applies resolution to orders", () => {
        const events = coreEvents({
            orderCommitted: [FIRST],
            ...RESOLVED,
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
        topology.applyEvents(coreEvents({
            orderCommitted: [FIRST],
        }));
        expect(topology.getProcess(PID)).toBeDefined();
        expect(topology.getOrder(OHASH)?.state).toBe(OrderState.Active);

        // Second batch: another order in same process
        topology.applyEvents(coreEvents({
            orderCommitted: [SECOND],
        }));
        expect(topology.getProcess(PID)!.orders.size).toBe(2);
        // The second order joins the first one's process at its running total.
        expect(topology.getOrder(OHASH2)?.runningTotal).toBe(250n);
    });

    it("getActiveProcesses returns only unresolved", () => {
        const topology = new Topology();
        topology.applyEvents(coreEvents({
            orderCommitted: [FIRST],
        }));
        expect(topology.getActiveProcesses().length).toBe(1);

        topology.applyEvents(coreEvents(RESOLVED));
        expect(topology.getActiveProcesses().length).toBe(0);
    });

    it("getProcessesByBuyer filters correctly", () => {
        const topology = new Topology();
        topology.applyEvents(coreEvents({
            orderCommitted: [FIRST, OTHER],
        }));
        expect(topology.getProcessesByBuyer(BUYER).map((p) => p.processId)).toEqual([PID]);
        expect(topology.getProcessesByBuyer(OTHER_BUYER).map((p) => p.processId)).toEqual([OTHER.processId]);
    });

    it("getOrdersBySeller filters correctly", () => {
        const topology = new Topology();
        topology.applyEvents(coreEvents({
            orderCommitted: [FIRST],
        }));
        expect(topology.getOrdersBySeller(SELLER).length).toBe(1);
        expect(topology.getOrdersBySeller(BUYER).length).toBe(0);
    });

    it("buildAgentContext returns structured data", () => {
        const topology = new Topology();
        topology.applyEvents(coreEvents({
            orderCommitted: [FIRST],
        }));
        const ctx = buildAgentContext(topology, PID);
        expect(ctx).not.toBeNull();
        expect(ctx!.processId).toBe(PID);
        expect(ctx!.orders).toHaveLength(1);
        expect(ctx!.orders[0].orderHash).toBe(OHASH);
    });

    it("buildAgentContext returns null for unknown process", () => {
        const topology = new Topology();
        const ctx = buildAgentContext(topology, PID);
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

/** The logs `FigaroCore` emits for a recorded scenario, one block each, read by
 *  the SDK's own parsers: the commits in the order they were made, then, when
 *  the scenario resolved, each process's resolution. The vectors record the
 *  payouts of each party, not of each order, so no payout is given or read. */
function replayed(s: KernelScenario) {
    let block = 0n;
    const at = () => ({ address: CORE, blockNumber: ++block });
    const committed = s.orders.map((o) => orderCommittedLog(at(), {
        ...o,
        payment: BigInt(o.payment), runningTotal: BigInt(o.runningTotal),
        salt: BigInt(o.salt), commitDeadline: BigInt(o.commitDeadline),
    }));
    const resolved = s.resolved ? s.orders.map((o) => orderResolvedLog(at(), o)) : [];
    const closed = s.resolved ? s.processes.map((p) => processResolvedLog(at(), p)) : [];
    return reconstruct({
        orderCommitted: parseOrderCommittedLogs(committed),
        orderResolved: parseOrderResolvedLogs(resolved),
        processResolved: parseProcessResolvedLogs(closed),
    });
}

describe("the state rebuilt from the events is the state FigaroCore held (kernel-transition-vectors.json)", () => {
    it("reads every recorded scenario", () => {
        expect(KERNEL_SCENARIOS.length).toBe(KERNEL_SCENARIO_COUNT);
        expect(KERNEL_SCENARIOS.length).toBeGreaterThan(0);
    });

    for (const s of KERNEL_SCENARIOS) {
        it(`${s.name}: each process's running total, active orders and resolution`, () => {
            const processes = replayed(s);
            expect([...processes.keys()]).toEqual(s.processes.map((p) => p.processId));
            for (const recorded of s.processes) {
                const rebuilt = processes.get(recorded.processId)!;
                const active = [...rebuilt.orders.values()].filter((o) => o.state === OrderState.Active);
                expect(rebuilt.runningTotal, recorded.processId).toBe(BigInt(recorded.runningTotal));
                expect(active.length, recorded.processId).toBe(Number(recorded.activeOrderCount));
                expect(rebuilt.resolved, recorded.processId).toBe(s.resolved);
            }
        });

        it(`${s.name}: each process's orders, and its root is the one committed with no process id`, () => {
            const processes = replayed(s);
            for (const { processId } of s.processes) {
                const { orders, rootBuyer, token } = processes.get(processId)!;
                const recorded = s.orders.filter((o) => o.processId === processId);
                const roots = recorded.filter((o) => o.commitmentProcessId === word(0));
                expect([...orders.keys()]).toEqual(recorded.map((o) => o.orderHash));
                expect(roots).toHaveLength(1);
                expect([...orders.values()].filter(isProcessRoot).map((o) => o.orderHash)).toEqual([roots[0].orderHash]);
                expect({ rootBuyer, token }).toEqual({ rootBuyer: roots[0].buyer, token: roots[0].token });
            }
        });
    }
});

describe("Topology — the edges of each check", () => {
    /** Three commits of one process in blocks 1, 2 and 3, with running totals 100, 300 and 200. */
    const THREE: OrderCommittedEvent[] = [
        { ...FIRST, blockNumber: 1 },
        { ...SECOND, orderHash: word(2), runningTotal: 300n, blockNumber: 2 },
        { ...SECOND, orderHash: word(3), runningTotal: 200n, blockNumber: 3, buyer: OTHER_BUYER },
    ];
    const order = (indexes: number[]) => indexes.map((i) => THREE[i]);

    it("an order whose running total is below its payment is no root", () => {
        expect(isProcessRoot({ payment: 5n, runningTotal: 3n })).toBe(false);
    });

    it("replays one batch's commits in block order, whatever order they arrive in", () => {
        for (const arrival of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
            const process = reconstruct(coreEvents({ orderCommitted: order(arrival) })).get(PID)!;
            expect([...process.orders.keys()], String(arrival)).toEqual([FIRST.orderHash, word(2), word(3)]);
            expect(process.rootBuyer, String(arrival)).toBe(BUYER);
        }
    });

    it("keeps the largest running total of a process, wherever it stands", () => {
        expect(reconstruct(coreEvents({ orderCommitted: THREE })).get(PID)!.runningTotal).toBe(300n);
        const rising = [THREE[0], { ...THREE[2], blockNumber: 2 }, { ...THREE[1], blockNumber: 3 }];
        expect(reconstruct(coreEvents({ orderCommitted: rising })).get(PID)!.runningTotal).toBe(300n);
    });

    it("finds no order for a seller whose address sorts after every seller's", () => {
        const topology = new Topology();
        topology.applyEvents(coreEvents({ orderCommitted: [FIRST] }));
        expect(topology.getOrdersBySeller(`0x${"ff".repeat(20)}` as Address)).toEqual([]);
    });

    it("the briefing counts every order of an open process active, and none once one of them is read resolved", () => {
        const topology = new Topology();
        topology.applyEvents(coreEvents({ orderCommitted: THREE }));
        expect(buildAgentContext(topology, PID)).toMatchObject({ resolved: false, activeOrderCount: 3 });
        // The Core resolves every order of a process in one call, so one
        // order's event proves the process resolved.
        topology.applyEvents(coreEvents({
            orderResolved: [{ orderHash: word(2), processId: PID, sellerPayout: 300n, buyerPayout: 0n } as OrderResolvedEvent],
        }));
        const briefing = buildAgentContext(topology, PID)!;
        expect(briefing.orders.map((o) => o.state)).toEqual(["Resolved", "Resolved", "Resolved"]);
        expect(briefing).toMatchObject({ resolved: true, activeOrderCount: 0 });
        expect(topology.getActiveProcesses()).toEqual([]);
        // The process's own event is named unread until it is read.
        expect(topology.getProcess(PID)!.resolutionUnread).toBe(true);
        topology.applyEvents(coreEvents({ processResolved: RESOLVED.processResolved }));
        expect(topology.getProcess(PID)!.resolutionUnread).toBeUndefined();
    });

    it("an order's resolution read after its process's own event leaves nothing unread", () => {
        const topology = new Topology();
        topology.applyEvents(coreEvents({ orderCommitted: [FIRST], processResolved: RESOLVED.processResolved }));
        topology.applyEvents(coreEvents({ orderResolved: RESOLVED.orderResolved }));
        expect(topology.getProcess(PID)!.resolutionUnread).toBeUndefined();
    });

    it("the briefing names every order of a resolved process resolved, where one order's own event was not read", () => {
        const topology = new Topology();
        topology.applyEvents(coreEvents({ orderCommitted: THREE, ...RESOLVED }));
        const briefing = buildAgentContext(topology, PID)!;
        expect(briefing.orders.map((o) => o.state)).toEqual(["Resolved", "Resolved", "Resolved"]);
        expect(briefing.activeOrderCount).toBe(0);
    });

    it("passes over a resolution of an order or a process it never saw", () => {
        const topology = new Topology();
        topology.applyEvents(coreEvents({
            orderCommitted: [FIRST],
            orderResolved: [{ orderHash: word(9), processId: word(8), sellerPayout: 1n, buyerPayout: 0n } as OrderResolvedEvent],
            processResolved: [{ processId: word(8) } as ProcessResolvedEvent],
        }));
        expect(topology.getOrder(OHASH)!.state).toBe(OrderState.Active);
        expect(topology.getProcess(PID)!.resolved).toBe(false);
        expect(topology.getProcess(word(8))).toBeUndefined();
    });
});
