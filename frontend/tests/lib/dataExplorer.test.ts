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
import type {
    MarketShape,
    MarketShapeGroup,
    OverlayGraph,
    ProcessGraph,
    ValueFlowGraph,
    WalletRecord,
} from "@figaro-protocol/sdk/derive";
import { OrderState, PROVENANCE_LEAF_KEY } from "@figaro-protocol/sdk";
import {
    BOUNDARY_GLOSS,
    GRAPH_LAYERS,
    dataExplorerBreadcrumb,
    denominationRows,
    filterRows,
    graphLayer,
    marketRows,
    overlayRows,
    overlaysForMarket,
    parseDataExplorerQuery,
    processRows,
    processRowsForMarket,
    serializeDataExplorerQuery,
    venuePosture,
    venuePostureNote,
    walletOrderRows,
    walletRecordSummary,
} from "@/lib/data/explorer";

const KEY_A = `0x${"a1".repeat(32)}` as const;
const KEY_B = `0x${"b2".repeat(32)}` as const;
const TOKEN_A = "0x1111111111111111111111111111111111111111" as const;
const TOKEN_B = "0x2222222222222222222222222222222222222222" as const;
const WALLET = "0x3333333333333333333333333333333333333333" as const;
const OTHER = "0x4444444444444444444444444444444444444444" as const;

describe("parseDataExplorerQuery / serializeDataExplorerQuery", () => {
    it("defaults to the market layer and tolerates junk", () => {
        const s = parseDataExplorerQuery(new URLSearchParams("view=telemetry&wallet=%20&q=%20"));
        expect(s).toEqual({ view: "market", wallet: "", q: "" });
        expect(serializeDataExplorerQuery(s)).toBe("view=market");
    });

    it("round-trips a wallet permalink and omits empties", () => {
        const s = parseDataExplorerQuery(new URLSearchParams(`view=wallet&wallet=${WALLET}`));
        expect(s.view).toBe("wallet");
        expect(s.wallet).toBe(WALLET);
        expect(serializeDataExplorerQuery(s)).toBe(`view=wallet&wallet=${WALLET}`);
        expect(serializeDataExplorerQuery(parseDataExplorerQuery({}))).toBe("view=market");
        expect(serializeDataExplorerQuery({ view: "overlays", wallet: "", q: "geo" })).toBe("view=overlays&q=geo");
    });
});

describe("the layers carry their truth boundaries", () => {
    it("every layer picks a boundary from the doc's vocabulary (or none, for the hand-off)", () => {
        // The one layer with no boundary is the hand-off, the trade view.
        const unbounded = GRAPH_LAYERS.filter((layer) => layer.boundary === null);
        expect(unbounded.map((layer) => layer.view)).toEqual(["trade"]);
        for (const layer of GRAPH_LAYERS) {
            if (layer.boundary === null) continue;
            expect(BOUNDARY_GLOSS[layer.boundary]).toMatch(/\S{3,}/);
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
    const shape = (groups: MarketShapeGroup[], unattributed = 0): MarketShape => ({
        boundary: "protocol-derived",
        groups: new Map(groups.map((g) => [g.key, g])),
        unattributedProcessCount: unattributed,
    });

    it("names a row only when the registry resolves its attribution key", () => {
        const rows = marketRows(shape([group({})]), (k) => (k === KEY_A ? "Equipment hire" : undefined));
        expect(rows[0].name).toBe("Equipment hire");
        expect(rows[0].nameResolved).toBe(true);

        const unnamed = marketRows(shape([group({})]), () => undefined);
        expect(unnamed[0].name).toBe(KEY_A);
        expect(unnamed[0].nameResolved).toBe(false);
    });

    it("carries volumes PER denomination and never sums across tokens", () => {
        const rows = marketRows(
            shape([
                group({
                    volumeByDenomination: new Map([
                        [TOKEN_B, { committed: 5n, settled: 5n }],
                        [TOKEN_A, { committed: 30n, settled: 10n }],
                    ]),
                }),
            ]),
            () => undefined,
        );
        expect(rows[0].volumes).toEqual([
            { token: TOKEN_A, committed: 30n, settled: 10n },
            { token: TOKEN_B, committed: 5n, settled: 5n },
        ]);
    });

    it("reports cadence as a median block gap, and absence with one process", () => {
        // gaps 10, 6, 14 → sorted 6, 10, 14 → median 10
        const many = marketRows(shape([group({ processCommitBlocks: [10, 20, 26, 40], processCount: 4 })]), () => undefined);
        expect(many[0].cadence).toEqual({ firstBlock: 10, lastBlock: 40, medianGapBlocks: 10 });

        const one = marketRows(shape([group({})]), () => undefined);
        expect(one[0].cadence.medianGapBlocks).toBeNull();
    });

    it("orders by first appearance on the chain, never by a count", () => {
        const rows = marketRows(
            shape([
                group({ key: KEY_B, processCount: 9, orderCount: 40, distinctPairCount: 30, processCommitBlocks: [20, 21, 22] }),
                group({ key: KEY_A, processCount: 1, processCommitBlocks: [10] }),
            ]),
            () => undefined,
        );
        expect(rows.map((r) => r.key)).toEqual([KEY_A, KEY_B]);
        // The count is still stated on the row it belongs to.
        expect(rows[1].processCount).toBe(9);

        // A tie on the block breaks on the key, whatever the counts and names.
        const tied = marketRows(
            shape([
                group({ key: KEY_B, processCount: 9 }),
                group({ key: KEY_A, processCount: 1 }),
            ]),
            (k) => (k === KEY_B ? "Aardvark hire" : "Zebra hire"),
        );
        expect(tied.map((r) => r.key)).toEqual([KEY_A, KEY_B]);
    });

    it("free-text filters over the row's own haystack", () => {
        const rows = marketRows(shape([group({})]), () => "Equipment hire");
        expect(filterRows(rows, "EQUIPMENT")).toHaveLength(1);
        expect(filterRows(rows, "nothing")).toHaveLength(0);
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
        expect(row.title).toBe("Assembly provenance");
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

    it("narrows to ONE market by what its processes attested, not by what its assembly composed", () => {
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
