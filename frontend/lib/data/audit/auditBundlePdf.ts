/**
 * Process-scoped audit-bundle PDF builder.
 *
 * Pure async helper consumed by both surfaces that emit the audit-bundle
 * PDF: `DownloadAuditBundleButton` (browser download) and `RecoursePanel`'s
 * evidence-bundle action (IPFS pin; the party attaches the pinned URI as
 * evidence on the recourse forum's own UI). A file built for a public pin
 * (`forPublicPin`) carries private content by its fingerprint only: each
 * agreement in its public form (`publicForm`, every private clause withheld
 * behind its data hash) and no held copy of a private attestation's content
 * (`docs/DATA_LAYER.md`: a private witness's content is never published, and
 * a received copy is never sent on). The PDF includes a Process Timeline page when a
 * `publicClient` is supplied, so the timeline doesn't need a separate
 * IPFS pin or evidence submission.
 */

import type { PublicClient } from "viem";
import type { Order } from "@/lib/core/store";
import { publicForm, type Agreement } from "@figaro-protocol/sdk";
import { getAllMemberRegistered, getActiveMembers } from "@/lib/registries/membersRegistryIndexer";
import { getAttestationsByOrder } from "@/lib/core/attestationIndexer";
import { heldWitnessReader, readHeldAgreement, type WitnessHolder } from "@/lib/core/witnessContent";
import { WITHHELD_FROM_PUBLIC_FILE } from "@/lib/data/audit/processLogsExtract";
import { specSource } from "@/lib/shared/clauseSpecSource";
import { buildAuditBundle, type AuditBundle } from "@/lib/data/audit/auditBundle";
import type {
    MemberRegistrationRow,
} from "@/lib/data/audit/membersRegistryExtract";
import { projectDocuments, projectAllFinancialStatements } from "@/lib/data/audit/documentProjection";
import { DOCUMENT_LAYOUTS } from "@/lib/data/audit/documentLayouts";
import type { AttestationRecord } from "@/lib/core/attestationIndexer";
import {
    buildProcessTimeline, type ProcessTimeline,
} from "@/lib/data/audit/processTimeline";
import { readProcessDecimals } from "@/lib/data/audit/tokenDecimals";
import type { MissingPart } from "@/lib/data/audit/types";
import type { AuditBundlePdfData } from "@/lib/data/audit/pdfBundle";


// `@react-pdf/renderer` is ~400 kB. Lazy-load on first call so the
// importer's bundle stays light. Users who never trigger PDF generation
// never pay the cost.
async function loadPdfModule() {
    const [renderer, bundle] = await Promise.all([
        import("@react-pdf/renderer"),
        import("@/lib/data/audit/pdfBundle"),
    ]);
    return { pdf: renderer.pdf, AuditBundlePdf: bundle.AuditBundlePdf };
}

export interface BuildAuditBundlePdfOptions {
    /**
     * Skip the timeline page entirely. Defaults to including the timeline
     * whenever a `publicClient` is available. Set to `false` only if the
     * caller knows the timeline shouldn't appear (e.g. preview render).
     */
    includeTimeline?: boolean;
    /**
     * The file is pinned in public. Every agreement is taken in its public
     * form (`publicForm`: a private clause, its blinding value included, is
     * withheld behind its data hash, and a clause whose spec is not loaded is
     * withheld too), and no held copy of a private attestation's content is
     * read, kept or received alike: the file names each withheld, by its
     * fingerprint.
     */
    forPublicPin?: boolean;
    /**
     * Whose kept private content a file for the party itself reads
     * (`WitnessHolder`): the wallet connected, on the chain the page shows.
     * Its private witness content and its private committed clauses are
     * read. Absent or null, none is read, and each private attestation and
     * each withheld clause is named missing. A file pinned in public reads
     * none whatever this holds.
     */
    holder?: WitnessHolder | null;
}

/**
 * The data the evidence file is drawn from: one bundle per order whose agreement
 * loaded, the process timeline, the documents, and `missing`, the list of every
 * part the evidence file does not contain with its reason. A part that could not be
 * read is named there; none is left out without a word, and none is replaced by
 * content the evidence file does not hold.
 */
