import { describe, expect, it } from "vitest";
import { parseClauseSpec } from "../../src/clauses/spec.js";
import { encodeContentFromSpec, decodeContentFromSpec } from "../../src/clauses/encode.js";
import dataLicenseSpecRaw from "../../../clauses/figaro-data-license.json" with { type: "json" };
import dataTermsSpecRaw from "../../../clauses/figaro-data-terms.json" with { type: "json" };
import chainOfCustodySpecRaw from "../../../clauses/figaro-chain-of-custody.json" with { type: "json" };
import propertyTransferSpecRaw from "../../../clauses/figaro-property-transfer.json" with { type: "json" };
import acceptanceCriteriaSpecRaw from "../../../clauses/figaro-acceptance-criteria.json" with { type: "json" };
import modalitiesSpecRaw from "../../../clauses/figaro-modalities.json" with { type: "json" };
import { validateContent } from "../../src/clauses/validate.js";
import commerceSpecRaw from "../../../clauses/figaro-commerce.json" with { type: "json" };
import utilityTokenSpecRaw from "../../../clauses/figaro-utility-token.json" with { type: "json" };
import contentHandoffSpecRaw from "../../../clauses/figaro-content-handoff.json" with { type: "json" };
import geolocationSpecRaw from "../../../clauses/figaro-geolocation.json" with { type: "json" };
import cargoSpecRaw from "../../../clauses/figaro-cargo.json" with { type: "json" };
import hazmatSpecRaw from "../../../clauses/figaro-hazmat.json" with { type: "json" };
import coldChainSpecRaw from "../../../clauses/figaro-cold-chain.json" with { type: "json" };
import freightClassSpecRaw from "../../../clauses/figaro-freight-class.json" with { type: "json" };
import incotermsSpecRaw from "../../../clauses/figaro-incoterms.json" with { type: "json" };
import credentialSpecRaw from "../../../clauses/figaro-credential.json" with { type: "json" };
import credentialProofSpecRaw from "../../../clauses/figaro-credential-proof.json" with { type: "json" };
import { encodePresentation, encodePresentationRequest } from "../../src/clauses/presentationFormats.js";
import { prepareAttestationContent } from "../../src/agent/autonomous.js";
import arbitrationKlerosSpecRaw from "../../../clauses/figaro-arbitration-kleros.json" with { type: "json" };
import applicableLawSpecRaw from "../../../clauses/figaro-applicable-law.json" with { type: "json" };
import emissionsSpecRaw from "../../../clauses/figaro-emissions.json" with { type: "json" };
import proximityPolicySpecRaw from "../../../clauses/figaro-proximity-policy.json" with { type: "json" };
import merchantSpecRaw from "../../../clauses/figaro-merchant-process.json" with { type: "json" };
import courierSpecRaw from "../../../clauses/figaro-courier-process.json" with { type: "json" };
import dimweightSpecRaw from "../../../clauses/figaro-dimweight.json" with { type: "json" };
import handoffSpecRaw from "../../../clauses/figaro-handoff.json" with { type: "json" };
import scheduleSpecRaw from "../../../clauses/figaro-schedule.json" with { type: "json" };
import { narrow } from "../narrow.js";
import { parsedSpec, BLINDING_FIELD } from "../specFixtures.js";

/** Every refusal of a content the clause refuses, path and message. A
 *  rejection test asserts the whole list, so a second refusal cannot mask
 *  the one the test names, and the reason is pinned with the path. */
const refusals = (r: ReturnType<typeof validateContent>) => narrow(r, "ok", false).errors;

