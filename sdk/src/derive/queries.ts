/**
 * @figaro-protocol/sdk/derive — Canonical graph queries
 *
 * The graphs are the first-class objects; these are thin folds over them —
 * the explorer's canonical questions, answerable by anyone from public
 * events. Pure, no I/O.
 *
 * - Market-shape: per-process-design aggregates over the process graph. Process design
 *   attribution is CALLER-SUPPLIED (a provenance-overlay decode, or the
 *   structural process design fingerprint the withdraw gate uses) — the query never
 *   guesses, and an unattributed process is counted as such, never binned
 *   under a fabricated key. Chain shapes come from caller-supplied parent
 *   edges (each agreement's `follows`) via `depthsOverParents`. FigaroCore
 *   records the commit order and no edge, so without them no process takes a
 *   shape. A process holding an order whose edges the caller does not know
 *   takes no shape either, and is counted as such.
 * - Participation: which wallets took part in which processes, as buyer or
 *   as seller, read once (`participation`) and asked from either side: by
 *   market, the wallets of each (`participationByMarket`), and by wallet, the
 *   process designs and tokens it took part under (`participationOfWallet`).
 * - Process edges: a process's orders in commit order, and the edges its
 *   parties signed for each order whose agreement the caller holds and
 *   anchors to the order's `checkoutHash` (`processEdges`). No event carries
 *   an edge, and no design stands in for an unread agreement.
 * - Wallet-record: one wallet's public trading history — the processes it
 *   resolves as root buyer and the orders it holds either side of.
 *
 * Trade-story is deliberately NOT here: process-record narration is the audit
 * view's job on-site, and node-side it is `reconstruct()` + overlays
 * composed — no third rendering of the same walk.
 */

import type { Hex, Address, Process, Order } from "../types.js";
import { compareChainOrder, OrderState } from "../types.js";
import { depthsOverParents } from "../topology.js";
import { anchorAgreement } from "../anchored.js";
import { commitOrder, type ProcessGraph } from "./graphs.js";

// ── Market-shape ────────────────────────────────────────────────────────────

/** A distinct chain shape and how many processes take it. Depth/width are
 *  computed over caller-supplied parent edges, 0-rooted (a root order is
 *  depth 0 — the shipped UI convention); FigaroCore's own view (no parent
 *  edges supplied) is linear: depth == orderCount - 1, maxWidth == 1. */
export interface ChainShape {
    orderCount: number;
    depth: number;
    maxWidth: number;
    processCount: number;
}

/** Committed and resolved value totals in one denomination. Volumes are kept
 *  PER TOKEN — amounts in different denominations never sum. */
export interface DenominationVolume {
    committed: bigint;
    settled: bigint;
}

/** One process design's market aggregates. */
export interface MarketShapeGroup {
    /** The caller's attribution key (e.g. a registered processDesignHash). */
    key: string;
    processCount: number;
    orderCount: number;
    /** Distinct buyer→seller pairs across the group's orders. */
    distinctPairCount: number;
    /** Per-denomination value totals (map key: lowercased token address). */
    volumeByDenomination: Map<string, DenominationVolume>;
    /** Each process's first commit block, ascending — the cadence series
     *  (spacing in chain time; block numbers, never wall clocks). */
    processCommitBlocks: number[];
    /** Distinct chain shapes with per-shape process counts. */
    shapes: ChainShape[];
    /** Processes that take no shape: no parent edges were supplied, or at
     *  least one of the process's orders has edges the caller does not know
     *  (its agreement absent or unread, or carrying no topology leaf). */
    unshapedProcessCount: number;
}

/** The market-shape answer. Protocol-derived: the underlying events are
 *  protocol-enforced, but the per-process-design grouping rides provenance links
 *  whose semantic meaning is declared, not checked by FigaroCore. */
export interface MarketShape {
    boundary: "protocol-derived";
    groups: Map<string, MarketShapeGroup>;
    /** Processes the caller's attribution could not key — absence, surfaced. */
    unattributedProcessCount: number;
}

/** Depth and width of one process's chain over in-set parent edges —
 *  0-rooted via `depthsOverParents`. */
