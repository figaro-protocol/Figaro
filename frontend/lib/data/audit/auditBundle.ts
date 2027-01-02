/**
 * Audit-bundle assembler — composes the per-order extractor outputs into
 * one structured deliverable.
 *
 * Phase D's PDF renderer consumes this. Phase E's `/audit` surface also
 * reads it (or a subset) to drive recomputation of each hash against
 * user-supplied content.
 *
 * The financial statements are not part of this bundle directly — they are
 * the SDK's (`projectAllFinancialStatements`), drawn as documents by
 * `statementsDocument` in `lib/data/audit/documentProjection.ts`, the SAME generic
 * engine that projects the invoice and bill of lading, and composed alongside the bundle by the consumer
 * (the PDF renderer draws them through its one generic document page).
 *
 * Document genres: there are NONE, and there must not be. A per-genre
 * extractor (one each for invoice, Bill of Lading, emissions, proximity) would
 * name clauses directly, which this codebase does not do anywhere.
 * `clauseData` renders EVERY committed clause generically from its spec, so the
 * bundle certifies any committed leaf — including a clause this codebase has
 * never seen — with zero genre code. A recognizable document (an invoice, a
 * BoL) is a projection over those same committed leaves; if ever built, it must
 * be a DECLARED / generic composition, never a hand-rolled genre. See
 * `/papers/after-tradelens` §7 for why a NEGOTIABLE BoL is structurally impossible.
 */

import type { Agreement } from "@figaro-protocol/sdk";
import type { Order } from "@/lib/core/store";
import type { AttestationRecord } from "@/lib/core/attestationIndexer";
import { extractContract, type ContractDocument } from "./contractExtract";
import { extractProcessLogs, type ProcessLogsDocument, type WITHHELD_FROM_PUBLIC_FILE } from "./processLogsExtract";
import type { HeldWitnessReader } from "@/lib/core/witnessContent";
import type { MemberRegistration } from "@/lib/registries/membersRegistryIndexer";
import { extractClauseData, type ClauseDataDocument } from "./clauseDataExtract";
import {
    extractMembersRegistry,
    type MembersRegistryDocument,
} from "./membersRegistryExtract";
import { buildHashAppendix, type HashAppendixDocument } from "./hashAppendix";
import type { Unread } from "@figaro-protocol/sdk/derive";

export interface AuditBundle {
    contract: ContractDocument;
    processLogs: ProcessLogsDocument;
    /** Every committed clause's data, rendered generically from its spec — the
     *  open-world per-clause view (names no clause, assumes no field). This is
     *  where a cargo leaf, a freight-class leaf, or a never-seen clause all
     *  surface — no genre document required. */
    clauseData: ClauseDataDocument;
    /** One entry per party of the order: the seller's registration and the
     *  buyer's. Both are members when they register. */
    membersRegistry: { seller: MembersRegistryDocument; buyer: MembersRegistryDocument };
    hashAppendix: HashAppendixDocument;
    /** What this order's sections could not hold, gathered from the sections
     *  that name it (the process logs and the clause data). */
    missing: Unread[];
}

export interface AuditBundleInputs {
    /** The members registry's one fold, a row per address. The extractor takes
     *  the rows of the order's seller and of its buyer; a party with no row is
     *  surfaced as an audit notice. */
    members?: readonly MemberRegistration[];
    /** The private attestation content the file's builder holds (its own,
     *  kept when it attested), checked against each `contentRef`. Absent:
     *  the builder holds none, and each private attestation is named
     *  missing. `WITHHELD_FROM_PUBLIC_FILE`: the file is pinned in public,
     *  so none is read and each is named withheld by its fingerprint. */
    heldWitness?: HeldWitnessReader | typeof WITHHELD_FROM_PUBLIC_FILE;
}

export function buildAuditBundle(
    order: Order,
    agreement: Agreement,
    attestations: readonly AttestationRecord[],
    inputs: AuditBundleInputs = {},
): AuditBundle {
    const contract = extractContract(order, agreement);
    const processLogs = extractProcessLogs(order, attestations, inputs.heldWitness);
    const clauseData = extractClauseData(order, agreement);
    return {
        contract,
        processLogs,
        clauseData,
        missing: [...clauseData.missing, ...processLogs.missing],
        membersRegistry: {
            seller: extractMembersRegistry(order, inputs.members ?? [], "seller"),
            buyer: extractMembersRegistry(order, inputs.members ?? [], "buyer"),
        },
        hashAppendix: buildHashAppendix(order, agreement, attestations),
    };
}
