/**
 * dataExplorer.test.ts — the explorer's pure read model.
 *
 * What is worth asserting here is not arithmetic (the folds are the SDK's,
 * tested there) but POSTURE: that the query round-trips into a permalink, that
 * an unresolved clause family renders as itself rather than being dropped or
 * named, that a corpus with no venue reads as "no reader here" rather than "no
 * corridors exist", and that a wallet with no history is an answer.
 */
import { describe, it, expect } from "vitest";
import { projectProcessGraph, TRUTH_BOUNDARY_GLOSS } from "@figaro-protocol/sdk/derive";
import type {
    MarketShapeGroup,
    OverlayGraph,
    ProcessGraph,
    ValueFlowGraph,
    WalletRecord,
} from "@figaro-protocol/sdk/derive";
import { OrderState, PROVENANCE_LEAF_KEY } from "@figaro-protocol/sdk";
import {
    GRAPH_LAYERS,
    dataExplorerBreadcrumb,
    denominationRows,
    drawMarkets,
    filterRows,
    graphLayer,
    marketRows,
    overlayRows,
    overlaysForMarket,
    parseDataExplorerQuery,
    processRows,
    processRowsForMarket,
    serializeDataExplorerQuery,
    sortMarketRows,
    type MarketDrawing,
    type MarketRegistryFacts,
    venuePosture,
    venuePostureNote,
    walletOrderRows,
    walletRecordSummary,
} from "@/lib/data/explorer";
import { TOKEN_A, TOKEN_B } from "../support/parties";

const KEY_A = `0x${"a1".repeat(32)}` as const;
const KEY_B = `0x${"b2".repeat(32)}` as const;
const WALLET = "0x3333333333333333333333333333333333333333" as const;
const OTHER = "0x4444444444444444444444444444444444444444" as const;

describe("parseDataExplorerQuery / serializeDataExplorerQuery", () => {
    it("defaults to the market layer and tolerates junk", () => {
        const s = parseDataExplorerQuery(new URLSearchParams("view=telemetry&wallet=%20&q=%20"));
        expect(s).toEqual({ view: "market", by: "design", sort: "first", wallet: "", q: "" });
        expect(serializeDataExplorerQuery(s)).toBe("view=market");
    });

    it("round-trips a wallet permalink and omits empties", () => {
        const s = parseDataExplorerQuery(new URLSearchParams(`view=wallet&wallet=${WALLET}`));
        expect(s.view).toBe("wallet");
        expect(s.wallet).toBe(WALLET);
        expect(serializeDataExplorerQuery(s)).toBe(`view=wallet&wallet=${WALLET}`);
        expect(serializeDataExplorerQuery(parseDataExplorerQuery({}))).toBe("view=market");
        expect(serializeDataExplorerQuery({ view: "overlays", by: "design", sort: "first", wallet: "", q: "geo" })).toBe("view=overlays&q=geo");
    });

    it("carries how markets are drawn and ordered in the link, and falls back on a grouping it does not know", () => {
        const s = parseDataExplorerQuery(new URLSearchParams("view=market&by=design-token&sort=orders"));
        expect(s.by).toBe("design-token");
        expect(s.sort).toBe("orders");
        expect(serializeDataExplorerQuery(s)).toBe("view=market&by=design-token&sort=orders");
        const junk = parseDataExplorerQuery(new URLSearchParams("by=venue&sort=volume"));
        expect(junk.by).toBe("design");
        expect(junk.sort).toBe("first");
    });
});

