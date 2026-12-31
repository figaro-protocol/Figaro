/**
 * The SDK's bond and payout arithmetic (`src/bonds.ts`) against what
 * `FigaroCore` itself pulled and paid: `test/fixtures/kernel-transition-vectors.json`
 * is harvested from the live contract by `KernelTransitionVectorsTest`, and
 * records, per scenario, every party's total deposit and payout. The SDK's
 * figures, summed over the same orders, must equal them — buyer and seller
 * one wallet included. A drift here shows a party a bond the Core does not
 * pull, or a payout it does not pay.
 */

import { describe, it, expect } from "vitest";
import { calculateBonds, calculateResolution } from "../src/bonds.js";
import { KERNEL_SCENARIO_COUNT, KERNEL_SCENARIOS } from "./kernelVectors.js";

describe("SDK bonds and payouts equal what FigaroCore pulled and paid", () => {
    it("reads every recorded scenario", () => {
        expect(KERNEL_SCENARIOS.length).toBe(KERNEL_SCENARIO_COUNT);
        expect(KERNEL_SCENARIOS.length).toBeGreaterThan(0);
    });

    for (const s of KERNEL_SCENARIOS) {
        it(s.name, () => {
            const deposit = new Map<string, bigint>();
            const payout = new Map<string, bigint>();
            const add = (m: Map<string, bigint>, who: string, v: bigint) =>
                m.set(who.toLowerCase(), (m.get(who.toLowerCase()) ?? 0n) + v);

            for (const o of s.orders) {
                const payment = BigInt(o.payment);
                const bonds = calculateBonds(BigInt(o.runningTotal), payment);
                add(deposit, o.buyer, bonds.buyerBond);
                add(deposit, o.seller, bonds.sellerBond);
                if (s.resolved) {
                    const r = calculateResolution(payment, bonds.sellerBond, bonds.buyerBond);
                    add(payout, o.seller, r.sellerPayout);
                    add(payout, o.buyer, r.buyerPayout);
                }
            }

            for (const p of s.parties) {
                const who = p.address.toLowerCase();
                expect(deposit.get(who) ?? 0n, `${s.name}: ${p.address} deposit`).toBe(BigInt(p.deposit));
                expect(payout.get(who) ?? 0n, `${s.name}: ${p.address} payout`).toBe(BigInt(p.payout));
            }
        });
    }
});
