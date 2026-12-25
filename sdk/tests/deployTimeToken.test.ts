/**
 * fillDeployTimeToken — the deployment's token filled into the denomination
 * pin a written reference process design leaves unfilled, against the REAL specs
 * (`clauses/`), agreements and process designs (`agreements/`, `process-designs/`).
 *
 * The written file names no token: a live ERC-20 address exists only on a
 * deployed chain, so `figaro-utility-token` is composed as `{}` and the seeding
 * fills it before anchoring. The format reads the unfilled pin as what it is,
 * a required field missing, never as a pin to some token; the fill is read by
 * the spec's shape (process design scope, the denomination article, a designer-filled
 * `address-hex` field), never by a clause or field name.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
    composeAuthoredProcessDesign,
    processDesignHashOf,
    composeAuthoredAgreements,
    fillDeployTimeToken,
    specIsProcessDesignScoped,
    type BuiltProcessDesign,
    type RegisteredAgreement,
} from "../src/index.js";
import type { Hex } from "../src/types.js";
import { validateContent } from "../src/clauses/index.js";
import { keyOf, rawSpecOf, specSourceFromFixtures, specSourceWithRegistrations, viewOf } from "./specFixtures.js";
import { narrow } from "./narrow.js";

const ROOT = path.join(__dirname, "../..");
const readJson = (p: string) => JSON.parse(readFileSync(p, "utf8")) as object;
const names = (dir: string) => readdirSync(path.join(ROOT, dir)).filter((f) => f.endsWith(".json")).sort();

const SPECS = specSourceFromFixtures(names("clauses").map((f) => f.replace(/\.json$/, "")));
const AGREEMENTS: Record<string, RegisteredAgreement> = Object.fromEntries(
    Object.entries(composeAuthoredAgreements(
        Object.fromEntries(names("agreements").map((f) => [f.replace(/\.json$/, ""), readJson(path.join(ROOT, "agreements", f))])),
        SPECS,
    )).map(([name, { document }]) => [name, document]),
);
const built = (file: string): BuiltProcessDesign => composeAuthoredProcessDesign(readJson(path.join(ROOT, "process-designs", file)), AGREEMENTS, SPECS);

const TOKEN = "0x6Bb43E3C52dd24CEeD652B9069A97cc9E21c99EB" as const;
const OTHER = "0x0000000000000000000000000000000000000002" as const;

/** The process-design-scoped denomination clauses a process design composes, with the
 *  designer-filled address fields each declares — read from the specs. */
function denominationPins(processDesign: BuiltProcessDesign["processDesign"]): { clauseKey: Hex; fields: string[] }[] {
    return (Object.keys(processDesign.processDesignClauses ?? {}) as Hex[]).flatMap((clauseKey) => {
        const spec = SPECS.get(clauseKey);
        if (!spec || !specIsProcessDesignScoped(spec) || spec.hints?.article !== "denomination") return [];
        const fills = spec.hints?.designFills ?? [];
        return [{ clauseKey, fields: spec.fields.filter((f) => f.type === "string" && f.format === "address-hex" && fills.includes(f.name)).map((f) => f.name) }];
    });
}

describe("the written reference leaves its denomination pin unfilled", () => {
    const written = readJson(path.join(ROOT, "process-designs", "equipment-hire.json")) as { processDesignClauses: Record<string, Record<string, unknown>> };

    it("composes figaro-utility-token with no value — no sentinel address of any kind", () => {
        expect(written.processDesignClauses["figaro-utility-token"]).toEqual({});
    });

    it("the format reads the unfilled pin as a required field missing, not as a pin", () => {
        const spec = SPECS.get(keyOf("figaro-utility-token"))!;
        const unfilled = validateContent({}, spec);
        expect(unfilled.ok).toBe(false);
        expect(narrow(unfilled, "ok", false).errors.map((e) => e.message).join(" ")).toMatch(/required/);
        expect(validateContent({ token: TOKEN }, spec).ok).toBe(true);
    });
});