function chainShapeOf(
    orders: readonly Order[],
    followsOf: (orderHash: Hex) => readonly Hex[] | undefined,
): { orderCount: number; depth: number; maxWidth: number } | undefined {
    const ids = orders.map((o) => o.orderHash);
    const parents = new Map<string, string[]>();
    for (const id of ids) {
        const follows = followsOf(id);
        // Unknown edges are not "no edges": the process has no known shape.
        if (follows === undefined) return undefined;
        parents.set(id, [...follows]);
    }
    const depths = depthsOverParents(ids, (id) => parents.get(id) ?? []);
    let depth = 0;
    const widthAt = new Map<number, number>();
    for (const d of depths.values()) {
        depth = Math.max(depth, d);
        widthAt.set(d, (widthAt.get(d) ?? 0) + 1);
    }
    const maxWidth = [...widthAt.values()].reduce((max, w) => Math.max(max, w), 0);
    return { orderCount: orders.length, depth, maxWidth };
}

/**
 * Per-process-design market aggregates over the process graph.
 *
 * @param graph            the projected process graph
 * @param processDesignKeyOf    caller-supplied attribution: processId → process design
 *                         key, `undefined` when the process is unattributed
 * @param followsOf  caller-supplied parent edges from each
 *                         agreement's `follows`, `undefined` for an order whose
 *                         edges the caller does not know (its process then
 *                         takes no shape); omitted, no process takes a
 *                         shape, since FigaroCore records no edge
 */
export function marketShape(
    graph: ProcessGraph,
    processDesignKeyOf: (processId: Hex) => string | undefined,
    followsOf?: (orderHash: Hex) => readonly Hex[] | undefined,
): MarketShape {
    const groups = new Map<string, MarketShapeGroup>();
    // Per-group working state kept off the public shape.
    const pairsOf = new Map<string, Set<string>>();
    const shapesOf = new Map<string, Map<string, ChainShape>>();
    let unattributedProcessCount = 0;

    for (const process of graph.processes.values()) {
        const key = processDesignKeyOf(process.processId);
        if (key === undefined) {
            unattributedProcessCount += 1;
            continue;
        }
        let group = groups.get(key);
        if (!group) {
            group = {
                key,
                processCount: 0,
                orderCount: 0,
                distinctPairCount: 0,
                volumeByDenomination: new Map(),
                processCommitBlocks: [],
                shapes: [],
                unshapedProcessCount: 0,
            };
            groups.set(key, group);
            pairsOf.set(key, new Set());
            shapesOf.set(key, new Map());
        }

        const orders = [...process.orders.values()];
        group.processCount += 1;
        group.orderCount += orders.length;
        group.processCommitBlocks.push(
            orders.reduce((min, o) => Math.min(min, o.blockNumber), Number.POSITIVE_INFINITY),
        );

        const pairs = pairsOf.get(key)!;
        const token = process.token.toLowerCase();
        let volume = group.volumeByDenomination.get(token);
        if (!volume) {
            volume = { committed: 0n, settled: 0n };
            group.volumeByDenomination.set(token, volume);
        }
        for (const order of orders) {
            pairs.add(`${order.buyer.toLowerCase()}→${order.seller.toLowerCase()}`);
            volume.committed += order.payment;
            if (order.state === OrderState.Resolved) volume.settled += order.payment;
        }

        // FigaroCore fixes the commit order and no edge between orders: with
        // no edge read, the process takes no shape.
        const shape = followsOf ? chainShapeOf(orders, followsOf) : undefined;
        if (shape === undefined) {
            group.unshapedProcessCount += 1;
            continue;
        }
        const shapeKey = `${shape.orderCount}|${shape.depth}|${shape.maxWidth}`;
        const shapes = shapesOf.get(key)!;
        const existing = shapes.get(shapeKey);
        if (existing) existing.processCount += 1;
        else shapes.set(shapeKey, { ...shape, processCount: 1 });
    }

    for (const group of groups.values()) {
        group.distinctPairCount = pairsOf.get(group.key)!.size;
        group.processCommitBlocks.sort((a, b) => a - b);
        group.shapes = [...shapesOf.get(group.key)!.values()];
    }
    return { boundary: "protocol-derived", groups, unattributedProcessCount };
}

// ── Participation: one reading, asked by market or by wallet ────────────────

/** What a market is drawn by: a process design, a token, or the two
 *  together (`docs/LEXICON.md`, "market"). */
export const MARKET_GROUPINGS = ["design", "token", "design-token"] as const;
export type MarketGrouping = (typeof MARKET_GROUPINGS)[number];

/** What one market's key is made of: the process design its processes are
 *  attributed to, the token they are in, or both. */
export interface MarketKeyParts {
    /** The processDesignHash (lowercased), or null where the market is drawn by token alone. */
    design: string | null;
    /** The token address (lowercased), or null where the market is drawn by process design alone. */
    token: string | null;
}

