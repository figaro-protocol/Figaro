/**
 * attributeProcessDesigns — which process design each process instantiated,
 * from the provenance leaf's attestations by either party to the order.
 * Conflicting attestations leave a process contested and unattributed.
 */
import { describe, expect, it } from "vitest";
import { keccak256, type Hex } from "viem";
import { attributeProcessDesigns } from "../src/derive/attribution.js";
import type { OverlayEntry, OverlayGraph } from "../src/derive/overlay.js";
import { PROVENANCE_LEAF_KEY, provenanceLeafBytes } from "../src/agreement.js";
import { labelHash } from "./hex.js";
import { BUYER, SELLER } from "./parties.js";

const [P1, P2] = [labelHash("process-1"), labelHash("process-2")];
const [DESIGN_A, DESIGN_B] = [labelHash("design-a"), labelHash("design-b")];
const AGREEMENT = labelHash("agreement");

/** A provenance-leaf attestation of `processId` naming (AGREEMENT, design). */
function entry(processId: Hex, design: Hex, attester: Hex, opts: { decoded?: boolean; block?: number } = {}): OverlayEntry {
    return {
        orderHash: labelHash(`order-of-${processId}`),
        processId,
        attester,
        stage: 0,
        universe: "direct",
        blockNumber: opts.block ?? 1,
        // The fingerprint of the leaf's bytes: keccak256 of
        // {"agreementHash":…,"processDesignHash":…}.
        contentRef: keccak256(provenanceLeafBytes(AGREEMENT, design)),
        decoded: opts.decoded === false ? null : { agreementHash: AGREEMENT, processDesignHash: design },
    };
}

const graph = (entries: OverlayEntry[]): OverlayGraph => ({
    boundary: "protocol-derived", clauseKey: PROVENANCE_LEAF_KEY, spec: null, provenanceLeaf: true, entries,
});

describe("attributeProcessDesigns", () => {
    it("attributes from a provenance attestation by the buyer and by the seller alike", () => {
        const { byProcess, contested } = attributeProcessDesigns({
            overlays: [graph([entry(P1, DESIGN_A, BUYER), entry(P2, DESIGN_B, SELLER)])],
        });
        expect(byProcess.get(P1.toLowerCase())).toEqual({ processDesignHash: DESIGN_A, source: "attestation" });
        expect(byProcess.get(P2.toLowerCase())).toEqual({ processDesignHash: DESIGN_B, source: "attestation" });
        expect(contested.size).toBe(0);
    });

    it("attributes an undecoded attestation by its fingerprint against a loaded design's agreements", () => {
        const overlays = [graph([entry(P1, DESIGN_A, SELLER, { decoded: false })])];
        expect(attributeProcessDesigns({ overlays }).byProcess.size).toBe(0);
        const { byProcess } = attributeProcessDesigns({ overlays, designs: [{ processDesignHash: DESIGN_A, agreementHashes: [AGREEMENT] }] });
        expect(byProcess.get(P1.toLowerCase())?.processDesignHash).toBe(DESIGN_A);
    });

    it("leaves a process two attestations name two designs for contested and unattributed, whatever their order", () => {
        for (const entries of [
            [entry(P1, DESIGN_A, BUYER, { block: 1 }), entry(P1, DESIGN_B, SELLER, { block: 2 })],
            [entry(P1, DESIGN_B, SELLER, { block: 1 }), entry(P1, DESIGN_A, BUYER, { block: 2 })],
        ]) {
            const { byProcess, contested } = attributeProcessDesigns({ overlays: [graph(entries)] });
            expect(byProcess.has(P1.toLowerCase())).toBe(false);
            expect([...contested]).toEqual([P1.toLowerCase()]);
        }
        // Two attestations that agree attribute.
        const agree = attributeProcessDesigns({ overlays: [graph([entry(P1, DESIGN_A, BUYER), entry(P1, DESIGN_A, SELLER)])] });
        expect(agree.byProcess.get(P1.toLowerCase())?.processDesignHash).toBe(DESIGN_A);
    });

    it("reads the provenance leaf's graph only", () => {
        const other: OverlayGraph = { ...graph([entry(P1, DESIGN_A, BUYER)]), clauseKey: labelHash("a clause"), provenanceLeaf: false };
        expect(attributeProcessDesigns({ overlays: [other] }).byProcess.size).toBe(0);
    });
});

