// `presentationFieldsOf` finds a presentation request and its presentation by
// declared format, never by a field's name or a clause's name: a stranger's
// spec with other names is read the same way, and a spec with two fields of
// one format, or a presentation in a public set, plays no part.
import { describe, expect, it } from "vitest";
import {
    PRESENTATION_FORMAT,
    PRESENTATION_REQUEST_FORMAT,
    parseClauseSpec,
    presentationFieldsOf,
    type ClauseSpec,
} from "../../src/clauses/index.js";
import { rawSpecOf } from "../specFixtures.js";
import { narrow } from "../narrow.js";

const BLINDING = { name: "salt", type: "string", format: "bytes32-hex", required: true, disposition: "private", blinding: true };

function spec(raw: Record<string, unknown>): ClauseSpec {
    const parsed = parseClauseSpec({ clauseId: "stranger-clause", version: 3, title: "T", description: "D", ...raw });
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
    return parsed.spec;
}

const request = (name: string) => ({ name, type: "string", required: true, format: PRESENTATION_REQUEST_FORMAT });
const shown = (name: string, disposition = "private") => ({ name, type: "string", required: true, format: PRESENTATION_FORMAT, disposition });

describe("presentationFieldsOf", () => {
    it("finds the request and the stage-1 presentation of the reference spec", () => {
        const parsed = narrow(parseClauseSpec(rawSpecOf("figaro-credential-proof")), "ok", true);
        expect(presentationFieldsOf(parsed.spec)).toEqual({ request: "presentationRequest", stage: 1, presentation: "presentation" });
    });

    it("finds them in a stranger's spec of other names, at another stage", () => {
        const found = presentationFieldsOf(spec({
            fields: [{ name: "note", type: "string", required: false }, request("whatToShow")],
            stages: { "7": [shown("proofBlob"), BLINDING] },
        }));
        expect(found).toEqual({ request: "whatToShow", stage: 7, presentation: "proofBlob" });
    });

    it("finds none in a spec with two request fields", () => {
        expect(presentationFieldsOf(spec({
            fields: [request("a"), request("b")],
            stages: { "1": [shown("p"), BLINDING] },
        }))).toBeUndefined();
    });

    it("finds none in a spec with two presentation fields, in one stage or across two", () => {
        expect(presentationFieldsOf(spec({
            fields: [request("r")],
            stages: { "1": [shown("p"), shown("q"), BLINDING] },
        }))).toBeUndefined();
        expect(presentationFieldsOf(spec({
            fields: [request("r")],
            stages: { "1": [shown("p"), BLINDING], "2": [shown("q"), BLINDING] },
        }))).toBeUndefined();
    });

    it("finds none where the presentation stands in a public set", () => {
        expect(presentationFieldsOf(spec({
            fields: [request("r")],
            stages: { "1": [shown("p", "public")] },
        }))).toBeUndefined();
    });

    it("finds none in a spec with no request, or no presentation", () => {
        expect(presentationFieldsOf(spec({ fields: [request("r")], stages: {} }))).toBeUndefined();
        expect(presentationFieldsOf(spec({ fields: [], stages: { "1": [shown("p"), BLINDING] } }))).toBeUndefined();
    });
});

describe("presentationFieldsOf — the edges of each check", () => {
    const other = (name: string, format: string, disposition?: string) =>
        ({ name, type: "string", required: false, format, ...(disposition !== undefined && { disposition }) });

    it("a string field of another format is neither a request nor a presentation, wherever its format sorts", () => {
        for (const format of ["aaa-format-v1", "presentation-w1", "zzz-format-v1"]) {
            expect(presentationFieldsOf(spec({
                fields: [request("r"), other("beside", format), other("shownEarly", PRESENTATION_FORMAT)],
                stages: { "1": [shown("p"), other("extra", format, "private"), BLINDING] },
            })), format).toEqual({ request: "r", stage: 1, presentation: "p" });
        }
    });

    it("finds none where the presentation field declares no disposition", () => {
        const found = spec({ fields: [request("r")], stages: { "1": [shown("p"), BLINDING] } });
        const stages = { "1": found.stages!["1"]!.map((f) => (f.name === "p" ? (({ disposition: _d, ...rest }) => rest)(f) : f)) };
        expect(presentationFieldsOf({ ...found, stages } as ClauseSpec)).toBeUndefined();
    });

    it("reads no set under a key that is no stage", () => {
        const found = spec({ fields: [request("r")], stages: { "1": [shown("p"), BLINDING] } });
        for (const key of ["256", "01", "one"]) {
            expect(presentationFieldsOf({ ...found, stages: { [key]: found.stages!["1"]! } } as ClauseSpec), key).toBeUndefined();
        }
    });
});