export async function buildAuditBundleData(
    processId: string,
    orders: readonly Order[],
    publicClient: PublicClient | undefined,
    chainId: number,
    loadedAgreements: Map<string, Agreement>,
    options: BuildAuditBundlePdfOptions = {},
): Promise<AuditBundlePdfData> {
    const perOrderBundles: AuditBundle[] = [];
    const missing: MissingPart[] = [];
    // A file pinned in public takes each agreement in its public form. A
    // file for the party itself takes each with the private clauses the
    // party keeps in this browser put back (`readHeldAgreement`), each
    // checked against the data hash the agreement carries.
    const agreements = new Map([...loadedAgreements].map(([checkoutHash, agreement]) => [
        checkoutHash,
        options.forPublicPin ? publicForm(agreement, specSource()) : readHeldAgreement(options.holder, agreement),
    ]));

    let memberRegisteredAll: MemberRegistrationRow[] = [];
    if (publicClient) {
        try {
            // SDK-decoded rows; project to the audit extractor's shape.
            // `getActiveMembers` already folds MemberRegistered +
            // MemberProfileUpdated + MemberWithdrawalRequested (the same
            // fold `getMemberState` uses for a single address) — a member
            // absent from it has withdrawn since its most recent
            // registration. Consuming that fold here (rather than
            // re-deriving withdrawal from raw events) is what makes the
            // extractor's `registered:` verdict agree with every other
            // withdrawal-aware surface.
            const [rows, active] = await Promise.all([
                getAllMemberRegistered(publicClient, chainId),
                getActiveMembers(publicClient, chainId),
            ]);
            const activeMembers = new Set(active.map((m) => m.address));
            memberRegisteredAll = rows.map((row) => ({
                member: row.member,
                metadataURI: row.metadataURI,
                blockNumber: row.blockNumber,
                transactionHash: row.transactionHash ?? undefined,
                withdrawn: !activeMembers.has(row.member.toLowerCase()),
            }));
        } catch {
            // The extractor reports registered=false and the bundle still
            // renders; the evidence file says the registry rows were not read.
            missing.push({
                part: "Members registry rows of the parties",
                reason: "the read of the members registry failed, so each party's registration is shown as not found",
            });
        }
    } else {
        missing.push({
            part: "Members registry rows of the parties",
            reason: "no network client was given, so the members registry was not read",
        });
    }

    for (const order of orders) {
        const cleartextAgreement = order.checkoutHash
            ? (agreements.get(order.checkoutHash) ?? null)
            : null;
        if (!cleartextAgreement) {
            missing.push({
                part: `Agreement and clauses of order ${order.orderHash}`,
                orderHash: order.orderHash,
                reason: order.checkoutHash
                    ? `the agreement under checkoutHash ${order.checkoutHash} was not loaded`
                    : "the order carries no checkoutHash, so no agreement was looked up",
            });
            continue;
        }
        // The agreement as loaded, or its public form for a public pin.
        const agreement = cleartextAgreement;

        let attestations: readonly AttestationRecord[] = [];
        if (publicClient) {
            try {
                attestations = await getAttestationsByOrder(publicClient, chainId, order.orderHash);
            } catch {
                missing.push({
                    part: `Attestations of order ${order.orderHash}`,
                    orderHash: order.orderHash,
                    reason: "the read of its attestations failed, so the evidence file lists none; the order may have attestations",
                });
            }
        } else {
            missing.push({
                part: `Attestations of order ${order.orderHash}`,
                orderHash: order.orderHash,
                reason: "no network client was given, so its attestations were not read",
            });
        }

        const bundle = buildAuditBundle(order, agreement, attestations, {
            memberRegistrationEvents: memberRegisteredAll,
            // The private attestation content the holder kept, each
            // checked against its contentRef and decoded from those bytes:
            // the same reader the audit page passes, so both name the same
            // pieces missing. A file pinned in public reads none, and names
            // each withheld by its fingerprint.
            heldWitness: options.forPublicPin ? WITHHELD_FROM_PUBLIC_FILE : heldWitnessReader(options.holder),
        });
        perOrderBundles.push(bundle);
        missing.push(...bundle.missing);
    }

    // Every document — invoice per seller, BoL per carriage leg, financial
    // statements per seller + consolidated — is the SAME RenderedDocument shape
    // from the SAME generic engine. No genre code, no bespoke financials page.
    const documents = [
        ...projectDocuments(DOCUMENT_LAYOUTS, orders, agreements),
        ...projectAllFinancialStatements(orders, processId),
    ];
    const buyer = orders[0]?.buyer;

    let timeline: ProcessTimeline | null = null;
    if (!publicClient) {
        missing.push({ part: "Process timeline", reason: "no network client was given, so the timeline was not read" });
    } else if (options.includeTimeline === false) {
        missing.push({ part: "Process timeline", reason: "the timeline was not requested for this evidence file" });
    } else {
        try {
            timeline = await buildProcessTimeline(publicClient, processId as `0x${string}`);
            missing.push(...timeline.missing);
        } catch {
            // The evidence file renders without the timeline page and says so; the
            // hash-anchored evidence (clauses, contentRefs) still verifies.
            missing.push({ part: "Process timeline", reason: "the read of the chain's events failed" });
        }
    }

    // The process token's decimals(), read from the chain; absent when unreadable.
    let tokenDecimals: number | undefined;
    const processCurrency = orders[0]?.token as `0x${string}` | undefined;
    if (publicClient && processCurrency) {
        tokenDecimals = await readProcessDecimals(
            publicClient, processCurrency, missing,
            "Amounts of the contract pages, in the token's units",
            "so the amounts are shown in the token's smallest unit",
        );
    } else if (orders.length > 0) {
        missing.push({
            part: "Amounts of the contract pages, in the token's units",
            reason: publicClient ? "no commitment names the process's token" : "no network client was given, so the token's decimals were not read",
        });
    }

    return {
        processId,
        buyer,
        perOrderBundles,
        documents,
        timeline,
        tokenDecimals,
        missing,
        generatedAt: new Date(),
    };
}

export async function buildAuditBundlePdfBlob(
    processId: string,
    orders: readonly Order[],
    publicClient: PublicClient | undefined,
    chainId: number,
    agreements: Map<string, Agreement>,
    options: BuildAuditBundlePdfOptions = {},
): Promise<Blob> {
    const data = await buildAuditBundleData(processId, orders, publicClient, chainId, agreements, options);

    const { pdf, AuditBundlePdf } = await loadPdfModule();
    const doc = AuditBundlePdf({ data });
    return pdf(doc).toBlob();
}
