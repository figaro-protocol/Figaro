/**
 * A priced line's signed unit price (`pricedLineItems`, `AgreementReview.tsx`)
 * as an amount in the token's smallest unit, or null when the signed text is
 * not a whole number (a line whose price could not be read carries "?"). A
 * surface shows the amount as a figure, and the signed text itself otherwise.
 * In a file of its own: tests stand in for the whole `AgreementReview` module.
 */
export function unitPriceAmount(unitPrice: string): bigint | null {
    return /^\d+$/.test(unitPrice) ? BigInt(unitPrice) : null;
}

/** The unit price as a surface prints it: `figure` of the amount, or the signed text when it is no amount. */
export function unitPriceFigure(unitPrice: string, figure: (amount: bigint) => string): string {
    const amount = unitPriceAmount(unitPrice);
    return amount !== null ? figure(amount) : unitPrice;
}
