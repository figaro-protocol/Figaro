// `presentationFieldsOf` finds a presentation request and its presentation by
// declared format, never by a field's name or a clause's name: a stranger's
// spec with other names is read the same way, and a spec with two fields of
// one format, or a presentation in a public set, plays no part.
import { describe, expect, it } from "vitest";
import {
    PRESENTATION_FORMAT,
    PRESENTATION_REQUEST_FORMAT,
    presentationFieldsOf,
    type ClauseSpec,
} from "../../src/clauses/index.js";
import { blindingField, parsedSpec, parsedSpecWith, rawSpecOf } from "../specFixtures.js";

const BLINDING = blindingField("salt");

const request = (name: string) => ({ name, type: "string", required: true, format: PRESENTATION_REQUEST_FORMAT });
const shown = (name: string, disposition = "private") => ({ name, type: "string", required: true, format: PRESENTATION_FORMAT, disposition });

/** A spec with one request and one presentation: what each edge below changes. */
const WHOLE = parsedSpecWith([request("r")], { "1": [shown("p"), BLINDING] });

describe("presentationFieldsOf", () => {
    it("finds the request and the stage-1 presentation of the reference spec", () => {
        expect(presentationFieldsOf(parsedSpec(rawSpecOf("figaro-credential-proof")))).toEqual({ request: "presentationRequest", stage: 1, presentation: "presentation" });
    });

    it("finds them in a stranger's spec of other names, at another stage", () => {
        const found = presentationFieldsOf(parsedSpecWith([{ name: "note", type: "string", required: false }, request("whatToShow")], { "7": [shown("proofBlob"), BLINDING] }));
        expect(found).toEqual({ request: "whatToShow", stage: 7, presentation: "proofBlob" });
    });

    it("finds none in a spec with two request fields", () => {
        expect(presentationFieldsOf(parsedSpecWith([request("a"), request("b")], { "1": [shown("p"), BLINDING] }))).toBeUndefined();
    });

    it("finds none in a spec with two presentation fields, in one stage or across two", () => {
        expect(presentationFieldsOf(parsedSpecWith([request("r")], { "1": [shown("p"), shown("q"), BLINDING] }))).toBeUndefined();
        expect(presentationFieldsOf(parsedSpecWith([request("r")], { "1": [shown("p"), BLINDING], "2": [shown("q"), BLINDING] }))).toBeUndefined();
    });

    it("finds none where the presentation stands in a public set", () => {
        expect(presentationFieldsOf(parsedSpecWith([request("r")], { "1": [shown("p", "public")] }))).toBeUndefined();
    });

    it("finds none in a spec with no request, or no presentation", () => {
        expect(presentationFieldsOf(parsedSpecWith([request("r")], {}))).toBeUndefined();
        expect(presentationFieldsOf(parsedSpecWith([], { "1": [shown("p"), BLINDING] }))).toBeUndefined();
    });
});

describe("presentationFieldsOf — the edges of each check", () => {
    const other = (name: string, format: string, disposition?: string) =>
        ({ name, type: "string", required: false, format, ...(disposition !== undefined && { disposition }) });

    it("a string field of another format is neither a request nor a presentation, wherever its format sorts", () => {
        for (const format of ["aaa-format-v1", "presentation-w1", "zzz-format-v1"]) {
            expect(presentationFieldsOf(parsedSpecWith([request("r"), other("beside", format), other("shownEarly", PRESENTATION_FORMAT)], { "1": [shown("p"), other("extra", format, "private"), BLINDING] })), format).toEqual({ request: "r", stage: 1, presentation: "p" });
        }
    });

    it("finds none where the presentation field declares no disposition", () => {
        const stages = { "1": WHOLE.stages!["1"]!.map((f) => (f.name === "p" ? (({ disposition: _d, ...rest }) => rest)(f) : f)) };
        expect(presentationFieldsOf({ ...WHOLE, stages } as ClauseSpec)).toBeUndefined();
    });

    it("reads no set under a key that is no stage", () => {
        for (const key of ["256", "01", "one"]) {
            expect(presentationFieldsOf({ ...WHOLE, stages: { [key]: WHOLE.stages!["1"]! } } as ClauseSpec), key).toBeUndefined();
        }
    });
});
