/** The checkout hash of each order that carries one, in the orders' own order:
 *  the agreements to read for them. */
export function orderCheckoutHashes(orders: readonly { checkoutHash?: string | null }[]): string[] {
    return orders.map((o) => o.checkoutHash).filter((h): h is string => Boolean(h));
}
