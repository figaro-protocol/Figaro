import type { Order } from "@/lib/core/store";

/** The checkout hash of each order that carries one: the agreements the audit
 *  page's sections read. */
export function orderCheckoutHashes(orders: readonly Order[]): string[] {
    return orders.map((o) => o.checkoutHash).filter((h): h is string => Boolean(h));
}
