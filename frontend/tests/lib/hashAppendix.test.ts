/**
 * hashAppendix.test.ts — the appendix lists every leaf under the agreement
 * root, so a reader rebuilds the root from the listed leaves alone: the
 * clauses and, when the agreement names its provenance (its
 * registered agreement and its assembly's assembly root), the agreement
 * format's provenance leaf, and, when it carries the orders it follows, the
 * format's topology leaf.
 *
 * Each attestation's contentRef is told as what the coordinator holds: the
 * hash alone, the content held off chain by the parties and checked by
 * recomputing keccak256 — never "recoverable from the transaction calldata",
 * which the coordinator never receives.
 */
import { describe, expect, it } from "vitest";
import { agreementLeaves, computeCheckoutHash, computeProvenanceLeaf, computeTopologyLeaf, discloseClauseField, verifyClauseFieldInAgreement, type Agreement } from "@figaro-protocol/sdk";
import { buildHashAppendix } from "@/lib/data/audit/hashAppendix";
import { OrderState, type Order } from "@/lib/core/store";
import type { AttestationRecord } from "@/lib/core/attestationIndexer";

const BUYER = "0x1111111111111111111111111111111111111111";
const SELLER = "0x2222222222222222222222222222222222222222";
const COMPOSITION = `0x${"9a".repeat(32)}` as `0x${string}`;
const AGREEMENT_HASH = `0x${"8b".repeat(32)}` as `0x${string}`;

function orderFor(agreement: Agreement): Order {
    return {
        orderHash: `0x${"cd".repeat(32)}`, processId: `0x${"ab".repeat(32)}`,
        buyer: BUYER, seller: SELLER, token: `0x${"33".repeat(20)}`,
        runningTotal: 1n, payment: 1n, state: OrderState.Active,
        sellerBond: 2n, buyerBond: 2n, salt: 1n, commitDeadline: 0n,
        checkoutHash: computeCheckoutHash(agreement),
    };
}

const base: Agreement = {
    version: "a1", buyer: BUYER, seller: SELLER,
    clauses: [
        { clause: `0x${"0a".repeat(32)}`, data: { note: "a" } },
        { clause: `0x${"0b".repeat(32)}`, data: { note: "b" } },
    ],
};

const leavesOf = (agreement: Agreement) =>
    buildHashAppendix(orderFor(agreement), agreement, []).anchors
        .filter((a) => a.kind === "agreement-clause-leaf" || a.kind === "agreement-provenance-leaf" || a.kind === "agreement-topology-leaf");

describe("buildHashAppendix — every leaf under the root", () => {
    it("lists the provenance leaf beside the clauses — the listed leaves are the tree's leaves", () => {
        const agreement: Agreement = { ...base, provenance: { agreementHash: AGREEMENT_HASH, processDesignHash: COMPOSITION } };
        const leaves = leavesOf(agreement);
        expect(leaves.filter((a) => a.kind === "agreement-provenance-leaf").map((a) => a.hash))
            .toEqual([computeProvenanceLeaf(AGREEMENT_HASH, COMPOSITION)]);
        const sorted = leaves.map((a) => a.hash.toLowerCase()).sort();
        expect(sorted).toEqual(agreementLeaves(agreement).map((l) => l.toLowerCase()).sort());
    });

    it("lists the topology leaf from the agreement's own follows — the listed leaves still rebuild the root", () => {
        const parent = `0x${"7e".repeat(32)}` as `0x${string}`;
        const agreement: Agreement = { ...base, provenance: { agreementHash: AGREEMENT_HASH, processDesignHash: COMPOSITION }, follows: [parent] };
        const leaves = leavesOf(agreement);
        const topology = leaves.filter((a) => a.kind === "agreement-topology-leaf");
        expect(topology.map((a) => a.hash)).toEqual([computeTopologyLeaf([parent])]);
        expect(topology[0].sourceLocation).toContain(parent);
        expect(leaves.map((a) => a.hash.toLowerCase()).sort()).toEqual(agreementLeaves(agreement).map((l) => l.toLowerCase()).sort());
        expect(leavesOf(base).some((a) => a.kind === "agreement-topology-leaf")).toBe(false);
    });

    it("lists a private clause hashed as a field tree under the root, and names the format a reader rebuilds it by", () => {
        const seed = `0x${"5c".repeat(32)}` as `0x${string}`;
        const key = `0x${"0c".repeat(32)}` as `0x${string}`;
        const tree: Agreement = {
            ...base,
            clauses: [...base.clauses, { clause: key, data: { grade: "b", seal: seed }, dataHashFormat: 2, blindingField: "seal" }],
        };
        const leaves = leavesOf(tree);
        expect(leaves.map((a) => a.hash.toLowerCase()).sort()).toEqual(agreementLeaves(tree).map((l) => l.toLowerCase()).sort());
        const shown = discloseClauseField(tree, key, "grade");
        expect(verifyClauseFieldInAgreement(shown, computeCheckoutHash(tree))).toBe(true);
        const anchor = leaves.find((a) => a.label.includes("0c0c"))!;
        expect(anchor.sourceLocation).toContain(`dataHashFormat: 2, blindingField: "seal"`);
        expect(anchor.sourceLocation).toContain("discloseClauseField");
        // A clause hashed as its canonical bytes names no format.
        expect(leaves.find((a) => a.label.includes("0a0a"))!.sourceLocation).not.toContain("dataHashFormat");
    });

    it("lists no provenance leaf for an agreement that names no assembly", () => {
        expect(leavesOf(base).some((a) => a.kind === "agreement-provenance-leaf")).toBe(false);
    });
});

describe("buildHashAppendix — an attestation's contentRef", () => {
    it("says the coordinator holds only the hash and the parties hold the content, never that calldata carries it", () => {
        const order = orderFor(base);
        const attestation: AttestationRecord = {
            orderHash: order.orderHash, processId: order.processId, attester: SELLER,
            clauseId: `0x${"0a".repeat(32)}`, stage: 1, contentRef: `0x${"ce".repeat(32)}`,
            transactionHash: `0x${"7a".repeat(32)}`, blockNumber: 9,
        };
        const anchor = buildHashAppendix(order, base, [attestation]).anchors.find((a) => a.kind === "attestation-content-ref");
        expect(anchor?.hash).toBe(attestation.contentRef);
        expect(anchor?.sourceLocation).toContain(
            "The coordinator takes and emits only this hash, never the content: the content is held off chain by the parties, "
            + "and a copy is verified by recomputing keccak256(content) against it (anchorAttestationContent).",
        );
        expect(anchor?.sourceLocation).not.toMatch(/calldata/i);
    });
});