/** One process as the participation reading holds it: its token, the process
 *  design the caller attributes it to, and the two wallets of each order. */
export interface ProcessParticipation {
    /** The processId, lowercased. */
    processId: string;
    /** The caller's attribution (lowercased), undefined for an unattributed process. */
    design: string | undefined;
    /** The token the process's commitments carry, lowercased. */
    token: string;
    /** Each order's two wallets, lowercased, in the graph's order. */
    orders: readonly { buyer: string; seller: string }[];
}

/**
 * Who took part in what, read once from the process graph. Protocol-derived:
 * the orders and each process's token are protocol-enforced, and the process
 * design of a process is the caller's attribution, which FigaroCore does not
 * check. A reading of the orders the graph holds: a wallet or a process
 * absent from it was not read, which is not the same as taking no part.
 */
export interface Participation {
    boundary: "protocol-derived";
    processes: readonly ProcessParticipation[];
}

/** Who took part in one market, read from its orders: the wallets that
 *  stood as buyer or as seller of one, and the process designs its processes
 *  are attributed to. Each list is lowercased, distinct and in address or
 *  hash order: a census of participation, never a ranking, a credential or a
 *  membership. */
export interface MarketParticipation {
    buyers: string[];
    sellers: string[];
    /** Every wallet on either side, each once. */
    wallets: string[];
    designs: string[];
}

/** The participation reading asked by market, under one grouping. */
export interface ParticipationByMarket {
    grouping: MarketGrouping;
    /** processId (lowercased) → the key of the market it stands in. A
     *  process absent from this map stands in none: it is unattributed, and
     *  the grouping needs its process design. */
    keyByProcess: Map<string, string>;
    /** Market key → what the key is made of. */
    parts: Map<string, MarketKeyParts>;
    /** Market key → who took part in it, as the order events name them. */
    participation: Map<string, MarketParticipation>;
}

/** How often one wallet took part: the processes it stood in on either side
 *  of at least one order, and its orders on each side. Counts of what was
 *  read, and no measure of the wallet. */
export interface ParticipationCounts {
    processCount: number;
    ordersAsBuyer: number;
    ordersAsSeller: number;
}

/** One process design a wallet took part under, and the tokens of those processes. */
export interface WalletDesignParticipation extends ParticipationCounts {
    /** The processDesignHash, lowercased. */
    design: string;
    /** The tokens of the wallet's processes under this design, lowercased, in address order. */
    tokens: string[];
}

/** One token a wallet took part in, and the process designs of those processes. */
export interface WalletTokenParticipation extends ParticipationCounts {
    /** The token address, lowercased. */
    token: string;
    /** The process designs of the wallet's processes in this token, lowercased, in hash order. */
    designs: string[];
    /** How many of those processes are unattributed: counted here, and under no process design. */
    unattributedProcessCount: number;
}

/** The participation reading asked by wallet. Each list is in hash or
 *  address order, never by a count. */
export interface WalletParticipation {
    boundary: "protocol-derived";
    /** The wallet asked about, lowercased. */
    wallet: string;
    designs: WalletDesignParticipation[];
    tokens: WalletTokenParticipation[];
    /** The wallet's processes whose process design is not known: counted
     *  under their tokens and under no made-up process design. */
    unattributed: ParticipationCounts;
}

/**
 * Read who took part in each process of a graph.
 *
 * @param graph     the projected process graph
 * @param designOf  caller-supplied attribution: processId → process design
 *                  hash, `undefined` when the process is unattributed
 */
export function participation(graph: ProcessGraph, designOf: (processId: Hex) => string | undefined): Participation {
    const processes: ProcessParticipation[] = [];
    for (const process of graph.processes.values()) {
        processes.push({
            processId: process.processId.toLowerCase(),
            design: designOf(process.processId)?.toLowerCase(),
            token: process.token.toLowerCase(),
            orders: [...process.orders.values()].map((o) => ({ buyer: o.buyer.toLowerCase(), seller: o.seller.toLowerCase() })),
        });
    }
    return { boundary: "protocol-derived", processes };
}

/** The key of the market a process stands in under one grouping; undefined
 *  where the grouping needs a process design and the process has none. */
function marketKeyOf(grouping: MarketGrouping, design: string | undefined, token: string): { key: string; parts: MarketKeyParts } | undefined {
    if (grouping === "token") return { key: token, parts: { design: null, token } };
    if (design === undefined) return undefined;
    return grouping === "design"
        ? { key: design, parts: { design, token: null } }
        : { key: `${design}:${token}`, parts: { design, token } };
}

