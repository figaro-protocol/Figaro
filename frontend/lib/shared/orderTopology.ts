/**
 * orderTopology.ts — draft-edge topology reads for the canvas tier.
 *
 * Topology is organizational (UI reconstruction + seller coordination) and
 * independent of bonding, which is ALWAYS linear and on-chain. The generic
 * topological sort lives in `@figaro-protocol/sdk` (`topologicalOrder`) — the ONE home
 * the process design walk, the sub-order plan, and the depth derivation below all
 * order by. Reading a COMMITTED order's edges out of its agreement's
 * topology leaf (`Agreement.follows`) is a runtime concern and lives in
 * `lib/semantic/processTopology.ts`.
 */

import { depthsOverParents } from "@figaro-protocol/sdk";

/** Topology read from first-class draft edges: order id → parent order ids.
 *  A designer draft ALWAYS carries its edges directly on the order
 *  (`follows` — the canvas is the origin of each process design entry's
 *  `follows`, pre-commit), so draft topology never touches an agreement. */
export function draftOrderTopology(
    orders: readonly { orderHash: string; follows?: string[] }[],
): Map<string, string[]> {
    return new Map(orders.map((o) => [o.orderHash, o.follows ?? []]));
}

/** Depth per order id — root = 0, child = max(parent depths) + 1. The math
 *  is the SDK's `depthsOverParents` (the same 0-rooted convention). */
export function deriveOrderDepths(
    orders: readonly { orderHash: string }[],
    topology: Map<string, string[]>,
): Map<string, number> {
    return depthsOverParents(
        orders.map((o) => o.orderHash),
        (id) => topology.get(id) ?? [],
    );
}