describe("the layers carry their truth boundaries", () => {
    it("every layer picks a boundary from the doc's vocabulary (or none, for the hand-off)", () => {
        // The one layer with no boundary is the hand-off, the trade view.
        const unbounded = GRAPH_LAYERS.filter((layer) => layer.boundary === null);
        expect(unbounded.map((layer) => layer.view)).toEqual(["trade"]);
        for (const layer of GRAPH_LAYERS) {
            if (layer.boundary === null) continue;
            expect(TRUTH_BOUNDARY_GLOSS[layer.boundary]).toMatch(/\S{3,}/);
        }
        expect(graphLayer("value-flow").boundary).toBe("composition-derived");
        expect(graphLayer("wallet").boundary).toBe("protocol-enforced");
        // An unknown view falls back rather than throwing on a hand-typed link.
        expect(graphLayer("nope" as never).view).toBe("market");
    });

    it("breadcrumbs from the explainer this tool belongs to", () => {
        expect(dataExplorerBreadcrumb(parseDataExplorerQuery({ view: "overlays" })).map((b) => b.label))
            .toEqual(["Evidence", "Attestation overlays"]);
    });
});

describe("marketRows", () => {
    const group = (over: Partial<MarketShapeGroup>): MarketShapeGroup => ({
        key: KEY_A,
        processCount: 1,
        orderCount: 2,
        distinctPairCount: 2,
        volumeByDenomination: new Map([[TOKEN_A, { committed: 30n, settled: 10n }]]),
        processCommitBlocks: [10],
        shapes: [{ orderCount: 2, depth: 2, maxWidth: 1, processCount: 1 }],
        unshapedProcessCount: 0,
        ...over,
    });
    /** A drawing by process design over hand-made groups. */
    const shape = (groups: MarketShapeGroup[]): MarketDrawing => ({
        grouping: "design",
        keyByProcess: new Map(),
        parts: new Map(groups.map((g) => [g.key, { design: g.key, token: null }])),
        participation: new Map(),
        shape: { boundary: "protocol-derived", groups: new Map(groups.map((g) => [g.key, g])), unattributedProcessCount: 0 },
    });
    const facts = (designName: MarketRegistryFacts["designName"] = () => undefined): MarketRegistryFacts => ({
        designName,
        tokenSymbol: () => undefined,
        pinsByDesign: new Map(),
    });

    it("names a row only when the registry resolves its process design", () => {
        const rows = marketRows(shape([group({})]), facts((k) => (k === KEY_A ? "Equipment hire" : undefined)));
        expect(rows[0].name).toBe("Equipment hire");
        expect(rows[0].nameResolved).toBe(true);

        const unnamed = marketRows(shape([group({})]), facts());
        expect(unnamed[0].name).toBe(KEY_A);
        expect(unnamed[0].nameResolved).toBe(false);
    });

    it("carries the amounts PER token, with what is not yet resolved, and never sums across tokens", () => {
        const rows = marketRows(
            shape([
                group({
                    volumeByDenomination: new Map([
                        [TOKEN_B, { committed: 5n, settled: 5n }],
                        [TOKEN_A, { committed: 30n, settled: 10n }],
                    ]),
                }),
            ]),
            facts(),
        );
        expect(rows[0].volumes).toEqual([
            { token: TOKEN_A, committed: 30n, settled: 10n, open: 20n },
            { token: TOKEN_B, committed: 5n, settled: 5n, open: 0n },
        ]);
    });

    it("reports cadence as a median block gap, and absence with one process", () => {
        // gaps 10, 6, 14 → sorted 6, 10, 14 → median 10
        const many = marketRows(shape([group({ processCommitBlocks: [10, 20, 26, 40], processCount: 4 })]), facts());
        expect(many[0].cadence).toEqual({ firstBlock: 10, lastBlock: 40, medianGapBlocks: 10 });

        const one = marketRows(shape([group({})]), facts());
        expect(one[0].cadence.medianGapBlocks).toBeNull();
    });

    it("orders by first appearance on the chain, never by a count, until the reader chooses a fact to order by", () => {
        const names = facts((k) => (k === KEY_B ? "Aardvark hire" : "Zebra hire"));
        const rows = marketRows(
            shape([
                group({ key: KEY_B, processCount: 9, orderCount: 40, distinctPairCount: 30, processCommitBlocks: [20, 21, 22] }),
                group({ key: KEY_A, processCount: 1, processCommitBlocks: [10] }),
            ]),
            names,
        );
        expect(rows.map((r) => r.key)).toEqual([KEY_A, KEY_B]);
        // The count is still stated on the row it belongs to.
        expect(rows[1].processCount).toBe(9);

        // The reader's own choice reorders them; the default does not.
        expect(sortMarketRows(rows, "first").map((r) => r.key)).toEqual([KEY_A, KEY_B]);
        for (const chosen of ["name", "processes", "orders", "pairs"] as const) {
            expect(sortMarketRows(rows, chosen).map((r) => r.key)).toEqual([KEY_B, KEY_A]);
        }

        // A tie on the block breaks on the key, whatever the counts and names.
        const tied = marketRows(shape([group({ key: KEY_B, processCount: 9 }), group({ key: KEY_A, processCount: 1 })]), names);
        expect(tied.map((r) => r.key)).toEqual([KEY_A, KEY_B]);
        // A tie on the chosen fact falls back to the neutral order.
        expect(sortMarketRows(tied, "orders").map((r) => r.key)).toEqual([KEY_A, KEY_B]);
    });

    it("free-text filters over the row's own haystack", () => {
        const rows = marketRows(shape([group({})]), facts(() => "Equipment hire"));
        expect(filterRows(rows, "EQUIPMENT")).toHaveLength(1);
        expect(filterRows(rows, "nothing")).toHaveLength(0);
    });
});

