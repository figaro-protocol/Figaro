/**
 * The one drawn design the unit tests share: orders made by the canvas's own
 * builders (`@/lib/designer/syntheticProcess`), and the `DesignSnapshot` the
 * canvas saves of them.
 *
 *     const drawn = drawCanvas();            // the root and one sub-order
 *     const snapshot = snapshotOf(drawn, {
 *         slug: "process-design-draft-review",
 *         clausesByOrderId: { [drawn.orders[0].orderHash]: { [clause]: {} } },
 *     });
 *
 * `drawCanvas(1)` draws the root alone. `snapshotOf` takes the session's
 * process id and counters and the drawn orders, dates the snapshot 1, and
 * lets a test state every other member (its slug, its name, what it
 * composes). One drawing can be wrapped more than once.
 *
 * It imports the real builders and registers no stand-in: import it at the
 * top of a test, never from a `vi.mock` factory of those modules.
 */
import type { Order } from "@/lib/core/store";
import type { DesignSnapshot } from "@/lib/designer/syntheticDesignStore";
import {
    createSyntheticRootOrder,
    createSyntheticSubOrder,
    startSyntheticSession,
    type SyntheticProcessSession,
} from "@/lib/designer/syntheticProcess";

export interface DrawnCanvas {
    session: SyntheticProcessSession;
    processId: string;
    /** The root order, then the sub-order when one was drawn. */
    orders: Order[];
}

/** A canvas session as the designer draws it: the root order, and with
 *  `orders` 2 (the default) one sub-order that follows it. */
export function drawCanvas(orders: 1 | 2 = 2): DrawnCanvas {
    const session = startSyntheticSession();
    const root = createSyntheticRootOrder(session);
    const drawn = orders === 2 ? [root.order, createSyntheticSubOrder(session, root.order).order] : [root.order];
    return { session, processId: session.processId, orders: drawn };
}

/** The snapshot the canvas saves of drawn orders, with `over` for the
 *  members a test states. */
export function snapshotOf(drawn: DrawnCanvas, over: Partial<DesignSnapshot> = {}): DesignSnapshot {
    return {
        slug: "process-design-draft-drawn",
        name: "Drawn design",
        processId: drawn.processId,
        nextOrderIndex: drawn.session.nextOrderIndex,
        nextSellerIndex: drawn.session.nextSellerIndex,
        orders: drawn.orders,
        createdAt: 1,
        updatedAt: 1,
        ...over,
    };
}
