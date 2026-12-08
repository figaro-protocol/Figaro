// The buyer's fields are derived from each fetched spec: every content field
// named in no fills list, no catalog measure, no mark the checkout walk fills,
// and no blinding field. The specs below are invented, so no bundled clause and
// no clause name stands behind any of it.
import { describe, expect, it } from "vitest";
import { BuyerFieldsError, buyerFieldNames, fillBuyerFields, type ProjectionSpecView } from "../src/index.js";
import { specSourceOf } from "./specFixtures.js";

const KEY_ROUTE = `0x${"a1".repeat(32)}` as const;
const KEY_TERMS = `0x${"b2".repeat(32)}` as const;
const KEY_LOG = `0x${"c3".repeat(32)}` as const;

/** A route clause no reference spec declares: the designer pins its grid, the
 *  seller's catalog its vehicle, the profile its permit, a catalog measure its
 *  load, the walk derives its distance and writes its lines; the buyer keeps
 *  the two ends, a note and a default. */
const ROUTE: ProjectionSpecView = {
    clauseKey: KEY_ROUTE,
    clauseId: "stranger-route",
    version: 1,
    title: "A stranger's route",
    description: "Fields no reference spec declares.",
    fields: [
        { name: "grid", type: "string", required: true },
        { name: "vehicle", type: "string", required: true },
        { name: "permit", type: "string", required: true },
        { name: "loadKg", type: "integer", required: true },
        { name: "distanceKm", type: "integer", required: false },
        {
            name: "legs", type: "array", required: true,
            items: {
                name: "leg", type: "object", required: true,
                fields: [
                    { name: "count", type: "integer", required: true },
                    { name: "price", type: "bigint", required: true },
                ],
            },
        },
        { name: "salt", type: "string", required: true, blinding: true },
        { name: "pickupCell", type: "string", required: true },
        { name: "dropoffCell", type: "string", required: true },
        { name: "note", type: "string", required: false },
        { name: "speed", type: "string", required: true, default: "standard" },
    ],
    hints: {
        designFills: ["grid"],
        catalogueFills: ["vehicle"],
        profileFills: ["permit"],
        catalogueMeasures: { loadKg: { from: "massKg", combine: "sum" } },
        derives: { distanceKm: { rule: "stranger-distance", inputs: { from: { field: "pickupCell" }, to: { field: "dropoffCell" } } } },
        pricedLines: { field: "legs", quantity: "count", unitPrice: "price" },
    },
};

/** A second invented clause that also names a field `vehicle`, this time the buyer's. */
const TERMS: ProjectionSpecView = {
    clauseKey: KEY_TERMS,
    clauseId: "stranger-terms",
    version: 1,
    title: "A stranger's terms",
    description: "One buyer field.",
    fields: [{ name: "vehicle", type: "string", required: true }],
};

/** A clause that signs the empty anchor: nothing in it is anyone's at checkout. */
const LOG: ProjectionSpecView = {
    clauseKey: KEY_LOG,
    clauseId: "stranger-log",
    version: 1,
    title: "A stranger's log",
    description: "Attested while the process is open.",
    fields: [{ name: "event", type: "string", required: true }],
    emptyAnchor: true,
};

const specs = specSourceOf([ROUTE, TERMS, LOG]);

describe("buyerFieldNames", () => {
    it("derives the buyer's set: a field named by any fills list, measure, mark or blinding is not the buyer's", () => {
        expect(buyerFieldNames(ROUTE)).toEqual(["pickupCell", "dropoffCell", "note", "speed"]);
        expect(buyerFieldNames(TERMS)).toEqual(["vehicle"]);
        expect(buyerFieldNames(LOG)).toEqual([]);
    });
});

