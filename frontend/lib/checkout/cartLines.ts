/** The cart's lines of one seller: the cart holds lines of many, and a
 *  seller's pages and checkout read their own. `seller` is the lower-cased
 *  address the lines are kept under. */
export function linesOfSeller<Line extends { sellerId: string }>(lines: readonly Line[], seller: string): Line[] {
    return lines.filter((line) => line.sellerId === seller);
}
