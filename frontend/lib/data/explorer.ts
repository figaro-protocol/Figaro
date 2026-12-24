/**
 * The data explorer's pure read model — `/data/explore` reads the PUBLIC
 * GRAPHS the network emits and lets a human ask the canonical questions of
 * them, with an analyst's help where one is configured.
 *
 * The IA is `docs/DATA_LAYER.md` § "Truth boundaries": each
 * graph is rendered as its OWN semantic layer carrying its own truth boundary
 * (protocol-enforced / institution-declared / protocol-derived /
 * composition-derived), never one blended surface — so a reader never
 * conflates a Core guarantee with an institution's declaration.
 *
 * The LAYERS are the doc's canonical presentation grouping and are therefore a
 * fixed list here; everything INSIDE a layer is derived from the data. In
 * particular the graph CLASS is open: the overlay rows
 * are one per attestable clause family the corpus actually contains — a family
 * this codebase has never seen draws its own row, and a family whose spec will
 * not resolve renders fingerprint-only rather than being dropped or named.
 *
 * Everything here is pure: the projections are `@figaro-protocol/sdk/derive`'s
 * (`projectProcessGraph`, `projectResolutionGraph`, `extractOverlays`,
 * `projectValueFlow`, `marketShape`, `walletRecord`) and the I/O is
 * `lib/data/graphCorpus.ts`. This module only shapes rows, states absence, and
 * parses/serializes the URL query so every view is a permalink.
 */

import type { TruthBoundary, MarketShape, ChainShape, OverlayGraph, ProcessGraph, ValueFlowGraph, ValueFlowEdge, WalletRecord } from "@figaro-protocol/sdk/derive";
import { TRUTH_BOUNDARY_GLOSS } from "@figaro-protocol/sdk/derive";
import { OrderState, type Process, type ResolutionUniverse } from "@figaro-protocol/sdk";
import type { PartyRole } from "@/lib/core/walletProcessQueries";
import type { BreadcrumbItem } from "@/lib/shared/breadcrumb";
import { filterRows, pick, queryParam } from "@/lib/shared/urlQuery";
import { truncateHex } from "@/lib/shared/formatHex";
import { memberPictureUri } from "@/lib/registries/memberListing";
import type { ResolvedMemberBranding } from "@/lib/registries/memberBranding";
import { plural } from "@/lib/shared/utils";

export { filterRows };

// ── The query IS the state ──────────────────────────────────────────────────

/** The layers, in reading order. Internal — consumers iterate `GRAPH_LAYERS`
 *  (which carries each layer's label and boundary) rather than the bare
 *  vocabulary. */
const GRAPH_VIEWS = ["market", "overlays", "value-flow", "wallet", "trade"] as const;
export type GraphView = (typeof GRAPH_VIEWS)[number];

export interface DataExplorerQuery {
    /** Which graph layer is in focus. */
    view: GraphView;
    /** The wallet-data subject — ANY address, never only the reader's own
     *  (this surface is walletless: a spectator reads any wallet's public
     *  data, exactly as `/audit` reads any process). */
    wallet: string;
    /** Free text, matched case-insensitively against the active view's rows. */
    q: string;
}

/** Parse the URL query into explorer state. Unknown values fall back to
 *  defaults; nothing throws on a hand-typed link. */
export function parseDataExplorerQuery(params: URLSearchParams | Record<string, string | undefined>): DataExplorerQuery {
    return {
        view: pick(GRAPH_VIEWS, queryParam(params, "view"), "market"),
        wallet: queryParam(params, "wallet").trim(),
        q: queryParam(params, "q").trim(),
    };
}

/** Serialize state back to a query string, omitting empties so a permalink
 *  stays short (`?view=market` is the whole default state). */
export function serializeDataExplorerQuery(state: DataExplorerQuery): string {
    const p = new URLSearchParams();
    p.set("view", state.view);
    if (state.wallet) p.set("wallet", state.wallet);
    if (state.q) p.set("q", state.q);
    return p.toString();
}

// ── The layers, each with its truth boundary named ──────────────────────────

export interface GraphLayer {
    view: GraphView;
    label: string;
    /** The doc's own vocabulary — a layer PICKS a boundary, never coins one.
     *  `null` on the trade view, which renders no rows of its own: it hands
     *  off to `/audit/view`, whose data carries its own boundaries. */
    boundary: TruthBoundary | null;
    /** What the layer's rows are, and what its boundary does and does not
     *  guarantee about them. */
    statement: string;
}

