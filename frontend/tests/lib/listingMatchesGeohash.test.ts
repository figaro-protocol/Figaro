import { describe, expect, it } from "vitest";
import { listingMatchesGeohash, type Listing } from "@/lib/registries/memberListing";

// `/discover` keeps a listing when its geohash and the viewer's overlap: one is
// a prefix of the other. A member that declares no place, and a viewer whose
// place is unknown, keep every listing.
const at = (geohash?: string): Listing => ({ address: "0x01", name: "A member", description: "", geohash }) as Listing;

describe("listingMatchesGeohash", () => {
    it("keeps a listing whose area holds the viewer, and one inside the viewer's area", () => {
        expect(listingMatchesGeohash(at("u0nd"), "u0nd9h")).toBe(true);
        expect(listingMatchesGeohash(at("u0nd9h"), "u0nd")).toBe(true);
        expect(listingMatchesGeohash(at("u0nd"), "u0nd")).toBe(true);
    });

    it("drops a listing whose area does not overlap the viewer's", () => {
        expect(listingMatchesGeohash(at("u0ne"), "u0nd9h")).toBe(false);
        expect(listingMatchesGeohash(at("u0nd9h"), "u0nc")).toBe(false);
    });

    it("keeps a listing with no place, and every listing for a viewer with none", () => {
        expect(listingMatchesGeohash(at(undefined), "u0nd")).toBe(true);
        expect(listingMatchesGeohash(at("u0nd"), "")).toBe(true);
    });
});
