/**
 * committedOrders — whether the chain already holds a signed commitment's
 * order. The pending views (`useIsUncommitted`) and the check before a bond
 * approval (`orderCommitmentFlow.ts`) both ask it here. What a failed read of
 * the chain means is each caller's own: these two functions read nothing.
 */
import type { Commitment, CoreEvents } from "@figaro-protocol/sdk";
import { commitmentOrderHashes } from "@/lib/core/signedCommitment";

/** The order hashes `events` commits, in lower case. */
export function committedHashes(events: Pick<CoreEvents, "orderCommitted">): Set<string> {
    return new Set(events.orderCommitted.map((e) => e.orderHash.toLowerCase()));
}

/** Whether `committed` holds the order of `commitment` under any order
 *  emitter's domain: a root order's id differs between FigaroCore's and each
 *  batch verifier's. Throws when its order hash cannot be computed. */
export function isCommitted(committed: ReadonlySet<string>, commitment: Commitment, chainId: number): boolean {
    return commitmentOrderHashes(commitment, chainId).some((h) => committed.has(h.toLowerCase()));
}
