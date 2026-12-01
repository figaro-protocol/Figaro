/**
 * planUsageRecords — which usage writes the buyer's app sends after a resolve,
 * planned BEFORE the buyer is asked to resolve so the confirm can say how many.
 *
 * Pure: the chain fact arrives as the `UsageClaimContext`
 * (`fetchUsageClaimContext` — the counter's provenance leaf key), and the
 * claims come from the SDK's `buildProcessUsageClaims`, the same builder the
 * headless `recordProcessUsage` and the batch path use. A resolved process
 * counts for the one process design its first order names, one count for each
 * seller, and the counter counts each seller of it once (`AlreadyCounted`), so
 * the plan is:
 *
 *  - ONE `UsageCounter.recordUse` write for each seller of the process. The
 *    process's first order (signed `processId` zero) goes first: its write
 *    carries the provenance leaf's two keys and its proof under the signed
 *    `checkoutHash`, and attributes the process. Every other seller's write
 *    goes through that seller's first order with a zero process design and
 *    no proof, and is counted under the stored attribution;
 *  - an order whose claim does not build (a malformed provenance, a counter
 *    whose provenance leaf is not the format's) plans nothing and is said in
 *    `problems`.
 *
 * The plan is what the counter would accept from what the agreements alone
 * say; the stake and seasoning gates and a seller another caller counted
 * meanwhile are checked per write by simulation at send time
 * (`useUsageRecorder`).
 */
import {
    buildProcessUsageClaims,
    recordUseArgs,
    type Agreement,
    type Commitment,
    type UsageClaimContext,
} from "@figaro-protocol/sdk";
import { isBytes32Hex } from "@/lib/shared/evm";
import type { UsageWrite } from "@/lib/rewards/useUsageRecorder";

/** One resolved order's inputs: the SIGNED commitment the counter re-hashes,
 *  its hydrated agreement and the counter's fact. */
export interface UsagePlanEntry {
    orderHash: string;
    commitment: Commitment;
    agreement: Agreement;
    context: UsageClaimContext;
}

export type PlannedUsageWrite = UsageWrite & { orderHash: string };

interface UsagePlan {
    writes: PlannedUsageWrite[];
    /** Problems that cost a write, said loudly by the caller (a committed
     *  provenance that is not two bytes32 keys kills its order's write). */
    problems: string[];
}

export function planUsageRecords(entries: readonly UsagePlanEntry[]): UsagePlan {
    const problems: string[] = [];
    const wellFormed = entries.filter(({ orderHash, agreement }) => {
        const provenance = agreement.provenance as unknown;
        if (provenance !== undefined && (
            provenance === null || typeof provenance !== "object"
            || !isBytes32Hex((provenance as { agreementHash?: unknown }).agreementHash)
            || !isBytes32Hex((provenance as { processDesignHash?: unknown }).processDesignHash))) {
            problems.push(`order ${orderHash}: provenance present but malformed: ${JSON.stringify(provenance)}`);
            return false;
        }
        return true;
    });
    const claims = buildProcessUsageClaims(wellFormed, ({ orderHash }, reason) => problems.push(`order ${orderHash}: ${reason}`));
    const writes = claims.map(({ order: { orderHash, commitment }, claim }): PlannedUsageWrite => {
        const [order, agreementHash, processDesignHash, proof] = recordUseArgs(commitment, claim);
        return { orderHash, order, agreementHash, processDesignHash, proof };
    });
    return { writes, problems };
}
