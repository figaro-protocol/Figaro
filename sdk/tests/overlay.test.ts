import { describe, it, expect } from "vitest";
import { extractOverlays } from "../src/derive/overlay.js";
import type { RecoveredAttestation } from "../src/derive/overlay.js";
import { decodeGeohash } from "../src/derive/geo.js";
import { parseClauseSpec, encodeContentFromSpec } from "../src/clauses/index.js";
import type { ClauseSpec, StringFieldSpec } from "../src/clauses/index.js";
import { computeClauseKey } from "../src/discovery.js";
import type { SpecSource, ProjectionSpecView } from "../src/projection.js";
import type { UniverseAttestationEvent } from "../src/events.js";
import type { Hex, Address } from "../src/types.js";
import { keccak256, toHex } from "viem";
import { PROVENANCE_LEAF_KEY, provenanceLeafBytes, provenanceContentRef } from "../src/agreement.js";

const ATTESTER = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as Address;
const PID = "0x0000000000000000000000000000000000000000000000000000000000000001" as Hex;
const OHASH = "0x0000000000000000000000000000000000000000000000000000000000000002" as Hex;

// A clause family NO Figaro surface has ever named — the open-class probe:
// extraction must carry it exactly as it carries a canonical family.
const NEVER_SEEN_SPEC_JSON = {
    clauseId: "acme-orbital-telemetry",
    version: 1,
    title: "Orbital telemetry",
    description: "Third-party clause family invented for this test.",
    fields: [
        {
            name: "position",
            type: "string",
            format: "geohash",
            required: true,
            minLength: 1,
            maxLength: 12,
        },
        { name: "altitudeMeters", type: "integer", required: true, min: -500, max: 100000 },
    ],
    stages: {
        2: [{ name: "checkpoint", type: "string", required: true, minLength: 1, maxLength: 64 }],
    },
};

function parsedSpec(raw: unknown): ClauseSpec {
    const result = parseClauseSpec(raw);
    if (!result.ok) throw new Error("test spec failed to parse");
    return result.spec;
}

function specSourceOf(views: readonly ProjectionSpecView[]): SpecSource {
    return {
        get: (clauseKey) => views.find((v) => v.clauseKey.toLowerCase() === clauseKey.toLowerCase()),
        list: () => views,
    };
}

function mkEvent(
    clauseKey: Hex,
    overrides: Partial<UniverseAttestationEvent> = {},
): UniverseAttestationEvent {
    return {
        orderHash: OHASH,
        processId: PID,
        attester: ATTESTER,
        clauseId: clauseKey,
        stage: 0,
        contentRef: "0x00000000000000000000000000000000000000000000000000000000000000cf" as Hex,
        blockNumber: 10,
        transactionHash: null,
        universe: "direct",
        ...overrides,
    };
}

/** A recovered attestation as a reader holds it: the event's `contentRef` is
 *  the keccak256 of the content (`prepareAttestationContent`,
 *  src/agent/autonomous.ts), so the pair is one the chain and the attester
 *  produce together. A record whose content the reader lacks keeps the
 *  fingerprint of content it never received. */
function recovered(clauseKey: Hex, content: Hex | null, overrides: Partial<UniverseAttestationEvent> = {}): RecoveredAttestation {
    const contentRef = keccak256(content ?? toHex("content this reader never received"));
    return { event: mkEvent(clauseKey, { contentRef, ...overrides }), content };
}

