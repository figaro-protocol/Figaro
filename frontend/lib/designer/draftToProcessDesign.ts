/**
 * lib/designer/draftToProcessDesign.ts — the AUTHORING direction of the
 * draft ↔ process design bridge; the mirror of `processDesignToDraft.ts`.
 *
 * ONE walk from a `DesignSnapshot` (what the canvas holds) to the canonical
 * `ProcessDesign` (what gets pinned + anchored). Publish, the composition
 * hand-off panel, the canvas's identity readout, and the REVIEW screen all go
 * through it, so the hash a designer SEES while composing is by construction
 * the hash publish anchors — a readout derived by a second, near-identical
 * walk could disagree with the process design, which is worse than showing nothing.
 *
 * The review screen reads its whole composition out of this walk's output
 * (`projectSnapshotForReview`): the terms a designer is shown before an
 * irreversible anchor are the terms in the bytes, not a parallel reading of
 * the draft that can silently fall out of step with them.
 *
 * The walk itself is `buildProcessDesign` (`@figaro-protocol/sdk`), fed by the
 * live-cache `specSource()` adapter and by the registered agreements the designer bound to agreements, read from the list of keys under the agreement kind
 * and verified against their keys (`getRegisteredAgreement`). It VERIFIES
 * scope placement, refuses an agreement that both binds and composes,
 * refuses an agreement composing no clause, writes each entry's `follows`
 * from the canvas edges, and throws on a cold spec cache or an unread bound agreement — loud
 * failures the callers
 * surface, never silently swallowed here.
 */

import {
    buildProcessDesign,
    serializeProcessDesign,
    agreementClauses,
    type BuiltProcessDesign,
    type RegisteredAgreement,
    type Hex,
    type HydratedProcessDesign,
    deriveProcessDesignSlug,
    type ProcessDesign,
} from "@figaro-protocol/sdk";
import { getRegisteredAgreement } from "@/lib/registries/useAgreementRegistry";
import { clauseDesignFills, entriesWithLoadedSpec, getClauseSpec, specSource } from "@/lib/shared/clauseSpecSource";
import { isFilledValue } from "@/lib/checkout/checkoutDerivations";
import { extractErrorMessage } from "@/lib/shared/errors";
import { fieldLabel } from "@/lib/shared/fieldLabel";
import { truncateHex } from "@/lib/shared/formatHex";
import type { DesignSnapshot } from "@/lib/designer/syntheticDesignStore";

/** The registered agreements an order map names (the ones a snapshot
 *  binds), read from this tab's verified documents. Throws for a key not read
 *  yet — the build never uses an agreement it cannot read. */
function readAgreements(byOrderId: Record<string, `0x${string}`> | undefined, use: string): Record<string, RegisteredAgreement> {
    const out: Record<string, RegisteredAgreement> = {};
    for (const [orderId, agreementHash] of Object.entries(byOrderId ?? {})) {
        const doc = getRegisteredAgreement(agreementHash);
        if (!doc) {
            throw new Error(`the registered agreement ${agreementHash} ${use} has not been read from the list of keys under the agreement kind yet`);
        }
        out[orderId] = doc;
    }
    return out;
}

/** Project a design snapshot onto the canonical process design and the
 *  agreements newly composed for it (the ones publish registers before the
 *  process design). Each new agreement carries exactly the clauses the designer
 *  selected on its order. Throws when a clause's spec is not loaded
 *  or is composed at the wrong scope, an agreement both binds and composes, a
 *  bound agreement is unread, or an agreement composes no clause — the
 *  SDK's own refusals, and this file's one. */
