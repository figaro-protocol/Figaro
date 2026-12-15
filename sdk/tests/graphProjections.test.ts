import { describe, it, expect } from "vitest";
import { commitOrder, projectProcessGraph, projectResolutionGraph } from "../src/derive/graphs.js";
import { projectValueFlow } from "../src/derive/composition.js";
import type { VenueEvent, SwapLeg } from "../src/derive/composition.js";
import { marketShape, walletRecord } from "../src/derive/queries.js";
import { Topology } from "../src/state.js";
import type { CoreEvents } from "../src/state.js";
import type { ProcessGraph } from "../src/derive/graphs.js";
import { OrderState } from "../src/types.js";
import type { Hex, Address, OrderCommittedEvent } from "../src/types.js";

const BUYER = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as Address;
const SELLER = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as Address;
const SELLER2 = "0xdddddddddddddddddddddddddddddddddddddddd" as Address;
const TOKEN = "0xcccccccccccccccccccccccccccccccccccccccc" as Address;
const TOKEN2 = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee" as Address;
const VENUE = "0xffffffffffffffffffffffffffffffffffffffff" as Address;
const PID = "0x0000000000000000000000000000000000000000000000000000000000000001" as Hex;
const PID2 = "0x0000000000000000000000000000000000000000000000000000000000000011" as Hex;
const OHASH = "0x0000000000000000000000000000000000000000000000000000000000000002" as Hex;
const OHASH2 = "0x0000000000000000000000000000000000000000000000000000000000000003" as Hex;
const OHASH3 = "0x0000000000000000000000000000000000000000000000000000000000000004" as Hex;

function mkEvents(overrides: Partial<CoreEvents> = {}): CoreEvents {
    return { orderCommitted: [], orderResolved: [], processResolved: [], ...overrides };
}

function mkCommit(overrides: Partial<OrderCommittedEvent> = {}): OrderCommittedEvent {
    return {
        orderHash: OHASH,
        processId: PID,
        buyer: BUYER,
        seller: SELLER,
        token: TOKEN,
        payment: 100n,
        runningTotal: 100n,
        checkoutHash: `0x${"5c".repeat(32)}` as Hex,
        salt: 1n,
        commitDeadline: 999999999n,
        blockNumber: 1,
        transactionHash: null,
        ...overrides,
    };
}

/** A root order + a second order of the same process, the process resolved.
 *  Every order of one process has the process's one buyer: the Core refuses
 *  any other (FigaroCore.sol, `NotProcessBuyer`). The second order's running
 *  total, 250, is the first payment plus its own. */
function resolvedChainEvents(): CoreEvents {
    return mkEvents({
        orderCommitted: [
            mkCommit({ blockNumber: 1 }),
            mkCommit({
                orderHash: OHASH2,
                seller: SELLER2,
                payment: 150n,
                runningTotal: 250n,
                blockNumber: 2,
            }),
        ],
        orderResolved: [
            { orderHash: OHASH, processId: PID, sellerPayout: 300n, buyerPayout: 100n, blockNumber: 5 },
            { orderHash: OHASH2, processId: PID, sellerPayout: 650n, buyerPayout: 150n, blockNumber: 5 },
        ],
        processResolved: [{ processId: PID, buyer: BUYER, orderCount: 2n, blockNumber: 5 }],
    });
}

// ── Base graphs ─────────────────────────────────────────────────────────────

describe("projectProcessGraph", () => {
    it("labels the reconstructed topology protocol-enforced", () => {
        const graph = projectProcessGraph(resolvedChainEvents());
        expect(graph.boundary).toBe("protocol-enforced");
        expect(graph.processes.size).toBe(1);
        expect(graph.processes.get(PID)!.orders.size).toBe(2);
        expect(graph.processes.get(PID)!.resolved).toBe(true);
    });
});

