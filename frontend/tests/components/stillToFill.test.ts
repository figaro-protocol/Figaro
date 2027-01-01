import { describe, expect, it } from "vitest";
import { stillToFill } from "@/components/shared/stillToFill";

describe("stillToFill", () => {
    it("names each empty term by clause and field, and by order group where one is given", () => {
        expect(stillToFill([
            { clauseTitle: "Drop-off", fieldLabel: "Place" },
            { clauseTitle: "Goods", fieldLabel: "Weight", groupLabel: "Courier" },
        ])).toBe("Still to fill: Drop-off · Place; Goods · Weight (Courier)");
    });
});
