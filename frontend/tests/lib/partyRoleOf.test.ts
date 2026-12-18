/**
 * partyRoleOf and counterpartyOf — a wallet's seat on a commitment, and the
 * other party to it.
 *
 * Proves: the buyer reads as the buyer and the seller as the seller, whatever
 * the address's case; a wallet on both sides reads as the buyer; the other
 * party to each seat is the opposite address.
 */
import { describe, expect, it } from "vitest";
import { counterpartyOf, partyRoleOf } from "@/lib/core/walletProcessQueries";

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
});