describe("projectResolutionGraph", () => {
    it("folds commits and resolutions into linear per-process chains with 2x bonds", () => {
        const graph = projectResolutionGraph(resolvedChainEvents());
        expect(graph.boundary).toBe("protocol-enforced");
        const chain = graph.chains.get(PID)!;
        expect(chain.token).toBe(TOKEN);
        expect(chain.resolved).toBe(true);
        // Linear, in accumulator order — FigaroCore's own chain.
        expect(chain.orders.map((o) => o.runningTotal)).toEqual([100n, 250n]);

        const [root, sub] = chain.orders;
        expect(root.locked).toEqual({ sellerBond: 200n, buyerBond: 200n, totalLocked: 400n });
        expect(sub.locked).toEqual({ sellerBond: 500n, buyerBond: 300n, totalLocked: 800n });
        // The payouts FigaroCore determines agree with the observed events.
        expect(root.atResolution.sellerPayout).toBe(300n);
        expect(root.atResolution.buyerPayout).toBe(100n);
        expect(root.sellerPayout).toBe(300n);
        expect(sub.sellerPayout).toBe(650n);
        expect(root.state).toBe(OrderState.Resolved);
    });

    it("an active order carries null observed payouts — absence, not expectation", () => {
        const graph = projectResolutionGraph(mkEvents({ orderCommitted: [mkCommit()] }));
        const [entry] = graph.chains.get(PID)!.orders;
        expect(entry.state).toBe(OrderState.Active);
        expect(entry.sellerPayout).toBeNull();
        expect(entry.buyerPayout).toBeNull();
        // The invariant-derived resolution is still stated.
        expect(entry.atResolution.netTransfer).toBe(100n);
    });
});

describe("commitOrder", () => {
    /** The commit order of the three commits, for each of the six orders the
     *  process's map can hold them in. The topology replays commits by block,
     *  so the map is rebuilt here in each order. */
    const everyMapOrder = (commits: OrderCommittedEvent[]): Hex[][] => {
        const process = projectProcessGraph(mkEvents({ orderCommitted: commits })).processes.get(PID)!;
        const [a, b, c] = [...process.orders];
        return [[a, b, c], [a, c, b], [b, a, c], [b, c, a], [c, a, b], [c, b, a]]
            .map((held) => commitOrder({ ...process, orders: new Map(held) }).map((o) => o.orderHash));
    };
    const six = (order: Hex[]) => Array.from({ length: 6 }, () => order);

    it("orders by the running total alone when the totals differ, whatever the blocks say", () => {
        expect(everyMapOrder([
            mkCommit({ blockNumber: 9 }),
            mkCommit({ orderHash: OHASH2, payment: 150n, runningTotal: 250n, blockNumber: 2 }),
            mkCommit({ orderHash: OHASH3, payment: 50n, runningTotal: 300n, blockNumber: 1 }),
        ])).toEqual(six([OHASH, OHASH2, OHASH3]));
    });

    it("orders the commits of one running total by their blocks", () => {
        expect(everyMapOrder([
            mkCommit({ blockNumber: 2 }),
            mkCommit({ orderHash: OHASH2, blockNumber: 7 }),
            mkCommit({ orderHash: OHASH3, blockNumber: 8 }),
        ])).toEqual(six([OHASH, OHASH2, OHASH3]));
    });
});

describe("projectResolutionGraph — an observed payout of zero", () => {
    it("is carried as zero, never as an absent payout", () => {
        const graph = projectResolutionGraph(mkEvents({
            orderCommitted: [mkCommit()],
            orderResolved: [{ orderHash: OHASH, processId: PID, sellerPayout: 0n, buyerPayout: 0n, blockNumber: 5 }],
        }));
        const [entry] = graph.chains.get(PID)!.orders;
        expect(entry.sellerPayout).toBe(0n);
        expect(entry.buyerPayout).toBe(0n);
    });
});

// ── Value flow (composition) ────────────────────────────────────────────────

