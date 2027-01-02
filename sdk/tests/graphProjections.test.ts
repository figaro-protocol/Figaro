import { describe, it, expect } from "vitest";
import { commitOrder, projectProcessGraph, projectResolutionGraph } from "../src/derive/graphs.js";
import { projectValueFlow } from "../src/derive/composition.js";
import type { VenueEvent, SwapLeg } from "../src/derive/composition.js";
import { marketShape, participation, participationByMarket, participationOfWallet, walletRecord } from "../src/derive/queries.js";
import { Topology } from "../src/state.js";
import type { CoreEvents } from "../src/state.js";
import { coreEvents, madeUpCommitted } from "./coreLogs.js";
import { word, upperHex } from "./hex.js";
import type { ProcessGraph } from "../src/derive/graphs.js";
import { OrderState } from "../src/types.js";
import type { Hex, Address, OrderCommittedEvent } from "../src/types.js";
import { BUYER, SELLER, SELLER2, TOKEN, TOKEN2, PROCESS_ID } from "./parties.js";

const VENUE = "0xffffffffffffffffffffffffffffffffffffffff" as Address;
const PID2 = word(0x11);
const OHASH = word(2);
const OHASH2 = word(3);
const OHASH3 = word(4);

function mkCommit(overrides: Partial<OrderCommittedEvent> = {}): OrderCommittedEvent {
    return madeUpCommitted({
        orderHash: OHASH, processId: PROCESS_ID, payment: 100n, runningTotal: 100n,
        checkoutHash: `0x${"5c".repeat(32)}` as Hex, ...overrides,
    });
}

/** A root order + a second order of the same process, the process resolved.
 *  Every order of one process has the process's one buyer: the Core refuses
 *  any other (FigaroCore.sol, `NotProcessBuyer`). The second order's running
 *  total, 250, is the first payment plus its own. */
function resolvedChainEvents(): CoreEvents {
    return coreEvents({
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
            { orderHash: OHASH, processId: PROCESS_ID, sellerPayout: 300n, buyerPayout: 100n, blockNumber: 5 },
            { orderHash: OHASH2, processId: PROCESS_ID, sellerPayout: 650n, buyerPayout: 150n, blockNumber: 5 },
        ],
        processResolved: [{ processId: PROCESS_ID, buyer: BUYER, orderCount: 2n, blockNumber: 5 }],
    });
}

/** The same process, the second order's own resolution event not read. */
function oneResolutionUnread(): CoreEvents {
    const events = resolvedChainEvents();
    return { ...events, orderResolved: events.orderResolved.slice(0, 1) };
}

// ── Base graphs ─────────────────────────────────────────────────────────────

describe("projectProcessGraph", () => {
    it("labels the reconstructed topology protocol-enforced", () => {
        const graph = projectProcessGraph(resolvedChainEvents());
        expect(graph.boundary).toBe("protocol-enforced");
        expect(graph.processes.size).toBe(1);
        expect(graph.processes.get(PROCESS_ID)!.orders.size).toBe(2);
        expect(graph.processes.get(PROCESS_ID)!.resolved).toBe(true);
    });
});

describe("projectResolutionGraph", () => {
    it("folds commits and resolutions into linear per-process chains with 2x bonds", () => {
        const graph = projectResolutionGraph(resolvedChainEvents());
        expect(graph.boundary).toBe("protocol-enforced");
        const chain = graph.chains.get(PROCESS_ID)!;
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
        const graph = projectResolutionGraph(coreEvents({ orderCommitted: [mkCommit()] }));
        const [entry] = graph.chains.get(PROCESS_ID)!.orders;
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
        const process = projectProcessGraph(coreEvents({ orderCommitted: commits })).processes.get(PROCESS_ID)!;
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
        const graph = projectResolutionGraph(coreEvents({
            orderCommitted: [mkCommit()],
            orderResolved: [{ orderHash: OHASH, processId: PROCESS_ID, sellerPayout: 0n, buyerPayout: 0n, blockNumber: 5 }],
        }));
        const [entry] = graph.chains.get(PROCESS_ID)!.orders;
        expect(entry.sellerPayout).toBe(0n);
        expect(entry.buyerPayout).toBe(0n);
    });
});

// ── Value flow (composition) ────────────────────────────────────────────────