export function snapshotToProcessDesign(snapshot: DesignSnapshot): BuiltProcessDesign {
    return buildProcessDesign({
        name: snapshot.name.trim() || undefined,
        summary: snapshot.summary?.trim() || undefined,
        description: snapshot.description?.trim() || undefined,
        imageURI: snapshot.imageURI?.trim() || undefined,
        imageAlt: snapshot.imageURI?.trim() ? snapshot.imageAlt?.trim() || undefined : undefined,
        orders: snapshot.orders,
        clausesByOrderId: snapshot.clausesByOrderId ?? {},
        registeredByOrderId: readAgreements(snapshot.registeredByOrderId, "bound to an agreement"),
        processDesignClauses: snapshot.processDesignClauses,
        specs: specSource(),
    });
}

/** A built process design beside every agreement its agreements bind — the newly
 *  composed ones and the registered ones the designer bound — keyed by
 *  lowercased key, as checkout reads a hydrated process design. */
function builtToHydrated(built: BuiltProcessDesign): HydratedProcessDesign {
    const agreements: Record<Hex, RegisteredAgreement> = {};
    for (const [key, doc] of Object.entries(built.agreements)) agreements[key.toLowerCase() as Hex] = doc;
    for (const entry of built.processDesign.agreements) {
        const key = entry.agreementHash.toLowerCase() as Hex;
        const doc = agreements[key] ?? getRegisteredAgreement(key);
        if (doc) agreements[key] = doc;
    }
    return { processDesign: built.processDesign, agreements };
}

/** The clauses a process design states per AGREEMENT — the read side of the one
 *  walk, for every surface that must show a composition it is about to
 *  publish (review) or has already published (`/view`): each agreement's
 *  registered agreement with the agreement's own fills merged over it.
 *
 *  Keyed by the process design's own agreement ids (`agreement-<i>`).
 *  Everything shown here comes from the pinned bytes, never from a second walk
 *  over the draft — that divergence is the defect this exists to make
 *  impossible. */
export function processDesignComposedByAgreement(
    hydrated: HydratedProcessDesign,
): Record<string, Record<string, Record<string, unknown>>> {
    return Object.fromEntries(
        hydrated.processDesign.agreements.map((entry) => [entry.id, agreementClauses(hydrated, entry)]),
    );
}

/** A clause the designer picked on one agreement: its key, labeled by its
 *  spec's own name and version when the spec is loaded. */
export interface ComposedClause {
    clauseKey: Hex;
    /** The spec's own `clauseId` and `version` — presentation; undefined while
     *  the spec is not loaded. */
    clauseId?: string;
    version?: number;
    /** The spec's title, or the key when the spec is not loaded. */
    title: string;
}

/** The label of one clause key from the loaded spec: its title, name and
 *  version, or the key itself while the spec is not loaded. */
function clauseLabel(clauseKey: Hex): { clauseId?: string; version?: number; title: string } {
    const spec = getClauseSpec(clauseKey);
    return spec ? { clauseId: spec.clauseId, version: spec.version, title: spec.title } : { title: clauseKey };
}

/** How a review names one clause: the spec's own name and version beside a
 *  short form of the key — two specs may share a name, never a key. */
export function composedClauseLabel(clause: Pick<ComposedClause, "clauseKey" | "clauseId" | "version">): string {
    const key = truncateHex(clause.clauseKey, { head: 10, tail: 4 });
    return clause.clauseId === undefined ? key : `${clause.clauseId} · v${clause.version} · ${key}`;
}

/** The designer's picks per agreement, by key — the listing face of
 *  `processDesignComposedByAgreement`, keyed the same way. Any spec is anyone's
 *  registration and two specs may share a name, so a review shows the
 *  spec's version beside its name, read from the spec the key names. */
export function processDesignComposedClauses(hydrated: HydratedProcessDesign): Record<string, ComposedClause[]> {
    const byAgreement = processDesignComposedByAgreement(hydrated);
    return Object.fromEntries(
        hydrated.processDesign.agreements.map((agreement) => [
            agreement.id,
            (Object.keys(byAgreement[agreement.id] ?? {}) as Hex[]).map((clauseKey) => ({ clauseKey, ...clauseLabel(clauseKey) })),
        ]),
    );
}