describe("extractOverlays", () => {
    const spec = parsedSpec(NEVER_SEEN_SPEC_JSON);
    const key = computeClauseKey(NEVER_SEEN_SPEC_JSON);
    const specs = specSourceOf([{ ...spec, clauseKey: key }]);

    it("a never-seen clause family flows through unchanged and round-trips its content", () => {
        const content = encodeContentFromSpec(spec, {
            position: "9q8yyk",
            altitudeMeters: 120,
        });
        const records: RecoveredAttestation[] = [recovered(key, content)];

        const graphs = extractOverlays(records, specs);
        expect(graphs).toHaveLength(1);
        const graph = graphs[0];
        expect(graph.boundary).toBe("protocol-derived");
        expect(graph.clauseKey).toBe(key);
        expect(graph.spec?.clauseId).toBe("acme-orbital-telemetry");
        expect(graph.entries).toHaveLength(1);
        expect(graph.entries[0].decoded).toEqual({ position: "9q8yyk", altitudeMeters: 120 });
        expect(graph.entries[0].universe).toBe("direct");
        // The entry carries the event's fingerprint, the hash of the very
        // content decoded above.
        expect(graph.entries[0].contentRef).toBe(keccak256(content));
    });

    it("geo is the worked instance: fields found by DECLARED format compose with geo helpers", () => {
        const content = encodeContentFromSpec(spec, {
            position: "9q8yyk",
            altitudeMeters: 120,
        });
        const [graph] = extractOverlays([recovered(key, content)], specs);

        // Route by declared format, never by clause or field name.
        const geoFields = graph.spec!.fields.filter(
            (f): f is StringFieldSpec => f.type === "string" && f.format === "geohash",
        );
        expect(geoFields.map((f) => f.name)).toEqual(["position"]);

        const value = graph.entries[0].decoded![geoFields[0].name] as string;
        const { lat, lng } = decodeGeohash(value);
        expect(lat).toBeCloseTo(37.77, 1);
        expect(lng).toBeCloseTo(-122.42, 1);
    });

    it("an unresolvable spec degrades to fingerprint-only entries — absence, never fabrication", () => {
        const unknownKey = computeClauseKey({ clauseId: "some-family-nobody-loaded", version: 1 });
        const ref = "0x00000000000000000000000000000000000000000000000000000000000000ab" as Hex;
        const records: RecoveredAttestation[] = [
            {
                event: mkEvent(unknownKey, { contentRef: ref }),
                content: "0x1234" as Hex,
            },
        ];

        const graphs = extractOverlays(records, specs);
        expect(graphs).toHaveLength(1);
        expect(graphs[0].spec).toBeNull();
        expect(graphs[0].entries[0].decoded).toBeNull();
        expect(graphs[0].entries[0].contentRef).toBe(ref);
    });

    it("unrecovered content stays fingerprint-only even when the spec resolves", () => {
        const [graph] = extractOverlays([recovered(key, null)], specs);
        expect(graph.spec).not.toBeNull();
        expect(graph.entries[0].decoded).toBeNull();
    });

    it("bytes that do not decode against the spec degrade to fingerprint-only, without throwing", () => {
        const [graph] = extractOverlays(
            [recovered(key, "0xdead" as Hex)],
            specs,
        );
        expect(graph.entries[0].decoded).toBeNull();
    });

    it("decodes against the spec's stage field set when the event's stage declares one", () => {
        const content = encodeContentFromSpec(spec, { checkpoint: "perigee-pass" }, { stage: 2 });
        const [graph] = extractOverlays(
            [recovered(key, content, { stage: 2 })],
            specs,
        );
        expect(graph.entries[0].decoded).toEqual({ checkpoint: "perigee-pass" });
    });

    it("groups families into distinct overlay graphs with entries in block order", () => {
        const otherJson = { ...NEVER_SEEN_SPEC_JSON, clauseId: "acme-hull-inspection" };
        const otherKey = computeClauseKey(otherJson);
        const both = specSourceOf([{ ...spec, clauseKey: key }, { ...parsedSpec(otherJson), clauseKey: otherKey }]);
        const content = encodeContentFromSpec(spec, { position: "u09tvw", altitudeMeters: 0 });

        const graphs = extractOverlays(
            [
                recovered(key, content, { blockNumber: 30 }),
                recovered(otherKey, content, { blockNumber: 5 }),
                recovered(key, content, { blockNumber: 20, universe: "batch" }),
            ],
            both,
        );
        expect(graphs).toHaveLength(2);
        const first = graphs.find((g) => g.clauseKey === key)!;
        expect(first.entries.map((e) => e.blockNumber)).toEqual([20, 30]);
        expect(first.entries[0].universe).toBe("batch");
        expect(graphs.find((g) => g.clauseKey === otherKey)!.entries).toHaveLength(1);
    });
});

describe("extractOverlays — the agreement's provenance leaf", () => {
    const COMPOSITION = `0x${"3c".repeat(32)}` as Hex;
    const AGREEMENT = `0x${"4d".repeat(32)}` as Hex;

    it("recognizes the reserved key by the format constant and decodes its bytes to both keys, with no spec", () => {
        const [graph] = extractOverlays(
            [{
                event: mkEvent(PROVENANCE_LEAF_KEY, { contentRef: provenanceContentRef(AGREEMENT, COMPOSITION) }),
                content: provenanceLeafBytes(AGREEMENT, COMPOSITION),
            }],
            specSourceOf([]),
        );
        expect(graph.provenanceLeaf).toBe(true);
        expect(graph.spec).toBeNull();
        expect(graph.entries[0].decoded).toEqual({ agreementHash: AGREEMENT, processDesignHash: COMPOSITION });
    });

    it("unrecovered or foreign bytes stay fingerprint-only", () => {
        const [graph] = extractOverlays(
            [
                recovered(PROVENANCE_LEAF_KEY, null),
                recovered(PROVENANCE_LEAF_KEY, "0x7b7d" as Hex),
            ],
            specSourceOf([]),
        );
        expect(graph.entries.map((e) => e.decoded)).toEqual([null, null]);
    });

    it("every other family is no provenance leaf", () => {
        const [graph] = extractOverlays([{ event: mkEvent(computeClauseKey(NEVER_SEEN_SPEC_JSON)), content: null }], specSourceOf([]));
        expect(graph.provenanceLeaf).toBe(false);
    });
});

describe("extractOverlays — the edges of each check", () => {
    const COUNT_SPEC_JSON = {
        clauseId: "acme-count",
        version: 1,
        title: "A count",
        description: "Third-party clause family invented for this test.",
        fields: [{ name: "count", type: "integer", required: true, min: 0, max: 10 }],
    };
    const spec = parsedSpec(COUNT_SPEC_JSON);

    it("a clause key that sorts before the provenance leaf's is an ordinary clause, read by its spec", () => {
        const lowKey = `0x${"00".repeat(31)}01` as Hex;
        expect(lowKey < PROVENANCE_LEAF_KEY.toLowerCase()).toBe(true);
        const content = encodeContentFromSpec(spec, { count: 3 });
        const [graph] = extractOverlays([recovered(lowKey, content)], specSourceOf([{ ...spec, clauseKey: lowKey }]));
        expect(graph.provenanceLeaf).toBe(false);
        expect(graph.spec?.clauseId).toBe("acme-count");
        expect(graph.entries[0].decoded).toEqual({ count: 3 });
    });

    it("decodes a content whose every byte is zero", () => {
        const key = computeClauseKey(COUNT_SPEC_JSON);
        const content = encodeContentFromSpec(spec, { count: 0 });
        expect(BigInt(content)).toBe(0n);
        const [graph] = extractOverlays([recovered(key, content)], specSourceOf([{ ...spec, clauseKey: key }]));
        expect(graph.entries[0].decoded).toEqual({ count: 0 });
    });
});