describe("projectValueFlow", () => {
    it("builds token nodes from resolved denominations and edges from caller-supplied venue logs", () => {
        const resolution = projectResolutionGraph(
            mkEvents({
                orderCommitted: [
                    mkCommit(),
                    mkCommit({ orderHash: OHASH2, processId: PID2, token: TOKEN2, payment: 40n, runningTotal: 40n }),
                ],
                orderResolved: [
                    { orderHash: OHASH, processId: PID, sellerPayout: 300n, buyerPayout: 100n, blockNumber: 5 },
                ],
                processResolved: [{ processId: PID, buyer: BUYER, orderCount: 1n, blockNumber: 5 }],
            }),
        );
        const swaps: VenueEvent<SwapLeg>[] = [
            {
                venue: VENUE,
                blockNumber: 3,
                transactionHash: null,
                payload: { tokenIn: TOKEN2, tokenOut: TOKEN, amountIn: 10n, amountOut: 9n },
            },
            {
                venue: VENUE,
                blockNumber: 4,
                transactionHash: null,
                payload: { tokenIn: TOKEN2, tokenOut: TOKEN, amountIn: 5n, amountOut: 4n },
            },
        ];

        const graph = projectValueFlow(resolution, swaps, [TOKEN2]);
        expect(graph.boundary).toBe("composition-derived");

        const nodeA = graph.nodes.find((n) => n.token === TOKEN)!;
        expect(nodeA.settledVolume).toBe(100n);
        expect(nodeA.settledOrderCount).toBe(1);
        expect(nodeA.processCount).toBe(1);
        expect(nodeA.pinned).toBe(false);

        const nodeB = graph.nodes.find((n) => n.token === TOKEN2)!;
        expect(nodeB.settledVolume).toBe(0n); // committed, not resolved
        expect(nodeB.pinned).toBe(true);

        // One protocol-enforced resolution edge (only the resolved denomination)...
        const resolutionEdges = graph.edges.filter((e) => e.basis === "protocol-enforced");
        expect(resolutionEdges).toEqual([
            { basis: "protocol-enforced", token: TOKEN, settledOrderCount: 1, settledVolume: 100n },
        ]);
        // ...and the venue legs aggregated per (venue, tokenIn, tokenOut).
        const venueEdges = graph.edges.filter((e) => e.basis === "composition-derived");
        expect(venueEdges).toEqual([
            {
                basis: "composition-derived",
                venue: VENUE,
                tokenIn: TOKEN2,
                tokenOut: TOKEN,
                legCount: 2,
                volumeIn: 15n,
                volumeOut: 13n,
            },
        ]);
    });

    it("sums every resolved order of a token into its one edge, and passes over an order still active", () => {
        const whole = projectValueFlow(projectResolutionGraph(resolvedChainEvents()), [], []);
        expect(whole.edges).toEqual([{ basis: "protocol-enforced", token: TOKEN, settledOrderCount: 2, settledVolume: 250n }]);
        expect(whole.nodes).toEqual([{ token: TOKEN, processCount: 1, settledOrderCount: 2, settledVolume: 250n, pinned: false }]);

        // The first order in commit order is still active; the one after it counts.
        const events = resolvedChainEvents();
        const mixed = projectValueFlow(projectResolutionGraph({ ...events, orderResolved: [events.orderResolved[1]], processResolved: [] }), [], []);
        expect(mixed.edges).toEqual([{ basis: "protocol-enforced", token: TOKEN, settledOrderCount: 1, settledVolume: 150n }]);
    });

    it("no venue logs supplied means no venue edges — absence, never a bundled venue", () => {
        const graph = projectValueFlow(projectResolutionGraph(mkEvents()), [], []);
        expect(graph.nodes).toEqual([]);
        expect(graph.edges).toEqual([]);
    });
});

// ── Canonical queries ───────────────────────────────────────────────────────

