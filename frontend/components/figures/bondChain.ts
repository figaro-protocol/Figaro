import { calculateBonds, calculateResolution } from "@figaro-protocol/sdk";

/** The orders of one process, from their payments in commit order: the value
 *  the process holds before each order and through it, and the bonds, payouts
 *  and transfer the SDK computes. */
export function bondLegs(payments: readonly bigint[]) {
    let runningTotal = 0n;
    return payments.map((payment) => {
        const prior = runningTotal;
        runningTotal += payment;
        const { sellerBond, buyerBond } = calculateBonds(runningTotal, payment);
        return { prior, runningTotal, sellerBond, buyerBond, ...calculateResolution(payment, sellerBond, buyerBond) };
    });
}

/** A figure's payments are illustrative numbers and the SDK's arithmetic is
 *  over base units, so a figure is counted in millionths of its unit. */
const UNIT = 1_000_000;
const units = (n: number) => BigInt(Math.round(n * UNIT));
const figure = (n: bigint) => Number(n) / UNIT;

/** Each leg of a chain in commit order with its `bondLegs` figures. */
export function bondChain<Leg extends { payment: number }>(legs: readonly Leg[]) {
    const computed = bondLegs(legs.map((leg) => units(leg.payment)));
    return legs.map((leg, i) => ({
        ...leg,
        priorCumulative: figure(computed[i].prior),
        cumulative: figure(computed[i].runningTotal),
        sellerBond: figure(computed[i].sellerBond),
        buyerBond: figure(computed[i].buyerBond),
        sellerPayout: figure(computed[i].sellerPayout),
        buyerPayout: figure(computed[i].buyerPayout),
    }));
}
