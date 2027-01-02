/**
 * A process timeline that holds nothing: no event, no participant, nothing
 * resolved. `over` names the process, the deployment it was read from and
 * whatever else a test looks at.
 */
import type { ProcessTimeline } from "@/lib/data/audit/processTimeline";

export function emptyTimeline(over: Partial<ProcessTimeline>): ProcessTimeline {
    return {
        coordinatorAddress: null,
        batchVerifierAddress: null,
        scannedFromBlock: 0n,
        generatedAt: "2000-01-01T00:00:00.000Z",
        events: [],
        orderFees: new Map(),
        participants: [],
        missing: [],
        summary: { orderCount: 0, resolvedCount: 0, totalPayment: "0", totalSellerPayout: "0", totalBuyerPayout: "0" },
        ...over,
    } as unknown as ProcessTimeline;
}