describe("example clause specs — parse + validate sample content", () => {
    // ── figaro-commerce ──

    it("figaro-commerce spec parses cleanly", () => {
        expect(parseClauseSpec(commerceSpecRaw).ok).toBe(true);
    });

    it("figaro-commerce accepts an order's line items, and an empty list", () => {
        const spec = parsedSpec(commerceSpecRaw);
        expect(validateContent({
            lineItems: [{ itemId: "burger-001", name: "Cheeseburger", quantity: 2, unitPrice: "500000000000000000" }],
        }, spec).ok).toBe(true);
        expect(validateContent({ lineItems: [] }, spec).ok).toBe(true);
    });

    it("figaro-commerce declares only the line items: the payment and the token are the commitment's", () => {
        expect((commerceSpecRaw as { fields: { name: string }[] }).fields.map((f) => f.name)).toEqual(["lineItems"]);
        const spec = parsedSpec(commerceSpecRaw);
        for (const restated of [{ payment: "1000000000000000000" }, { currency: "0x" + "ab".repeat(20) }]) {
            const [name] = Object.keys(restated);
            expect(refusals(validateContent({ ...restated, lineItems: [] }, spec))).toEqual([{ path: `$.${name}`, message: `unknown field "${name}" not declared in clause` }]);
        }
    });

    // ── figaro-content-handoff ──

    it("figaro-content-handoff spec parses cleanly and declares its stage-1 witness as a private set with one blinding field", () => {
        const spec = parsedSpec(contentHandoffSpecRaw);
        const stage = spec.stages?.[1] ?? [];
        expect(stage.map((f) => f.name)).toEqual(["contentHash", "contentUri", "blinding"]);
        expect(stage.every((f) => f.disposition === "private")).toBe(true);
        expect(stage.filter((f) => f.blinding === true).map((f) => f.name)).toEqual(["blinding"]);
    });

    it("figaro-content-handoff accepts a mode set and rejects an empty one (the digital twin of the hand-off point)", () => {
        const spec = parsedSpec(contentHandoffSpecRaw);
        expect(validateContent({ contentHandoff: ["encrypted-transfer", "public-release"] }, spec).ok).toBe(true);
        expect(refusals(validateContent({ contentHandoff: [] }, spec))).toEqual([{ path: "$.contentHandoff", message: "array shorter than minItems 1" }]);
        expect(refusals(validateContent({ contentHandoff: ["carrier-pigeon"] }, spec))).toEqual([{ path: "$.contentHandoff[0]", message: "value \"carrier-pigeon\" not in enum [encrypted-transfer, repository-grant, public-release]" }]);
    });

    // ── figaro-utility-token ──

    it("figaro-utility-token spec parses cleanly and declares its token pin as a designer fill", () => {
        const parsed = parseClauseSpec(utilityTokenSpecRaw);
        expect(parsed.ok).toBe(true);
        // The designer authors the token pin into the process design (block.design.fills)
        // — the tailoring that adapts the generic process design, and the
        // declaration every pin lookup routes on.
        expect((utilityTokenSpecRaw as { block: { design: { fills: string[] } } }).block.design.fills).toEqual(["currency"]);
    });

    it("figaro-utility-token accepts a token address and rejects prose", () => {
        const spec = parsedSpec(utilityTokenSpecRaw);
        expect(validateContent({ currency: "0x" + "ab".repeat(20) }, spec).ok).toBe(true);
        expect(refusals(validateContent({ currency: "the MARIA token" }, spec))).toEqual([{ path: "$.currency", message: "string does not match format address-hex" }]);
    });


    // ── figaro-geolocation ──

    it("figaro-geolocation accepts a valid pair under the default standard", () => {
        const spec = parsedSpec(geolocationSpecRaw);
        expect(validateContent({
            geocodeStandard: "geohash",
            origin: "u4pruy",
            destination: "9q8yyk",
        }, spec).ok).toBe(true);
    });

    it("figaro-geolocation refuses a standard whose grain the engines do not cap", () => {
        const spec = parsedSpec(geolocationSpecRaw);
        // The reference clause names only the standards the engines cap; a
        // clause that needs another standard is a clause of its own
        // (docs/DESIGN_DECISIONS.md, the entry on the grain cap's firmness).
        const standard = spec.fields.find((f) => f.name === "geocodeStandard");
        expect(standard?.type === "enum" && standard.values).toEqual(["geohash", "h3", "s2", "olc"]);
        expect(refusals(validateContent({
            geocodeStandard: "iso3166-2",
            origin: "DE-BY",
            destination: "US-NY",
        }, spec))).toEqual([{ path: "$.geocodeStandard", message: "value \"iso3166-2\" not in enum [geohash, h3, s2, olc]" }]);
    });

    it("figaro-geolocation rejects a code past the shape cap — the cap is the SPEC's, not a frontend's", () => {
        // A public code past 32 characters is also past the six-character
        // grain cap, so the grain cap would refuse it whatever maxLength says.
        // Under a private disposition the grain cap is 12, and a 33-character
        // origin is refused first by maxLength 32, the spec's own shape cap.
        const privateRaw = {
            ...geolocationSpecRaw,
            fields: [
                ...geolocationSpecRaw.fields.map((f) => ({ ...f, disposition: "private" })),
                BLINDING_FIELD,
            ],
        };
        const spec = parsedSpec(privateRaw);
        expect(refusals(validateContent({
            geocodeStandard: "geohash",
            origin: "u4pruydqqvj8pr4h4kjkjfa4knvokjhpq",
            destination: "9q8yyk",
            blinding: `0x${"5a".repeat(32)}`,
        }, spec))).toEqual([{ path: "$.origin", message: "string longer than maxLength 32" }, { path: "$.origin", message: "a private geohash carries at most 12 characters; give the cell's first 12 characters" }]);
    });

    it("figaro-geolocation rejects a pair with no declared standard — the standard is required", () => {
        const spec = parsedSpec(geolocationSpecRaw);
        // Character grammar is per-standard and lives with readers/frontends
        // (the emissions-methodology pattern); what off-chain validation enforces is the
        // DECLARATION: no code means anything without its standard.
        expect(refusals(validateContent({
            origin: "u4pruy",
            destination: "9q8yyk",
        }, spec))).toEqual([{ path: "$.geocodeStandard", message: "required field \"geocodeStandard\" is missing" }]);
    });

    // The grain cap, cap(disposition, geocodeStandard): the spec carries the
    // structural ceiling (maxLength 32) and the attributes (disposition,
    // formatFromField); validation applies the geohash cap the attributes name.
    it("figaro-geolocation refuses a public geohash finer than six characters and accepts six", () => {
        const spec = parsedSpec(geolocationSpecRaw);
        const door = validateContent({
            geocodeStandard: "geohash",
            origin: "u4pruydqq",
            destination: "9q8yyk",
        }, spec);
        expect(door.ok).toBe(false);
        const doorErrors = narrow(door, "ok", false).errors;
        expect(doorErrors).toHaveLength(1);
        expect(doorErrors[0].path).toBe("$.origin");
        expect(doorErrors[0].message).toMatch(/public geohash carries at most 6 characters/);
        expect(validateContent({
            geocodeStandard: "geohash",
            origin: "u4pruy",
            destination: "9q8yyk",
        }, spec).ok).toBe(true);
    });

    it("figaro-geolocation with a private disposition accepts twelve geohash characters and refuses thirteen", () => {
        const privateRaw = {
            ...geolocationSpecRaw,
            // A clause is withheld as a whole, so every field turns private,
            // and the private set declares its blinding field.
            fields: [
                ...geolocationSpecRaw.fields.map((f) => ({ ...f, disposition: "private" })),
                BLINDING_FIELD,
            ],
        };
        const spec = parsedSpec(privateRaw);
        expect(validateContent({
            geocodeStandard: "geohash",
            origin: "u4pruydqqvj8",
            destination: "9q8yyk8yuv2z",
            blinding: `0x${"5a".repeat(32)}`,
        }, spec).ok).toBe(true);
        const finer = validateContent({
            geocodeStandard: "geohash",
            origin: "u4pruydqqvj8p",
            destination: "9q8yyk8yuv2z",
            blinding: `0x${"5a".repeat(32)}`,
        }, spec);
        expect(finer.ok).toBe(false);
        expect(narrow(finer, "ok", false).errors.map((e) => e.path)).toEqual(["$.origin"]);
    });

    it.each([
        { standard: "h3", atCap: "8828308281fffff", past: "8928308280fffff" },
        { standard: "s2", atCap: "89c259b4", past: "89c259b1" },
        { standard: "olc", atCap: "8FVC9G00+", past: "8FVC9G8F+" },
    ])("figaro-geolocation caps a public $standard code at the neighborhood, and refuses one grade finer", ({ standard, atCap, past }) => {
        const spec = parsedSpec(geolocationSpecRaw);
        expect(validateContent({ geocodeStandard: standard, origin: atCap, destination: atCap }, spec).ok).toBe(true);
        const finer = validateContent({ geocodeStandard: standard, origin: atCap, destination: past }, spec);
        expect(finer.ok).toBe(false);
        expect(narrow(finer, "ok", false).errors.map((e) => e.path)).toEqual(["$.destination"]);
        // A value that is no code of the standard has no grain to read, and is refused.
        expect(refusals(validateContent({ geocodeStandard: standard, origin: atCap, destination: "x".repeat(8) }, spec))).toEqual([{ path: "$.destination", message: `not a ${standard} code, so its grain cannot be read` }]);
    });

    it("figaro-geolocation rejects missing required fields", () => {
        const spec = parsedSpec(geolocationSpecRaw);
        expect(refusals(validateContent({}, spec))).toEqual([{ path: "$.geocodeStandard", message: "required field \"geocodeStandard\" is missing" }, { path: "$.origin", message: "required field \"origin\" is missing" }, { path: "$.destination", message: "required field \"destination\" is missing" }]);
    });

    // ── figaro-cargo ──

    it("figaro-cargo accepts a valid mass/volume pair", () => {
        const spec = parsedSpec(cargoSpecRaw);
        expect(validateContent({ massGrams: 500, volumeMl: 1000 }, spec).ok).toBe(true);
    });

    it("figaro-cargo rejects zero mass", () => {
        const spec = parsedSpec(cargoSpecRaw);
        expect(refusals(validateContent({ massGrams: 0, volumeMl: 1 }, spec))).toEqual([{ path: "$.massGrams", message: "value 0 is below min 1" }]);
    });

    it("figaro-cargo rejects zero volume", () => {
        const spec = parsedSpec(cargoSpecRaw);
        expect(refusals(validateContent({ massGrams: 1, volumeMl: 0 }, spec))).toEqual([{ path: "$.volumeMl", message: "value 0 is below min 1" }]);
    });

    // ── figaro-hazmat (UN dangerous goods) ──

    it("figaro-hazmat accepts a valid dangerous-goods declaration", () => {
        const spec = parsedSpec(hazmatSpecRaw);
        expect(validateContent({
            unNumber: "UN1203",
            properShippingName: "Petrol",
            hazardClass: "3",
            packingGroup: "II",
        }, spec).ok).toBe(true);
    });

    it("figaro-hazmat accepts an omitted (optional) packing group", () => {
        const spec = parsedSpec(hazmatSpecRaw);
        expect(validateContent({
            unNumber: "UN1971",
            properShippingName: "Methane, compressed",
            hazardClass: "2",
        }, spec).ok).toBe(true);
    });

    it("figaro-hazmat rejects a malformed UN number", () => {
        const spec = parsedSpec(hazmatSpecRaw);
        // Too short: refused by the length bound before the pattern.
        expect(refusals(validateContent({
            unNumber: "1203",
            properShippingName: "Petrol",
            hazardClass: "3",
        }, spec))).toEqual([{ path: "$.unNumber", message: "string shorter than minLength 6" }, { path: "$.unNumber", message: "string does not match pattern ^UN[0-9]{4}$" }]);
    });

    it("figaro-hazmat refuses a UN number of the right length that only the pattern refuses", () => {
        const spec = parsedSpec(hazmatSpecRaw);
        // Six characters, as minLength and maxLength ask: only `^UN[0-9]{4}$`
        // refuses these.
        for (const unNumber of ["UN12A3", "XX1203"]) {
            expect(refusals(validateContent({
                unNumber,
                properShippingName: "Petrol",
                hazardClass: "3",
            }, spec))).toEqual([{ path: "$.unNumber", message: "string does not match pattern ^UN[0-9]{4}$" }]);
        }
    });

    it("figaro-hazmat rejects an unknown hazard class", () => {
        const spec = parsedSpec(hazmatSpecRaw);
        expect(refusals(validateContent({
            unNumber: "UN1203",
            properShippingName: "Petrol",
            hazardClass: "10",
        }, spec))).toEqual([{ path: "$.hazardClass", message: "value \"10\" not in enum [1, 2, 3, 4, 5, 6, 7, 8, 9]" }]);
    });

    // ── figaro-cold-chain (GDP cold-chain) ──

    it("figaro-cold-chain accepts a valid temperature window + recording interval", () => {
        const spec = parsedSpec(coldChainSpecRaw);
        expect(validateContent({
            tempClass: "refrigerated",
            tempMinC: 2,
            tempMaxC: 8,
            recordingIntervalSeconds: 900,
        }, spec).ok).toBe(true);
    });

    it("figaro-cold-chain accepts a free-form monitoring standard (no closed list)", () => {
        const spec = parsedSpec(coldChainSpecRaw);
        expect(validateContent({
            tempClass: "frozen",
            tempMinC: -25,
            tempMaxC: -18,
            recordingIntervalSeconds: 300,
            monitoringStandard: "EN 12830",
        }, spec).ok).toBe(true);
    });

    it("figaro-cold-chain rejects an unknown temperature class", () => {
        const spec = parsedSpec(coldChainSpecRaw);
        expect(refusals(validateContent({
            tempClass: "warm",
            tempMinC: 20,
            tempMaxC: 25,
            recordingIntervalSeconds: 900,
        }, spec))).toEqual([{ path: "$.tempClass", message: "value \"warm\" not in enum [frozen, refrigerated, cool, controlled-room-temp]" }]);
    });

    it("figaro-cold-chain rejects a missing recording interval (the periodicity is a committed term)", () => {
        const spec = parsedSpec(coldChainSpecRaw);
        expect(refusals(validateContent({
            tempClass: "frozen",
            tempMinC: -25,
            tempMaxC: -18,
        }, spec))).toEqual([{ path: "$.recordingIntervalSeconds", message: "required field \"recordingIntervalSeconds\" is missing" }]);
    });

    it("figaro-cold-chain rejects a missing temperature bound", () => {
        const spec = parsedSpec(coldChainSpecRaw);
        expect(refusals(validateContent({
            tempClass: "frozen",
            tempMinC: -25,
            recordingIntervalSeconds: 900,
        }, spec))).toEqual([{ path: "$.tempMaxC", message: "required field \"tempMaxC\" is missing" }]);
    });

    it("figaro-cold-chain stage-1 witness carries the period record (excursion derived, never stored)", () => {
        const spec = parsedSpec(coldChainSpecRaw);
        const record = {
            periodStart: "2026-07-10T08:00:00Z",
            periodEnd: "2026-07-10T12:00:00Z",
            observedMinC: 3,
            observedMaxC: 7,
        };
        expect(validateContent(record, spec, { stage: 1 }).ok).toBe(true);
        // The committed fields do NOT validate at the witness stage…
        expect(refusals(validateContent({
            tempClass: "refrigerated", tempMinC: 2, tempMaxC: 8, recordingIntervalSeconds: 900,
        }, spec, { stage: 1 }))).toEqual([{ path: "$.periodStart", message: "required field \"periodStart\" is missing" }, { path: "$.periodEnd", message: "required field \"periodEnd\" is missing" }, { path: "$.observedMinC", message: "required field \"observedMinC\" is missing" }, { path: "$.observedMaxC", message: "required field \"observedMaxC\" is missing" }, { path: "$.tempClass", message: "unknown field \"tempClass\" not declared in clause" }, { path: "$.tempMinC", message: "unknown field \"tempMinC\" not declared in clause" }, { path: "$.tempMaxC", message: "unknown field \"tempMaxC\" not declared in clause" }, { path: "$.recordingIntervalSeconds", message: "unknown field \"recordingIntervalSeconds\" not declared in clause" }]);
        // …and the witness does not validate against the committed fields.
        expect(refusals(validateContent(record, spec))).toEqual([{ path: "$.tempClass", message: "required field \"tempClass\" is missing" }, { path: "$.tempMinC", message: "required field \"tempMinC\" is missing" }, { path: "$.tempMaxC", message: "required field \"tempMaxC\" is missing" }, { path: "$.recordingIntervalSeconds", message: "required field \"recordingIntervalSeconds\" is missing" }, { path: "$.periodStart", message: "unknown field \"periodStart\" not declared in clause" }, { path: "$.periodEnd", message: "unknown field \"periodEnd\" not declared in clause" }, { path: "$.observedMinC", message: "unknown field \"observedMinC\" not declared in clause" }, { path: "$.observedMaxC", message: "unknown field \"observedMaxC\" not declared in clause" }]);
    });

    // ── figaro-freight-class (NMFC) ──

    it("figaro-freight-class accepts a valid NMFC class with item number", () => {
        const spec = parsedSpec(freightClassSpecRaw);
        expect(validateContent({
            nmfcClass: "70",
            nmfcItem: "156600",
        }, spec).ok).toBe(true);
    });

    it("figaro-freight-class accepts a class without the optional item number", () => {
        const spec = parsedSpec(freightClassSpecRaw);
        expect(validateContent({ nmfcClass: "100" }, spec).ok).toBe(true);
    });

    it("figaro-freight-class rejects an unknown class", () => {
        const spec = parsedSpec(freightClassSpecRaw);
        expect(refusals(validateContent({ nmfcClass: "73" }, spec))).toEqual([{ path: "$.nmfcClass", message: "value \"73\" not in enum [50, 55, 60, 65, 70, 77.5, 85, 92.5, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500]" }]);
    });

    // ── figaro-incoterms (ICC Incoterms® 2020) ──

    it("figaro-incoterms accepts a declared rule with its named place", () => {
        const spec = parsedSpec(incotermsSpecRaw);
        expect(validateContent({
            incotermsRule: "FOB",
            incotermsNamedPlace: "Port of Shanghai",
        }, spec).ok).toBe(true);
    });

    it("figaro-incoterms rejects a rule outside the standard's 11", () => {
        const spec = parsedSpec(incotermsSpecRaw);
        // DAT was retired by the 2020 edition (replaced by DPU).
        expect(refusals(validateContent({
            incotermsRule: "DAT",
            incotermsNamedPlace: "Rotterdam Terminal 4",
        }, spec))).toEqual([{ path: "$.incotermsRule", message: "value \"DAT\" not in enum [EXW, FCA, CPT, CIP, DAP, DPU, DDP, FAS, FOB, CFR, CIF]" }]);
    });

    it("figaro-incoterms rejects a rule without the named place", () => {
        const spec = parsedSpec(incotermsSpecRaw);
        expect(refusals(validateContent({ incotermsRule: "EXW" }, spec))).toEqual([{ path: "$.incotermsNamedPlace", message: "required field \"incotermsNamedPlace\" is missing" }]);
    });

    // ── figaro-credential (declared credential vs the issuing institution's register) ──

    it("figaro-credential accepts a declared credential with the register that issued it", () => {
        const spec = parsedSpec(credentialSpecRaw);
        expect(validateContent({
            credentialRegisterUri: "https://data.cityofnewyork.us/resource/xjfq-wh2d.json?license_number={id}",
            credentialTitle: "NYC TLC For-Hire Vehicle Driver License",
            credentialId: "500458",
        }, spec).ok).toBe(true);
    });

    it("figaro-credential accepts content without the optional title", () => {
        const spec = parsedSpec(credentialSpecRaw);
        expect(validateContent({
            credentialRegisterUri: "https://example.org/register?entry={id}",
            credentialId: "A-1",
        }, spec).ok).toBe(true);
    });

    it("figaro-credential rejects a declared register with no declared identifier", () => {
        const spec = parsedSpec(credentialSpecRaw);
        expect(refusals(validateContent({
            credentialRegisterUri: "https://example.org/register?entry={id}",
        }, spec))).toEqual([{ path: "$.credentialId", message: "required field \"credentialId\" is missing" }]);
    });

    // ── figaro-credential-proof (a presentation request, and the presentation at stage 1) ──

    it("figaro-credential-proof: the committed request validates, encodes and decodes back", () => {
        const spec = parsedSpec(credentialProofSpecRaw);
        const content = { presentationRequest: encodePresentationRequest({ holder: "seller", standard: "example-standard", query: { claim: "licensed" }, issuers: [] }) };
        expect(validateContent(content, spec).ok).toBe(true);
        expect(decodeContentFromSpec(spec, encodeContentFromSpec(spec, content))).toEqual(content);
    });

    it("figaro-credential-proof: the stage-1 presentation is attested with a fresh blinding value, and round-trips", () => {
        const spec = parsedSpec(credentialProofSpecRaw);
        const presentation = encodePresentation({ standard: "example-standard", presentation: "opaque" });
        const one = prepareAttestationContent(spec, { presentation }, { stage: 1 });
        const two = prepareAttestationContent(spec, { presentation }, { stage: 1 });
        expect(one.contentRef).not.toBe(two.contentRef);
        expect(decodeContentFromSpec(spec, one.content, { stage: 1 })).toEqual(one.values);
    });

    it("figaro-credential-proof refuses a committed request past its maxLength, and a stage-1 set with no blinding value", () => {
        const spec = parsedSpec(credentialProofSpecRaw);
        expect(refusals(validateContent({ presentationRequest: "x".repeat(8193) }, spec)).map((e) => e.path)).toEqual(["$.presentationRequest"]);
        expect(refusals(validateContent({ presentation: "{}" }, spec, { stage: 1 })).map((e) => e.path)).toEqual(["$.blinding"]);
    });

    // ── figaro-modalities ──

    it("figaro-modalities spec parses cleanly", () => {
        const result = parseClauseSpec(modalitiesSpecRaw);
        expect(result.ok).toBe(true);
    });

    it("figaro-modalities accepts each single-select modality", () => {
        const spec = parsedSpec(modalitiesSpecRaw);
        for (const modality of ["consume-onsite", "pickup", "delivery", "virtual"]) {
            expect(validateContent({ modality }, spec).ok).toBe(true);
        }
    });

    it("figaro-modalities rejects an unknown modality", () => {
        const spec = parsedSpec(modalitiesSpecRaw);
        expect(refusals(validateContent({ modality: "teleport" }, spec))).toEqual([{ path: "$.modality", message: "value \"teleport\" not in enum [consume-onsite, pickup, delivery, virtual]" }]);
    });

    it("figaro-modalities rejects a missing modality", () => {
        const spec = parsedSpec(modalitiesSpecRaw);
        expect(refusals(validateContent({}, spec))).toEqual([{ path: "$.modality", message: "required field \"modality\" is missing" }]);
    });

    // ── figaro-arbitration-kleros ──

    it("figaro-arbitration-kleros accepts a subcourt with default jurors", () => {
        const spec = parsedSpec(arbitrationKlerosSpecRaw);
        expect(validateContent({ klerosCourt: "general" }, spec).ok).toBe(true);
    });

    it("figaro-arbitration-kleros accepts a subcourt with explicit juror count", () => {
        const spec = parsedSpec(arbitrationKlerosSpecRaw);
        expect(validateContent({ klerosCourt: "blockchain-nontechnical", klerosMinJurors: 5 }, spec).ok).toBe(true);
    });

    it("figaro-arbitration-kleros rejects unknown klerosCourt", () => {
        const spec = parsedSpec(arbitrationKlerosSpecRaw);
        expect(refusals(validateContent({ klerosCourt: "small-claims" }, spec))).toEqual([{ path: "$.klerosCourt", message: "value \"small-claims\" not in enum [general, blockchain-nontechnical, blockchain-technical, english-language]" }]);
    });

    it("figaro-arbitration-kleros rejects missing klerosCourt", () => {
        const spec = parsedSpec(arbitrationKlerosSpecRaw);
        expect(refusals(validateContent({ klerosMinJurors: 3 }, spec))).toEqual([{ path: "$.klerosCourt", message: "required field \"klerosCourt\" is missing" }]);
    });

    // ── figaro-applicable-law ──

    it("figaro-applicable-law accepts state-law + named forum", () => {
        const spec = parsedSpec(applicableLawSpecRaw);
        expect(validateContent({ applicableLaw: "US-CA", forum: "JAMS-arbitration", language: "en" }, spec).ok).toBe(true);
    });

    it("figaro-applicable-law accepts a non-state legal order with its forum", () => {
        const spec = parsedSpec(applicableLawSpecRaw);
        expect(validateContent({ applicableLaw: "Sharia", forum: "Sharia-council", language: "ar" }, spec).ok).toBe(true);
    });

    it("figaro-applicable-law hardening rejects malformed shapes", () => {
        const spec = parsedSpec(applicableLawSpecRaw);
        // Each content differs from a valid one in one field, and carries the
        // required forum, so the one refusal is the shape under test.
        expect(validateContent({ applicableLaw: "US", forum: "ICC-arbitration" }, spec).ok).toBe(true);
        // applicableLaw: must be a hyphen-joined alnum token starting with a
        // letter. Both values are within the length bounds: only the pattern
        // refuses them.
        expect(refusals(validateContent({ applicableLaw: "US CA", forum: "ICC-arbitration" }, spec))).toEqual([{ path: "$.applicableLaw", message: "string does not match pattern ^[A-Za-z][A-Za-z0-9-]{1,15}$" }]);
        expect(refusals(validateContent({ applicableLaw: "-US", forum: "ICC-arbitration" }, spec))).toEqual([{ path: "$.applicableLaw", message: "string does not match pattern ^[A-Za-z][A-Za-z0-9-]{1,15}$" }]);
        // forum: empty string is not a valid value.
        expect(refusals(validateContent({ applicableLaw: "US", forum: "" }, spec))).toEqual([{ path: "$.forum", message: "string shorter than minLength 1" }, { path: "$.forum", message: "string does not match pattern ^[A-Za-z0-9][A-Za-z0-9 ./-]{0,63}$" }]);
        // language: ISO 639 / BCP 47 shape — a full word is not a code.
        expect(refusals(validateContent({ applicableLaw: "US", forum: "ICC-arbitration", language: "english" }, spec))).toEqual([{ path: "$.language", message: "string does not match pattern ^[A-Za-z]{2,3}(-[A-Za-z]{2,4})?$" }]);
    });

    it("figaro-applicable-law requires the forum once the clause is composed; the language stays optional", () => {
        const spec = parsedSpec(applicableLawSpecRaw);
        expect(refusals(validateContent({ applicableLaw: "EU" }, spec))).toEqual([{ path: "$.forum", message: "required field \"forum\" is missing" }]);
        expect(validateContent({ applicableLaw: "EU", forum: "ICC-arbitration" }, spec).ok).toBe(true);
    });

    it("figaro-applicable-law rejects missing applicableLaw", () => {
        const spec = parsedSpec(applicableLawSpecRaw);
        expect(refusals(validateContent({ forum: "JAMS-arbitration" }, spec))).toEqual([{ path: "$.applicableLaw", message: "required field \"applicableLaw\" is missing" }]);
    });

    it("figaro-applicable-law rejects applicableLaw shorter than 2 chars", () => {
        const spec = parsedSpec(applicableLawSpecRaw);
        expect(refusals(validateContent({ applicableLaw: "U", forum: "ICC-arbitration" }, spec))).toEqual([{ path: "$.applicableLaw", message: "string shorter than minLength 2" }, { path: "$.applicableLaw", message: "string does not match pattern ^[A-Za-z][A-Za-z0-9-]{1,15}$" }]);
    });

    // ── figaro-emissions (disclosure: free-form standard; no stored scope —
    //    a reader derives scope from its position in the topology) ──

    it("figaro-emissions spec parses cleanly", () => {
        expect(parseClauseSpec(emissionsSpecRaw).ok).toBe(true);
    });

    it("figaro-emissions accepts a named standard", () => {
        const spec = parsedSpec(emissionsSpecRaw);
        expect(validateContent({ standard: "ISO 14064" }, spec).ok).toBe(true);
    });

    it("figaro-emissions accepts ANY free-form standard (no closed taxonomy)", () => {
        const spec = parsedSpec(emissionsSpecRaw);
        expect(validateContent({ standard: "My bespoke methodology v9" }, spec).ok).toBe(true);
    });

    it("figaro-emissions declares no scope field (scope is reader-derived, never stored)", () => {
        const spec = parsedSpec(emissionsSpecRaw);
        expect(spec.fields.some((f) => f.name === "scope")).toBe(false);
    });

    it("figaro-emissions rejects an empty standard", () => {
        const spec = parsedSpec(emissionsSpecRaw);
        expect(refusals(validateContent({ standard: "" }, spec))).toEqual([{ path: "$.standard", message: "string shorter than minLength 1" }]);
    });

    it("figaro-emissions stage-1 witness carries measured grams (no sister measurement clause)", () => {
        const spec = parsedSpec(emissionsSpecRaw);
        expect(validateContent({ gramsCO2e: 1200 }, spec, { stage: 1 }).ok).toBe(true);
        expect(refusals(validateContent({ gramsCO2e: -1 }, spec, { stage: 1 }))).toEqual([{ path: "$.gramsCO2e", message: "value -1 is below min 0" }]);
        // The committed disclosure does not validate at the witness stage…
        expect(refusals(validateContent({ standard: "ISO 14064" }, spec, { stage: 1 }))).toEqual([{ path: "$.gramsCO2e", message: "required field \"gramsCO2e\" is missing" }, { path: "$.standard", message: "unknown field \"standard\" not declared in clause" }]);
        // …and grams do not validate as committed content.
        expect(refusals(validateContent({ gramsCO2e: 1200 }, spec))).toEqual([{ path: "$.standard", message: "required field \"standard\" is missing" }, { path: "$.gramsCO2e", message: "unknown field \"gramsCO2e\" not declared in clause" }]);
    });

    // ── figaro-proximity-policy ──

    it("figaro-proximity-policy accepts each declared band as a single-element list", () => {
        const spec = parsedSpec(proximityPolicySpecRaw);
        for (const band of ["zone-wifi", "nearby-ble", "contact-nfc"]) {
            expect(validateContent({ bands: [band] }, spec).ok).toBe(true);
        }
    });

    it("figaro-proximity-policy accepts multi-band offers", () => {
        const spec = parsedSpec(proximityPolicySpecRaw);
        expect(validateContent({ bands: ["nearby-ble", "contact-nfc"] }, spec).ok).toBe(true);
    });

    it("figaro-proximity-policy rejects empty bands array", () => {
        const spec = parsedSpec(proximityPolicySpecRaw);
        expect(refusals(validateContent({ bands: [] }, spec))).toEqual([{ path: "$.bands", message: "array shorter than minItems 1" }]);
    });

    it("figaro-proximity-policy rejects an unknown band", () => {
        const spec = parsedSpec(proximityPolicySpecRaw);
        expect(refusals(validateContent({ bands: ["psychic"] }, spec))).toEqual([{ path: "$.bands[0]", message: "value \"psychic\" not in enum [zone-wifi, nearby-ble, precise-uwb, contact-nfc]" }]);
    });

    it("figaro-proximity-policy rejects unknown fields (closed clause — the proof lives in the witness stage)", () => {
        const spec = parsedSpec(proximityPolicySpecRaw);
        expect(refusals(validateContent({
            bands: ["contact-nfc"],
            nonce: "0x" + "ab".repeat(32),
        }, spec))).toEqual([{ path: "$.nonce", message: "unknown field \"nonce\" not declared in clause" }]);
    });

    it("figaro-proximity-policy stage-1 witness carries the detected band (sufficiency read-time-derived)", () => {
        const spec = parsedSpec(proximityPolicySpecRaw);
        expect(validateContent({ band: "zone-wifi" }, spec, { stage: 1 }).ok).toBe(true);
        expect(validateContent(
            { band: "zone-wifi", evidenceUri: "ipfs://bafy.../bssid-artifact" },
            spec, { stage: 1 },
        ).ok).toBe(true);
        expect(refusals(validateContent({ band: "psychic" }, spec, { stage: 1 }))).toEqual([{ path: "$.band", message: "value \"psychic\" not in enum [zone-wifi, nearby-ble, precise-uwb, contact-nfc]" }]);
        // The committed policy shape does not validate at the witness stage.
        expect(refusals(validateContent({ bands: ["zone-wifi"] }, spec, { stage: 1 }))).toEqual([{ path: "$.band", message: "required field \"band\" is missing" }, { path: "$.bands", message: "unknown field \"bands\" not declared in clause" }]);
    });

    // ── figaro-merchant-process ──

    it("figaro-merchant-process accepts each known eventType", () => {
        const spec = parsedSpec(merchantSpecRaw);
        for (const e of ["prep-started", "ready-for-pickup", "handed-off"]) {
            expect(validateContent({ eventType: e }, spec).ok).toBe(true);
        }
    });

    it("figaro-merchant-process rejects unknown eventType", () => {
        const spec = parsedSpec(merchantSpecRaw);
        expect(refusals(validateContent({ eventType: "burned-the-meal" }, spec))).toEqual([{ path: "$.eventType", message: "value \"burned-the-meal\" not in enum [prep-started, ready-for-pickup, handed-off]" }]);
    });

    // ── figaro-courier-process ──

    it("figaro-courier-process accepts each known eventType", () => {
        const spec = parsedSpec(courierSpecRaw);
        for (const e of ["en-route-pickup", "arrived-pickup", "in-transit", "arrived-dropoff", "completed"]) {
            expect(validateContent({ eventType: e }, spec).ok).toBe(true);
        }
    });

    it("figaro-courier-process rejects unknown eventType", () => {
        const spec = parsedSpec(courierSpecRaw);
        expect(refusals(validateContent({ eventType: "teleported" }, spec))).toEqual([{ path: "$.eventType", message: "value \"teleported\" not in enum [en-route-pickup, arrived-pickup, in-transit, arrived-dropoff, completed]" }]);
    });

    // ── figaro-dimweight (dimensional/volumetric billed weight) ──

    it("figaro-dimweight accepts a billed weight with its divisor", () => {
        const spec = parsedSpec(dimweightSpecRaw);
        expect(validateContent({ billedMassGrams: 5000, divisor: 5000 }, spec).ok).toBe(true);
    });

    it("figaro-dimweight rejects a zero billed weight", () => {
        const spec = parsedSpec(dimweightSpecRaw);
        expect(refusals(validateContent({ billedMassGrams: 0, divisor: 5000 }, spec))).toEqual([{ path: "$.billedMassGrams", message: "value 0 is below min 1" }]);
    });

    it("figaro-dimweight rejects a missing divisor (billed weight is not reproducible without it)", () => {
        const spec = parsedSpec(dimweightSpecRaw);
        expect(refusals(validateContent({ billedMassGrams: 5000 }, spec))).toEqual([{ path: "$.divisor", message: "required field \"divisor\" is missing" }]);
    });

    // ── figaro-handoff (physical hand-off point) ──

    it("figaro-handoff accepts each declared hand-off kind as a single-element list", () => {
        const spec = parsedSpec(handoffSpecRaw);
        for (const kind of ["face-to-face", "dead-drop", "parking-area", "locker"]) {
            expect(validateContent({ handoff: [kind] }, spec).ok).toBe(true);
        }
    });

    it("figaro-handoff accepts multiple hand-off kinds", () => {
        const spec = parsedSpec(handoffSpecRaw);
        expect(validateContent({ handoff: ["face-to-face", "locker"] }, spec).ok).toBe(true);
    });

    it("figaro-handoff rejects an empty hand-off list", () => {
        const spec = parsedSpec(handoffSpecRaw);
        expect(refusals(validateContent({ handoff: [] }, spec))).toEqual([{ path: "$.handoff", message: "array shorter than minItems 1" }]);
    });

    it("figaro-handoff rejects an unknown hand-off kind", () => {
        const spec = parsedSpec(handoffSpecRaw);
        expect(refusals(validateContent({ handoff: ["teleport"] }, spec))).toEqual([{ path: "$.handoff[0]", message: "value \"teleport\" not in enum [face-to-face, dead-drop, parking-area, locker]" }]);
    });

    // ── figaro-schedule ──

    it("figaro-schedule spec parses cleanly", () => {
        expect(parseClauseSpec(scheduleSpecRaw).ok).toBe(true);
    });

    it("figaro-schedule accepts a valid committed window", () => {
        const spec = parsedSpec(scheduleSpecRaw);
        expect(validateContent({
            windowStart: "2026-07-22T09:00:00Z",
            windowEnd: "2026-07-22T12:30:00Z",
        }, spec).ok).toBe(true);
    });

    it("figaro-schedule rejects a non-datetime bound and a missing bound", () => {
        const spec = parsedSpec(scheduleSpecRaw);
        // The iso-datetime format is the SPEC's gate, not a frontend's.
        expect(refusals(validateContent({
            windowStart: "tomorrow morning",
            windowEnd: "2026-07-22T12:30:00Z",
        }, spec))).toEqual([{ path: "$.windowStart", message: "string does not match format iso-datetime" }]);
        // windowEnd is required.
        expect(refusals(validateContent({ windowStart: "2026-07-22T09:00:00Z" }, spec))).toEqual([{ path: "$.windowEnd", message: "required field \"windowEnd\" is missing" }]);
    });

    // ── figaro-data-license ──

    it("figaro-data-license spec parses cleanly", () => {
        expect(parseClauseSpec(dataLicenseSpecRaw).ok).toBe(true);
    });

    it("figaro-data-license accepts a full grant and round-trips through the generic encoder", () => {
        const spec = parsedSpec(dataLicenseSpecRaw);
        const grant = {
            licenseScope: "Depot lane telemetry, 2026 H1",
            purpose: "internal analytics only",
            access: "snapshot",
            redistribution: "prohibited",
            sourceProcesses: ["0x" + "ab".repeat(32), "0x" + "cd".repeat(32)],
        };
        expect(validateContent(grant, spec).ok).toBe(true);
        const encoded = encodeContentFromSpec(spec, grant);
        expect(decodeContentFromSpec(spec, encoded)).toEqual(grant);
    });

    it("figaro-data-license rejects an undeclared access mode", () => {
        const spec = parsedSpec(dataLicenseSpecRaw);
        expect(refusals(validateContent({
            licenseScope: "Depot lane telemetry, 2026 H1",
            access: "perpetual",
            redistribution: "prohibited",
        }, spec))).toEqual([{ path: "$.access", message: "value \"perpetual\" not in enum [snapshot, stream]" }]);
    });

    // ── figaro-data-terms ──

    it("figaro-data-terms spec parses cleanly and pins the regime as a designer fill", () => {
        const parsed = parseClauseSpec(dataTermsSpecRaw);
        expect(parsed.ok).toBe(true);
        const fills = (dataTermsSpecRaw as { block?: { design?: { fills?: string[] } } })
            .block?.design?.fills;
        expect(fills).toEqual(["disclosure"]);
    });

    it("figaro-data-terms accepts a regime + buyer choice and round-trips through the generic encoder", () => {
        const spec = parsedSpec(dataTermsSpecRaw);
        const terms = { disclosure: "each-own", buyerDisclosure: "permit" };
        expect(validateContent(terms, spec).ok).toBe(true);
        const encoded = encodeContentFromSpec(spec, terms);
        expect(decodeContentFromSpec(spec, encoded)).toEqual(terms);
    });

    it("figaro-data-terms rejects a missing buyer choice — consent is explicit, never inferred", () => {
        const spec = parsedSpec(dataTermsSpecRaw);
        expect(refusals(validateContent({ disclosure: "closed" }, spec))).toEqual([{ path: "$.buyerDisclosure", message: "required field \"buyerDisclosure\" is missing" }]);
    });

    // ── figaro-chain-of-custody ──

    it("figaro-chain-of-custody spec parses cleanly", () => {
        expect(parseClauseSpec(chainOfCustodySpecRaw).ok).toBe(true);
    });

    it("figaro-chain-of-custody accepts a committed scheme and round-trips through the generic encoder", () => {
        const spec = parsedSpec(chainOfCustodySpecRaw);
        const committed = {
            custodyScheme: "ISO 17712 high-security bolt seal on ISO 6346 container",
            unitIdentifier: "MSKU1234567",
        };
        expect(validateContent(committed, spec).ok).toBe(true);
        const encoded = encodeContentFromSpec(spec, committed);
        expect(decodeContentFromSpec(spec, encoded)).toEqual(committed);
    });

    it("figaro-chain-of-custody stage-1 witness round-trips a custody event", () => {
        const spec = parsedSpec(chainOfCustodySpecRaw);
        const event = {
            event: "inspected-intact",
            unitIdentifier: "MSKU1234567",
            sealIdentifier: "SL-4471",
            locationGeohash: "u4pruy",
            occurredAt: "2026-08-01T10:00:00Z",
            evidenceUri: "ipfs://bafyseal",
        };
        expect(validateContent(event, spec, { stage: 1 }).ok).toBe(true);
        const encoded = encodeContentFromSpec(spec, event, { stage: 1 });
        expect(decodeContentFromSpec(spec, encoded, { stage: 1 })).toEqual(event);
    });

    it("figaro-chain-of-custody stage 1 refuses a public locationGeohash finer than the six-character cap", () => {
        // The field declares the static format geohash and no disposition, so
        // it is public: the grain cap applies, under the spec's maxLength of 12.
        const spec = parsedSpec(chainOfCustodySpecRaw);
        const result = validateContent({
            event: "inspected-intact",
            unitIdentifier: "MSKU1234567",
            locationGeohash: "u4pruydqq",
            occurredAt: "2026-08-01T10:00:00Z",
        }, spec, { stage: 1 });
        expect(result.ok).toBe(false);
        expect(narrow(result, "ok", false).errors.map((e) => e.path)).toEqual(["$.locationGeohash"]);
    });

    it("figaro-chain-of-custody rejects a missing scheme and an undeclared custody event", () => {
        const spec = parsedSpec(chainOfCustodySpecRaw);
        expect(refusals(validateContent({ unitIdentifier: "MSKU1234567" }, spec))).toEqual([{ path: "$.custodyScheme", message: "required field \"custodyScheme\" is missing" }]);
        expect(refusals(validateContent({
            event: "opened",
            unitIdentifier: "MSKU1234567",
            occurredAt: "2026-08-01T10:00:00Z",
        }, spec, { stage: 1 }))).toEqual([{ path: "$.event", message: "value \"opened\" not in enum [applied, inspected-intact, transferred, breached, removed]" }]);
    });

    // ── figaro-property-transfer ──

    it("figaro-property-transfer spec parses cleanly", () => {
        expect(parseClauseSpec(propertyTransferSpecRaw).ok).toBe(true);
    });

    it("figaro-property-transfer accepts the designer's anticipated events and round-trips through the generic encoder", () => {
        const spec = parsedSpec(propertyTransferSpecRaw);
        const committed = { anticipatedEvents: ["Cargo resold in transit", "Title passed to the letter-of-credit bank"] };
        expect(validateContent(committed, spec).ok).toBe(true);
        const encoded = encodeContentFromSpec(spec, committed);
        expect(decodeContentFromSpec(spec, encoded)).toEqual(committed);
    });

    it("figaro-property-transfer stage-1 witness round-trips a resale in transit netted by two transfers", () => {
        const spec = parsedSpec(propertyTransferSpecRaw);
        // The external-events paper's worked case: the carrier and the
        // warehouse each send the shipper the payment the schedule owes them.
        const shipper = "0x" + "11".repeat(20);
        const variation = {
            event: "Consignment resold to a new owner mid-voyage",
            instrumentHash: "0x" + "b1".repeat(32),
            transfers: [
                { from: "0x" + "22".repeat(20), to: shipper, amount: "30000000000000000000" },
                { from: "0x" + "33".repeat(20), to: shipper, amount: "5000000000000000000" },
            ],
            revisedTermsHash: "0x" + "c2".repeat(32),
            revisedTermsUri: "ipfs://bafyrevisedterms",
        };
        expect(validateContent(variation, spec, { stage: 1 }).ok).toBe(true);
        const encoded = encodeContentFromSpec(spec, variation, { stage: 1 });
        expect(decodeContentFromSpec(spec, encoded, { stage: 1 })).toEqual(variation);
    });

    it("figaro-property-transfer stage-1 accepts a variation that moves no value and names no instrument", () => {
        const spec = parsedSpec(propertyTransferSpecRaw);
        const variation = {
            event: "Discharge port changed to Antwerp",
            transfers: [],
            revisedTermsHash: "0x" + "d3".repeat(32),
        };
        expect(validateContent(variation, spec, { stage: 1 }).ok).toBe(true);
        const encoded = encodeContentFromSpec(spec, variation, { stage: 1 });
        expect(decodeContentFromSpec(spec, encoded, { stage: 1 })).toMatchObject(variation);
    });

    it("figaro-property-transfer rejects no anticipated event, a zero transfer, and a variation without its revised terms", () => {
        const spec = parsedSpec(propertyTransferSpecRaw);
        expect(refusals(validateContent({ anticipatedEvents: [] }, spec))).toEqual([{ path: "$.anticipatedEvents", message: "array shorter than minItems 1" }]);
        const base = {
            event: "Cargo resold in transit",
            transfers: [{ from: "0x" + "22".repeat(20), to: "0x" + "11".repeat(20), amount: "0" }],
            revisedTermsHash: "0x" + "c2".repeat(32),
        };
        expect(refusals(validateContent(base, spec, { stage: 1 }))).toEqual([{ path: "$.transfers[0].amount", message: "value 0 is below min 1" }]);
        expect(refusals(validateContent({ event: "Cargo resold in transit", transfers: [] }, spec, { stage: 1 }))).toEqual([{ path: "$.revisedTermsHash", message: "required field \"revisedTermsHash\" is missing" }]);
    });

    // ── figaro-acceptance-criteria ──

    it("figaro-acceptance-criteria spec parses cleanly", () => {
        expect(parseClauseSpec(acceptanceCriteriaSpecRaw).ok).toBe(true);
    });

    it("figaro-acceptance-criteria accepts a committed basis and round-trips through the generic encoder", () => {
        const spec = parsedSpec(acceptanceCriteriaSpecRaw);
        const committed = {
            acceptanceBasis: "AQL 2.5 per ISO 2859-1 against PO 4711",
            criteriaHash: "0x" + "ef".repeat(32),
            criteriaUri: "ipfs://bafycriteria",
        };
        expect(validateContent(committed, spec).ok).toBe(true);
        const encoded = encodeContentFromSpec(spec, committed);
        expect(decodeContentFromSpec(spec, encoded)).toEqual(committed);
    });

    it("figaro-acceptance-criteria stage-1 witness round-trips an outcome", () => {
        const spec = parsedSpec(acceptanceCriteriaSpecRaw);
        const outcome = {
            outcome: "conditionally-accepted",
            occurredAt: "2026-08-02T15:30:00Z",
            evidenceUri: "ipfs://bafyinspection",
        };
        expect(validateContent(outcome, spec, { stage: 1 }).ok).toBe(true);
        const encoded = encodeContentFromSpec(spec, outcome, { stage: 1 });
        expect(decodeContentFromSpec(spec, encoded, { stage: 1 })).toEqual(outcome);
    });

    it("figaro-acceptance-criteria rejects a malformed criteria hash and an undeclared outcome", () => {
        const spec = parsedSpec(acceptanceCriteriaSpecRaw);
        // criteriaHash carries the bytes32-hex format — the SPEC's gate.
        expect(refusals(validateContent({
            acceptanceBasis: "AQL 2.5 per ISO 2859-1 against PO 4711",
            criteriaHash: "not-hex",
        }, spec))).toEqual([{ path: "$.criteriaHash", message: "string does not match format bytes32-hex" }]);
        expect(refusals(validateContent({
            outcome: "rejected",
            occurredAt: "2026-08-02T15:30:00Z",
        }, spec, { stage: 1 }))).toEqual([{ path: "$.outcome", message: "value \"rejected\" not in enum [conforming, non-conforming, conditionally-accepted]" }]);
    });

});
