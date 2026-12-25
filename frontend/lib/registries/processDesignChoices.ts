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

import { useEffect, useMemo, useRef, useState } from "react";
import { activeChain } from "@/lib/shared/chains";
import { clauseIsProcessLog, getClauseSpec } from "@/lib/shared/clauseSpecSource";
import { truncateHex } from "@/lib/shared/formatHex";
import { agreementClauses, processDesignComposedClauseKeys, rootAgreementOf, type HydratedProcessDesign } from "@figaro-protocol/sdk";
import { chainById } from "@/lib/shared/chains";
import { resolveMemberDocumentUri, scheduleContentRetry } from "@/lib/shared/ipfsService";
import {
    usePublishedProcessDesigns,
    fetchHydratedProcessDesign, getProcessDesignLoadError } from "@/lib/registries/useProcessDesignRegistry";
import { mapRead, presentValue, type NetworkRead } from "@/lib/shared/networkRead";

/**
 * The `networkTargets` value of an on-chain-registered process design: the name of
 * the chain its registry lives on, from viem's registry of EVM networks
 * (`chainById`), never a list this build keeps. Derived rather than stored —
 * the list of keys (process design kind) is per-deployment, so its chain IS the network target.
 */
function chainIdToNetworkTarget(chainId: number): string {
    return chainById(chainId)?.name ?? `chain ${chainId}`;
}


/** Process design clauses the seller may bind co-seller wallets to when they
 *  adopt this process design. Emitted for every non-root order that carries a
 *  process-log clause — whatever the seller binds in their catalog is
 *  seller-assigned; whatever they leave unbound becomes the buyer's
 *  checkout-time choice. There is NO coordination clause: the fill mechanism
 *  is DERIVED (bound vs unbound in the catalog), never read from a
 *  stored field.
 *
 *  The sub-order's process design clause is identified from its SPEC, never by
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
    const trimmed = clauses.map((key) => getClauseSpec(key)?.title ?? truncateHex(key, { head: 10, tail: 0 }));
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
 * process-design-derived fields are populated. A process design whose process design or any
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

/** The image a pinned process design document names, or null when it names
 *  none or names a locator the page would not load (the logo's rule:
 *  `resolveMemberDocumentUri`). Presentation only: no hash covers it. */
export function processDesignImageOf(doc: { imageURI?: unknown; imageAlt?: unknown } | null | undefined): ProcessDesignImage | null {
    const uri = doc?.imageURI;
    if (typeof uri !== "string" || !resolveMemberDocumentUri(uri)) return null;
    return { uri, alt: typeof doc?.imageAlt === "string" ? doc.imageAlt : "" };
}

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
    const [hydratedState, setHydratedState] = useState<
        Map<string, { state: ProcessDesignFetchState; hydratedProcessDesign: HydratedProcessDesign | null }>
    >(new Map());
    /** Hashes whose fetch has already been kicked off. A ref (not state)
     *  because we want to guard against double-fetch without retriggering
     *  the effect every time we add an entry. */
    const inFlightRef = useRef<Set<string>>(new Set());
    /** Re-read timers for process designs no gateway has served yet — cleared on
     *  unmount so a departed surface never sets state. */
    const retryTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

    useEffect(() => {
        if (!events || events.length === 0) return;
        const timers = retryTimersRef.current;
        /** Fetch one process design; on a miss, re-read on `contentRetryDelayMs`'s
         *  schedule (a public gateway finds a fresh pin minutes after the
         *  anchor — the row shows its slug until then, then names itself
         *  without a reload). `fetchHydratedProcessDesign` is null for a document
         *  that is not the one its root anchors, and rejects when no gateway
         *  answered. Either hides the row: one row of a permissionless list
         *  whose document did not arrive never fails the list, since any
         *  wallet can register a document no gateway serves. Both are read
         *  again, unless the mismatch is permanent. */
        const read = (event: (typeof events)[number], attempt: number) => {
            fetchHydratedProcessDesign(event.contentURI, event.processDesignHash).then(
                (hydratedProcessDesign) => {
                    setHydratedState((prev) => {
                        const next = new Map(prev);
                        next.set(
                            event.processDesignHash,
                            hydratedProcessDesign
                                ? { state: "loaded", hydratedProcessDesign }
                                : { state: "error", hydratedProcessDesign: null },
                        );
                        return next;
                    });
                    // A served document that is not the one its root anchors —
                    // or a entry whose agreement failed the same way — never
                    // resolves: no re-read, the row says so.
                    if (!hydratedProcessDesign && !getProcessDesignLoadError(event.processDesignHash)) schedule(event, attempt);
                },
                () => {
                    setHydratedState((prev) => {
                        const next = new Map(prev);
                        next.set(event.processDesignHash, { state: "error", hydratedProcessDesign: null });
                        return next;
                    });
                    if (!getProcessDesignLoadError(event.processDesignHash)) schedule(event, attempt);
                },
            );
        };
        const schedule = (event: (typeof events)[number], attempt: number) =>
            scheduleContentRetry(timers, attempt, () => read(event, attempt + 1));
        for (const event of events) {
            if (inFlightRef.current.has(event.processDesignHash)) continue;
            inFlightRef.current.add(event.processDesignHash);
            setHydratedState((prev) => {
                const next = new Map(prev);
                next.set(event.processDesignHash, { state: "loading", hydratedProcessDesign: null });
                return next;
            });
            read(event, 0);
        }
    }, [events]);

    useEffect(() => {
        const timers = retryTimersRef.current;
        return () => {
            for (const timer of timers) clearTimeout(timer);
            timers.clear();
        };
    }, []);

    // Memoize the derived array so its reference is stable across renders
    // when none of its inputs (events, hydratedState, chainId) have changed.
    // Without this, the .map allocates a fresh array on every render, which
    // breaks every downstream useEffect that depends on `choices` — most
    // notably the OnboardingProcessDesignsForm's autosave effect, which would
    // refire on every render, call update(), trigger another render, and
    // freeze the UI in an infinite loop.
    const read = useMemo<NetworkRead<ProcessDesignChoice[]>>(() => mapRead(eventsRead, (events) => {
        const networkTarget = chainIdToNetworkTarget(chainId);
        return events.flatMap((event): ProcessDesignChoice[] => {
            const entry = hydratedState.get(event.processDesignHash);
            const state = entry?.state ?? "loading";
            // A row whose document failed to read is not surfaced.
            if (state === "error") return [];
            const hydratedProcessDesign = entry?.hydratedProcessDesign ?? null;
            const processDesign = hydratedProcessDesign?.processDesign ?? null;
            return [{
                slug: event.slug,
                registeredBy: event.registeredBy,
                processDesignHash: event.processDesignHash,
                contentURI: event.contentURI,
                blockNumber: event.blockNumber,
                stakeWithdrawn: event.stakeWithdrawn,
                networkTargets: [networkTarget],
                state,
                // The editorial name from the pinned process design once it loads;
                // the content-derived slug (the identity) while it loads.
                name: processDesign?.name ?? event.slug,
                summary: processDesign?.summary ?? processDesign?.description ?? null,
                image: processDesignImageOf(processDesign),
                agreementCount: processDesign ? processDesign.agreements.length : null,
                clauses: hydratedProcessDesign ? processDesignComposedClauseKeys(hydratedProcessDesign.processDesign, hydratedProcessDesign.agreements) : null,
                hydratedProcessDesign,
            }];
        });
    }), [eventsRead, hydratedState, chainId]);
    return { read, refetch };
}
