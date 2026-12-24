/**
 * partyRoleOf, counterpartyOf and ownBond — a wallet's seat on a commitment,
 * the other party to it, and the bond that seat locks.
 *
 * Proves: the buyer reads as the buyer and the seller as the seller, whatever
 * the address's case; a wallet on both sides reads as the buyer; the other
 * party to each seat is the opposite address; a wallet's own bond is the
 * buyer's twice the payment or the seller's twice the running total, and a
 * wallet that is neither party, or no wallet, has none: null, never the
 * seller's bond and never zero.
 */
import { describe, expect, it } from "vitest";
import { bondOfRole, counterpartyOf, ownBond, partyRoleOf } from "@/lib/core/walletProcessQueries";
import { deriveSignState } from "@/lib/checkout/signState";

const buyer = "0x00000000000000000000000000000000000000Aa";
const seller = "0x00000000000000000000000000000000000000bB";

describe("partyRoleOf and counterpartyOf", () => {
    it("names each party's seat and the other party", () => {
        expect(partyRoleOf(buyer.toLowerCase(), { buyer, seller })).toBe("buyer");
        expect(partyRoleOf(seller, { buyer, seller })).toBe("seller");
        expect(counterpartyOf("buyer", { buyer, seller })).toBe(seller);
        expect(counterpartyOf("seller", { buyer, seller })).toBe(buyer);
    });

    it("reads a wallet on both sides as the buyer", () => {
        expect(partyRoleOf(buyer, { buyer, seller: buyer })).toBe("buyer");
    });

    describe("ownBond", () => {
        const stranger = "0x00000000000000000000000000000000000000Cc";
        const commitment = { buyer, seller, payment: 100n, runningTotal: 250n };

        it("is the buyer's twice the payment and the seller's twice the running total", () => {
            expect(ownBond(buyer.toLowerCase(), commitment)).toBe(200n);
            expect(ownBond(seller, commitment)).toBe(500n);
            expect(bondOfRole("buyer", commitment)).toBe(200n);
            expect(bondOfRole("seller", commitment)).toBe(500n);
        });

        it("reads a wallet on both sides as the buyer", () => {
            expect(ownBond(buyer, { ...commitment, seller: buyer })).toBe(200n);
        });

        it("is null for a wallet that is neither party and for no wallet", () => {
            expect(ownBond(stranger, commitment)).toBeNull();
            expect(ownBond(undefined, commitment)).toBeNull();
        });

        it("is what the sign page's state carries: null for a spectator and for no order", () => {
            const payload = { commitment: { ...commitment, processId: `0x${"11".repeat(32)}` }, agreement: { clauses: [] } };
            expect(deriveSignState(payload as never, stranger).myBondAmount).toBeNull();
            expect(deriveSignState(payload as never, seller).myBondAmount).toBe(500n);
            expect(deriveSignState(null, buyer).myBondAmount).toBeNull();
        });
    });
});