/** A draft projected onto the bytes that publish anchors, plus the readout
 *  those bytes produce — the ONE object a review screen renders and the
 *  publish call sends. `composedByOrderId` is re-keyed from the process design's
 *  local agreement ids back onto the canvas's own order ids (the build labels
 *  agreements `agreement-<i>` in the snapshot's own order, so the mapping is
 *  positional), so a node on the review canvas reads its own composition out
 *  of the published process design rather than out of the draft a second time. */
export type SnapshotReview =
    | {
        ok: true;
        processDesign: ProcessDesign;
        /** The process design beside every agreement its agreements bind. */
        hydrated: HydratedProcessDesign;
        /** The agreements newly composed for this process design, by key — the
         *  ones publish registers (one stake each, a key already bound is
         *  skipped) before the process design. */
        newAgreements: Record<Hex, RegisteredAgreement>;
        /** Per agreement, in process design order: the canvas order id, the
         *  agreement hash it binds, and whether that agreement was bound as
         *  registered or composed here. */
        entries: { orderId: string; agreementHash: Hex; bound: boolean }[];
        processDesignHash: `0x${string}`;
        slug: string;
        /** canvas order id → clause key → composed values. */
        composedByOrderId: Record<string, Record<string, Record<string, unknown>>>;
        /** canvas order id → the same picks with their labels, for the
         *  review's listing. */
        composedClausesByOrderId: Record<string, ComposedClause[]>;
        /** The process-design-scoped composition exactly as the process design carries it. */
        processDesignClauses: Record<string, Record<string, unknown>>;
    }
    | { ok: false; error: string };

/** Project a draft for review. Never throws: a cold spec cache or a
 *  mis-scoped clause comes back as `{ ok: false, error }` — a review screen
 *  that cannot build the process design must say so and refuse to publish, never
 *  render an empty composition. */
export function projectSnapshotForReview(snapshot: DesignSnapshot): SnapshotReview {
    try {
        const built = snapshotToProcessDesign(snapshot);
        const { processDesign } = built;
        const hydrated = builtToHydrated(built);
        const { processDesignHash } = serializeProcessDesign(processDesign);
        const byAgreement = processDesignComposedByAgreement(hydrated);
        const clausesByAgreement = processDesignComposedClauses(hydrated);
        const boundIds = new Set(Object.keys(snapshot.registeredByOrderId ?? {}));
        const composedByOrderId: Record<string, Record<string, Record<string, unknown>>> = {};
        const composedClausesByOrderId: Record<string, ComposedClause[]> = {};
        snapshot.orders.forEach((order, index) => {
            const entry = processDesign.agreements[index];
            if (entry === undefined) return;
            composedByOrderId[order.orderHash] = byAgreement[entry.id] ?? {};
            composedClausesByOrderId[order.orderHash] = clausesByAgreement[entry.id] ?? [];
        });
        return {
            ok: true,
            processDesign,
            hydrated,
            newAgreements: built.agreements,
            entries: snapshot.orders.map((order, index) => ({
                orderId: order.orderHash,
                agreementHash: processDesign.agreements[index].agreementHash,
                bound: boundIds.has(order.orderHash),
            })),
            processDesignHash,
            slug: deriveProcessDesignSlug(processDesignHash),
            composedByOrderId,
            composedClausesByOrderId,
            processDesignClauses: processDesign.processDesignClauses ?? {},
        };
    } catch (cause) {
        return {
            ok: false,
            error: extractErrorMessage(cause, "Could not derive the composition identity."),
        };
    }
}

/** The composition's IDENTITY, derived from the draft exactly as publish
 *  derives it: `processDesignHash` = the merkle root over the agreements (each
 *  agreement's agreement hash and its own fills) and the process design clauses (the
 *  the process design key in the list of keys), and the slug that is a pure function of it. The
 *  editorial prose is excluded, so renaming never forks identity; any change
 *  to the composed clauses — a design fill's value included, which moves the
 *  agreement's agreement hash — does.
 *
 *  The identity face of `projectSnapshotForReview`, so the canvas readout and
 *  the review screen can never disagree about which process design this is.
 *  Never throws: a cold spec cache or a mis-scoped clause comes back as
 *  `{ error }` for the caller to render. */