describe("drawMarkets — a market by process design, by token, or by both", () => {
    const P = (n: number) => `0x${n.toString(16).padStart(2, "0").repeat(32)}` as `0x${string}`;
    const [P1, P2, P3, P4] = [P(0x51), P(0x52), P(0x53), P(0x54)];
    const THIRD = "0x5555555555555555555555555555555555555555";
    let orders = 0;
    const commit = (processId: string, token: string, payment: bigint, runningTotal: bigint, blockNumber: number, seller: string = OTHER) => ({
        orderHash: P(0x80 + orders++), processId, buyer: WALLET, seller, token, payment, runningTotal,
        checkoutHash: KEY_A, salt: 1n, commitDeadline: 9_999_999_999n, blockNumber, transactionHash: null,
    });
    // Two designs share TOKEN_A; KEY_B runs in two tokens; P4 names no design;
    // P2 and P4 are committed and not resolved.
    const committed = [
        commit(P1, TOKEN_A, 100n, 100n, 10),
        commit(P1, TOKEN_A, 50n, 150n, 11, THIRD),
        commit(P2, TOKEN_A, 40n, 40n, 20),
        commit(P3, TOKEN_B, 7n, 7n, 30),
        commit(P4, TOKEN_B, 5n, 5n, 5, THIRD),
    ];
    const resolvedProcesses: string[] = [P1, P3];
    const graph = projectProcessGraph({
        orderCommitted: committed,
        orderResolved: committed
            .filter((o) => resolvedProcesses.includes(o.processId))
            .map((o) => ({ orderHash: o.orderHash, processId: o.processId, sellerPayout: 0n, buyerPayout: 0n, blockNumber: 40 })),
        processResolved: resolvedProcesses.map((processId) => ({ processId, buyer: WALLET, orderCount: 1n, blockNumber: 40 })),
    } as unknown as Parameters<typeof projectProcessGraph>[0]);
    const attribution = new Map<string, string>([[P1, KEY_A], [P2, KEY_B], [P3, KEY_B]]);
    // KEY_A's designer pinned TOKEN_A; KEY_B is registered and pins nothing.
    const registry: MarketRegistryFacts = {
        designName: (k) => (k === KEY_A ? "Equipment hire" : undefined),
        tokenSymbol: (t) => (t === TOKEN_A ? "AAA" : undefined),
        pinsByDesign: new Map<string, readonly string[]>([[KEY_A, [TOKEN_A]], [KEY_B, []]]),
    };
    const rowsBy = (grouping: MarketDrawing["grouping"]) => marketRows(drawMarkets(graph, attribution, grouping), registry);
    const figures = (rows: ReturnType<typeof rowsBy>) => rows.map((r) => [r.key, r.processCount, r.orderCount, r.volumes]);

    it("by process design: one design in two tokens keeps two amounts, and the unattributed process stands in no market", () => {
        const drawing = drawMarkets(graph, attribution, "design");
        expect(drawing.shape.unattributedProcessCount).toBe(1);
        expect(figures(marketRows(drawing, registry))).toEqual([
            [KEY_A, 1, 2, [{ token: TOKEN_A, committed: 150n, settled: 150n, open: 0n }]],
            [KEY_B, 2, 2, [
                { token: TOKEN_A, committed: 40n, settled: 0n, open: 40n },
                { token: TOKEN_B, committed: 7n, settled: 7n, open: 0n },
            ]],
        ]);
        expect(processRowsForMarket(graph, drawing.keyByProcess, null).map((r) => r.processId)).toEqual([P4]);
    });

    it("by token: two designs sharing a token are one market, and every process stands in one, attributed or not", () => {
        const drawing = drawMarkets(graph, attribution, "token");
        expect(drawing.shape.unattributedProcessCount).toBe(0);
        // TOKEN_B first: its first commit (block 5) landed before TOKEN_A's (block 10).
        expect(figures(marketRows(drawing, registry))).toEqual([
            [TOKEN_B, 2, 2, [{ token: TOKEN_B, committed: 12n, settled: 7n, open: 5n }]],
            [TOKEN_A, 2, 3, [{ token: TOKEN_A, committed: 190n, settled: 150n, open: 40n }]],
        ]);
        expect(processRowsForMarket(graph, drawing.keyByProcess, TOKEN_A).map((r) => r.processId).sort()).toEqual([P1, P2]);
        expect(processRowsForMarket(graph, drawing.keyByProcess, null)).toEqual([]);
    });

    it("by process design and token: each pair is its own market", () => {
        const rows = rowsBy("design-token");
        expect(figures(rows)).toEqual([
            [`${KEY_A}:${TOKEN_A}`, 1, 2, [{ token: TOKEN_A, committed: 150n, settled: 150n, open: 0n }]],
            [`${KEY_B}:${TOKEN_A}`, 1, 1, [{ token: TOKEN_A, committed: 40n, settled: 0n, open: 40n }]],
            [`${KEY_B}:${TOKEN_B}`, 1, 1, [{ token: TOKEN_B, committed: 7n, settled: 7n, open: 0n }]],
        ]);
        expect(rows[0].name).toBe("Equipment hire in AAA");
        expect(rows[2].name).toBe(`${KEY_B} in ${TOKEN_B}`);
        expect(rows[2].nameResolved).toBe(false);
    });

    it("states who took part in a market from its orders: each wallet once, and the process designs run in a token", () => {
        const [tokenB, tokenA] = rowsBy("token");
        expect(tokenA.participation).toEqual({ buyers: [WALLET], sellers: [OTHER, THIRD], wallets: [WALLET, OTHER, THIRD], designs: [KEY_A, KEY_B] });
        // The unattributed process's seller took part in TOKEN_B's market; it names no design.
        expect(tokenB.participation).toEqual({ buyers: [WALLET], sellers: [OTHER, THIRD], wallets: [WALLET, OTHER, THIRD], designs: [KEY_B] });
        const [, keyB] = rowsBy("design");
        expect(keyB.participation.sellers).toEqual([OTHER]);
    });

    it("tells a designer's token gate from a token taken at checkout, from the registered designs alone", () => {
        const [gated, open] = rowsBy("design");
        expect(gated.tokenSource).toEqual({ kind: "gated", pins: [TOKEN_A], tokenMatches: true });
        expect(open.tokenSource).toEqual({ kind: "at-checkout" });

        const [tokenB, tokenA] = rowsBy("token");
        expect(tokenA.tokenSource).toEqual({ kind: "token", gatedBy: [KEY_A] });
        expect(tokenB.tokenSource).toEqual({ kind: "token", gatedBy: [] });

        // One token can gate several designs.
        const both = marketRows(drawMarkets(graph, attribution, "token"), { ...registry, pinsByDesign: new Map([[KEY_B, [TOKEN_A]], [KEY_A, [TOKEN_A]]]) });
        expect(both[1].tokenSource).toEqual({ kind: "token", gatedBy: [KEY_A, KEY_B] });

        // A design the page did not load says nothing of a gate.
        const unloaded = marketRows(drawMarkets(graph, attribution, "design"), { ...registry, pinsByDesign: new Map() });
        expect(unloaded.map((r) => r.tokenSource.kind)).toEqual(["unknown", "unknown"]);

        // A process declared under a design that pins another token is marked, not hidden.
        const mismatched = marketRows(
            drawMarkets(graph, attribution, "design-token"),
            { ...registry, pinsByDesign: new Map([[KEY_B, [TOKEN_A]]]) },
        );
        expect(mismatched.map((r) => [r.key, r.tokenSource])).toEqual([
            [`${KEY_A}:${TOKEN_A}`, { kind: "unknown" }],
            [`${KEY_B}:${TOKEN_A}`, { kind: "gated", pins: [TOKEN_A], tokenMatches: true }],
            [`${KEY_B}:${TOKEN_B}`, { kind: "gated", pins: [TOKEN_A], tokenMatches: false }],
        ]);
    });
});