export const GRAPH_LAYERS: readonly GraphLayer[] = [
    // An assembly attribution is a party's declaration; what stands behind it
    // is `TRUTH_BOUNDARY_GLOSS` (sdk/src/derive/truth.ts) and
    // docs/DATA_LAYER.md § "Truth boundaries".
    {
        view: "market",
        label: "Market shape",
        boundary: "protocol-derived",
        statement:
            "Per-assembly aggregates over the process graph. The underlying commits and resolutions are protocol-enforced; the grouping rides provenance the parties declared, so an assembly attribution is a declaration, not a FigaroCore guarantee. Processes whose provenance is not recoverable here are counted as unattributed, never binned under a fabricated key.",
    },
    // A decoded overlay field is the attester's representation; what stands
    // behind it is `TRUTH_BOUNDARY_GLOSS` (sdk/src/derive/truth.ts) and
    // docs/DATA_LAYER.md § "Truth boundaries".
    {
        view: "overlays",
        label: "Attestation overlays",
        boundary: "protocol-derived",
        statement:
            "One overlay per attestable clause family this corpus contains — a census, not a menu. The anchoring is on chain (timestamped attestations bound to merkle-committed agreements); the content behind each fingerprint lives off chain, so what a decoded field says is the attester's declaration. Referential integrity, never substantive accuracy.",
    },
    {
        view: "value-flow",
        label: "Value flow",
        boundary: "composition-derived",
        statement:
            "Denominations the data resolves in, plus the corridors between them. Resolution flow per denomination is protocol-enforced; a corridor between two denominations is read from a composed venue's OWN events and is true per that contract's rules, outside FigaroCore's guarantees.",
    },
    {
        view: "wallet",
        label: "Wallet data",
        boundary: "protocol-enforced",
        statement:
            "One wallet's public trading data: the processes it resolves as root buyer and the orders it stands either side of. Every row is a bonded commitment on chain.",
    },
    {
        view: "trade",
        label: "Trade story",
        boundary: null,
        statement:
            "One process, narrated from its own data. The full narration already exists at /audit/view — timeline, financials, clause evidence, signature verdicts — so this view hands off rather than telling the story twice.",
    },
];

export function graphLayer(view: GraphView): GraphLayer {
    return GRAPH_LAYERS.find((l) => l.view === view) ?? GRAPH_LAYERS[0];
}

/** The plain-words gloss of a truth boundary — the SDK's one home
 *  (`TRUTH_BOUNDARY_GLOSS`), re-exported under the explorer's own name so
 *  every layer heading and every analyst answer reads the same. */
export const BOUNDARY_GLOSS: Record<TruthBoundary, string> = TRUTH_BOUNDARY_GLOSS;

// ── Market shape ────────────────────────────────────────────────────────────

/** One denomination's totals inside a market row. Amounts in DIFFERENT
 *  denominations never sum — they are carried per token, always. */
export interface MarketVolume {
    token: string;
    committed: bigint;
    settled: bigint;
}

/** The spacing of a market's commits in CHAIN TIME (block numbers, never a
 *  wall clock). `medianGapBlocks` is null with fewer than two processes —
 *  absence of a cadence, not a cadence of zero. */
export interface MarketCadence {
    firstBlock: number | null;
    lastBlock: number | null;
    medianGapBlocks: number | null;
}

export interface MarketRow {
    /** The attribution key — the processDesignHash the parties declared. */
    key: string;
    /** The registered assembly's name when the registry resolves the key,
     *  else the key itself: an unresolved attribution is never given a name
     *  it does not have. */
    name: string;
    nameResolved: boolean;
    processCount: number;
    orderCount: number;
    distinctPairCount: number;
    volumes: MarketVolume[];
    cadence: MarketCadence;
    shapes: readonly ChainShape[];
    text: string;
}

/** The explorer's one neutral order: the block a row first appeared in on
 *  the chain, earliest first, a row with no block last. No count of use
 *  enters it, so no order placed later moves a row. Zero on a tie, which the
 *  caller breaks on the row's own key. */
function byFirstBlock(a: number | null, b: number | null): number {
    return (a ?? Infinity) === (b ?? Infinity) ? 0 : (a ?? Infinity) - (b ?? Infinity);
}