describe("fillDeployTimeToken — the deployment's token, read by the spec's shape", () => {
    it("fills exactly the denomination pin's designer-filled address field, and nothing else", () => {
        const { processDesign } = built("equipment-hire.json");
        const pins = denominationPins(processDesign);
        expect(pins).toHaveLength(1);
        expect(pins[0].fields).toEqual(["token"]);
        const filled = fillDeployTimeToken(processDesign, TOKEN, SPECS);
        expect(filled.processDesignClauses?.[pins[0].clauseKey]).toEqual({ token: TOKEN });
        // Everything but the pin is byte-identical: the agreements, the prose, the other terms.
        const { processDesignClauses: a, ...restBefore } = processDesign;
        const { processDesignClauses: b, ...restAfter } = filled;
        expect(restAfter).toEqual(restBefore);
        expect(Object.keys(b ?? {})).toEqual(Object.keys(a ?? {}));
        // Validated as the sign gate validates it: the filled pin is well-formed.
        expect(validateContent(filled.processDesignClauses![pins[0].clauseKey], SPECS.get(keyOf("figaro-utility-token"))!).ok).toBe(true);
    });

    it("the anchored identity is the FILLED process design's: the written file's hash never matches it, and the token picks the hash", () => {
        const { processDesign } = built("equipment-hire.json");
        const withToken = processDesignHashOf(fillDeployTimeToken(processDesign, TOKEN, SPECS));
        const withOther = processDesignHashOf(fillDeployTimeToken(processDesign, OTHER, SPECS));
        expect(withToken).not.toBe(processDesignHashOf(processDesign));
        expect(withToken).not.toBe(withOther);
    });

    it("never overwrites a pin the designer filled", () => {
        const { processDesign } = built("equipment-hire.json");
        const once = fillDeployTimeToken(processDesign, TOKEN, SPECS);
        const twice = fillDeployTimeToken(once, OTHER, SPECS);
        expect(twice).toBe(once);
        expect(processDesignHashOf(twice)).toBe(processDesignHashOf(once));
    });

    it("a process design with no denomination pin is returned as it was", () => {
        // Every reference that composes no pin: the pinned one (equipment
        // hire) is found by the spec's shape.
        const unpinned = names("process-designs").filter((f) => denominationPins(built(f).processDesign).length === 0);
        expect(unpinned.length).toBeGreaterThan(0);
        for (const file of unpinned) {
            const { processDesign } = built(file);
            expect(fillDeployTimeToken(processDesign, TOKEN, SPECS)).toBe(processDesign);
        }
    });

    it("refuses a token that is not an address, the zero address included", () => {
        const { processDesign } = built("equipment-hire.json");
        expect(() => fillDeployTimeToken(processDesign, `0x${"0".repeat(40)}`, SPECS)).toThrow(/not an address/);
        expect(() => fillDeployTimeToken(processDesign, "0x1234" as `0x${string}`, SPECS)).toThrow(/not an address/);
    });

    it("reads the pin by shape: a clause of another article with an address field is left alone", () => {
        // A registration that declares a designer-filled address-hex
        // `token` at process design scope, under another article than the
        // denomination: composed at process design scope, it is still no pin.
        const raw = rawSpecOf("figaro-utility-token") as { block: { design: Record<string, unknown> } };
        const other = viewOf({ ...raw, title: "another article", block: { ...raw.block, design: { ...raw.block.design, article: "coordination" } } });
        const specs = specSourceWithRegistrations(SPECS, [other]);
        const { processDesign } = built("equipment-hire.json");
        const base: Record<Hex, Record<string, unknown>> = processDesign.processDesignClauses ?? {};
        const odd = { ...processDesign, processDesignClauses: { ...base, [other.clauseKey]: {} } as Record<Hex, Record<string, unknown>> };
        const filled = fillDeployTimeToken(odd, TOKEN, specs);
        expect(filled.processDesignClauses?.[other.clauseKey]).toEqual({});
    });
});