describe("overlayRows — the open graph class", () => {
    const entry = (over: Partial<OverlayGraph["entries"][number]> = {}) => ({
        orderHash: `0x${"11".repeat(32)}`,
        processId: `0x${"22".repeat(32)}`,
        attester: WALLET,
        stage: 0,
        universe: "direct" as const,
        blockNumber: 12,
        contentRef: `0x${"33".repeat(32)}`,
        decoded: null,
        ...over,
    }) as OverlayGraph["entries"][number];

    const graph = (over: Partial<OverlayGraph>): OverlayGraph => ({
        boundary: "protocol-derived",
        clauseKey: KEY_A,
        spec: null,
        provenanceLeaf: false,
        entries: [entry()],
        ...over,
    });

    it("renders a family whose spec never resolved as itself — key only, no invented name", () => {
        const [row] = overlayRows([graph({})]);
        expect(row.clauseId).toBeNull();
        expect(row.specResolved).toBe(false);
        expect(row.title).toBe(`${KEY_A.slice(0, 10)}…`);
        expect(row.posture).toBe("fingerprint-only");
    });

    it("a never-seen family is a row like any other, decoded when its substance resolved", () => {
        const spec = {
            clauseId: "figaro-drone-telemetry",
            version: 1,
            title: "Drone telemetry",
            description: "heading, altitude",
            fields: [],
            hints: {},
        } as unknown as NonNullable<OverlayGraph["spec"]>;
        const [row] = overlayRows([
            graph({
                spec,
                entries: [
                    entry({ decoded: { altitude: 120 }, blockNumber: 5 }),
                    entry({ universe: "batch", blockNumber: 9, attester: OTHER }),
                ],
            }),
        ]);
        expect(row.clauseId).toBe("figaro-drone-telemetry");
        expect(row.title).toBe("Drone telemetry");
        expect(row.entryCount).toBe(2);
        expect(row.decodedCount).toBe(1);
        expect(row.attesterCount).toBe(2);
        expect(row.universes).toEqual(["direct", "batch"]);
        expect(row.firstBlock).toBe(5);
        expect(row.lastBlock).toBe(9);
        expect(row.posture).toBe("decoded");
    });

    it("the agreement format's provenance leaf is a row named as such, decodable with no spec", () => {
        const [row] = overlayRows([
            graph({ clauseKey: PROVENANCE_LEAF_KEY, provenanceLeaf: true, entries: [entry({ decoded: { processDesignHash: KEY_B } })] }),
        ]);
        expect(row.provenanceLeaf).toBe(true);
        expect(row.clauseId).toBeNull();
        expect(row.specResolved).toBe(true);
        expect(row.title).toBe("Process design provenance");
        expect(row.posture).toBe("decoded");
    });

    it("orders by first appearance on the chain, never by entry count, and drops nothing", () => {
        const rows = overlayRows([
            graph({ clauseKey: KEY_B, entries: [entry({ blockNumber: 30 }), entry({ blockNumber: 31 }), entry({ blockNumber: 32 })] }),
            graph({ clauseKey: KEY_A, entries: [entry({ blockNumber: 12 })] }),
        ]);
        expect(rows.map((r) => r.clauseKey)).toEqual([KEY_A, KEY_B]);
        expect(rows[1].entryCount).toBe(3);

        // A tie on the block breaks on the clause key, whatever the counts.
        const tied = overlayRows([
            graph({ clauseKey: KEY_B, entries: [entry(), entry(), entry()] }),
            graph({ clauseKey: KEY_A, entries: [entry()] }),
        ]);
        expect(tied.map((r) => r.clauseKey)).toEqual([KEY_A, KEY_B]);
    });

    it("an empty corpus yields no rows — absence, not a placeholder family", () => {
        expect(overlayRows([])).toEqual([]);
    });

    it("narrows to ONE market by what its processes attested, not by what its process design composed", () => {
        const mine = `0x${"aa".repeat(32)}` as `0x${string}`;
        const theirs = `0x${"bb".repeat(32)}` as `0x${string}`;
        const attribution = new Map([
            [mine, KEY_A.toLowerCase()],
            [theirs, KEY_B.toLowerCase()],
        ]);
        const graphs = [
            graph({
                clauseKey: KEY_A,
                entries: [entry({ processId: mine }), entry({ processId: theirs })],
            }),
            graph({ clauseKey: KEY_B, entries: [entry({ processId: theirs })] }),
        ];

        const forA = overlaysForMarket(graphs, attribution, KEY_A);
        expect(forA).toHaveLength(1);
        expect(forA[0].clauseKey).toBe(KEY_A);
        expect(forA[0].entryCount).toBe(1);

        // A family only the OTHER market attested is absent here, and a market
        // whose processes attested nothing gets an empty list, not a guess.
        expect(overlaysForMarket(graphs, attribution, KEY_B).map((r) => r.clauseKey)).toEqual([KEY_A, KEY_B]);
        expect(overlaysForMarket(graphs, new Map(), KEY_A)).toEqual([]);
    });
});