/**
 * The reading asked by market: each process's market key under `grouping`,
 * and the wallets and process designs of each market. The grouping changes
 * the key a process is given and nothing else, so the same key map counts a
 * market (`marketShape`'s `processDesignKeyOf`) and narrows its processes.
 */
export function participationByMarket(reading: Participation, grouping: MarketGrouping): ParticipationByMarket {
    const keyByProcess = new Map<string, string>();
    const parts = new Map<string, MarketKeyParts>();
    const taking = new Map<string, { buyers: Set<string>; sellers: Set<string>; designs: Set<string> }>();
    for (const process of reading.processes) {
        const drawn = marketKeyOf(grouping, process.design, process.token);
        if (!drawn) continue;
        keyByProcess.set(process.processId, drawn.key);
        parts.set(drawn.key, drawn.parts);
        const part = taking.get(drawn.key) ?? { buyers: new Set(), sellers: new Set(), designs: new Set() };
        taking.set(drawn.key, part);
        if (process.design !== undefined) part.designs.add(process.design);
        for (const order of process.orders) {
            part.buyers.add(order.buyer);
            part.sellers.add(order.seller);
        }
    }
    const byMarket = new Map<string, MarketParticipation>();
    for (const [key, part] of taking) {
        byMarket.set(key, {
            buyers: [...part.buyers].sort(),
            sellers: [...part.sellers].sort(),
            wallets: [...new Set([...part.buyers, ...part.sellers])].sort(),
            designs: [...part.designs].sort(),
        });
    }
    return { grouping, keyByProcess, parts, participation: byMarket };
}

/**
 * The reading asked by wallet: the process designs and the tokens of the
 * processes `wallet` took part in, as buyer or as seller of an order, with
 * how often on each side. An order the wallet stands on both sides of counts
 * once on each. Empty lists are the answer for a wallet the graph holds no
 * order of: it took part in nothing that was read.
 */
export function participationOfWallet(reading: Participation, wallet: Address | string): WalletParticipation {
    const lc = wallet.toLowerCase();
    const designs = new Map<string, WalletDesignParticipation>();
    const tokens = new Map<string, WalletTokenParticipation>();
    const unattributed: ParticipationCounts = { processCount: 0, ordersAsBuyer: 0, ordersAsSeller: 0 };
    const count = (into: ParticipationCounts, asBuyer: number, asSeller: number) => {
        into.processCount += 1;
        into.ordersAsBuyer += asBuyer;
        into.ordersAsSeller += asSeller;
    };
    for (const process of reading.processes) {
        const asBuyer = process.orders.filter((o) => o.buyer === lc).length;
        const asSeller = process.orders.filter((o) => o.seller === lc).length;
        if (asBuyer + asSeller === 0) continue;

        const token = tokens.get(process.token)
            ?? { token: process.token, designs: [], unattributedProcessCount: 0, processCount: 0, ordersAsBuyer: 0, ordersAsSeller: 0 };
        tokens.set(process.token, token);
        count(token, asBuyer, asSeller);

        if (process.design === undefined) {
            token.unattributedProcessCount += 1;
            count(unattributed, asBuyer, asSeller);
            continue;
        }
        if (!token.designs.includes(process.design)) token.designs.push(process.design);
        const design = designs.get(process.design)
            ?? { design: process.design, tokens: [], processCount: 0, ordersAsBuyer: 0, ordersAsSeller: 0 };
        designs.set(process.design, design);
        count(design, asBuyer, asSeller);
        if (!design.tokens.includes(process.token)) design.tokens.push(process.token);
    }
    for (const d of designs.values()) d.tokens.sort();
    for (const t of tokens.values()) t.designs.sort();
    return {
        boundary: "protocol-derived",
        wallet: lc,
        designs: [...designs.values()].sort((a, b) => a.design.localeCompare(b.design)),
        tokens: [...tokens.values()].sort((a, b) => a.token.localeCompare(b.token)),
        unattributed,
    };
}

// ── Process edges: what the parties signed, as far as the caller read it ────

/**
 * A process's orders and the edges between them its parties signed.
 *
 * `orders` is FigaroCore's own fact: the order in which the commits landed,
 * read from the running total each one carried (`commitOrder`). It says which
 * commit came before which, and never that one order follows another:
 * FigaroCore fixes no order among sibling orders.
 *
 * `follows` holds an order's edges only where the caller held its agreement,
 * the agreement's leaves hash to the order's `checkoutHash`
 * (`anchorAgreement`), and the agreement carries its topology leaf
 * (`Agreement.follows`). Every other order is absent: its edges are unknown,
 * never "follows nothing". Protocol-derived: the commits are
 * protocol-enforced, and the edges are content the commitment binds.
 */
