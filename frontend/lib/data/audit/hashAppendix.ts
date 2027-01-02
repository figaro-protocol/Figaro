/**
 * Hash appendix — every cryptographic anchor in the audit bundle, listed
 * alongside its on-chain source. The reader / auditor can verify the
 * entire document set against chain by recomputing each hash from its
 * cited content and comparing to this table.
 *
 * Verification path:
 *
 *   1. Each agreement clause's `body` (in the contract document) hashes
 *      to its `leafHash` via `computeClauseLeaf(clause)`; the agreement's
 *      `provenance`, when it names its process design, hashes to the format's
 *      reserved leaf via `computeProvenanceLeaf(provenance)`; its `follows`,
 *      when it carries them, hash to the format's topology leaf via
 *      `computeTopologyLeaf(follows)`.
 *      A clause withheld from the public form carries its `dataHash` in
 *      place of its `data`, and `computeClauseLeaf` gives the same leaf from it.
 *   2. The leaves combine into the merkle root = `checkoutHash`.
 *   3. The `checkoutHash` matches the `checkoutHash` field on the
 *      `OrderCommitted` event of the order. On the direct path `FigaroCore`
 *      emits it; on the batch path `FigaroBatchVerifier` does.
 *   4. Each lifecycle attestation's content hashes to its `contentRef`
 *      via `keccak256(content)`; a private attestation's bytes, where the
 *      file's builder holds them, are in the process logs, and a private
 *      clause's blinding value is in the clause data. The contentRef is
 *      logged by the
 *      `Attestation(orderHash, processId, attester, clauseId, stage,
 *      contentRef)` event on chain: `AttestationCoordinator` emits it on
 *      the direct path, `FigaroBatchVerifier` on the batch path.
 *
 * The appendix lists every hash in this chain so a reader can perform
 * each step independently.
 */

import { type Agreement, type AgreementClause, type ResolutionUniverse, computeProvenanceLeaf, computeClauseLeaf, computeTopologyLeaf } from "@figaro-protocol/sdk";
import type { Order } from "@/lib/core/store";
import type { AttestationRecord } from "@/lib/core/attestationIndexer";
import { hexEqual } from "@/lib/shared/evm";
import { documentHeader, type ExtractedDocument } from "./types";
import { truncateHex } from "@/lib/shared/formatHex";

type HashAnchorKind =
    | "agreement-root"
    | "agreement-clause-leaf"
    | "agreement-provenance-leaf"
    | "agreement-topology-leaf"
    | "attestation-content-ref"
    | "transaction-hash"
    | "order-hash"
    | "process-id";

export interface HashAnchor {
    kind: HashAnchorKind;
    /** Display label for the appendix table row. */
    label: string;
    /** The hex hash itself. */
    hash: string;
    /** Where on chain this hash appears. Free-form description for the
     *  reader: e.g. "OrderCommitted.checkoutHash" or
     *  "Attestation.contentRef (stage 3)". */
    sourceLocation: string;
    /** Optional — the transaction hash where this anchor was logged, if
     *  known. Lets the auditor jump straight to the source receipt. */
    transactionHash?: string;
}

export interface HashAppendixDocument extends ExtractedDocument {
    anchors: HashAnchor[];
}

/** Where a process's id stands on chain, on the path the order's
 *  `OrderCommitted` came from. `FigaroCore` stores each process in
 *  `processes`; `FigaroBatchVerifier` stores no mapping, only one `stateRoot`
 *  over every batched process, rebuilt from its `BatchOperations` events.
 *  An order whose path was not read is told on both paths. */
function processIdSourceLocation(path: ResolutionUniverse | undefined): string {
    const direct = "OrderCommitted.processId, emitted by FigaroCore; FigaroCore.processes[processId] stores the process's buyer, token, running total and count of open orders";
    const batch = "OrderCommitted.processId, emitted by FigaroBatchVerifier; the verifier keeps no mapping per process, only one stateRoot over every batched process, which a reader rebuilds from its BatchOperations events";
    if (path === "direct") return direct;
    if (path === "batch") return batch;
    return `On the direct path: ${direct}. On the batch path: ${batch}`;
}

/** Where an order's hash stands on chain, on the order's path. `FigaroCore`
 *  stores each order's status in `orderStatus`; `FigaroBatchVerifier`
 *  stores none and emits the order under its own EIP-712 domain. */
function orderHashSourceLocation(path: ResolutionUniverse | undefined): string {
    const direct = "OrderCommitted.orderHash, emitted by FigaroCore; FigaroCore.orderStatus[orderHash] stores its status (1 committed, 2 resolved)";
    const batch = "OrderCommitted.orderHash, emitted by FigaroBatchVerifier under its own EIP-712 domain; the verifier keeps no mapping per order";
    if (path === "direct") return direct;
    if (path === "batch") return batch;
    return `On the direct path: ${direct}. On the batch path: ${batch}`;
}

/** The contract that emits the order's `OrderCommitted`, on its path. */
function orderEmitter(path: ResolutionUniverse | undefined): string {
    if (path === "direct") return "FigaroCore";
    if (path === "batch") return "FigaroBatchVerifier";
    return "FigaroCore, or FigaroBatchVerifier for a batched order";
}

/** What a reader recomputes a clause's leaf from: its `data`, or, for a
 *  clause withheld from the public form, its `dataHash`. */