describe("value flow", () => {
    const flow = (over: Partial<ValueFlowGraph>): ValueFlowGraph => ({
        boundary: "composition-derived",
        nodes: [],
        edges: [],
        ...over,
    });

    it("orders denominations by token address, never by a count or a volume", () => {
        const rows = denominationRows(
            flow({
                nodes: [
                    { token: TOKEN_B, processCount: 4, settledOrderCount: 4, settledVolume: 5n, pinned: true },
                    { token: TOKEN_A, processCount: 1, settledOrderCount: 1, settledVolume: 10n ** 24n, pinned: false },
                ],
            }),
        );
        expect(rows.map((r) => r.token)).toEqual([TOKEN_A, TOKEN_B]);
        expect(rows[1].processCount).toBe(4);
        expect(rows[1].pinned).toBe(true);

        // The same two tokens with the counts and volumes exchanged stand in the same order.
        const exchanged = denominationRows(
            flow({
                nodes: [
                    { token: TOKEN_B, processCount: 1, settledOrderCount: 1, settledVolume: 10n ** 24n, pinned: false },
                    { token: TOKEN_A, processCount: 4, settledOrderCount: 4, settledVolume: 5n, pinned: true },
                ],
            }),
        );
        expect(exchanged.map((r) => r.token)).toEqual([TOKEN_A, TOKEN_B]);
    });

    it("distinguishes no leg read from legs read, and counts what was not read beside either", () => {
        const none = { receipts: 0, transactions: 0 };
        expect(venuePosture([{ basis: "protocol-enforced", token: TOKEN_B, settledOrderCount: 1, settledVolume: 1n }], none))
            .toEqual({ state: "no-legs", unread: none });
        expect(venuePostureNote({ state: "no-legs", unread: none })).toBe("No commit receipt this site read carries a swap leg, so no value is shown moving between denominations.");

        const unread = { receipts: 1, transactions: 3 };
        const read = venuePosture([
            { basis: "composition-derived", venue: TOKEN_A, tokenIn: TOKEN_A, tokenOut: TOKEN_B, legCount: 2, volumeIn: 4n, volumeOut: 3n },
        ], unread);
        expect(read).toEqual({ state: "read", legCount: 2, unread });
        const note = venuePostureNote(read);
        expect(note).toMatch(/^2 swap legs read from the transfers in the commit receipts, each through the swap coordinator its own transaction names — composition-derived/);
        expect(note).toContain("In 3 commit transactions a party's other token went to a contract that states no Permit2 and router, so those legs are unread here.");
        expect(note).toContain("1 commit receipt was not read this pass, so their legs are unread here.");
    });
});