function medianGap(blocks: readonly number[]): number | null {
    if (blocks.length < 2) return null;
    const gaps: number[] = [];
    for (let i = 1; i < blocks.length; i++) gaps.push(blocks[i] - blocks[i - 1]);
    gaps.sort((a, b) => a - b);
    const mid = Math.floor(gaps.length / 2);
    return gaps.length % 2 === 1 ? gaps[mid] : Math.round((gaps[mid - 1] + gaps[mid]) / 2);
}

/**
 * Project the SDK's market-shape answer into display rows.
 *
 * `nameOf` resolves an attribution key to a registered assembly's name (the
 * the list of keys (process design kind) read the page already does); returning undefined leaves
 * the row named by its key alone.
 */
export function marketRows(shape: MarketShape, nameOf: (key: string) => string | undefined): MarketRow[] {
    const rows: MarketRow[] = [];
    for (const group of shape.groups.values()) {
        const name = nameOf(group.key);
        const volumes = [...group.volumeByDenomination.entries()]
            .map(([token, v]) => ({ token, committed: v.committed, settled: v.settled }))
            .sort((a, b) => a.token.localeCompare(b.token));
        const blocks = group.processCommitBlocks;
        rows.push({
            key: group.key,
            name: name ?? group.key,
            nameResolved: name !== undefined,
            processCount: group.processCount,
            orderCount: group.orderCount,
            distinctPairCount: group.distinctPairCount,
            volumes,
            cadence: {
                firstBlock: blocks[0] ?? null,
                lastBlock: blocks[blocks.length - 1] ?? null,
                medianGapBlocks: medianGap(blocks),
            },
            shapes: group.shapes,
            text: [name ?? "", group.key, ...volumes.map((v) => v.token)].join(" "),
        });
    }
    // No count orders the rows: a ranking by use is what a fake order buys.
    return rows.sort((a, b) => byFirstBlock(a.cadence.firstBlock, b.cadence.firstBlock) || a.key.localeCompare(b.key));
}

// ── The processes behind a market row ───────────────────────────────────────

/**
 * How many of a group's processes a row lists. A market's process count is
 * unbounded, so an uncapped list would grow without limit; the cap is STATED
 * in the UI ("12 of 40, most recent first") rather than hidden, exactly as
 * the substance-recovery cap is — a reader knows they are seeing a window.
 */
export const PROCESS_ROW_CAP = 12;

/** One process as the explorer lists it: the id a reader carries into the
 *  audit view, and the little the process graph knows about it. Every field
 *  is DERIVED from FigaroCore's own events — nothing here is stored. */
export interface ProcessRow {
    /** The bytes32 processId — the id `/audit/view?process=` takes. */
    processId: string;
    rootBuyer: string;
    currency: string;
    /** The accumulator at the process's last link. */
    runningTotal: bigint;
    orderCount: number;
    resolved: boolean;
    /** The block of the process's FIRST commit — CHAIN time, never a wall
     *  clock. Null when the graph holds the process with no orders. */
    firstBlock: number | null;
    /** The edges of the registered process design the process is linked to,
     *  between the design's entries, else null. They name no order. */
    designedEdges: DesignedEdges | null;
    text: string;
}

/** A registered process design's own edges: each entry, by the design's
 *  label, and the entries it follows. They are the design's, never what a
 *  process's parties signed, and no entry is matched to an order. */
export interface DesignedEdges {
    processDesignHash: string;
    entries: { id: string; follows: string[] }[];
}

/** processId (lowercased) → its linked design, as `GraphCorpus.designByProcess` holds it. */
type DesignByProcess = ReadonlyMap<string, DesignedEdges>;

function toProcessRow(process: Process, designByProcess?: DesignByProcess): ProcessRow {
    const orders = [...process.orders.values()];
    const blocks = orders.map((o) => o.blockNumber);
    return {
        processId: process.processId,
        rootBuyer: process.rootBuyer,
        currency: process.token,
        runningTotal: process.runningTotal,
        orderCount: orders.length,
        resolved: process.resolved,
        firstBlock: blocks.length > 0 ? Math.min(...blocks) : null,
        designedEdges: designByProcess?.get(process.processId.toLowerCase()) ?? null,
        text: [process.processId, process.rootBuyer, process.token].join(" "),
    };
}

/** Every process FigaroCore's own log carries, most recent first. The order
 *  is by FIRST-COMMIT BLOCK (chain time); ties break on the id so the list is
 *  stable across reads. */
