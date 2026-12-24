/**
 * The graph corpus the network answers when nothing was committed, attested
 * or resolved: the two graphs as the SDK projects them over no events, each
 * with the topology a real graph carries. `over` names what a test adds.
 */
import { projectProcessGraph, projectResolutionGraph } from "@figaro-protocol/sdk/derive";
import type { GraphCorpus } from "@/lib/data/graphCorpus";
import { CHAIN_ID } from "./parties";

const NO_EVENTS = { orderCommitted: [], orderResolved: [], processResolved: [] };

export function emptyCorpus(over: Partial<GraphCorpus> = {}): GraphCorpus {
    return {
        chainId: CHAIN_ID,
        process: projectProcessGraph(NO_EVENTS),
        resolution: projectResolutionGraph(NO_EVENTS),
        overlays: [],
        valueFlow: { boundary: "composition-derived", nodes: [], edges: [] },
        market: { boundary: "protocol-derived", groups: new Map(), unattributedProcessCount: 0 },
        substance: { attempted: 0, recovered: 0, total: 0 },
        tokenMeta: new Map(),
        fundingUnread: { receipts: 0, transactions: 0 },
        assemblyNames: new Map(),
        attributionByProcess: new Map(),
        contestedProcesses: new Set(),
        ...over,
    } as unknown as GraphCorpus;
}