describe("marketShape", () => {
    const events = mkEvents({
        orderCommitted: [
            mkCommit({ blockNumber: 1 }),
            mkCommit({
                orderHash: OHASH2,
                seller: SELLER2,
                payment: 150n,
                runningTotal: 250n,
                blockNumber: 2,
            }),
            mkCommit({ orderHash: OHASH3, processId: PID2, payment: 70n, runningTotal: 70n, blockNumber: 9 }),
        ],
        orderResolved: [
            { orderHash: OHASH, processId: PID, sellerPayout: 300n, buyerPayout: 100n, blockNumber: 5 },
            { orderHash: OHASH2, processId: PID, sellerPayout: 650n, buyerPayout: 150n, blockNumber: 5 },
        ],
        processResolved: [{ processId: PID, buyer: BUYER, orderCount: 2n, blockNumber: 5 }],
    });

    it("aggregates volume, cadence, pairs, and shapes per caller-attributed assembly", () => {
        const graph = projectProcessGraph(events);
        const shape = marketShape(graph, (pid) => (pid === PID ? "assembly-x" : undefined));

        expect(shape.boundary).toBe("protocol-derived");
        expect(shape.unattributedProcessCount).toBe(1); // PID2 has no attribution
        const group = shape.groups.get("assembly-x")!;
        expect(group.processCount).toBe(1);
        expect(group.orderCount).toBe(2);
        expect(group.distinctPairCount).toBe(2); // buyer→seller, buyer→seller2
        expect(group.processCommitBlocks).toEqual([1]);
        const volume = group.volumeByDenomination.get(TOKEN.toLowerCase())!;
        expect(volume.committed).toBe(250n);
        expect(volume.settled).toBe(250n);
        // No parent edges read: FigaroCore records the commit order and no
        // edge, so the process takes no shape.
        expect(group.shapes).toEqual([]);
        expect(group.unshapedProcessCount).toBe(1);
    });

    it("derives chain shapes from caller-supplied parent edges via topological order", () => {
        // Root + two co-equal children of the root: 0-rooted depth 1, width 2.
        const fanOut = mkEvents({
            orderCommitted: [
                mkCommit({ blockNumber: 1 }),
                mkCommit({ orderHash: OHASH2, seller: SELLER2, payment: 50n, runningTotal: 150n, blockNumber: 2 }),
                mkCommit({ orderHash: OHASH3, seller: SELLER2, payment: 25n, runningTotal: 175n, blockNumber: 3 }),
            ],
        });
        const parents = new Map<Hex, Hex[]>([
            [OHASH2, [OHASH]],
            [OHASH3, [OHASH]],
        ]);
        const shape = marketShape(
            projectProcessGraph(fanOut),
            () => "assembly-y",
            (orderHash) => parents.get(orderHash) ?? [],
        );
        expect(shape.groups.get("assembly-y")!.shapes).toEqual([
            { orderCount: 3, depth: 1, maxWidth: 2, processCount: 1 },
        ]);
    });

    it("an order whose edges the caller does not know leaves its process unshaped, never a second root", () => {
        const twoOrders = mkEvents({
            orderCommitted: [
                mkCommit({ blockNumber: 1 }),
                mkCommit({ orderHash: OHASH2, seller: SELLER2, payment: 50n, runningTotal: 150n, blockNumber: 2 }),
            ],
        });
        // The root's leaf is known ([]); the sub-order's is not (undefined).
        const known = new Map<Hex, Hex[]>([[OHASH, []]]);
        const group = marketShape(projectProcessGraph(twoOrders), () => "assembly-z", (h) => known.get(h))
            .groups.get("assembly-z")!;
        expect(group.shapes).toEqual([]);
        expect(group.unshapedProcessCount).toBe(1);
        expect(group.processCount).toBe(1);
    });
});

describe("walletRecord", () => {
    it("filters the process graph by buyer and seller address", () => {
        // The seller of the first process buys its own inputs in a second
        // process, where it is the root buyer: a wallet's roles are per
        // order, and one process has one buyer.
        const graph = projectProcessGraph(mkEvents({
            orderCommitted: [
                mkCommit({ blockNumber: 1 }),
                mkCommit({ orderHash: OHASH2, processId: PID2, buyer: SELLER, seller: SELLER2, payment: 60n, runningTotal: 60n, blockNumber: 2 }),
            ],
            orderResolved: [
                { orderHash: OHASH, processId: PID, sellerPayout: 300n, buyerPayout: 100n, blockNumber: 5 },
            ],
            processResolved: [{ processId: PID, buyer: BUYER, orderCount: 1n, blockNumber: 5 }],
        }));

        const asRoot = walletRecord(graph, BUYER);
        expect(asRoot.boundary).toBe("protocol-enforced");
        expect(asRoot.processesAsRootBuyer.map((p) => p.processId)).toEqual([PID]);
        expect(asRoot.ordersAsBuyer.map((o) => o.orderHash)).toEqual([OHASH]);
        expect(asRoot.ordersAsSeller).toEqual([]);

        // The seller of the first process is the buyer of the second.
        const mid = walletRecord(graph, SELLER);
        expect(mid.processesAsRootBuyer.map((p) => p.processId)).toEqual([PID2]);
        expect(mid.ordersAsBuyer.map((o) => o.orderHash)).toEqual([OHASH2]);
        expect(mid.ordersAsSeller.map((o) => o.orderHash)).toEqual([OHASH]);
        expect(mid.ordersAsSeller[0].sellerPayout).toBe(300n);
    });

    it("a wallet with no history resolves to empty arrays — absence, not error", () => {
        const graph = projectProcessGraph(mkEvents());
        const record = walletRecord(graph, VENUE);
        expect(record.processesAsRootBuyer).toEqual([]);
        expect(record.ordersAsBuyer).toEqual([]);
        expect(record.ordersAsSeller).toEqual([]);
    });
});

