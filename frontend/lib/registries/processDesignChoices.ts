/**
 * lib/registries/processDesignChoices.ts — READING published process designs.
 *
 * The enrichment layer over the on-chain list of keys, under the process design kind, hooks
 * (`@/lib/registries/useProcessDesignRegistry`): every published process design, enriched with
 * its lazily-fetched process design (name, agreement count, clause set), projected into
 * the selectable/inspectable `ProcessDesignChoice` shape. Consumed by every
 * reading surface — the designer's published list, the member-profile
 * process design picker, the marketing `/processes` inventory. AUTHORING (build /
 * pin / anchor) lives in `lib/designer/` — design is design; this module
 * only reads.
 */

import { useMemo } from "react";
import { activeChain, chainName } from "@/lib/shared/chains";
import { clauseIsProcessLog } from "@/lib/shared/clauseSpecSource";
import { agreementClauses, processDesignComposedClauseKeys, rootAgreementOf, type HydratedProcessDesign } from "@figaro-protocol/sdk";
import { resolveMemberDocumentUri } from "@/lib/shared/ipfsService";
import { useDocumentReads } from "@/lib/shared/useDocumentReads";
import {
    usePublishedProcessDesigns,
    fetchHydratedProcessDesign, getProcessDesignLoadError } from "@/lib/registries/useProcessDesignRegistry";
import { PENDING, mapRead, presentValue, type NetworkRead } from "@/lib/shared/networkRead";
import { clauseTitleOrKey } from "@/lib/shared/clauseTitleOrKey";
import { documentSummary } from "@/lib/shared/documentSummary";

/** Process clauses the seller may bind co-seller wallets to when they
 *  adopt this process design. Emitted for every non-root order that carries a
 *  process-log clause — whatever the seller binds in their catalog is
 *  seller-assigned; whatever they leave unbound becomes the buyer's
 *  checkout-time choice. There is NO coordination clause: the fill mechanism
 *  is DERIVED (bound vs unbound in the catalog), never read from a
 *  stored field.
 *
 *  The sub-order's process clause is identified from its SPEC, never by
 *  name: a runtime clause with an enum ladder that is not a companion
 *  (the runtime event-log a sub-order's seller advances). Whatever such
 *  clause the registry defines marks which kind of off-chain seller the
 *  sub-order needs. Returns the set of distinct clause keys, sorted.
 *
 *  Root order is excluded — the rootBuyer is the connected wallet at
 *  checkout, not designated by the seller's profile. */
export function requiredCoSellerClauses(hydrated: HydratedProcessDesign): string[] {
    const clauses = new Set<string>();
    // The root is the SDK's (`rootAgreementOf`): a later entry that follows
    // nothing is a sub-order, and `planSubOrderSellers` binds it a co-seller.
    let rootId: string;
    try { rootId = rootAgreementOf(hydrated.processDesign).id; } catch { return []; }
    for (const entry of hydrated.processDesign.agreements) {
        if (entry.id === rootId) continue; // the root has no co-seller
        for (const clauseKey of Object.keys(agreementClauses(hydrated, entry))) {
            if (clauseIsProcessLog(clauseKey)) clauses.add(clauseKey);
        }
    }
    return Array.from(clauses).sort();
}

/** Compact display formatting for a list of clause keys: each key reads as
 *  its spec's own title (the short key while the spec is not loaded). Shows
 *  the first three inline, summarizes the rest as `+N more`. Callers
 *  typically place the full set in the row's `title` tooltip. */
export function formatProcessDesignClauseList(clauses: readonly string[]): string {
    const trimmed = clauses.map(clauseTitleOrKey);
    if (trimmed.length <= 3) return trimmed.join(", ");
    return `${trimmed.slice(0, 3).join(", ")}, +${trimmed.length - 3} more`;
}

/**
 * A published process design enriched with process-design-derived fields, suitable
 * for surfacing to a user as a selectable / inspectable choice.
 *
 * The read is lazy per-row: the process design, then every agreement's registered
 * agreement (`fetchHydratedProcessDesign`); `state` tracks the lifecycle. While
 * `state === "loading"`, `name` falls back to `slug` so the UI can
 * render the row immediately. When `state === "loaded"`, all
 * process-design-derived fields are populated. A process design whose document or any
 * agreement's agreement is absent stays in `"error"` — not offered, and not
 * listed: `useProcessDesignChoices` surfaces a row only while it loads or once it
 * has loaded, never a row whose document failed.
 */
/** Per-process-design read state: requested, succeeded, or failed. */
type ProcessDesignFetchState = "loading" | "loaded" | "error";

export interface ProcessDesignChoice {
    slug: string;
    registeredBy: `0x${string}`;
    processDesignHash: `0x${string}`;
    contentURI: string;
    blockNumber: bigint;
    networkTargets: readonly string[];
    state: ProcessDesignFetchState;
    /** Display name from the process design; falls back to `slug` until loaded. */
    name: string;
    /** The designer's own one-liner for what this process design is for, from the
     *  pinned process design's editorial prose (`summary`, or `description` when the
     *  designer wrote only that). `null` until the process design loads, and for a
     *  process design that carries neither — a reader gets the slug and the shape,
     *  never invented words. */
    summary: string | null;
    /** The designer's own image for this process design, from the pinned
     *  document's `imageURI` and `imageAlt`, checked as a member's logo is
     *  (a content-addressed locator the page resolves through its gateways;
     *  a raw http(s) locator is refused). `null` until the document loads,
     *  and for a document that names none: the site supplies no picture for
     *  someone else's design. `alt` is the designer's words, or empty. */
    image: ProcessDesignImage | null;
    /** Available when state === "loaded". */
    agreementCount: number | null;
    /** Available when state === "loaded". Sorted, deduped clause keys. */
    clauses: readonly string[] | null;
    /** The hydrated process design when state === "loaded": the process design verified
     *  against `processDesignHash` and every agreement's registered agreement
     *  verified against its key. Avoids re-fetching from consumers that need
     *  it (e.g. fork). */
    hydratedProcessDesign: HydratedProcessDesign | null;
    /** True when the registering wallet has withdrawn the stake — present only
     *  on reads that opted in to withdrawn rows (or wallet-scoped reads). */
    stakeWithdrawn: boolean;
}