export function processRows(graph: ProcessGraph, designByProcess?: DesignByProcess): ProcessRow[] {
    return [...graph.processes.values()]
        .map((process) => toProcessRow(process, designByProcess))
        .sort((a, b) => (b.firstBlock ?? -1) - (a.firstBlock ?? -1) || a.processId.localeCompare(b.processId));
}

/**
 * The processes ONE market claims — narrowed by the attribution an attested
 * provenance overlay declared, the same map the market layer counts with. Pass
 * `null` for `marketKey` to select the processes NO attestation claims: the
 * honest unattributed set, which is counted in `MarketShape` and would
 * otherwise be the one part of the data a reader cannot open.
 *
 * `attributionByProcess` maps a lowercased processId to its attribution key —
 * `overlaysForMarket`'s parameter, unchanged. `designByProcess` gives each row
 * the edges of the design it is linked to, where it has one.
 */
export function processRowsForMarket(
    graph: ProcessGraph,
    attributionByProcess: ReadonlyMap<string, string>,
    marketKey: string | null,
    designByProcess?: DesignByProcess,
): ProcessRow[] {
    const key = marketKey === null ? null : marketKey.toLowerCase();
    return processRows(graph, designByProcess).filter((row) => {
        const attributed = attributionByProcess.get(row.processId.toLowerCase());
        return key === null ? attributed === undefined : attributed === key;
    });
}

/** The href that carries a process into the audit view. ONE expression of the
 *  link, so the explorer and any other lister cannot drift from the route
 *  `/audit/view` actually reads (`?process=<processId>`, an open-world id in a
 *  query param read by `QueryParamPage`). */
export function processAuditHref(processId: string): string {
    return `/audit/view?process=${processId}`;
}

// ── Attestation overlays (the open graph class) ─────────────────────────────

export interface OverlayRow {
    /** What backs the row: the overlay graph's own truth boundary, carried
     *  from the SDK's projection, never chosen here. */
    boundary: TruthBoundary;
    /** The on-chain clause key — the opaque grouping key, present always. */
    clauseKey: string;
    /** The readable id, only when the family's spec resolved from the
     *  registry. Null = unresolved family: the key is all it has. */
    clauseId: string | null;
    /** The spec's own title when resolved, the agreement format's name for
     *  its provenance leaf, else the truncated key. */
    title: string;
    /** True when the family decodes: its spec resolved, or it is the
     *  agreement format's provenance leaf, which needs no spec. */
    specResolved: boolean;
    /** True for the agreement format's reserved provenance leaf — the SDK's
     *  `OverlayGraph.provenanceLeaf`, compared to the format constant. */
    provenanceLeaf: boolean;
    entryCount: number;
    decodedCount: number;
    processCount: number;
    attesterCount: number;
    universes: readonly ResolutionUniverse[];
    firstBlock: number | null;
    lastBlock: number | null;
    /** "decoded" — at least one entry's substance was recovered and decoded
     *  against its spec; "fingerprint-only" — the anchors are real and the
     *  substance is not here (withheld, private, erased, unresolvable spec,
     *  or simply not served). Absence, never fabrication. */
    posture: "decoded" | "fingerprint-only";
    text: string;
}

/** Project extracted overlays into rows — one per clause family the corpus
 *  contains, in the order each first appeared on the chain, never by a
 *  count. Nothing is filtered out: a family
 *  whose spec never resolved is a ROW, stating exactly that. */
export function overlayRows(graphs: readonly OverlayGraph[]): OverlayRow[] {
    const rows = graphs.map((g): OverlayRow => {
        const processes = new Set(g.entries.map((e) => e.processId.toLowerCase()));
        const attesters = new Set(g.entries.map((e) => e.attester.toLowerCase()));
        const decodedCount = g.entries.filter((e) => e.decoded !== null).length;
        const blocks = g.entries.map((e) => e.blockNumber);
        const clauseId = g.spec?.clauseId ?? null;
        return {
            boundary: g.boundary,
            clauseKey: g.clauseKey,
            clauseId,
            title: g.spec?.title ?? (g.provenanceLeaf ? "Assembly provenance" : truncateHex(g.clauseKey, { head: 10, tail: 0 })),
            specResolved: g.spec !== null || g.provenanceLeaf,
            provenanceLeaf: g.provenanceLeaf,
            entryCount: g.entries.length,
            decodedCount,
            processCount: processes.size,
            attesterCount: attesters.size,
            universes: [...new Set(g.entries.map((e) => e.universe))],
            firstBlock: blocks.length > 0 ? Math.min(...blocks) : null,
            lastBlock: blocks.length > 0 ? Math.max(...blocks) : null,
            posture: decodedCount > 0 ? "decoded" : "fingerprint-only",
            text: [g.clauseKey, clauseId ?? "", g.spec?.title ?? (g.provenanceLeaf ? "Assembly provenance" : ""), g.spec?.description ?? ""].join(" "),
        };
    });
    return rows.sort((a, b) => byFirstBlock(a.firstBlock, b.firstBlock) || a.clauseKey.localeCompare(b.clauseKey));
}

