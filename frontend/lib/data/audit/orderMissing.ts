/**
 * What one order's evidence lacks for want of a read, worded once for the
 * audit page and the evidence file: an agreement that was not loaded, and
 * attestations whose read failed. What a loaded part cannot hold is named by
 * its own extractor (`extractClauseData`, `extractProcessLogs`).
 */

import type { Unread } from "@figaro-protocol/sdk/derive";
import type { Order } from "@/lib/core/store";

export function orderReadsMissing(
    order: Pick<Order, "orderHash" | "checkoutHash">,
    unread: { agreement: boolean; attestations: boolean },
): Unread[] {
    const { orderHash, checkoutHash } = order;
    const parts: Unread[] = [];
    if (unread.agreement) {
        parts.push({
            part: `Agreement and clauses of order ${orderHash}`,
            orderHash,
            reason: checkoutHash
                ? `the agreement under checkoutHash ${checkoutHash} was not loaded`
                : "the order carries no checkoutHash, so no agreement was looked up",
        });
    }
    if (unread.attestations) {
        parts.push({
            part: `Attestations of order ${orderHash}`,
            orderHash,
            reason: "the read of its attestations failed, so none are listed; the order may have attestations",
        });
    }
    return parts;
}
