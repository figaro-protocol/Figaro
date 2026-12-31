// The buyer's fields are derived from each fetched spec: every content field
// named in no fills list, no catalog measure, no mark the checkout walk fills,
// and no blinding field. The specs below are invented, so no bundled clause and
// no clause name stands behind any of it.
import { describe, expect, it } from "vitest";
import { BuyerFieldsError, buyerFieldNames, fillBuyerFields, type BuyerFieldValues, type ProjectionSpecView } from "../src/index.js";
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
            all: { fields: { pickupCell: "u15pm", dropoffCell: "u173z", note: "dock 4" } },
            byOrder: { "agreement-0": { fields: { dropoffCell: "u173q" } } },
        });
        expect(filled).toEqual({ "agreement-0": { [KEY_ROUTE]: { pickupCell: "u15pm", dropoffCell: "u173q", note: "dock 4" } } });
    });

    it("writes a shared value only where a clause makes the field the buyer's", () => {
        const two = [order, { nodeId: "agreement-1", clauses: { [KEY_TERMS]: {} } }];
        const filled = fillBuyerFields(two, specs, {
            all: { fields: { vehicle: "van" } },
            byOrder: { "agreement-0": { fields: { pickupCell: "a", dropoffCell: "b" } } },
        });
        expect(filled["agreement-0"]).toEqual({ [KEY_ROUTE]: { pickupCell: "a", dropoffCell: "b" } });
        expect(filled["agreement-1"]).toEqual({ [KEY_TERMS]: { vehicle: "van" } });
    });

    it("names each required buyer field left without a value, by order, clause and field", () => {
        let error: unknown;
        try {
            fillBuyerFields([order], specs, { all: { fields: { pickupCell: "u15pm" } } });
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
                fillBuyerFields([order], specs, { all: { fields: { ...given, ...extra } } });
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
                all: { fields: { pickupCell: "a", dropoffCell: "b" } },
                byOrder: { "agreement-0": { fields: { vehicle: "van" } }, "agreement-9": { fields: { note: "x" } } },
            });
        } catch (e) {
            error = e;
        }
        expect(error).toBeInstanceOf(BuyerFieldsError);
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
        expect(error).toBeInstanceOf(BuyerFieldsError);
        expect((error as BuyerFieldsError).unread).toEqual([{ nodeId: "agreement-0", clauseKey: unknownKey }]);
    });
});

/** A second invented clause whose buyer field is also named `note`. A field
 *  name is defined only within one clause's spec. */
const KEY_REMARK = `0x${"e5".repeat(32)}` as const;
const REMARK: ProjectionSpecView = {
    clauseKey: KEY_REMARK,
    clauseId: "stranger-remark",
    version: 1,
    title: "A stranger's remark",
    description: "One required buyer field that shares its name with the route's.",
    fields: [{ name: "note", type: "string", required: true }],
};

/** What `fillBuyerFields` threw for these orders. */
function refusalOf(orders: Parameters<typeof fillBuyerFields>[0], source: Parameters<typeof fillBuyerFields>[1], values: BuyerFieldValues): BuyerFieldsError {
    try {
        fillBuyerFields(orders, source, values);
    } catch (e) {
        expect(e).toBeInstanceOf(BuyerFieldsError);
        return e as BuyerFieldsError;
    }
    throw new Error("fillBuyerFields did not refuse");
}