/** A process design's own image, as a card shows it. */
export interface ProcessDesignImage {
    uri: string;
    alt: string;
}

/** The name a list shows for a process design: the designer's own, from the
 *  pinned document, else the slug derived from its hash (while the document
 *  loads, or where the designer gave no name). */
export function processDesignNameOf(doc: { name?: string } | null | undefined, slug: string): string {
    return doc?.name ?? slug;
}

/** The image a pinned process design document names, or null when it names
 *  none or names a locator the page would not load (the logo's rule:
 *  `resolveMemberDocumentUri`). Presentation only: no hash covers it. */
export function processDesignImageOf(doc: { imageURI?: unknown; imageAlt?: unknown } | null | undefined): ProcessDesignImage | null {
    const uri = doc?.imageURI;
    if (typeof uri !== "string" || !resolveMemberDocumentUri(uri)) return null;
    return { uri, alt: typeof doc?.imageAlt === "string" ? doc.imageAlt : "" };
}

type PublishedEvent = { processDesignHash: `0x${string}`; contentURI: string };
const NO_EVENTS: readonly PublishedEvent[] = [];
const hashOfEvent = (event: PublishedEvent) => event.processDesignHash;
const hydrateEvent = (event: PublishedEvent) => fetchHydratedProcessDesign(event.contentURI, event.processDesignHash);
/** A design is read again until it is served (a public gateway finds a fresh
 *  pin minutes after the anchor), unless what was served is not the document
 *  its root anchors, or an entry's agreement failed the same way: that never
 *  resolves. */
const rereadDesign = (_outcome: "absent" | "failed", event: PublishedEvent) => !getProcessDesignLoadError(event.processDesignHash);

/**
 * Lists every published process design (optionally filtered to one registering wallet)
 * enriched with process design data — name, order count, clause set.
 *
 * Composes `usePublishedProcessDesigns` (event log) with a lazy per-row
 * hydrated read. Both `PublishedList` (designer index) and the
 * member-profile process design picker consume this — keeping one fetch
 * strategy and one enriched shape means they can't drift apart.
 */
export function useProcessDesignChoices(
    registeredBy?: `0x${string}` | undefined,
    opts?: { includeWithdrawn?: boolean },
): { read: NetworkRead<ProcessDesignChoice[]>; refetch: () => void } {
    const { read: eventsRead, refetch } = usePublishedProcessDesigns(registeredBy, opts);
    const events = presentValue(eventsRead);
    // `activeChain` is the page's deployment's chain; the read uses the standalone public
    // client bound to it. Wagmi's `useChainId` would reflect the connected
    // wallet's chain, which is irrelevant for a read against a fixed chain
    // — and undefined on the marketing tier where no provider is mounted.
    const chainId = activeChain.id;
    const documents = useDocumentReads(events ?? NO_EVENTS, hashOfEvent, hydrateEvent, rereadDesign);

    // Memoize the derived array so its reference is stable across renders
    // when none of its inputs (events, documents, chainId) have changed.
    // Without this, the .map allocates a fresh array on every render, which
    // breaks every downstream useEffect that depends on `choices` — most
    // notably the OnboardingProcessDesignsForm's autosave effect, which would
    // refire on every render, call update(), trigger another render, and
    // freeze the UI in an infinite loop.
    const read = useMemo<NetworkRead<ProcessDesignChoice[]>>(() => mapRead(eventsRead, (events) => {
        // A registered design's `networkTargets` value: the name of the chain
        // its registry lives on. The list of keys (process design kind) is
        // per-deployment, so its chain IS the network target.
        const networkTarget = chainName(chainId);
        return events.flatMap((event): ProcessDesignChoice[] => {
            const document = documents[event.processDesignHash] ?? PENDING;
            const hydratedProcessDesign = presentValue(document);
            // A row whose document failed to read, or is not the one its
            // registration names, is not surfaced: one row of a permissionless
            // list never fails the list.
            if (document.status !== "pending" && !hydratedProcessDesign) return [];
            const processDesign = hydratedProcessDesign?.processDesign ?? null;
            return [{
                slug: event.slug,
                registeredBy: event.registeredBy,
                processDesignHash: event.processDesignHash,
                contentURI: event.contentURI,
                blockNumber: event.blockNumber,
                stakeWithdrawn: event.stakeWithdrawn,
                networkTargets: [networkTarget],
                state: hydratedProcessDesign ? "loaded" : "loading",
                name: processDesignNameOf(processDesign, event.slug),
                summary: documentSummary(processDesign),
                image: processDesignImageOf(processDesign),
                agreementCount: processDesign ? processDesign.agreements.length : null,
                clauses: hydratedProcessDesign ? processDesignComposedClauseKeys(hydratedProcessDesign.processDesign, hydratedProcessDesign.agreements) : null,
                hydratedProcessDesign,
            }];
        });
    }), [eventsRead, documents, chainId]);
    return { read, refetch };
}
