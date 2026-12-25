/**
 * `profileLocationOf` (`components/members/profileLocation.ts`): the one mapping
 * of a draft's location onto the published profile's, for the review's publish
 * and the edit page's save.
 */
import { describe, expect, it } from "vitest";
import { profileLocationOf } from "@/components/members/profileLocation";

describe("profileLocationOf", () => {
    it("a draft with no location publishes none", () => {
        expect(profileLocationOf(undefined)).toBeUndefined();
    });

    it.each([[{}], [{ geohash: "" }], [{ geohash: "", addressText: "" }]])("a location that states nothing (%j) publishes none", (location) => {
        expect(profileLocationOf(location)).toBeUndefined();
    });

    it("an address with no geohash publishes the address beside an empty geohash", () => {
        expect(profileLocationOf({ addressText: "Rua Augusta 1" })).toEqual({ geohash: "", addressText: "Rua Augusta 1" });
    });

    it("a geohash is published as it stands, with the address when one is given", () => {
        expect(profileLocationOf({ geohash: "eyckr" })).toEqual({ geohash: "eyckr", addressText: undefined });
        expect(profileLocationOf({ geohash: "eyckr", addressText: "Lisboa" })).toEqual({ geohash: "eyckr", addressText: "Lisboa" });
    });
});
