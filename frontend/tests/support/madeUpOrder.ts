/**
 * The one made-up order the unit tests read: an active root order of one unit
 * between two made-up parties, as the event fold builds it. It goes through
 * the store's own `orderFromSdk`, so its bonds are the SDK's figures for its
 * payment and running total. A test names what it looks at in `over`; a member
 * named there wins over the fold's, and one named `undefined` is left out (an
 * order with no token, say).
 *
 *     import { madeUpOrder } from "../support/madeUpOrder";
 */
import type { Order as SdkOrder } from "@figaro-protocol/sdk";
import { OrderState, orderFromSdk, type Order } from "@/lib/core/store";

export function madeUpOrder(over: Partial<Order> = {}): Order {
    const order: Order = {
        ...orderFromSdk({
            orderHash: `0x${"cd".repeat(32)}`,
            processId: `0x${"ab".repeat(32)}`,
            buyer: "0x1111111111111111111111111111111111111111",
            seller: "0x2222222222222222222222222222222222222222",
            token: `0x${"33".repeat(20)}`,
            payment: 1n,
            runningTotal: 1n,
            checkoutHash: `0x${"cd".repeat(32)}`,
            salt: 1n,
            commitDeadline: 2_000_000_000n,
            state: OrderState.Active,
            ...over,
        } as unknown as SdkOrder),
        ...over,
    };
    for (const key of Object.keys(order) as (keyof Order)[]) {
        if (order[key] === undefined) delete (order as Partial<Order>)[key];
    }
    return order;
}