describe("marketShape and walletRecord — the edges of each check", () => {
    const PID3 = `0x${"00".repeat(31)}21` as Hex;
    const O = (n: number) => `0x${"00".repeat(31)}${n.toString(16).padStart(2, "0")}` as Hex;

    /** Three processes of one buyer in one token. The first has two orders,
     *  at blocks 1 and 7, and is resolved; the two others have one order
     *  each, at blocks 3 and 5, and are open. */
    const three = mkEvents({
        orderCommitted: [
            mkCommit({ orderHash: O(0x31), blockNumber: 1 }),
            mkCommit({ orderHash: O(0x32), seller: SELLER2, payment: 150n, runningTotal: 250n, blockNumber: 7 }),
            mkCommit({ orderHash: O(0x33), processId: PID2, payment: 70n, runningTotal: 70n, blockNumber: 3 }),
            mkCommit({ orderHash: O(0x34), processId: PID3, payment: 30n, runningTotal: 30n, blockNumber: 5 }),
        ],
        orderResolved: [
            { orderHash: O(0x31), processId: PID, sellerPayout: 300n, buyerPayout: 100n, blockNumber: 8 },
            { orderHash: O(0x32), processId: PID, sellerPayout: 650n, buyerPayout: 150n, blockNumber: 8 },
        ],
        processResolved: [{ processId: PID, buyer: BUYER, orderCount: 2n, blockNumber: 8 }],
    });

    it("a process with no attribution does not end the reading of the ones after it", () => {
        const shape = marketShape(projectProcessGraph(three), (pid) => (pid === PID ? undefined : "design"));
        expect(shape.unattributedProcessCount).toBe(1);
        expect(shape.groups.get("design")!.processCount).toBe(2);
    });

    it("sums the processes of one group: their count, their orders, and the committed and the settled volume apart", () => {
        const group = marketShape(projectProcessGraph(three), () => "design").groups.get("design")!;
        expect(group.processCount).toBe(3);
        expect(group.orderCount).toBe(4);
        expect(group.processCommitBlocks).toEqual([1, 3, 5]);
        expect([...group.volumeByDenomination]).toEqual([[TOKEN.toLowerCase(), { committed: 350n, settled: 250n }]]);
    });

    it("counts the processes of one shape together", () => {
        const group = marketShape(projectProcessGraph(three), () => "design", () => []).groups.get("design")!;
        expect(group.shapes).toEqual([
            { orderCount: 2, depth: 0, maxWidth: 2, processCount: 1 },
            { orderCount: 1, depth: 0, maxWidth: 1, processCount: 2 },
        ]);
    });

    it("gives a group's commit blocks in rising order, whatever order the processes were read in", () => {
        const topology = new Topology();
        for (const [processId, orderHash, blockNumber] of [[PID, O(0x41), 9], [PID2, O(0x42), 1], [PID3, O(0x43), 5]] as const) {
            topology.applyEvents(mkEvents({ orderCommitted: [mkCommit({ processId, orderHash, blockNumber })] }));
        }
        const graph: ProcessGraph = { boundary: "protocol-enforced", processes: topology.processes, topology };
        expect([...graph.processes.keys()]).toEqual([PID, PID2, PID3]);
        expect(marketShape(graph, () => "design").groups.get("design")!.processCommitBlocks).toEqual([1, 5, 9]);
        // The same wallet's orders, as buyer and as seller, in block order.
        const record = walletRecord(graph, BUYER);
        expect(record.ordersAsBuyer.map((o) => o.blockNumber)).toEqual([1, 5, 9]);
        expect(walletRecord(graph, SELLER).ordersAsSeller.map((o) => o.blockNumber)).toEqual([1, 5, 9]);
    });

    it("lists a buyer's orders across processes in block order", () => {
        expect(walletRecord(projectProcessGraph(three), BUYER).ordersAsBuyer.map((o) => o.blockNumber)).toEqual([1, 3, 5, 7]);
    });
});