/**
 * The overlays a SINGLE market draws — the same census, narrowed to the
 * processes attributed to one composition. This is what "the clause families
 * in use here" means: it is read from what was actually attested under that
 * market's processes, never from the assembly's composed clause list (a
 * composed clause that nobody attested draws no overlay, and an attestation
 * of a family the assembly never named still draws one).
 *
 * `attributionByProcess` maps a lowercased processId to its attribution key.
 */
export function overlaysForMarket(
    graphs: readonly OverlayGraph[],
    attributionByProcess: ReadonlyMap<string, string>,
    marketKey: string,
): OverlayRow[] {
    const key = marketKey.toLowerCase();
    const narrowed: OverlayGraph[] = [];
    for (const graph of graphs) {
        const entries = graph.entries.filter(
            (e) => attributionByProcess.get(e.processId.toLowerCase()) === key,
        );
        if (entries.length > 0) narrowed.push({ ...graph, entries });
    }
    return overlayRows(narrowed);
}

// ── Value flow ──────────────────────────────────────────────────────────────

export interface DenominationRow {
    token: string;
    processCount: number;
    settledOrderCount: number;
    settledVolume: bigint;
    /** The token a designer PINNED as an assembly's denomination — a
     *  registered fact read off the assemblies, never a bundled token list. */
    pinned: boolean;
    text: string;
}

/** The denomination nodes, in the order of their token addresses: the graph
 *  holds no block for a node, and neither a count nor a volume orders them. */
export function denominationRows(graph: ValueFlowGraph): DenominationRow[] {
    return graph.nodes
        .map((n): DenominationRow => ({
            token: n.token,
            processCount: n.processCount,
            settledOrderCount: n.settledOrderCount,
            settledVolume: n.settledVolume,
            pinned: n.pinned,
            text: n.token,
        }))
        .sort((a, b) => a.token.toLowerCase().localeCompare(b.token.toLowerCase()));
}

/** The commit transactions whose funding legs a pass did not read: a
 *  receipt that could not be read, and a transaction in which a party's other
 *  token went to a contract that does not answer `permit2()` and `router()`.
 *  Unread, never "no swap". */
export interface FundingLegsUnread {
    receipts: number;
    transactions: number;
}

/**
 * Why this reader shows the corridors it shows. A swap leg is read from the
 * ERC-20 transfers in a commit transaction's receipt (`readFundingLegs`),
 * through the coordinator that transaction itself names; the coordinator
 * emits nothing of its own, and no list of coordinators is consulted. With no
 * leg read, the reader ran and found none; with legs read, each is an edge
 * between two denominations. What was not read is counted beside either.
 */
export type VenuePosture =
    | { state: "no-legs"; unread: FundingLegsUnread }
    | { state: "read"; legCount: number; unread: FundingLegsUnread };

export function venuePosture(edges: readonly ValueFlowEdge[], unread: FundingLegsUnread): VenuePosture {
    const legs = edges.filter(
        (e): e is Extract<ValueFlowEdge, { basis: "composition-derived" }> => e.basis === "composition-derived",
    );
    if (legs.length > 0) return { state: "read", legCount: legs.reduce((n, e) => n + e.legCount, 0), unread };
    return { state: "no-legs", unread };
}

/** The sentence a venue posture renders as — absence stated, never an empty
 *  table passed off as "no swaps happened", and what was not read counted. */