describe("fillBuyerFields: a field name belongs to one clause's spec", () => {
    const withRemark = specSourceOf([ROUTE, TERMS, LOG, REMARK]);
    const both = { nodeId: "agreement-0", clauses: { [KEY_ROUTE]: { grid: "geohash" }, [KEY_REMARK]: {} } };
    const ends = { pickupCell: "a", dropoffCell: "b" };

    const refusal = (values: BuyerFieldValues) => refusalOf([both], withRemark, values);

    it("refuses a bare name two clauses of one order make the buyer's, naming the field and both clauses", () => {
        const error = refusal({ all: { fields: { ...ends, note: "dock 4" } } });
        expect(error.ambiguous).toEqual([{
            nodeId: "agreement-0",
            field: "note",
            clauses: [
                { clauseKey: KEY_ROUTE, clauseId: "stranger-route" },
                { clauseKey: KEY_REMARK, clauseId: "stranger-remark" },
            ],
        }]);
        expect(error.message).toContain("stranger-route");
        expect(error.message).toContain("stranger-remark");
        expect(error.message).toContain('"note"');
    });

    it("refuses the same bare name given for one order", () => {
        const error = refusal({ all: { fields: ends }, byOrder: { "agreement-0": { fields: { note: "x" } } } });
        expect(error.ambiguous.map((a) => a.field)).toEqual(["note"]);
    });

    it("gives each clause its own value when each is addressed by its key, in either scope", () => {
        const filled = fillBuyerFields([both], withRemark, {
            all: { fields: ends, byClause: { [KEY_ROUTE]: { note: "dock 4" } } },
            byOrder: { "agreement-0": { byClause: { [KEY_REMARK]: { note: "fragile" } } } },
        });
        expect(filled["agreement-0"]).toEqual({
            [KEY_ROUTE]: { pickupCell: "a", dropoffCell: "b", note: "dock 4" },
            [KEY_REMARK]: { note: "fragile" },
        });
    });

    it("writes no bare value where every clause that holds the name is addressed", () => {
        const filled = fillBuyerFields([both], withRemark, {
            all: { fields: { ...ends, note: "unused" }, byClause: { [KEY_ROUTE]: { note: "dock 4" }, [KEY_REMARK]: { note: "fragile" } } },
        });
        expect(filled["agreement-0"]).toEqual({
            [KEY_ROUTE]: { pickupCell: "a", dropoffCell: "b", note: "dock 4" },
            [KEY_REMARK]: { note: "fragile" },
        });
    });

    it("keeps a bare name working where one clause of the order holds it", () => {
        const one = { nodeId: "agreement-1", clauses: { [KEY_REMARK]: {} } };
        const filled = fillBuyerFields([one], withRemark, { all: { fields: { note: "fragile" } } });
        expect(filled).toEqual({ "agreement-1": { [KEY_REMARK]: { note: "fragile" } } });
    });

    it("does not count a clause's required field as filled by a value addressed to another clause", () => {
        const error = refusal({ all: { fields: ends, byClause: { [KEY_ROUTE]: { note: "dock 4" } } } });
        expect(error.missing).toEqual([
            { nodeId: "agreement-0", clauseKey: KEY_REMARK, clauseId: "stranger-remark", field: "note" },
        ]);
        expect(error.ambiguous).toEqual([]);
    });

    it("refuses a value addressed to a clause the order does not compose, or to a field that clause does not make the buyer's", () => {
        const error = refusal({
            all: { byClause: { [KEY_TERMS]: { vehicle: "van" }, [KEY_ROUTE]: { grid: "h3", note: "dock 4", ...ends } } },
            byOrder: { "agreement-0": { byClause: { [KEY_REMARK]: { note: "fragile" }, [KEY_LOG]: { event: "x" } } } },
        });
        expect(error.refused).toEqual([
            { nodeId: "agreement-0", clauseKey: KEY_LOG, field: "event" },
            { clauseKey: KEY_TERMS, field: "vehicle" },
            { clauseKey: KEY_ROUTE, field: "grid" },
        ]);
    });
});

