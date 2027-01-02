/**
 * The corpus every whole-chain reader shares: contents recovered newest first,
 * a failed read kept apart from content that is absent, and the events
 * projected with whatever was recovered.
 */
import { describe, expect, it } from "vitest";
import { keccak256, type Hex } from "viem";
import { projectCorpusGraphs, recoverAttestationContents } from "../src/derive/corpus.js";
import { PROVENANCE_LEAF_KEY, provenanceContentRef, provenanceLeafBytes } from "../src/agreement.js";
import { labelHash } from "./hex.js";
import { BUYER } from "./parties.js";

const at = (blockNumber: number, name: string) => ({ blockNumber, contentRef: keccak256(labelHash(name)) });

describe("recoverAttestationContents", () => {
    it("reads the newest attestations first, up to the limit, and each reference once", async () => {
        const asked: Hex[] = [];
        const [one, two, three] = [at(1, "one"), at(2, "two"), at(3, "three")];
        await recoverAttestationContents([one, three, two, { ...three, blockNumber: 4 }], {
            limit: 3,
            readContent: async (ref) => { asked.push(ref); return null; },
        });
        expect(asked).toEqual([three.contentRef, two.contentRef]);
    });

    it("keeps a read that got no answer apart from content that is absent, and never fails for it", async () => {
        const [held, withheld, down] = [at(3, "held"), at(2, "withheld"), at(1, "down")];
        const { contents, unread } = await recoverAttestationContents([held, withheld, down], {
            readContent: async (ref) => {
                if (ref === down.contentRef) throw new Error("no gateway answered");
                return ref === held.contentRef ? "0x01" : null;
            },
        });
        expect([...contents]).toEqual([[held.contentRef, "0x01"]]);
        expect([...unread]).toEqual([down.contentRef]);
    });
});

describe("projectCorpusGraphs", () => {
    it("decodes an attestation whose content was recovered, and leaves the other a fingerprint", () => {
        const [agreement, designA, designB] = [labelHash("agreement"), labelHash("design-a"), labelHash("design-b")];
        const leaf = (design: Hex, blockNumber: number) => ({
            orderHash: labelHash("order"), processId: labelHash("process"), attester: BUYER, clauseId: PROVENANCE_LEAF_KEY, stage: 0,
            contentRef: provenanceContentRef(agreement, design), blockNumber, transactionHash: null, universe: "direct" as const,
        });
        const graphs = projectCorpusGraphs({
            core: { orderCommitted: [], orderResolved: [], processResolved: [] },
            attestations: [leaf(designA, 1), leaf(designB, 2)],
            contents: new Map([[provenanceContentRef(agreement, designA).toLowerCase(), provenanceLeafBytes(agreement, designA)]]),
            specs: { get: () => undefined, list: () => [] },
            fundingLegs: [],
            pins: [BUYER],
        });
        expect(graphs.overlays.flatMap((overlay) => overlay.entries.map((e) => e.decoded))).toEqual([{ agreementHash: agreement, processDesignHash: designA }, null]);
        expect(graphs.valueFlow.nodes.map((node) => node.token)).toEqual([BUYER]);
        expect(graphs.process.processes.size + graphs.resolution.chains.size).toBe(0);
    });
});
