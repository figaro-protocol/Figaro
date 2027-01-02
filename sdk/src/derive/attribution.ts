/**
 * @figaro-protocol/sdk/derive — Which process design each process instantiated
 *
 * Every agreement a process signs carries the format's reserved provenance
 * leaf: the registered agreement and the process design it instantiated
 * (`Agreement.provenance`), merkle-bound into the order's `checkoutHash`,
 * which the buyer and the seller of the order both signed. The chain names
 * that pair for a process through an `Attestation` of the provenance leaf.
 * The coordinator admits it from the order's buyer or its seller only, and
 * proves the leaf under the signed `checkoutHash` from the clause data hash
 * in the call. It never ties the event's `contentRef` to that hash
 * (`AttestationCoordinator._verifyInclusion`), so the pair the `contentRef`
 * names is the attester's statement. Either party's statement is admitted:
 * both signed the leaf, and a seller's attestation is the one a buyer can
 * still refuse to resolve over.
 *
 * Two attestations of one process that name two designs leave the process
 * contested and unattributed: neither is taken over the other, and no later
 * one replaces an earlier one. A process no attestation names is
 * unattributed.
 *
 * A reader that holds a process's own agreement needs no statement about it:
 * the agreement, verified against the signed `checkoutHash`, carries the leaf
 * itself. What it holds therefore comes before what anyone attested.
 */

import { isBytes32Hex, type Hex } from "../types.js";
import { provenanceContentRef } from "../agreement.js";
import type { OverlayGraph } from "./overlay.js";

/** A process's process design, and the source that names it. */
export interface ProcessDesignAttribution {
    processDesignHash: Hex;
    /** `held`: the reader holds an agreement of the process, and its leaf
     *  names the design. `attestation`: a party to the order attested the
     *  leaf, and its `contentRef` names the pair. */
    source: "held" | "attestation";
}

export interface ProcessDesignAttributions {
    /** processId (lowercased) → its design. */
    byProcess: Map<string, ProcessDesignAttribution>;
    /** processIds (lowercased) two attestations name two designs for:
     *  unattributed. */
    contested: Set<string>;
}

export interface AttributionInput {
    /** The attestation overlays (`extractOverlays`); only the provenance
     *  leaf's graph is read. */
    overlays: readonly OverlayGraph[];
    /** Process designs the reader loaded, each with its agreements: an
     *  attestation whose content was not recovered attributes when its
     *  `contentRef` is `provenanceContentRef` of one of these pairs. */
    designs?: readonly { processDesignHash: Hex; agreementHashes: readonly Hex[] }[];
    /** The provenance of each agreement the reader holds, already verified
     *  against its order's `checkoutHash`, with the process it was signed in. */
    held?: readonly { processId: Hex; processDesignHash: unknown }[];
}

/** Each process's process design, from the agreements the reader holds, else
 *  from the provenance leaf's attestations. Pure. */
export function attributeProcessDesigns(input: AttributionInput): ProcessDesignAttributions {
    const byContentRef = new Map<string, Hex>();
    for (const { processDesignHash, agreementHashes } of input.designs ?? []) {
        if (!isBytes32Hex(processDesignHash)) continue;
        for (const agreementHash of agreementHashes) {
            if (!isBytes32Hex(agreementHash)) continue;
            byContentRef.set(provenanceContentRef(agreementHash, processDesignHash).toLowerCase(), processDesignHash);
        }
    }

    const byProcess = new Map<string, ProcessDesignAttribution>();
    for (const { processId, processDesignHash } of input.held ?? []) {
        // A process design hash is a bytes32; anything else there is a
        // party's free text, and attributes nothing.
        if (isBytes32Hex(processDesignHash)) byProcess.set(processId.toLowerCase(), { processDesignHash, source: "held" });
    }
    const attested = new Map<string, Set<string>>();
    const named = new Map<string, Hex>();
    for (const graph of input.overlays) {
        if (!graph.provenanceLeaf) continue;
        for (const entry of graph.entries) {
            const contentRef = entry.contentRef.toLowerCase();
            const pair = entry.decoded;
            let design: Hex | undefined;
            // Decoded bytes count only when they are the bytes the
            // fingerprint names.
            if (pair && isBytes32Hex(pair.agreementHash) && isBytes32Hex(pair.processDesignHash)
                && provenanceContentRef(pair.agreementHash, pair.processDesignHash).toLowerCase() === contentRef) {
                design = pair.processDesignHash;
            } else {
                design = byContentRef.get(contentRef);
            }
            if (design === undefined) continue;
            const processId = entry.processId.toLowerCase();
            const set = attested.get(processId) ?? new Set<string>();
            set.add(design.toLowerCase());
            attested.set(processId, set);
            named.set(`${processId}|${design.toLowerCase()}`, design);
        }
    }

    const contested = new Set<string>();
    for (const [processId, designs] of attested) {
        if (byProcess.has(processId)) continue;
        if (designs.size > 1) {
            contested.add(processId);
            continue;
        }
        const [only] = designs;
        byProcess.set(processId, { processDesignHash: named.get(`${processId}|${only}`)!, source: "attestation" });
    }
    return { byProcess, contested };
}