function clauseLeafSource(clauseEntry: AgreementClause): string {
    if (clauseEntry.data === undefined) {
        return `Merkle leaf under checkoutHash root. The clause is withheld from the public form: this file holds its dataHash and not its data. Reader recomputes via computeClauseLeaf({clause: "${clauseEntry.clause}", dataHash: "${clauseEntry.dataHash}"}) and verifies inclusion in the checkoutHash tree.`;
    }
    return `Merkle leaf under checkoutHash root. Reader recomputes via computeClauseLeaf({clause: "${clauseEntry.clause}", data${clauseEntry.dataHashFormat === 2 ? `, dataHashFormat: 2, blindingField: "${clauseEntry.blindingField}"` : ""}}) and verifies inclusion in the checkoutHash tree. A private clause's data includes its blinding value, which the clause-data page lists where this file holds it.${clauseEntry.dataHashFormat === 2 ? " Its data hash is made from its field tree, so one field of it can be shown alone with that field's own blinding value and path (discloseClauseField)." : ""}`;
}

/** Where an attestation's contentRef is logged, on the order's path. The
 *  coordinator, on the direct path, reads the Core's order status and so
 *  refuses a batched order; the batch verifier emits a batched order's
 *  attestation from the batch it lands. */
function attestationSource(path: ResolutionUniverse | undefined): string {
    const held = "never the content: the content is held off chain by the parties, and a copy is verified by recomputing keccak256(content) against it (anchorAttestationContent).";
    if (path === "direct") return `emitted by AttestationCoordinator. The coordinator takes and emits only this hash, ${held}`;
    if (path === "batch") return `emitted by FigaroBatchVerifier, from the batch that landed it. The verifier takes and emits only this hash, ${held}`;
    return `emitted by AttestationCoordinator on the direct path, or by FigaroBatchVerifier for a batched order. Each takes and emits only this hash, ${held}`;
}

/** Every hash an order leaves: the evidence file's appendix prints them and
 *  the audit page's search looks a pasted hash up among them. An order whose
 *  agreement the reader does not hold (`null`) gives the hashes its events
 *  carry, without the leaves of the agreement's tree. */
export function hashAnchorsOf(
    order: Order,
    agreement: Agreement | null,
    attestations: readonly AttestationRecord[],
): HashAnchor[] {
    const anchors: HashAnchor[] = [];

    // 1. Top-level identifiers.
    anchors.push({
        kind: "process-id",
        label: "Process id",
        hash: order.processId,
        sourceLocation: processIdSourceLocation(order.path),
    });
    anchors.push({
        kind: "order-hash",
        label: "Order hash",
        hash: order.orderHash,
        sourceLocation: orderHashSourceLocation(order.path),
    });

    // 2. Agreement root.
    anchors.push({
        kind: "agreement-root",
        label: "Agreement merkle root",
        hash: order.checkoutHash ?? "0x",
        sourceLocation: `OrderCommitted.checkoutHash, emitted by ${orderEmitter(order.path)}: the merkle root over the clause leaves, the provenance leaf and the topology leaf`,
    });

    // 3. Each agreement clause's leaf, recomputed from the clause as this
    //    file holds it: its data, or, where the public form withheld a
    //    private clause, its dataHash. Both give the same leaf.
    for (const clauseEntry of agreement?.clauses ?? []) {
        anchors.push({
            kind: "agreement-clause-leaf",
            label: `Clause leaf — ${clauseEntry.clause}`,
            hash: computeClauseLeaf(clauseEntry),
            sourceLocation: clauseLeafSource(clauseEntry),
        });
    }

    // 3b. The agreement FORMAT's provenance leaf — the registered agreement
    //     the order instantiated and the process design hash of its process design,
    //     under the reserved key. A leaf of the same tree: without it the
    //     listed leaves do not rebuild the root.
    if (agreement?.provenance !== undefined) {
        const { agreementHash, processDesignHash } = agreement.provenance;
        anchors.push({
            kind: "agreement-provenance-leaf",
            label: "Provenance leaf — the registered agreement and the process design this order instantiated",
            hash: computeProvenanceLeaf(agreementHash, processDesignHash),
            sourceLocation: `Merkle leaf under checkoutHash root. Reader recomputes via computeProvenanceLeaf("${agreementHash}", "${processDesignHash}") and verifies inclusion in the checkoutHash tree.`,
        });
    }

    // 3c. The agreement FORMAT's topology leaf — the order hashes of the
    //     orders this order follows, in a leaf shape of its own. A leaf of
    //     the same tree: without it the listed leaves do not rebuild the root.
    if (agreement?.follows !== undefined) {
        anchors.push({
            kind: "agreement-topology-leaf",
            label: `Topology leaf — the ${agreement.follows.length} order(s) this order follows`,
            hash: computeTopologyLeaf(agreement.follows),
            sourceLocation: `Merkle leaf under checkoutHash root. Reader recomputes via computeTopologyLeaf([${agreement.follows.map((hash) => `"${hash}"`).join(", ")}]) and verifies inclusion in the checkoutHash tree.`,
        });
    }

    // 4. Lifecycle attestation contentRefs (scoped to this order).
    for (const att of attestations) {
        if (!hexEqual(att.orderHash, order.orderHash)) continue;
        anchors.push({
            kind: "attestation-content-ref",
            label: `Attestation contentRef — ${att.clauseId} stage ${att.stage}`,
            hash: att.contentRef,
            sourceLocation: `Attestation(orderHash=${truncateHex(att.orderHash, { head: 8 })}, clauseId=${att.clauseId}, stage=${att.stage}).contentRef = keccak256(content), ${attestationSource(order.path)} A private attestation's content bytes, where the builder of this file holds them, are on the process-log page.`,
            transactionHash: att.transactionHash ?? undefined,
        });
    }

    return anchors;
}

export function buildHashAppendix(
    order: Order,
    agreement: Agreement,
    attestations: readonly AttestationRecord[],
): HashAppendixDocument {
    return {
        ...documentHeader(order, "Hash appendix — verification anchors"),
        anchors: hashAnchorsOf(order, agreement, attestations),
    };
}