describe("fillBuyerFields: a value goes where it was addressed, or is refused", () => {
    const KEY_MEMO = `0x${"f6".repeat(32)}` as const;
    const KEY_PAIR = `0x${"a7".repeat(32)}` as const;
    const MEMO: ProjectionSpecView = { ...REMARK, clauseKey: KEY_MEMO, clauseId: "stranger-memo" };
    /** Two required buyer fields, the first of them named as the remark's is. */
    const PAIR: ProjectionSpecView = {
        ...REMARK,
        clauseKey: KEY_PAIR,
        clauseId: "stranger-pair",
        fields: [{ name: "note", type: "string", required: true }, { name: "ref", type: "string", required: true }],
    };
    const source = specSourceOf([ROUTE, TERMS, REMARK, MEMO, PAIR]);
    const orderOf = (...keys: string[]) => ({ nodeId: "agreement-0", clauses: Object.fromEntries(keys.map((key) => [key, {}])) });

    it("refuses a bare name that three clauses of one order make the buyer's", () => {
        const error = refusalOf(
            [orderOf(KEY_ROUTE, KEY_REMARK, KEY_MEMO)],
            source,
            { all: { fields: { pickupCell: "a", dropoffCell: "b", note: "dock 4" } } },
        );
        expect(error.ambiguous.map((a) => [a.field, a.clauses.map((c) => c.clauseKey)])).toEqual([["note", [KEY_ROUTE, KEY_REMARK, KEY_MEMO]]]);
    });

    it("refuses an empty per-order text given by a bare name two clauses hold", () => {
        const error = refusalOf(
            [orderOf(KEY_REMARK, KEY_MEMO)],
            source,
            { byOrder: { "agreement-0": { fields: { note: "" } } } },
        );
        expect(error.ambiguous.map((a) => a.field)).toEqual(["note"]);
    });

    it.each([
        ["a key sorting before the order's one clause", KEY_REMARK, KEY_ROUTE],
        ["a key sorting after the order's one clause", KEY_REMARK, KEY_MEMO],
    ])("refuses a per-order value addressed to %s, which the order does not compose", (_label, composed, addressed) => {
        const error = refusalOf(
            [orderOf(composed)],
            source,
            { all: { fields: { note: "x" } }, byOrder: { "agreement-0": { byClause: { [addressed]: { note: "lost" } } } } },
        );
        expect(error.refused).toEqual([{ nodeId: "agreement-0", clauseKey: addressed, field: "note" }]);
    });

    it("writes a per-order value addressed to each of two clauses", () => {
        const filled = fillBuyerFields([orderOf(KEY_REMARK, KEY_MEMO)], source, {
            byOrder: { "agreement-0": { byClause: { [KEY_REMARK]: { note: "one" }, [KEY_MEMO]: { note: "two" } } } },
        });
        expect(filled["agreement-0"]).toEqual({ [KEY_REMARK]: { note: "one" }, [KEY_MEMO]: { note: "two" } });
    });

    it("takes a bare name beside a value addressed to each clause, one for the one order and empty", () => {
        const filled = fillBuyerFields([orderOf(KEY_REMARK, KEY_MEMO)], source, {
            all: { fields: { note: "unused" }, byClause: { [KEY_REMARK]: { note: "dock 4" } } },
            byOrder: { "agreement-0": { byClause: { [KEY_MEMO]: { note: "" } } } },
        });
        expect(filled["agreement-0"]).toEqual({ [KEY_REMARK]: { note: "dock 4" }, [KEY_MEMO]: { note: "" } });
    });

    it("names the error BuyerFieldsError", () => {
        expect(refusalOf([orderOf(KEY_REMARK)], source, {}).name).toBe("BuyerFieldsError");
    });

    it("names a missing field of the clause that follows an unread one", () => {
        const unfetched = `0x${"d4".repeat(32)}` as const;
        const error = refusalOf([orderOf(unfetched, KEY_REMARK)], source, {});
        expect(error.unread).toEqual([{ nodeId: "agreement-0", clauseKey: unfetched }]);
        expect(error.missing.map((m) => [m.clauseKey, m.field])).toEqual([[KEY_REMARK, "note"]]);
    });

    it("names an ambiguous field once, as ambiguous, and still names the missing field after it", () => {
        const error = refusalOf([orderOf(KEY_PAIR, KEY_REMARK)], source, { all: { fields: { note: "x" } } });
        expect(error.ambiguous.map((a) => a.field)).toEqual(["note"]);
        expect(error.missing.map((m) => [m.clauseKey, m.field])).toEqual([[KEY_PAIR, "ref"]]);
    });
});

describe("a null given for a buyer's field is no value", () => {
    /** A second clause that makes the same field the buyer's. */
    const KEY_SECOND = KEY_LOG;
    const source = specSourceOf([REMARK, { ...REMARK, clauseKey: KEY_SECOND }]);
    const NOTE_OF = (clauseKey: string) => [clauseKey, "note"];

    it("names a required field answered null as missing, whichever way it is given", () => {
        const order = { nodeId: "agreement-0", clauses: { [KEY_REMARK]: {} } };
        const given: BuyerFieldValues[] = [
            { all: { fields: { note: null } } },
            { all: { byClause: { [KEY_REMARK]: { note: null } } } },
            { byOrder: { "agreement-0": { fields: { note: null } } } },
        ];
        for (const values of given) {
            expect(refusalOf([order], source, values).missing.map((m) => [m.clauseKey, m.field])).toEqual([NOTE_OF(KEY_REMARK)]);
        }
        const heldNull = { ...order, clauses: { [KEY_REMARK]: { note: null } } };
        expect(refusalOf([heldNull], source, {}).missing.map((m) => [m.clauseKey, m.field])).toEqual([NOTE_OF(KEY_REMARK)]);
    });

    it("names a bare name two clauses hold as ambiguous when one of them is addressed with null", () => {
        const order = { nodeId: "agreement-0", clauses: { [KEY_REMARK]: {}, [KEY_SECOND]: {} } };
        const error = refusalOf([order], source, { all: { fields: { note: "x" }, byClause: { [KEY_REMARK]: { note: null }, [KEY_SECOND]: { note: "two" } } } });
        expect(error.ambiguous.map((a) => a.field)).toEqual(["note"]);
    });
});
