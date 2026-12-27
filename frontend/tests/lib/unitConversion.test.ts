/**
 * Catalog units: what a member types becomes metric, a stored metric value
 * returns in the member's system, and each is written with its own suffix.
 *
 * Proves: the three conversion factors, both systems, and what an empty,
 * non-finite or non-positive value gives. Does not prove: that a form or a
 * page calls the right one of these.
 */
import { describe, expect, it } from "vitest";

import {
    formatMass, formatVolume, gramsToInput, mlToInput, mmToInput,
    parseInputToGrams, parseInputToMl, parseInputToMm,
} from "@/lib/registries/unitConversion";

describe("unit conversion", () => {
    it.each([
        ["grams", parseInputToGrams, 56.69904625],
        ["milliliters", parseInputToMl, 59.147059125],
        ["millimeters", parseInputToMm, 50.8],
    ])("parses typed input into %s", (_unit, parse, twoImperial) => {
        expect(parse(" 2 ", "metric")).toBe(2);
        expect(parse("2", "imperial")).toBeCloseTo(twoImperial, 9);
        for (const none of ["", "x", "0", "-1", "Infinity"]) {
            expect(parse(none, "metric"), none).toBeUndefined();
            expect(parse(none, "imperial"), none).toBeUndefined();
        }
    });

    it.each([
        ["grams", gramsToInput, "3.53"],
        ["milliliters", mlToInput, "3.38"],
        ["millimeters", mmToInput, "3.94"],
    ])("gives a stored value in %s back to the editor", (_unit, toInput, hundredImperial) => {
        expect(toInput(100, "metric")).toBe("100");
        expect(toInput(100, "imperial")).toBe(hundredImperial);
        expect(toInput(undefined, "metric")).toBe("");
        expect(toInput(0, "imperial")).toBe("");
    });

    it("writes a stored mass and volume with the system's suffix", () => {
        expect(formatMass(100, "metric")).toBe("100 g");
        expect(formatMass(100, "imperial")).toBe("3.53 oz");
        expect(formatVolume(100, "metric")).toBe("100 ml");
        expect(formatVolume(100, "imperial")).toBe("3.38 fl oz");
        for (const none of [undefined, 0]) {
            expect(formatMass(none, "metric")).toBe("");
            expect(formatVolume(none, "imperial")).toBe("");
        }
    });
});