export function snapshotProcessDesignIdentity(
    snapshot: DesignSnapshot,
): { processDesignHash: `0x${string}`; slug: string; error: null }
    | { processDesignHash: null; slug: null; error: string } {
    const review = projectSnapshotForReview(snapshot);
    return review.ok
        ? { processDesignHash: review.processDesignHash, slug: review.slug, error: null }
        : { processDesignHash: null, slug: null, error: review.error };
}

/** A required process design clause the designer has not filled: the clause and the
 *  field, named as the panel labels them. */
export interface MissingProcessDesignClause {
    clauseKey: string;
    clauseTitle: string;
    fieldLabel: string;
}

/** The required design fills still empty among the process-design-scoped terms a
 *  composition carries. A term the designer selected declares, in its spec,
 *  which fields the designer fills (`block.design.fills`); a required one
 *  left empty would anchor a process design whose every agreement is missing a
 *  term it promises (beta r5: a utility-token pin published with no
 *  token). The review refuses to publish while this is non-empty. */
/**
 * The design fills a clause declares defaults for, as the values a fresh
 * selection starts from: toggling a process design clause on seeds them, so a
 * required fill with a declared default (a forum's subcourt) is filled
 * from the first moment and the anchored process design carries it explicitly.
 * A fill with no default (the utility-token clause's `token`) stays empty, and
 * `unfilledProcessDesignClauses` names it until the designer fills it. Read from
 * the spec the key names — never another spec of the same name.
 */
export function processDesignClauseDefaults(clauseKey: string): Record<string, unknown> {
    const spec = getClauseSpec(clauseKey);
    if (!spec) return {};
    const fills = clauseDesignFills(clauseKey);
    const out: Record<string, unknown> = {};
    for (const field of spec.fields) {
        if (fills.includes(field.name) && field.default !== undefined) out[field.name] = field.default;
    }
    return out;
}

/**
 * One toggle of a registered clause row — one key — on the canvas's
 * composition of one scope: the process design clauses (`processDesignClauses`) or one
 * order's terms (`clausesByOrderId[id]`). Both scopes call this; the rule is
 * one.
 *
 * - Unchecking removes the key.
 * - A fresh pick starts from `freshFills` (a process design clause seeds its
 *   declared defaults; an order's pick starts empty). Another version of a
 *   clause is another key, so moving to it is a fresh pick: a value composed
 *   under one spec never rides on another spec's composition.
 * - Re-checking a key already composed leaves its fills untouched.
 */
export function toggleClauseByKey(
    values: Readonly<Record<string, Record<string, unknown>>>,
    clauseKey: string,
    next: boolean,
    freshFills: Record<string, unknown>,
): Record<string, Record<string, unknown>> {
    const out = { ...values };
    if (!next) {
        delete out[clauseKey];
        return out;
    }
    if (values[clauseKey] === undefined) out[clauseKey] = freshFills;
    return out;
}

export function unfilledProcessDesignClauses(
    processDesignClauses: Readonly<Record<string, Record<string, unknown>>>,
): MissingProcessDesignClause[] {
    const missing: MissingProcessDesignClause[] = [];
    for (const { clauseKey, value: values, spec } of entriesWithLoadedSpec(processDesignClauses)) {
        const fills = clauseDesignFills(clauseKey);
        for (const field of spec.fields) {
            if (!field.required || !fills.includes(field.name)) continue;
            if (isFilledValue(values?.[field.name])) continue;
            missing.push({ clauseKey, clauseTitle: spec.title ?? clauseKey, fieldLabel: fieldLabel(field) });
        }
    }
    return missing;
}