describe("fillBuyerFields", () => {
    const order = { nodeId: "agreement-0", clauses: { [KEY_ROUTE]: { grid: "geohash" }, [KEY_LOG]: {} } };

    it("routes each value by the field each spec declares, per order over shared", () => {
        const filled = fillBuyerFields([order], specs, {
            all: { pickupCell: "u15pm", dropoffCell: "u173z", note: "dock 4" },
            byOrder: { "agreement-0": { dropoffCell: "u173q" } },
        });
        expect(filled).toEqual({ "agreement-0": { [KEY_ROUTE]: { pickupCell: "u15pm", dropoffCell: "u173q", note: "dock 4" } } });
    });

    it("writes a shared value only where a clause makes the field the buyer's", () => {
        const two = [order, { nodeId: "agreement-1", clauses: { [KEY_TERMS]: {} } }];
        const filled = fillBuyerFields(two, specs, {
            all: { vehicle: "van" },
            byOrder: { "agreement-0": { pickupCell: "a", dropoffCell: "b" } },
        });
        expect(filled["agreement-0"]).toEqual({ [KEY_ROUTE]: { pickupCell: "a", dropoffCell: "b" } });
        expect(filled["agreement-1"]).toEqual({ [KEY_TERMS]: { vehicle: "van" } });
    });

    it("names each required buyer field left without a value, by order, clause and field", () => {
        let error: unknown;
        try {
            fillBuyerFields([order], specs, { all: { pickupCell: "u15pm" } });
        } catch (e) {
            error = e;
        }
        expect(error).toBeInstanceOf(BuyerFieldsError);
        expect((error as BuyerFieldsError).missing).toEqual([
            { nodeId: "agreement-0", clauseKey: KEY_ROUTE, clauseId: "stranger-route", field: "dropoffCell" },
        ]);
        expect((error as BuyerFieldsError).message).toContain("stranger-route");
        expect((error as BuyerFieldsError).message).toContain("dropoffCell");
    });

    it("counts a value the order already carries, and a spec default, as filled", () => {
        const carried = { nodeId: "agreement-0", clauses: { [KEY_ROUTE]: { pickupCell: "u15pm", dropoffCell: "u173z" } } };
        expect(fillBuyerFields([carried], specs, {})).toEqual({ "agreement-0": {} });
    });

    it("refuses a value for a field the buyer does not fill, and a value no clause declares", () => {
        const given = { pickupCell: "a", dropoffCell: "b" };
        for (const extra of [{ grid: "h3" }, { vehicle: "truck" }, { distanceKm: 4 }, { legs: [] }, { salt: "0x00" }, { event: "x" }, { color: "red" }]) {
            let error: unknown;
            try {
                fillBuyerFields([order], specs, { all: { ...given, ...extra } });
            } catch (e) {
                error = e;
            }
            expect(error, JSON.stringify(extra)).toBeInstanceOf(BuyerFieldsError);
            expect((error as BuyerFieldsError).refused).toEqual([{ field: Object.keys(extra)[0] }]);
        }
    });

    it("refuses a per-order value the order does not make the buyer's, and an order it does not hold", () => {
        let error: unknown;
        try {
            fillBuyerFields([order], specs, {
                all: { pickupCell: "a", dropoffCell: "b" },
                byOrder: { "agreement-0": { vehicle: "van" }, "agreement-9": { note: "x" } },
            });
        } catch (e) {
            error = e;
        }
        expect((error as BuyerFieldsError).refused).toEqual([
            { nodeId: "agreement-0", field: "vehicle" },
            { nodeId: "agreement-9", field: "note" },
        ]);
    });

    it("refuses a clause whose spec was not fetched", () => {
        const unknownKey = `0x${"d4".repeat(32)}` as const;
        let error: unknown;
        try {
            fillBuyerFields([{ nodeId: "agreement-0", clauses: { [unknownKey]: {} } }], specs, {});
        } catch (e) {
            error = e;
        }
        expect((error as BuyerFieldsError).unread).toEqual([{ nodeId: "agreement-0", clauseKey: unknownKey }]);
    });
});