describe("wallet record", () => {
    const order = (over: Partial<WalletRecord["ordersAsBuyer"][number]>) => ({
        orderHash: `0x${"11".repeat(32)}`,
        processId: `0x${"22".repeat(32)}`,
        buyer: WALLET,
        seller: OTHER,
        token: TOKEN_A,
        payment: 7n,
        runningTotal: 7n,
        state: OrderState.Active,
        sellerBond: 14n,
        buyerBond: 14n,
        blockNumber: 3,
        ...over,
    }) as WalletRecord["ordersAsBuyer"][number];

    const record = (over: Partial<WalletRecord>): WalletRecord => ({
        boundary: "protocol-enforced",
        wallet: WALLET,
        processesAsRootBuyer: [],
        ordersAsBuyer: [],
        ordersAsSeller: [],
        ...over,
    });

    it("an untraded wallet is an ANSWER, not an error", () => {
        const summary = walletRecordSummary(record({}));
        expect(summary.empty).toBe(true);
        expect(summary.denominations).toEqual([]);
        expect(walletOrderRows(record({}))).toEqual([]);
    });

    it("summarizes both sides and dedupes denominations", () => {
        const summary = walletRecordSummary(
            record({
                ordersAsBuyer: [order({}), order({ token: TOKEN_B, orderHash: `0x${"12".repeat(32)}` })],
                ordersAsSeller: [order({ buyer: OTHER, seller: WALLET, orderHash: `0x${"13".repeat(32)}` })],
            }),
        );
        expect(summary.empty).toBe(false);
        expect(summary.ordersAsBuyer).toBe(2);
        expect(summary.ordersAsSeller).toBe(1);
        expect(summary.denominations).toEqual([TOKEN_A.toLowerCase(), TOKEN_B.toLowerCase()]);
    });

    it("rows carry the side, the counterparty and resolution state, newest first", () => {
        const rows = walletOrderRows(
            record({
                ordersAsBuyer: [order({ blockNumber: 3 })],
                ordersAsSeller: [
                    order({
                        buyer: OTHER,
                        seller: WALLET,
                        orderHash: `0x${"14".repeat(32)}`,
                        blockNumber: 8,
                        state: OrderState.Resolved,
                    }),
                ],
            }),
        );
        expect(rows.map((r) => r.side)).toEqual(["seller", "buyer"]);
        expect(rows[0].counterparty).toBe(OTHER);
        expect(rows[0].resolved).toBe(true);
        expect(rows[1].counterparty).toBe(OTHER);
        expect(rows[1].resolved).toBe(false);
        // An order of a resolved process is resolved, whether or not its own event was read.
        expect(walletOrderRows(record({ ordersAsBuyer: [order({ processResolved: true })] }))[0].resolved).toBe(true);
    });
});