describe("attributeProcessDesigns — the edges of each check", () => {
    const BAD = "0x1234" as Hex;
    const undecoded = [graph([entry(P1, DESIGN_A, SELLER, { decoded: false })])];

    it("passes over a loaded design or an agreement whose hash is no 32 bytes, and reads the ones after it", () => {
        const { byProcess } = attributeProcessDesigns({
            overlays: undecoded,
            designs: [
                { processDesignHash: BAD, agreementHashes: [AGREEMENT] },
                { processDesignHash: DESIGN_A, agreementHashes: [BAD, AGREEMENT] },
            ],
        });
        expect([...byProcess]).toEqual([[P1.toLowerCase(), { processDesignHash: DESIGN_A, source: "attestation" }]]);
    });

    it("reads the provenance leaf's graph wherever it stands among the overlays", () => {
        const other: OverlayGraph = { ...graph([entry(P2, DESIGN_B, BUYER)]), clauseKey: labelHash("a clause"), provenanceLeaf: false };
        const { byProcess } = attributeProcessDesigns({ overlays: [other, graph([entry(P1, DESIGN_A, BUYER)])] });
        expect([...byProcess.keys()]).toEqual([P1.toLowerCase()]);
    });

    it("never takes decoded bytes whose fingerprint sorts before or after the one attested", () => {
        for (const [attested, decoded] of [[DESIGN_A, DESIGN_B], [DESIGN_B, DESIGN_A]]) {
            const forged = { ...entry(P1, attested, BUYER), decoded: { agreementHash: AGREEMENT, processDesignHash: decoded } };
            expect(attributeProcessDesigns({ overlays: [graph([forged])] }).byProcess.size).toBe(0);
        }
    });

    it("an attestation that names no known design does not end the reading of the ones after it", () => {
        const { byProcess } = attributeProcessDesigns({
            overlays: [graph([entry(P1, DESIGN_A, SELLER, { decoded: false }), entry(P2, DESIGN_B, BUYER)])],
        });
        expect([...byProcess.keys()]).toEqual([P2.toLowerCase()]);
    });

    it("a contested process does not end the reading of the ones after it", () => {
        const contested = attributeProcessDesigns({
            overlays: [graph([entry(P1, DESIGN_A, BUYER), entry(P1, DESIGN_B, SELLER), entry(P2, DESIGN_B, BUYER)])],
        });
        expect([...contested.contested]).toEqual([P1.toLowerCase()]);
        expect(contested.byProcess.get(P2.toLowerCase())).toEqual({ processDesignHash: DESIGN_B, source: "attestation" });
    });
});

describe("attributeProcessDesigns — the agreements a reader holds", () => {
    const overlays = [graph([entry(P1, DESIGN_A, BUYER), entry(P2, DESIGN_A, BUYER), entry(P2, DESIGN_B, SELLER)])];

    it("a held agreement comes before any attestation, and settles a contested process", () => {
        const held = [P1, P2].map((processId) => ({ processId, processDesignHash: DESIGN_B }));
        const { byProcess, contested } = attributeProcessDesigns({ overlays, held });
        for (const processId of [P1, P2]) expect(byProcess.get(processId)).toEqual({ processDesignHash: DESIGN_B, source: "held" });
        expect(contested.size).toBe(0);
    });

    it("held provenance that is no 32-byte hash attributes nothing, so the attestation does", () => {
        const { byProcess, contested } = attributeProcessDesigns({ overlays, held: [{ processId: P1, processDesignHash: "a party's free text" }] });
        expect(byProcess.get(P1)).toEqual({ processDesignHash: DESIGN_A, source: "attestation" });
        expect([...contested]).toEqual([P2]);
    });
});
