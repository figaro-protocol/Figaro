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
import { Topology, type Order as SdkOrder } from "@figaro-protocol/sdk";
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

/** The orders of `processId` in a chain's events, folded as the page folds
 *  them (the SDK's `Topology`, projected by `orderFromSdk`). */
export function ordersFromEvents(
    events: Parameters<Topology["applyEvents"]>[0],
    processId: string,
    path?: Parameters<Topology["applyEvents"]>[1],
): Order[] {
    const topology = new Topology();
    topology.applyEvents(events, path);
    const process = topology.getProcess(processId as Parameters<Topology["getProcess"]>[0]);
    return process ? [...process.orders.values()].map(orderFromSdk) : [];
}

/** A maker of orders with no amounts in `token`, for a document reader's test,
 *  which names the order's hash, its seller and whatever else it reads. */
export const bareOrder = (token: Order["token"]) => (over: Partial<Order> & Pick<Order, "orderHash" | "seller">): Order => ({
    processId: "0xPROC", buyer: "0xBUYER", token,
    runningTotal: 0n, payment: 0n, state: OrderState.Active,
    sellerBond: 0n, buyerBond: 0n, salt: 0n, commitDeadline: 0n, ...over,
});