describe("processRows — the id a reader carries into the audit view", () => {
    const PROCESS_A = `0x${"aa".repeat(32)}` as const;
    const PROCESS_B = `0x${"bb".repeat(32)}` as const;

    const order = (over: Record<string, unknown> = {}) => ({
        orderHash: `0x${"11".repeat(32)}`,
        processId: PROCESS_A,
        buyer: WALLET,
        seller: OTHER,
        token: TOKEN_A,
        payment: 5n,
        runningTotal: 5n,
        checkoutHash: `0x${"99".repeat(32)}`,
        salt: 0n,
        commitDeadline: 0n,
        state: OrderState.Active,
        blockNumber: 4,
        ...over,
    });

    const process = (processId: string, over: Record<string, unknown> = {}) =>
        ({
            processId,
            rootBuyer: WALLET,
            token: TOKEN_A,
            runningTotal: 5n,
            orders: new Map([[`0x${"11".repeat(32)}`, order({ processId })]]),
            resolved: false,
            ...over,
        }) as unknown as ProcessGraph["processes"] extends Map<infer _K, infer V> ? V : never;

    const graph = (entries: Array<[string, ReturnType<typeof process>]>): ProcessGraph =>
        ({
            boundary: "protocol-enforced",
            processes: new Map(entries),
        }) as unknown as ProcessGraph;

    it("carries the id, the shape and resolution state, most recent first", () => {
        const g = graph([
            [PROCESS_A, process(PROCESS_A, { orders: new Map([["o1", order({ processId: PROCESS_A, blockNumber: 4 })]]) })],
            [
                PROCESS_B,
                process(PROCESS_B, {
                    resolved: true,
                    runningTotal: 12n,
                    orders: new Map([
                        ["o2", order({ processId: PROCESS_B, blockNumber: 9 })],
                        ["o3", order({ processId: PROCESS_B, blockNumber: 11 })],
                    ]),
                }),
            ],
        ]);
        const rows = processRows(g);
        // Most recent FIRST-COMMIT block leads.
        expect(rows.map((r) => r.processId)).toEqual([PROCESS_B, PROCESS_A]);
        expect(rows[0].orderCount).toBe(2);
        expect(rows[0].firstBlock).toBe(9);
        expect(rows[0].resolved).toBe(true);
        expect(rows[0].runningTotal).toBe(12n);
        expect(rows[1].resolved).toBe(false);
    });

    it("an empty graph is an empty list — absence, never a fabricated row", () => {
        expect(processRows(graph([]))).toEqual([]);
    });

    it("a process the graph holds with no orders keeps its id and states no block", () => {
        const rows = processRows(graph([[PROCESS_A, process(PROCESS_A, { orders: new Map() })]]));
        expect(rows).toHaveLength(1);
        expect(rows[0].processId).toBe(PROCESS_A);
        expect(rows[0].orderCount).toBe(0);
        expect(rows[0].firstBlock).toBeNull();
    });

    it("narrows to one market's key, and `null` selects the UNATTRIBUTED set", () => {
        const g = graph([
            [PROCESS_A, process(PROCESS_A)],
            [PROCESS_B, process(PROCESS_B)],
        ]);
        // The attribution map is keyed lowercased, as the corpus builds it.
        const attribution = new Map([[PROCESS_A.toLowerCase(), KEY_A.toLowerCase()]]);

        expect(processRowsForMarket(g, attribution, KEY_A).map((r) => r.processId)).toEqual([PROCESS_A]);
        // Case-insensitive on the key the caller passes in.
        expect(processRowsForMarket(g, attribution, KEY_A.toUpperCase()).map((r) => r.processId)).toEqual([PROCESS_A]);
        // A market nothing claims is empty, not everything.
        expect(processRowsForMarket(g, attribution, KEY_B)).toEqual([]);
        // `null` is the honest unattributed set — the processes the market
        // layer counts but names no composition for.
        expect(processRowsForMarket(g, attribution, null).map((r) => r.processId)).toEqual([PROCESS_B]);
    });
});