export function venuePostureNote(posture: VenuePosture): string {
    const head = posture.state === "read"
        ? `${plural(posture.legCount, "swap leg", "swap legs")} read from the transfers in the commit receipts, each through the swap coordinator its own transaction names — composition-derived: true per that contract's rules, outside FigaroCore's guarantees.`
        : "No commit receipt this site read carries a swap leg, so no value is shown moving between denominations.";
    const { receipts, transactions } = posture.unread;
    const notes = [
        transactions > 0
            ? `In ${plural(transactions, "commit transaction", "commit transactions")} a party's other token went to a contract that states no Permit2 and router, so those legs are unread here.`
            : null,
        receipts > 0 ? `${plural(receipts, "commit receipt was", "commit receipts were")} not read this pass, so their legs are unread here.` : null,
    ].filter((n): n is string => n !== null);
    return [head, ...notes].join(" ");
}

// ── Wallet data ─────────────────────────────────────────────────────────────

export interface WalletRecordSummary {
    wallet: string;
    processesAsRootBuyer: number;
    resolvedProcesses: number;
    ordersAsBuyer: number;
    ordersAsSeller: number;
    /** Denominations this wallet has traded in, deduped and sorted. */
    denominations: string[];
    /** True when the wallet appears nowhere in the data — an answer, not an
     *  error, and never a claim that the wallet did not trade (it may have
     *  traded on the batch path, or outside this reader's block range). */
    empty: boolean;
}

export function walletRecordSummary(record: WalletRecord): WalletRecordSummary {
    const denominations = new Set<string>();
    for (const order of [...record.ordersAsBuyer, ...record.ordersAsSeller]) {
        denominations.add(order.token.toLowerCase());
    }
    return {
        wallet: record.wallet,
        processesAsRootBuyer: record.processesAsRootBuyer.length,
        resolvedProcesses: record.processesAsRootBuyer.filter((p) => p.resolved).length,
        ordersAsBuyer: record.ordersAsBuyer.length,
        ordersAsSeller: record.ordersAsSeller.length,
        denominations: [...denominations].sort(),
        empty:
            record.processesAsRootBuyer.length === 0 &&
            record.ordersAsBuyer.length === 0 &&
            record.ordersAsSeller.length === 0,
    };
}

/** One order row of a wallet's data — the shape the table renders. */
export interface WalletOrderRow {
    orderHash: string;
    processId: string;
    side: PartyRole;
    counterparty: string;
    currency: string;
    payment: bigint;
    runningTotal: bigint;
    resolved: boolean;
    blockNumber: number;
    text: string;
}

/** Both sides of a wallet's order history in one block-ordered list. An order
 *  where the wallet is BOTH parties appears once per side — the data says
 *  what it says. */
export function walletOrderRows(record: WalletRecord): WalletOrderRow[] {
    const rows: WalletOrderRow[] = [];
    const push = (side: PartyRole, orders: WalletRecord["ordersAsBuyer"]) => {
        for (const o of orders) {
            rows.push({
                orderHash: o.orderHash,
                processId: o.processId,
                side,
                counterparty: side === "buyer" ? o.seller : o.buyer,
                currency: o.token,
                payment: o.payment,
                runningTotal: o.runningTotal,
                resolved: o.state === OrderState.Resolved,
                blockNumber: o.blockNumber,
                text: [o.orderHash, o.processId, o.buyer, o.seller, o.token].join(" "),
            });
        }
    };
    push("buyer", record.ordersAsBuyer);
    push("seller", record.ordersAsSeller);
    return rows.sort((a, b) => b.blockNumber - a.blockNumber || a.orderHash.localeCompare(b.orderHash));
}

/** The cover image a wallet's own member profile names, read through the
 *  member's branding (`fetchMemberBranding`), for the wallet layer's member
 *  row; null when the wallet has no profile, its profile names no cover, or
 *  the cover is no IPFS address (a raw http(s) locator is never fetched).
 *  No image stands in for a cover the member did not choose. */
export function memberCover(branding: ResolvedMemberBranding | null): { uri: string; alt: string } | null {
    const uri = memberPictureUri(branding?.branding.coverImageURI);
    if (!branding || !uri) return null;
    return { uri, alt: branding.branding.coverImageAlt ?? "" };
}

// ── Breadcrumb ──────────────────────────────────────────────────────────────

/** The trail a deep-linked arrival sees. "Evidence" is the door the data
 *  layer lives under, and `/data` is the explainer this tool belongs to. */
export function dataExplorerBreadcrumb(state: DataExplorerQuery): BreadcrumbItem[] {
    return [
        { label: "Evidence", href: "/data" },
        { label: graphLayer(state.view).label },
    ];
}