describe("projectValueFlow", () => {
    it("builds token nodes from resolved denominations and edges from caller-supplied venue logs", () => {
        const resolution = projectResolutionGraph(
            coreEvents({
                orderCommitted: [
                    mkCommit(),
                    mkCommit({ orderHash: OHASH2, processId: PID2, token: TOKEN2, payment: 40n, runningTotal: 40n }),
                ],
                orderResolved: [
                    { orderHash: OHASH, processId: PROCESS_ID, sellerPayout: 300n, buyerPayout: 100n, blockNumber: 5 },
                ],
                processResolved: [{ processId: PROCESS_ID, buyer: BUYER, orderCount: 1n, blockNumber: 5 }],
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

    it("sums every resolved order of a token into its one edge, and passes over the orders of an open process", () => {
        const whole = projectValueFlow(projectResolutionGraph(resolvedChainEvents()), [], []);
        expect(whole.edges).toEqual([{ basis: "protocol-enforced", token: TOKEN, settledOrderCount: 2, settledVolume: 250n }]);
        expect(whole.nodes).toEqual([{ token: TOKEN, processCount: 1, settledOrderCount: 2, settledVolume: 250n, pinned: false }]);

        const events = resolvedChainEvents();
        const open = projectValueFlow(projectResolutionGraph(coreEvents({ orderCommitted: events.orderCommitted })), [], []);
        expect(open.edges).toEqual([]);

        // One order's event proves the whole process resolved, its own event unread.
        const proved = projectValueFlow(projectResolutionGraph({ ...events, orderResolved: [events.orderResolved[1]], processResolved: [] }), [], []);
        expect(proved.edges).toEqual(whole.edges);
    });

    it("counts every order of a resolved process as paid, where one order's own event was not read", () => {
        const graph = projectValueFlow(projectResolutionGraph(oneResolutionUnread()), [], []);
        expect(graph.edges).toEqual([{ basis: "protocol-enforced", token: TOKEN, settledOrderCount: 2, settledVolume: 250n }]);
        expect(graph.nodes[0]).toMatchObject({ settledOrderCount: 2, settledVolume: 250n });
    });

    it("no venue logs supplied means no venue edges — absence, never a bundled venue", () => {
        const graph = projectValueFlow(projectResolutionGraph(coreEvents()), [], []);
        expect(graph.nodes).toEqual([]);
        expect(graph.edges).toEqual([]);
    });
});

// ── Canonical queries ───────────────────────────────────────────────────────

describe("marketShape", () => {
    const chainEvents = resolvedChainEvents();
    const events = {
        ...chainEvents,
        orderCommitted: [
            ...chainEvents.orderCommitted,
            mkCommit({ orderHash: OHASH3, processId: PID2, payment: 70n, runningTotal: 70n, blockNumber: 9 }),
        ],
    };

    it("aggregates volume, cadence, pairs, and shapes per caller-attributed process design", () => {
        const graph = projectProcessGraph(events);
        const shape = marketShape(graph, (pid) => (pid === PROCESS_ID ? "process-design-x" : undefined));

        expect(shape.boundary).toBe("protocol-derived");
        expect(shape.unattributedProcessCount).toBe(1); // PID2 has no attribution
        const group = shape.groups.get("process-design-x")!;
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

    it("settles the payment of every order of a resolved process, where one order's own event was not read", () => {
        const group = marketShape(projectProcessGraph(oneResolutionUnread()), () => "design").groups.get("design")!;
        expect(group.volumeByDenomination.get(TOKEN.toLowerCase())).toEqual({ committed: 250n, settled: 250n });
    });

    it("derives chain shapes from caller-supplied parent edges via topological order", () => {
        // Root + two co-equal children of the root: 0-rooted depth 1, width 2.
        const fanOut = coreEvents({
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
            () => "process-design-y",
            (orderHash) => parents.get(orderHash) ?? [],
        );
        expect(shape.groups.get("process-design-y")!.shapes).toEqual([
            { orderCount: 3, depth: 1, maxWidth: 2, processCount: 1 },
        ]);
    });

    it("an order whose edges the caller does not know leaves its process unshaped, never a second root", () => {
        const twoOrders = coreEvents({
            orderCommitted: [
                mkCommit({ blockNumber: 1 }),
                mkCommit({ orderHash: OHASH2, seller: SELLER2, payment: 50n, runningTotal: 150n, blockNumber: 2 }),
            ],
        });
        // The root's leaf is known ([]); the sub-order's is not (undefined).
        const known = new Map<Hex, Hex[]>([[OHASH, []]]);
        const group = marketShape(projectProcessGraph(twoOrders), () => "process-design-z", (h) => known.get(h))
            .groups.get("process-design-z")!;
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
        const graph = projectProcessGraph(coreEvents({
            orderCommitted: [
                mkCommit({ blockNumber: 1 }),
                mkCommit({ orderHash: OHASH2, processId: PID2, buyer: SELLER, seller: SELLER2, payment: 60n, runningTotal: 60n, blockNumber: 2 }),
            ],
            orderResolved: [
                { orderHash: OHASH, processId: PROCESS_ID, sellerPayout: 300n, buyerPayout: 100n, blockNumber: 5 },
            ],
            processResolved: [{ processId: PROCESS_ID, buyer: BUYER, orderCount: 1n, blockNumber: 5 }],
        }));

        const asRoot = walletRecord(graph, BUYER);
        expect(asRoot.boundary).toBe("protocol-enforced");
        expect(asRoot.processesAsRootBuyer.map((p) => p.processId)).toEqual([PROCESS_ID]);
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
        const graph = projectProcessGraph(coreEvents());
        const record = walletRecord(graph, VENUE);
        expect(record.processesAsRootBuyer).toEqual([]);
        expect(record.ordersAsBuyer).toEqual([]);
        expect(record.ordersAsSeller).toEqual([]);
    });
});

describe("marketShape and walletRecord — the edges of each check", () => {
    const PID3 = `0x${"00".repeat(31)}21` as Hex;

    /** Three processes of one buyer in one token. The first has two orders,
     *  at blocks 1 and 7, and is resolved; the two others have one order
     *  each, at blocks 3 and 5, and are open. */
    const three = coreEvents({
        orderCommitted: [
            mkCommit({ orderHash: word(0x31), blockNumber: 1 }),
            mkCommit({ orderHash: word(0x32), seller: SELLER2, payment: 150n, runningTotal: 250n, blockNumber: 7 }),
            mkCommit({ orderHash: word(0x33), processId: PID2, payment: 70n, runningTotal: 70n, blockNumber: 3 }),
            mkCommit({ orderHash: word(0x34), processId: PID3, payment: 30n, runningTotal: 30n, blockNumber: 5 }),
        ],
        orderResolved: [
            { orderHash: word(0x31), processId: PROCESS_ID, sellerPayout: 300n, buyerPayout: 100n, blockNumber: 8 },
            { orderHash: word(0x32), processId: PROCESS_ID, sellerPayout: 650n, buyerPayout: 150n, blockNumber: 8 },
        ],
        processResolved: [{ processId: PROCESS_ID, buyer: BUYER, orderCount: 2n, blockNumber: 8 }],
    });

    it("a process with no attribution does not end the reading of the ones after it", () => {
        const shape = marketShape(projectProcessGraph(three), (pid) => (pid === PROCESS_ID ? undefined : "design"));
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
        for (const [processId, orderHash, blockNumber] of [[PROCESS_ID, word(0x41), 9], [PID2, word(0x42), 1], [PID3, word(0x43), 5]] as const) {
            topology.applyEvents(coreEvents({ orderCommitted: [mkCommit({ processId, orderHash, blockNumber })] }));
        }
        const graph: ProcessGraph = { boundary: "protocol-enforced", processes: topology.processes, topology };
        expect([...graph.processes.keys()]).toEqual([PROCESS_ID, PID2, PID3]);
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

describe("participation — one reading, asked by market and by wallet", () => {
    const DESIGN_A = `0x${"A1".repeat(32)}`;
    const DESIGN_B = `0x${"b2".repeat(32)}`;
    const [A, B] = [DESIGN_A.toLowerCase(), DESIGN_B];
    const [T1, T2] = [TOKEN.toLowerCase(), TOKEN2.toLowerCase()];
    // The reading holds every wallet lowercased, and lists wallets in address order.
    const [buyer, seller, seller2] = [BUYER, SELLER, SELLER2].map((w) => w.toLowerCase());
    const inOrder = (...wallets: string[]) => [...wallets].sort();
    // BUYER buys under design A, sells under design B (both in TOKEN), buys
    // again under design A in TOKEN2, and sells in a process no design is
    // known for. SELLER2 stands in the first process only.
    const events = coreEvents({
        orderCommitted: [
            mkCommit({ processId: word(0x21), orderHash: word(0x31), blockNumber: 1 }),
            mkCommit({ processId: word(0x21), orderHash: word(0x32), seller: SELLER2, payment: 50n, runningTotal: 150n, blockNumber: 2 }),
            mkCommit({ processId: word(0x22), orderHash: word(0x33), buyer: SELLER, seller: BUYER, blockNumber: 3 }),
            mkCommit({ processId: word(0x23), orderHash: word(0x34), token: TOKEN2, blockNumber: 4 }),
            mkCommit({ processId: word(0x24), orderHash: word(0x35), buyer: SELLER, seller: BUYER, token: TOKEN2, blockNumber: 5 }),
        ],
    });
    const designs = new Map<string, string>([[word(0x21), DESIGN_A], [word(0x22), DESIGN_B], [word(0x23), DESIGN_A]]);
    const reading = participation(projectProcessGraph(events), (pid) => designs.get(pid));

    it("holds each process once, lowercased, with its token, its attribution and its orders' wallets", () => {
        expect(reading.boundary).toBe("protocol-derived");
        expect(reading.processes.map((p) => [p.processId, p.design, p.token, p.orders.length])).toEqual([
            [word(0x21), A, T1, 2], [word(0x22), B, T1, 1], [word(0x23), A, T2, 1], [word(0x24), undefined, T2, 1],
        ]);
    });

    it("asked by market: by process design, by token and by both, an unattributed process only under its token", () => {
        const byDesign = participationByMarket(reading, "design");
        expect([...byDesign.keyByProcess]).toEqual([[word(0x21), A], [word(0x22), B], [word(0x23), A]]);
        expect(byDesign.parts.get(A)).toEqual({ design: A, token: null });
        expect(byDesign.participation.get(A)).toEqual({
            buyers: [buyer], sellers: inOrder(seller, seller2), wallets: inOrder(buyer, seller, seller2), designs: [A],
        });

        const byToken = participationByMarket(reading, "token");
        expect(byToken.keyByProcess.get(word(0x24))).toBe(T2);
        // Two process designs share one token: one market by token holds both.
        expect(byToken.participation.get(T1)!.designs).toEqual([A, B]);
        expect(byToken.participation.get(T1)!.sellers).toEqual(inOrder(buyer, seller, seller2));
        expect(byToken.participation.get(T2)!.designs).toEqual([A]);

        const byBoth = participationByMarket(reading, "design-token");
        expect([...byBoth.parts.keys()]).toEqual([`${A}:${T1}`, `${B}:${T1}`, `${A}:${T2}`]);
        expect(byBoth.keyByProcess.has(word(0x24))).toBe(false);
    });

    it("asked by wallet: a buyer under one process design and a seller under another, each counted on its side", () => {
        const wallet = participationOfWallet(reading, upperHex(BUYER));
        expect(wallet.wallet).toBe(buyer);
        expect(wallet.designs).toEqual([
            { design: A, tokens: [T1, T2], processCount: 2, ordersAsBuyer: 3, ordersAsSeller: 0 },
            { design: B, tokens: [T1], processCount: 1, ordersAsBuyer: 0, ordersAsSeller: 1 },
        ]);
        expect(wallet.tokens).toEqual([
            { token: T1, designs: [A, B], unattributedProcessCount: 0, processCount: 2, ordersAsBuyer: 2, ordersAsSeller: 1 },
            { token: T2, designs: [A], unattributedProcessCount: 1, processCount: 2, ordersAsBuyer: 1, ordersAsSeller: 1 },
        ]);
        // The unattributed process is counted, under its token and under no process design.
        expect(wallet.unattributed).toEqual({ processCount: 1, ordersAsBuyer: 0, ordersAsSeller: 1 });
    });

    it("answers a wallet with no order in the graph with empty lists, and the two questions agree", () => {
        expect(participationOfWallet(reading, VENUE)).toEqual({
            boundary: "protocol-derived", wallet: VENUE, designs: [], tokens: [],
            unattributed: { processCount: 0, ordersAsBuyer: 0, ordersAsSeller: 0 },
        });
        // Every wallet a market by process design names took part under that design, and no other.
        const byDesign = participationByMarket(reading, "design");
        for (const [design, market] of byDesign.participation) {
            for (const w of [buyer, seller, seller2]) {
                expect(participationOfWallet(reading, w).designs.some((d) => d.design === design)).toBe(market.wallets.includes(w));
            }
        }
    });
});
