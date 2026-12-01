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

describe("example clause specs — parse + validate sample content", () => {
    // ── figaro-commerce ──

    it("figaro-commerce spec parses cleanly", () => {
        expect(parseClauseSpec(commerceSpecRaw).ok).toBe(true);
    });

    it("figaro-commerce accepts an order's line items, and an empty list", () => {
        const parsed = parseClauseSpec(commerceSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({
            lineItems: [{ itemId: "burger-001", name: "Cheeseburger", quantity: 2, unitPrice: "500000000000000000" }],
        }, parsed.spec).ok).toBe(true);
        expect(validateContent({ lineItems: [] }, parsed.spec).ok).toBe(true);
    });

    it("figaro-commerce declares only the line items: the payment and the token are the commitment's", () => {
        expect((commerceSpecRaw as { fields: { name: string }[] }).fields.map((f) => f.name)).toEqual(["lineItems"]);
        const parsed = parseClauseSpec(commerceSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        for (const restated of [{ payment: "1000000000000000000" }, { currency: "0x" + "ab".repeat(20) }]) {
            expect(validateContent({ ...restated, lineItems: [] }, parsed.spec).ok).toBe(false);
        }
    });

    // ── figaro-content-handoff ──

    it("figaro-content-handoff spec parses cleanly and declares its stage-1 witness as a private set with one blinding field", () => {
        const parsed = parseClauseSpec(contentHandoffSpecRaw);
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        const stage = parsed.spec.stages?.[1] ?? [];
        expect(stage.map((f) => f.name)).toEqual(["contentHash", "contentUri", "blinding"]);
        expect(stage.every((f) => f.disposition === "private")).toBe(true);
        expect(stage.filter((f) => f.blinding === true).map((f) => f.name)).toEqual(["blinding"]);
    });

    it("figaro-content-handoff accepts a mode set and rejects an empty one (the digital twin of the hand-off point)", () => {
        const parsed = parseClauseSpec(contentHandoffSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ contentHandoff: ["encrypted-transfer", "public-release"] }, parsed.spec).ok).toBe(true);
        expect(validateContent({ contentHandoff: [] }, parsed.spec).ok).toBe(false);
        expect(validateContent({ contentHandoff: ["carrier-pigeon"] }, parsed.spec).ok).toBe(false);
    });

    // ── figaro-utility-token ──

    it("figaro-utility-token spec parses cleanly and declares its token pin as a designer fill", () => {
        const parsed = parseClauseSpec(utilityTokenSpecRaw);
        expect(parsed.ok).toBe(true);
        // The designer authors the token pin into the assembly (block.design.fills)
        // — the tailoring that adapts the generic assembly, and the
        // declaration every pin lookup routes on.
        expect((utilityTokenSpecRaw as { block: { design: { fills: string[] } } }).block.design.fills).toEqual(["currency"]);
    });

    it("figaro-utility-token accepts a token address and rejects prose", () => {
        const parsed = parseClauseSpec(utilityTokenSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ currency: "0x" + "ab".repeat(20) }, parsed.spec).ok).toBe(true);
        expect(validateContent({ currency: "the MARIA token" }, parsed.spec).ok).toBe(false);
    });


    // ── figaro-geolocation ──

    it("figaro-geolocation accepts a valid pair under the default standard", () => {
        const parsed = parseClauseSpec(geolocationSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({
            geocodeStandard: "geohash",
            origin: "u4pruy",
            destination: "9q8yyk",
        }, parsed.spec).ok).toBe(true);
    });

    it("figaro-geolocation refuses a standard whose grain the engines do not cap", () => {
        const parsed = parseClauseSpec(geolocationSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        // The reference clause names only the standards the engines cap; a
        // clause that needs another standard is a clause of its own
        // (docs/DESIGN_DECISIONS.md, the entry on the grain cap's firmness).
        const standard = parsed.spec.fields.find((f) => f.name === "geocodeStandard");
        expect(standard?.type === "enum" && standard.values).toEqual(["geohash", "h3", "s2", "olc"]);
        expect(validateContent({
            geocodeStandard: "iso3166-2",
            origin: "DE-BY",
            destination: "US-NY",
        }, parsed.spec).ok).toBe(false);
    });

    it("figaro-geolocation rejects a code past the shape cap — the cap is the SPEC's, not a frontend's", () => {
        const parsed = parseClauseSpec(geolocationSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({
            geocodeStandard: "geohash",
            origin: "u4pruydqqvj8pr4h4kjkjfa4knvokjhpqrstuv",
            destination: "9q8yyk",
        }, parsed.spec).ok).toBe(false);
    });

    it("figaro-geolocation rejects a pair with no declared standard — the standard is required", () => {
        const parsed = parseClauseSpec(geolocationSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        // Character grammar is per-standard and lives with readers/frontends
        // (the emissions-methodology pattern); what off-chain validation enforces is the
        // DECLARATION: no code means anything without its standard.
        expect(validateContent({
            origin: "u4pruy",
            destination: "9q8yyk",
        }, parsed.spec).ok).toBe(false);
    });

    // The grain cap, cap(disposition, geocodeStandard): the spec carries the
    // structural ceiling (maxLength 32) and the attributes (disposition,
    // formatFromField); validation applies the geohash cap the attributes name.
    it("figaro-geolocation refuses a public geohash finer than six characters and accepts six", () => {
        const parsed = parseClauseSpec(geolocationSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        const door = validateContent({
            geocodeStandard: "geohash",
            origin: "u4pruydqq",
            destination: "9q8yyk",
        }, parsed.spec);
        expect(door.ok).toBe(false);
        const doorErrors = narrow(door, "ok", false).errors;
        expect(doorErrors).toHaveLength(1);
        expect(doorErrors[0].path).toBe("$.origin");
        expect(doorErrors[0].message).toMatch(/public geohash carries at most 6 characters/);
        expect(validateContent({
            geocodeStandard: "geohash",
            origin: "u4pruy",
            destination: "9q8yyk",
        }, parsed.spec).ok).toBe(true);
    });

    it("figaro-geolocation with a private disposition accepts twelve geohash characters and refuses thirteen", () => {
        const privateRaw = {
            ...geolocationSpecRaw,
            // A clause is withheld as a whole, so every field turns private,
            // and the private set declares its blinding field.
            fields: [
                ...geolocationSpecRaw.fields.map((f) => ({ ...f, disposition: "private" })),
                { name: "blinding", type: "string", format: "bytes32-hex", required: true, disposition: "private", blinding: true },
            ],
        };
        const parsed = parseClauseSpec(privateRaw);
        if (!parsed.ok) throw new Error("spec failed to parse: " + JSON.stringify(parsed.errors));
        expect(validateContent({
            geocodeStandard: "geohash",
            origin: "u4pruydqqvj8",
            destination: "9q8yyk8yuv2z",
            blinding: `0x${"5a".repeat(32)}`,
        }, parsed.spec).ok).toBe(true);
        const finer = validateContent({
            geocodeStandard: "geohash",
            origin: "u4pruydqqvj8p",
            destination: "9q8yyk8yuv2z",
            blinding: `0x${"5a".repeat(32)}`,
        }, parsed.spec);
        expect(finer.ok).toBe(false);
        expect(narrow(finer, "ok", false).errors.map((e) => e.path)).toEqual(["$.origin"]);
    });

    it.each([
        { standard: "h3", atCap: "8828308281fffff", past: "8928308280fffff" },
        { standard: "s2", atCap: "89c259b4", past: "89c259b1" },
        { standard: "olc", atCap: "8FVC9G00+", past: "8FVC9G8F+" },
    ])("figaro-geolocation caps a public $standard code at the neighborhood, and refuses one grade finer", ({ standard, atCap, past }) => {
        const parsed = parseClauseSpec(geolocationSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ geocodeStandard: standard, origin: atCap, destination: atCap }, parsed.spec).ok).toBe(true);
        const finer = validateContent({ geocodeStandard: standard, origin: atCap, destination: past }, parsed.spec);
        expect(finer.ok).toBe(false);
        expect(narrow(finer, "ok", false).errors.map((e) => e.path)).toEqual(["$.destination"]);
        // A value that is no code of the standard has no grain to read, and is refused.
        expect(validateContent({ geocodeStandard: standard, origin: atCap, destination: "x".repeat(8) }, parsed.spec).ok).toBe(false);
    });

    it("figaro-geolocation rejects missing required fields", () => {
        const parsed = parseClauseSpec(geolocationSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({
            originGeohash: "u",
        }, parsed.spec).ok).toBe(false);
    });

    // ── figaro-cargo ──

    it("figaro-cargo accepts a valid mass/volume pair", () => {
        const parsed = parseClauseSpec(cargoSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ massGrams: 500, volumeMl: 1000 }, parsed.spec).ok).toBe(true);
    });

    it("figaro-cargo rejects zero mass", () => {
        const parsed = parseClauseSpec(cargoSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ massGrams: 0, volumeMl: 1 }, parsed.spec).ok).toBe(false);
    });

    it("figaro-cargo rejects zero volume", () => {
        const parsed = parseClauseSpec(cargoSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ massGrams: 1, volumeMl: 0 }, parsed.spec).ok).toBe(false);
    });

    // ── figaro-hazmat (UN dangerous goods) ──

    it("figaro-hazmat accepts a valid dangerous-goods declaration", () => {
        const parsed = parseClauseSpec(hazmatSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({
            unNumber: "UN1203",
            properShippingName: "Petrol",
            hazardClass: "3",
            packingGroup: "II",
        }, parsed.spec).ok).toBe(true);
    });

    it("figaro-hazmat accepts an omitted (optional) packing group", () => {
        const parsed = parseClauseSpec(hazmatSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({
            unNumber: "UN1971",
            properShippingName: "Methane, compressed",
            hazardClass: "2",
        }, parsed.spec).ok).toBe(true);
    });

    it("figaro-hazmat rejects a malformed UN number", () => {
        const parsed = parseClauseSpec(hazmatSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({
            unNumber: "1203",
            properShippingName: "Petrol",
            hazardClass: "3",
        }, parsed.spec).ok).toBe(false);
    });

    it("figaro-hazmat rejects an unknown hazard class", () => {
        const parsed = parseClauseSpec(hazmatSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({
            unNumber: "UN1203",
            properShippingName: "Petrol",
            hazardClass: "10",
        }, parsed.spec).ok).toBe(false);
    });

    // ── figaro-cold-chain (GDP cold-chain) ──

    it("figaro-cold-chain accepts a valid temperature window + recording interval", () => {
        const parsed = parseClauseSpec(coldChainSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({
            tempClass: "refrigerated",
            tempMinC: 2,
            tempMaxC: 8,
            recordingIntervalSeconds: 900,
        }, parsed.spec).ok).toBe(true);
    });

    it("figaro-cold-chain accepts a free-form monitoring standard (no closed list)", () => {
        const parsed = parseClauseSpec(coldChainSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({
            tempClass: "frozen",
            tempMinC: -25,
            tempMaxC: -18,
            recordingIntervalSeconds: 300,
            monitoringStandard: "EN 12830",
        }, parsed.spec).ok).toBe(true);
    });

    it("figaro-cold-chain rejects an unknown temperature class", () => {
        const parsed = parseClauseSpec(coldChainSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({
            tempClass: "warm",
            tempMinC: 20,
            tempMaxC: 25,
            recordingIntervalSeconds: 900,
        }, parsed.spec).ok).toBe(false);
    });

    it("figaro-cold-chain rejects a missing recording interval (the periodicity is a committed term)", () => {
        const parsed = parseClauseSpec(coldChainSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({
            tempClass: "frozen",
            tempMinC: -25,
            tempMaxC: -18,
        }, parsed.spec).ok).toBe(false);
    });

    it("figaro-cold-chain rejects a missing temperature bound", () => {
        const parsed = parseClauseSpec(coldChainSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({
            tempClass: "frozen",
            tempMinC: -25,
            recordingIntervalSeconds: 900,
        }, parsed.spec).ok).toBe(false);
    });

    it("figaro-cold-chain stage-1 witness carries the period record (excursion derived, never stored)", () => {
        const parsed = parseClauseSpec(coldChainSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        const record = {
            periodStart: "2026-07-10T08:00:00Z",
            periodEnd: "2026-07-10T12:00:00Z",
            observedMinC: 3,
            observedMaxC: 7,
        };
        expect(validateContent(record, parsed.spec, { stage: 1 }).ok).toBe(true);
        // The committed fields do NOT validate at the witness stage…
        expect(validateContent({
            tempClass: "refrigerated", tempMinC: 2, tempMaxC: 8, recordingIntervalSeconds: 900,
        }, parsed.spec, { stage: 1 }).ok).toBe(false);
        // …and the witness does not validate against the committed fields.
        expect(validateContent(record, parsed.spec).ok).toBe(false);
    });

    // ── figaro-freight-class (NMFC) ──

    it("figaro-freight-class accepts a valid NMFC class with item number", () => {
        const parsed = parseClauseSpec(freightClassSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({
            nmfcClass: "70",
            nmfcItem: "156600",
        }, parsed.spec).ok).toBe(true);
    });

    it("figaro-freight-class accepts a class without the optional item number", () => {
        const parsed = parseClauseSpec(freightClassSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ nmfcClass: "100" }, parsed.spec).ok).toBe(true);
    });

    it("figaro-freight-class rejects an unknown class", () => {
        const parsed = parseClauseSpec(freightClassSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ nmfcClass: "73" }, parsed.spec).ok).toBe(false);
    });

    // ── figaro-incoterms (ICC Incoterms® 2020) ──

    it("figaro-incoterms accepts a declared rule with its named place", () => {
        const parsed = parseClauseSpec(incotermsSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({
            incotermsRule: "FOB",
            incotermsNamedPlace: "Port of Shanghai",
        }, parsed.spec).ok).toBe(true);
    });

    it("figaro-incoterms rejects a rule outside the standard's 11", () => {
        const parsed = parseClauseSpec(incotermsSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        // DAT was retired by the 2020 edition (replaced by DPU).
        expect(validateContent({
            incotermsRule: "DAT",
            incotermsNamedPlace: "Rotterdam Terminal 4",
        }, parsed.spec).ok).toBe(false);
    });

    it("figaro-incoterms rejects a rule without the named place", () => {
        const parsed = parseClauseSpec(incotermsSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ incotermsRule: "EXW" }, parsed.spec).ok).toBe(false);
    });

    // ── figaro-credential (declared credential vs the issuing institution's register) ──

    it("figaro-credential accepts a declared credential with the register that issued it", () => {
        const parsed = parseClauseSpec(credentialSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({
            credentialRegisterUri: "https://data.cityofnewyork.us/resource/xjfq-wh2d.json?license_number={id}",
            credentialTitle: "NYC TLC For-Hire Vehicle Driver License",
            credentialId: "500458",
        }, parsed.spec).ok).toBe(true);
    });

    it("figaro-credential accepts content without the optional title", () => {
        const parsed = parseClauseSpec(credentialSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({
            credentialRegisterUri: "https://example.org/register?entry={id}",
            credentialId: "A-1",
        }, parsed.spec).ok).toBe(true);
    });

    it("figaro-credential rejects a declared register with no declared identifier", () => {
        const parsed = parseClauseSpec(credentialSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({
            credentialRegisterUri: "https://example.org/register?entry={id}",
        }, parsed.spec).ok).toBe(false);
    });

    // ── figaro-modalities ──

    it("figaro-modalities spec parses cleanly", () => {
        const result = parseClauseSpec(modalitiesSpecRaw);
        expect(result.ok).toBe(true);
    });

    it("figaro-modalities accepts each single-select modality", () => {
        const parsed = parseClauseSpec(modalitiesSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        for (const modality of ["consume-onsite", "pickup", "delivery", "virtual"]) {
            expect(validateContent({ modality }, parsed.spec).ok).toBe(true);
        }
    });

    it("figaro-modalities rejects an unknown modality", () => {
        const parsed = parseClauseSpec(modalitiesSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ modality: "teleport" }, parsed.spec).ok).toBe(false);
    });

    it("figaro-modalities rejects a missing modality", () => {
        const parsed = parseClauseSpec(modalitiesSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({}, parsed.spec).ok).toBe(false);
    });

    // ── figaro-arbitration-kleros ──

    it("figaro-arbitration-kleros accepts a subcourt with default jurors", () => {
        const parsed = parseClauseSpec(arbitrationKlerosSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ klerosCourt: "general" }, parsed.spec).ok).toBe(true);
    });

    it("figaro-arbitration-kleros accepts a subcourt with explicit juror count", () => {
        const parsed = parseClauseSpec(arbitrationKlerosSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ klerosCourt: "blockchain-nontechnical", klerosMinJurors: 5 }, parsed.spec).ok).toBe(true);
    });

    it("figaro-arbitration-kleros rejects unknown klerosCourt", () => {
        const parsed = parseClauseSpec(arbitrationKlerosSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ klerosCourt: "small-claims" }, parsed.spec).ok).toBe(false);
    });

    it("figaro-arbitration-kleros rejects missing klerosCourt", () => {
        const parsed = parseClauseSpec(arbitrationKlerosSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ klerosMinJurors: 3 }, parsed.spec).ok).toBe(false);
    });

    // ── figaro-applicable-law ──

    it("figaro-applicable-law accepts state-law + named forum", () => {
        const parsed = parseClauseSpec(applicableLawSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ applicableLaw: "US-CA", forum: "JAMS-arbitration", language: "en" }, parsed.spec).ok).toBe(true);
    });

    it("figaro-applicable-law accepts a non-state legal order with its forum", () => {
        const parsed = parseClauseSpec(applicableLawSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ applicableLaw: "Sharia", forum: "Sharia-council", language: "ar" }, parsed.spec).ok).toBe(true);
    });

    it("figaro-applicable-law hardening rejects malformed shapes", () => {
        const parsed = parseClauseSpec(applicableLawSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        // applicableLaw: must be a hyphen-joined alnum token starting with a letter.
        expect(validateContent({ applicableLaw: "US CA" }, parsed.spec).ok).toBe(false);
        expect(validateContent({ applicableLaw: "-US" }, parsed.spec).ok).toBe(false);
        // forum: empty string is not a valid value.
        expect(validateContent({ applicableLaw: "US", forum: "" }, parsed.spec).ok).toBe(false);
        // language: ISO 639 / BCP 47 shape — a full word is not a code.
        expect(validateContent({ applicableLaw: "US", language: "english" }, parsed.spec).ok).toBe(false);
    });

    it("figaro-applicable-law requires the forum once the clause is composed; the language stays optional", () => {
        const parsed = parseClauseSpec(applicableLawSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ applicableLaw: "EU" }, parsed.spec).ok).toBe(false);
        expect(validateContent({ applicableLaw: "EU", forum: "ICC-arbitration" }, parsed.spec).ok).toBe(true);
    });

    it("figaro-applicable-law rejects missing applicableLaw", () => {
        const parsed = parseClauseSpec(applicableLawSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ forum: "JAMS-arbitration" }, parsed.spec).ok).toBe(false);
    });

    it("figaro-applicable-law rejects applicableLaw shorter than 2 chars", () => {
        const parsed = parseClauseSpec(applicableLawSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ applicableLaw: "U" }, parsed.spec).ok).toBe(false);
    });

    // ── figaro-emissions (disclosure: free-form standard; no stored scope —
    //    a reader derives scope from its position in the topology) ──

    it("figaro-emissions spec parses cleanly", () => {
        expect(parseClauseSpec(emissionsSpecRaw).ok).toBe(true);
    });

    it("figaro-emissions accepts a named standard", () => {
        const parsed = parseClauseSpec(emissionsSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ standard: "ISO 14064" }, parsed.spec).ok).toBe(true);
    });

    it("figaro-emissions accepts ANY free-form standard (no closed taxonomy)", () => {
        const parsed = parseClauseSpec(emissionsSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ standard: "My bespoke methodology v9" }, parsed.spec).ok).toBe(true);
    });

    it("figaro-emissions declares no scope field (scope is reader-derived, never stored)", () => {
        const parsed = parseClauseSpec(emissionsSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(parsed.spec.fields.some((f) => f.name === "scope")).toBe(false);
    });

    it("figaro-emissions rejects an empty standard", () => {
        const parsed = parseClauseSpec(emissionsSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ standard: "" }, parsed.spec).ok).toBe(false);
    });

    it("figaro-emissions stage-1 witness carries measured grams (no sister measurement clause)", () => {
        const parsed = parseClauseSpec(emissionsSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ gramsCO2e: 1200 }, parsed.spec, { stage: 1 }).ok).toBe(true);
        expect(validateContent({ gramsCO2e: -1 }, parsed.spec, { stage: 1 }).ok).toBe(false);
        // The committed disclosure does not validate at the witness stage…
        expect(validateContent({ standard: "ISO 14064" }, parsed.spec, { stage: 1 }).ok).toBe(false);
        // …and grams do not validate as committed content.
        expect(validateContent({ gramsCO2e: 1200 }, parsed.spec).ok).toBe(false);
    });

    // ── figaro-proximity-policy ──

    it("figaro-proximity-policy accepts each declared band as a single-element list", () => {
        const parsed = parseClauseSpec(proximityPolicySpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        for (const band of ["zone-wifi", "nearby-ble", "contact-nfc"]) {
            expect(validateContent({ bands: [band] }, parsed.spec).ok).toBe(true);
        }
    });

    it("figaro-proximity-policy accepts multi-band offers", () => {
        const parsed = parseClauseSpec(proximityPolicySpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ bands: ["nearby-ble", "contact-nfc"] }, parsed.spec).ok).toBe(true);
    });

    it("figaro-proximity-policy rejects empty bands array", () => {
        const parsed = parseClauseSpec(proximityPolicySpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ bands: [] }, parsed.spec).ok).toBe(false);
    });

    it("figaro-proximity-policy rejects an unknown band", () => {
        const parsed = parseClauseSpec(proximityPolicySpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ bands: ["psychic"] }, parsed.spec).ok).toBe(false);
    });

    it("figaro-proximity-policy rejects unknown fields (closed clause — the proof lives in the witness stage)", () => {
        const parsed = parseClauseSpec(proximityPolicySpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({
            bands: ["contact-nfc"],
            nonce: "0x" + "ab".repeat(32),
        }, parsed.spec).ok).toBe(false);
    });

    it("figaro-proximity-policy stage-1 witness carries the detected band (sufficiency read-time-derived)", () => {
        const parsed = parseClauseSpec(proximityPolicySpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ band: "zone-wifi" }, parsed.spec, { stage: 1 }).ok).toBe(true);
        expect(validateContent(
            { band: "zone-wifi", evidenceUri: "ipfs://bafy.../bssid-artifact" },
            parsed.spec, { stage: 1 },
        ).ok).toBe(true);
        expect(validateContent({ band: "psychic" }, parsed.spec, { stage: 1 }).ok).toBe(false);
        // The committed policy shape does not validate at the witness stage.
        expect(validateContent({ bands: ["zone-wifi"] }, parsed.spec, { stage: 1 }).ok).toBe(false);
    });

    // ── figaro-merchant-process ──

    it("figaro-merchant-process accepts each known eventType", () => {
        const parsed = parseClauseSpec(merchantSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        for (const e of ["prep-started", "ready-for-pickup", "handed-off"]) {
            expect(validateContent({ eventType: e }, parsed.spec).ok).toBe(true);
        }
    });

    it("figaro-merchant-process rejects unknown eventType", () => {
        const parsed = parseClauseSpec(merchantSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ eventType: "burned-the-meal" }, parsed.spec).ok).toBe(false);
    });

    // ── figaro-courier-process ──

    it("figaro-courier-process accepts each known eventType", () => {
        const parsed = parseClauseSpec(courierSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        for (const e of ["en-route-pickup", "arrived-pickup", "in-transit", "arrived-dropoff", "completed"]) {
            expect(validateContent({ eventType: e }, parsed.spec).ok).toBe(true);
        }
    });

    it("figaro-courier-process rejects unknown eventType", () => {
        const parsed = parseClauseSpec(courierSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ eventType: "teleported" }, parsed.spec).ok).toBe(false);
    });

    // ── figaro-dimweight (dimensional/volumetric billed weight) ──

    it("figaro-dimweight accepts a billed weight with its divisor", () => {
        const parsed = parseClauseSpec(dimweightSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ billedMassGrams: 5000, divisor: 5000 }, parsed.spec).ok).toBe(true);
    });

    it("figaro-dimweight rejects a zero billed weight", () => {
        const parsed = parseClauseSpec(dimweightSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ billedMassGrams: 0, divisor: 5000 }, parsed.spec).ok).toBe(false);
    });

    it("figaro-dimweight rejects a missing divisor (billed weight is not reproducible without it)", () => {
        const parsed = parseClauseSpec(dimweightSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ billedMassGrams: 5000 }, parsed.spec).ok).toBe(false);
    });

    // ── figaro-handoff (physical hand-off point) ──

    it("figaro-handoff accepts each declared hand-off kind as a single-element list", () => {
        const parsed = parseClauseSpec(handoffSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        for (const kind of ["face-to-face", "dead-drop", "parking-area", "locker"]) {
            expect(validateContent({ handoff: [kind] }, parsed.spec).ok).toBe(true);
        }
    });

    it("figaro-handoff accepts multiple hand-off kinds", () => {
        const parsed = parseClauseSpec(handoffSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ handoff: ["face-to-face", "locker"] }, parsed.spec).ok).toBe(true);
    });

    it("figaro-handoff rejects an empty hand-off list", () => {
        const parsed = parseClauseSpec(handoffSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ handoff: [] }, parsed.spec).ok).toBe(false);
    });

    it("figaro-handoff rejects an unknown hand-off kind", () => {
        const parsed = parseClauseSpec(handoffSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ handoff: ["teleport"] }, parsed.spec).ok).toBe(false);
    });

    // ── figaro-schedule ──

    it("figaro-schedule spec parses cleanly", () => {
        expect(parseClauseSpec(scheduleSpecRaw).ok).toBe(true);
    });

    it("figaro-schedule accepts a valid committed window", () => {
        const parsed = parseClauseSpec(scheduleSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({
            windowStart: "2026-07-22T09:00:00Z",
            windowEnd: "2026-07-22T12:30:00Z",
        }, parsed.spec).ok).toBe(true);
    });

    it("figaro-schedule rejects a non-datetime bound and a missing bound", () => {
        const parsed = parseClauseSpec(scheduleSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        // The iso-datetime format is the SPEC's gate, not a frontend's.
        expect(validateContent({
            windowStart: "tomorrow morning",
            windowEnd: "2026-07-22T12:30:00Z",
        }, parsed.spec).ok).toBe(false);
        // windowEnd is required.
        expect(validateContent({ windowStart: "2026-07-22T09:00:00Z" }, parsed.spec).ok).toBe(false);
    });

    // ── figaro-data-license ──

    it("figaro-data-license spec parses cleanly", () => {
        expect(parseClauseSpec(dataLicenseSpecRaw).ok).toBe(true);
    });

    it("figaro-data-license accepts a full grant and round-trips through the generic encoder", () => {
        const parsed = parseClauseSpec(dataLicenseSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        const grant = {
            licenseScope: "Depot lane telemetry, 2026 H1",
            purpose: "internal analytics only",
            access: "snapshot",
            redistribution: "prohibited",
            sourceProcesses: ["0x" + "ab".repeat(32), "0x" + "cd".repeat(32)],
        };
        expect(validateContent(grant, parsed.spec).ok).toBe(true);
        const encoded = encodeContentFromSpec(parsed.spec, grant);
        expect(decodeContentFromSpec(parsed.spec, encoded)).toEqual(grant);
    });

    it("figaro-data-license rejects an undeclared access mode", () => {
        const parsed = parseClauseSpec(dataLicenseSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({
            licenseScope: "Depot lane telemetry, 2026 H1",
            access: "perpetual",
            redistribution: "prohibited",
        }, parsed.spec).ok).toBe(false);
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
        const parsed = parseClauseSpec(dataTermsSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        const terms = { disclosure: "each-own", buyerDisclosure: "permit" };
        expect(validateContent(terms, parsed.spec).ok).toBe(true);
        const encoded = encodeContentFromSpec(parsed.spec, terms);
        expect(decodeContentFromSpec(parsed.spec, encoded)).toEqual(terms);
    });

    it("figaro-data-terms rejects a missing buyer choice — consent is explicit, never inferred", () => {
        const parsed = parseClauseSpec(dataTermsSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ disclosure: "closed" }, parsed.spec).ok).toBe(false);
    });

    // ── figaro-chain-of-custody ──

    it("figaro-chain-of-custody spec parses cleanly", () => {
        expect(parseClauseSpec(chainOfCustodySpecRaw).ok).toBe(true);
    });

    it("figaro-chain-of-custody accepts a committed scheme and round-trips through the generic encoder", () => {
        const parsed = parseClauseSpec(chainOfCustodySpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        const committed = {
            custodyScheme: "ISO 17712 high-security bolt seal on ISO 6346 container",
            unitIdentifier: "MSKU1234567",
        };
        expect(validateContent(committed, parsed.spec).ok).toBe(true);
        const encoded = encodeContentFromSpec(parsed.spec, committed);
        expect(decodeContentFromSpec(parsed.spec, encoded)).toEqual(committed);
    });

    it("figaro-chain-of-custody stage-1 witness round-trips a custody event", () => {
        const parsed = parseClauseSpec(chainOfCustodySpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        const event = {
            event: "inspected-intact",
            unitIdentifier: "MSKU1234567",
            sealIdentifier: "SL-4471",
            locationGeohash: "u4pruy",
            occurredAt: "2026-08-01T10:00:00Z",
            evidenceUri: "ipfs://bafyseal",
        };
        expect(validateContent(event, parsed.spec, { stage: 1 }).ok).toBe(true);
        const encoded = encodeContentFromSpec(parsed.spec, event, { stage: 1 });
        expect(decodeContentFromSpec(parsed.spec, encoded, { stage: 1 })).toEqual(event);
    });

    it("figaro-chain-of-custody stage 1 refuses a public locationGeohash finer than the six-character cap", () => {
        // The field declares the static format geohash and no disposition, so
        // it is public: the grain cap applies, under the spec's maxLength of 12.
        const parsed = parseClauseSpec(chainOfCustodySpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        const result = validateContent({
            event: "inspected-intact",
            unitIdentifier: "MSKU1234567",
            locationGeohash: "u4pruydqq",
            occurredAt: "2026-08-01T10:00:00Z",
        }, parsed.spec, { stage: 1 });
        expect(result.ok).toBe(false);
        expect(narrow(result, "ok", false).errors.map((e) => e.path)).toEqual(["$.locationGeohash"]);
    });

    it("figaro-chain-of-custody rejects a missing scheme and an undeclared custody event", () => {
        const parsed = parseClauseSpec(chainOfCustodySpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ unitIdentifier: "MSKU1234567" }, parsed.spec).ok).toBe(false);
        expect(validateContent({
            event: "opened",
            unitIdentifier: "MSKU1234567",
            occurredAt: "2026-08-01T10:00:00Z",
        }, parsed.spec, { stage: 1 }).ok).toBe(false);
    });

    // ── figaro-property-transfer ──

    it("figaro-property-transfer spec parses cleanly", () => {
        expect(parseClauseSpec(propertyTransferSpecRaw).ok).toBe(true);
    });

    it("figaro-property-transfer accepts the designer's anticipated events and round-trips through the generic encoder", () => {
        const parsed = parseClauseSpec(propertyTransferSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        const committed = { anticipatedEvents: ["Cargo resold in transit", "Title passed to the letter-of-credit bank"] };
        expect(validateContent(committed, parsed.spec).ok).toBe(true);
        const encoded = encodeContentFromSpec(parsed.spec, committed);
        expect(decodeContentFromSpec(parsed.spec, encoded)).toEqual(committed);
    });

    it("figaro-property-transfer stage-1 witness round-trips a resale in transit netted by two transfers", () => {
        const parsed = parseClauseSpec(propertyTransferSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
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
        expect(validateContent(variation, parsed.spec, { stage: 1 }).ok).toBe(true);
        const encoded = encodeContentFromSpec(parsed.spec, variation, { stage: 1 });
        expect(decodeContentFromSpec(parsed.spec, encoded, { stage: 1 })).toEqual(variation);
    });

    it("figaro-property-transfer stage-1 accepts a variation that moves no value and names no instrument", () => {
        const parsed = parseClauseSpec(propertyTransferSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        const variation = {
            event: "Discharge port changed to Antwerp",
            transfers: [],
            revisedTermsHash: "0x" + "d3".repeat(32),
        };
        expect(validateContent(variation, parsed.spec, { stage: 1 }).ok).toBe(true);
        const encoded = encodeContentFromSpec(parsed.spec, variation, { stage: 1 });
        expect(decodeContentFromSpec(parsed.spec, encoded, { stage: 1 })).toMatchObject(variation);
    });

    it("figaro-property-transfer rejects no anticipated event, a zero transfer, and a variation without its revised terms", () => {
        const parsed = parseClauseSpec(propertyTransferSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        expect(validateContent({ anticipatedEvents: [] }, parsed.spec).ok).toBe(false);
        const base = {
            event: "Cargo resold in transit",
            transfers: [{ from: "0x" + "22".repeat(20), to: "0x" + "11".repeat(20), amount: "0" }],
            revisedTermsHash: "0x" + "c2".repeat(32),
        };
        expect(validateContent(base, parsed.spec, { stage: 1 }).ok).toBe(false);
        expect(validateContent({ event: "Cargo resold in transit", transfers: [] }, parsed.spec, { stage: 1 }).ok).toBe(false);
    });

    // ── figaro-acceptance-criteria ──

    it("figaro-acceptance-criteria spec parses cleanly", () => {
        expect(parseClauseSpec(acceptanceCriteriaSpecRaw).ok).toBe(true);
    });

    it("figaro-acceptance-criteria accepts a committed basis and round-trips through the generic encoder", () => {
        const parsed = parseClauseSpec(acceptanceCriteriaSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        const committed = {
            acceptanceBasis: "AQL 2.5 per ISO 2859-1 against PO 4711",
            criteriaHash: "0x" + "ef".repeat(32),
            criteriaUri: "ipfs://bafycriteria",
        };
        expect(validateContent(committed, parsed.spec).ok).toBe(true);
        const encoded = encodeContentFromSpec(parsed.spec, committed);
        expect(decodeContentFromSpec(parsed.spec, encoded)).toEqual(committed);
    });

    it("figaro-acceptance-criteria stage-1 witness round-trips an outcome", () => {
        const parsed = parseClauseSpec(acceptanceCriteriaSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        const outcome = {
            outcome: "conditionally-accepted",
            occurredAt: "2026-08-02T15:30:00Z",
            evidenceUri: "ipfs://bafyinspection",
        };
        expect(validateContent(outcome, parsed.spec, { stage: 1 }).ok).toBe(true);
        const encoded = encodeContentFromSpec(parsed.spec, outcome, { stage: 1 });
        expect(decodeContentFromSpec(parsed.spec, encoded, { stage: 1 })).toEqual(outcome);
    });

    it("figaro-acceptance-criteria rejects a malformed criteria hash and an undeclared outcome", () => {
        const parsed = parseClauseSpec(acceptanceCriteriaSpecRaw);
        if (!parsed.ok) throw new Error("spec failed to parse");
        // criteriaHash carries the bytes32-hex format — the SPEC's gate.
        expect(validateContent({
            acceptanceBasis: "AQL 2.5 per ISO 2859-1 against PO 4711",
            criteriaHash: "not-hex",
        }, parsed.spec).ok).toBe(false);
        expect(validateContent({
            outcome: "rejected",
            occurredAt: "2026-08-02T15:30:00Z",
        }, parsed.spec, { stage: 1 }).ok).toBe(false);
    });

});
