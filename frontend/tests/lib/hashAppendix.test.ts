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
import { agreementLeaves, computeCheckoutHash, computeProvenanceLeaf, computeTopologyLeaf, discloseClauseField, verifyClauseFieldInAgreement, withholdClauseContent, type Agreement } from "@figaro-protocol/sdk";
import { concat, keccak256, type Hex } from "viem";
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

/** The root a reader rebuilds with no SDK: the leaves sorted, each pair hashed
 *  smaller first (OpenZeppelin's `MerkleProof`, which the coordinator runs), an
 *  odd leaf carried up. */
function readersRoot(leaves: readonly string[]): string {
    let layer = [...leaves].map((l) => l.toLowerCase() as Hex).sort();
    while (layer.length > 1) {
        const next: Hex[] = [];
        for (let i = 0; i < layer.length; i += 2) {
            if (i + 1 === layer.length) { next.push(layer[i]); continue; }
            const [a, b] = [layer[i], layer[i + 1]].sort();
            next.push(keccak256(concat([a, b])));
        }
        layer = next;
    }
    return layer[0];
}

describe("buildHashAppendix — a reader rebuilds the signed root from the appendix alone", () => {
    it.each([
        ["two clauses", base],
        ["clauses, provenance and topology", { ...base, provenance: { agreementHash: AGREEMENT_HASH, processDesignHash: COMPOSITION }, follows: [`0x${"7e".repeat(32)}`] } as Agreement],
        ["a clause withheld from the public form", { ...base, clauses: [base.clauses[0], withholdClauseContent(base.clauses[1])] } as Agreement],
    ])("%s: the listed leaves give the order's committed checkoutHash, the root the appendix names", (_name, agreement) => {
        const order = orderFor(agreement);
        const appendix = buildHashAppendix(order, agreement, []);
        const root = appendix.anchors.find((a) => a.kind === "agreement-root")!.hash;
        expect(root).toBe(order.checkoutHash);
        expect(readersRoot(leavesOf(agreement).map((a) => a.hash))).toBe(order.checkoutHash!.toLowerCase());
    });

    it("an attestation of another order of the process is not listed under this order", () => {
        const order: Order = { ...orderFor(base), path: "direct" };
        const mine: AttestationRecord = {
            orderHash: order.orderHash, processId: order.processId, attester: SELLER,
            clauseId: `0x${"0a".repeat(32)}`, stage: 1, contentRef: `0x${"ce".repeat(32)}`,
            transactionHash: `0x${"7a".repeat(32)}`, blockNumber: 9,
        };
        const other: AttestationRecord = { ...mine, orderHash: `0x${"ef".repeat(32)}`, contentRef: `0x${"cf".repeat(32)}` };
        const refs = buildHashAppendix(order, base, [mine, other]).anchors.filter((a) => a.kind === "attestation-content-ref");
        expect(refs.map((a) => [a.hash, a.transactionHash])).toEqual([[mine.contentRef, mine.transactionHash]]);
    });
});

describe("buildHashAppendix — an attestation's contentRef", () => {
    it("says the coordinator holds only the hash and the parties hold the content, never that calldata carries it", () => {
        const order: Order = { ...orderFor(base), path: "direct" };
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

describe("buildHashAppendix — each path's own contract as the source", () => {
    const attestationOn = (order: Order): AttestationRecord => ({
        orderHash: order.orderHash, processId: order.processId, attester: SELLER,
        clauseId: `0x${"0a".repeat(32)}`, stage: 1, contentRef: `0x${"ce".repeat(32)}`,
        transactionHash: `0x${"7a".repeat(32)}`, blockNumber: 9,
    });
    const sourceOf = (order: Order, kind: string) =>
        buildHashAppendix(order, base, [attestationOn(order)]).anchors.find((a) => a.kind === kind)!.sourceLocation;

    it("a batched order: the verifier emits its events and keeps no per-process mapping", () => {
        const order: Order = { ...orderFor(base), path: "batch" };
        const appendix = buildHashAppendix(order, base, [attestationOn(order)]);
        const text = appendix.anchors.map((a) => a.sourceLocation).join("\n");
        expect(text).not.toContain("FigaroCore.processes");
        expect(text).not.toContain("FigaroCore.orderStatus");
        expect(sourceOf(order, "process-id")).toContain("OrderCommitted.processId, emitted by FigaroBatchVerifier");
        expect(sourceOf(order, "process-id")).toContain("stateRoot");
        expect(sourceOf(order, "order-hash")).toContain("emitted by FigaroBatchVerifier");
        expect(sourceOf(order, "agreement-root")).toContain("emitted by FigaroBatchVerifier");
        const attestation = sourceOf(order, "attestation-content-ref");
        expect(attestation).toContain("emitted by FigaroBatchVerifier");
        expect(attestation).not.toMatch(/AttestationCoordinator|The coordinator/);
    });

    it("a direct order: FigaroCore emits its order events and stores the process and the order's status; the coordinator emits its attestation", () => {
        const order: Order = { ...orderFor(base), path: "direct" };
        expect(sourceOf(order, "process-id")).toContain("FigaroCore.processes[processId]");
        expect(sourceOf(order, "process-id")).toContain("OrderCommitted.processId, emitted by FigaroCore");
        expect(sourceOf(order, "order-hash")).toContain("FigaroCore.orderStatus[orderHash]");
        expect(sourceOf(order, "agreement-root")).toContain("emitted by FigaroCore");
        expect(sourceOf(order, "attestation-content-ref")).toContain("emitted by AttestationCoordinator");
        expect(sourceOf(order, "process-id")).not.toContain("FigaroBatchVerifier");
    });

    it("an order whose path was not read names both contracts and picks neither", () => {
        const order = orderFor(base);
        const source = sourceOf(order, "process-id");
        expect(source).toContain("FigaroCore");
        expect(source).toContain("FigaroBatchVerifier");
    });
});

describe("buildHashAppendix — a clause withheld from the public form", () => {
    it("lists the withheld clause's leaf from its dataHash, and names dataHash, not data, as what the reader recomputes from", () => {
        const withheld: Agreement = { ...base, clauses: [base.clauses[0], withholdClauseContent(base.clauses[1])] };
        const leaves = leavesOf(withheld);
        expect(leaves.map((a) => a.hash.toLowerCase()).sort()).toEqual(agreementLeaves(base).map((l) => l.toLowerCase()).sort());
        const anchor = leaves.find((a) => a.label.includes("0b0b"))!;
        expect(anchor.sourceLocation).toContain(`dataHash: "${withheld.clauses[1].dataHash}"`);
        expect(anchor.sourceLocation).not.toContain(", data})");
        expect(leaves.find((a) => a.label.includes("0a0a"))!.sourceLocation).toContain(", data})");
    });
});
