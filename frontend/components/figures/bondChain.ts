import { calculateBonds, calculateResolution } from "@figaro-protocol/sdk";

/** A figure's payments are illustrative numbers and the SDK's arithmetic is
 *  over base units, so a figure is counted in millionths of its unit. */
const UNIT = 1_000_000;
const units = (n: number) => BigInt(Math.round(n * UNIT));
const figure = (n: bigint) => Number(n) / UNIT;

/** Each leg of a chain in commit order, with the value the process holds
 *  before it and through it, and the bonds and payouts the SDK computes. */
export function bondChain<Leg extends { payment: number }>(legs: readonly Leg[]) {
    let running = 0n;
    return legs.map((leg) => {
        const prior = running;
        const payment = units(leg.payment);
        running += payment;
        const { sellerBond, buyerBond } = calculateBonds(running, payment);
        const { sellerPayout, buyerPayout } = calculateResolution(payment, sellerBond, buyerBond);
        return {
            ...leg,
            priorCumulative: figure(prior),
            cumulative: figure(running),
            sellerBond: figure(sellerBond),
            buyerBond: figure(buyerBond),
            sellerPayout: figure(sellerPayout),
            buyerPayout: figure(buyerPayout),
        };
    });
}