export interface ProcessEdges {
    boundary: "protocol-derived";
    /** The process's order hashes in the order they were committed. */
    orders: readonly Hex[];
    /** Order hash → the order hashes its signed topology leaf names, for each
     *  order whose agreement was held and anchored; absent for every other. */
    follows: ReadonlyMap<Hex, readonly Hex[]>;
}

/**
 * The edges one order's parties signed, read from the agreement document the
 * caller holds for it: the order hashes its topology leaf names, `[]` for an
 * order that follows none. Undefined when the caller holds no document, the
 * document's leaves do not hash to the order's `checkoutHash`
 * (`anchorAgreement`), or the agreement carries no topology leaf: the edges
 * are unknown, never "follows nothing". The one read of a committed order's
 * edges: `processEdges` reads every order of a graph through it.
 */
export function signedFollows(order: { checkoutHash: Hex | string }, held: unknown): readonly Hex[] | undefined {
    const agreement = held === undefined || held === null ? null : anchorAgreement(held, order.checkoutHash);
    return agreement?.follows === undefined ? undefined : [...agreement.follows];
}

/**
 * Every process's orders in commit order, with the edges each order's
 * parties signed where the caller holds the agreement. `agreementOf` returns
 * the agreement document the caller holds for an order, or undefined. Each
 * document is checked here against the order's own `checkoutHash`, so a
 * document for another order, or one whose content was altered, yields no
 * edge. No design and no commit position stands in for an unread agreement.
 */
export function processEdges(
    graph: ProcessGraph,
    agreementOf: (order: Order) => unknown,
): Map<Hex, ProcessEdges> {
    const out = new Map<Hex, ProcessEdges>();
    for (const process of graph.processes.values()) {
        const orders = commitOrder(process);
        const follows = new Map<Hex, readonly Hex[]>();
        for (const order of orders) {
            const signed = signedFollows(order, agreementOf(order));
            if (signed !== undefined) follows.set(order.orderHash, signed);
        }
        out.set(process.processId, { boundary: "protocol-derived", orders: orders.map((o) => o.orderHash), follows });
    }
    return out;
}

/** The `followsOf` `marketShape` takes, read from `processEdges`. */
export function followsOfEdges(edges: ReadonlyMap<Hex, ProcessEdges>): (orderHash: Hex) => readonly Hex[] | undefined {
    const byOrder = new Map<string, readonly Hex[]>();
    for (const e of edges.values()) for (const [order, follows] of e.follows) byOrder.set(order.toLowerCase(), follows);
    return (orderHash) => byOrder.get(orderHash.toLowerCase());
}

// ── Wallet-record ───────────────────────────────────────────────────────────

/** One wallet's public history, straight off the process graph. Reuses the
 *  graph's own `Process`/`Order` shapes — resolution outcomes ride along. */
export interface WalletRecord {
    boundary: "protocol-enforced";
    wallet: Address;
    /** Processes this wallet resolves (FigaroCore star shape: the one resolver). */
    processesAsRootBuyer: Process[];
    /** Orders this wallet is the per-order buyer of (root and sub-orders). */
    ordersAsBuyer: Order[];
    /** Orders this wallet added value on. */
    ordersAsSeller: Order[];
}

/**
 * A wallet's public trading record: the process graph filtered by
 * buyer/seller address. Resolved-empty arrays are the answer for a wallet
 * with no history — absence, never an error.
 */
export function walletRecord(graph: ProcessGraph, wallet: Address): WalletRecord {
    const lc = wallet.toLowerCase();
    const processesAsRootBuyer = graph.topology.getProcessesByBuyer(wallet);
    const ordersAsBuyer: Order[] = [];
    for (const process of graph.processes.values()) {
        for (const order of process.orders.values()) {
            if (order.buyer.toLowerCase() === lc) ordersAsBuyer.push(order);
        }
    }
    ordersAsBuyer.sort(compareChainOrder);
    const ordersAsSeller = graph.topology.getOrdersBySeller(wallet).sort(compareChainOrder);
    return { boundary: "protocol-enforced", wallet, processesAsRootBuyer, ordersAsBuyer, ordersAsSeller };
}
