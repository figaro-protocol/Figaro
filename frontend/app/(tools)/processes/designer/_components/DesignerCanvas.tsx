"use client";

/**
 * DesignerCanvas — the shared composition canvas (the TopologyCanvas of
 * orders + the per-order AgreementDrawer) used by /processes/designer/new
 * and /processes/designer/edit?slug=<slug>. Both pages render this component
 * with different `seed` props; everything else (state, handlers,
 * autosave, drawer, toolbar) is identical.
 *
 * One surface composes both things: the graph of orders on the canvas and
 * each order's clauses in the drawer. It is not a three-column tool (palette,
 * canvas, inspector) and is not to be rebuilt as one. Every node is the
 * designer's, drawn here at design time; no clause creates a node by itself.
 *
 * Toolbar surface (left → right):
 *   ← Process designs | Agent assist | saved hint | Save | Review | Reset
 *
 * Buttons are weighted by the action we want to incentivize:
 *   - Publish:  filled primary    — irreversible, places the stake
 *   - Save:     outline           — frequent, recoverable; the everyday action
 *   - Reset:    subtle/text-link  — destructive but recoverable (autosave caught it)
 *
 * Seed kinds:
 *   - 'fresh'  — the new design; on mount, resume its autosave.
 *   - 'blank'  — the new design, blank; clear its autosave, do not restore.
 *   - 'draft'  — a named draft by slug; on mount, open its autosave when that
 *                is newer than the saved draft, else the saved draft.
 *
 * Autosave: every change is written under the key of the design the canvas
 * holds (`syntheticDesignStore`), so the new design and each named draft keep
 * their unsaved work apart. A state equal to the saved draft writes no
 * autosave and removes a stale one.
 *
 * SSR contract: every kind renders a blank canvas on first pass and
 * applies the seed in a mount effect — localStorage is client-only.
 */

import { assemblyClauseDefaults, toggleClauseByKey } from "@/lib/designer/draftToAssembly";
import Link from "@/components/shared/Link";
import { PublishTargetNotice } from "@/components/shared/PublishTargetNotice";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { TopologyCanvas } from "@/components/runtime/TopologyCanvas";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { IpfsImageUpload } from "@/components/members/IpfsImageUpload";
import type { Order } from "@/lib/core/store";
import { ZERO_ADDRESS } from "@/lib/shared/evm";
import {
    collectDescendants,
    createSyntheticRootOrder,
    createSyntheticSubOrder,
    isRootOrder,
    mergeSyntheticParent,
    startSyntheticSession,
    type SyntheticProcessSession,
} from "@/lib/designer/syntheticProcess";
import {
    clearAutosave,
    deleteNamedDraft,
    loadAutosave,
    matchesSaved,
    resumeNamedDraft,
    saveAutosave,
    saveNamedDraft,
    type AutosaveOwner,
    type DesignSnapshot,
} from "@/lib/designer/syntheticDesignStore";
import { AgreementDrawer } from "./AgreementDrawer";
import { useRegisterDesignedAgreement } from "@/lib/designer/publishAssembly";
import { AssemblyTermsPanel } from "./AssemblyTermsPanel";
import { CompositionAssist } from "./CompositionAssist";
import { AssemblyIdentity } from "./AssemblyIdentity";
import { assemblyToDraft } from "@/lib/designer/assemblyToDraft";
import type { HydratedProcessDesign } from "@figaro-protocol/sdk";
import {
    warmRegisteredAgreement,
    getRegisteredAgreement,
    useRegisteredAgreementsVersion,
} from "@/lib/registries/useAgreementRegistry";
import { useClauseSpecs } from "@/lib/registries/useClauseSpecs";
import { maxCommitsLandableInOneBlock, maxOrdersResolvablePerProcess } from "@/lib/shared/chainGasCeilings";
import { useChainId, usePublicClient } from "wagmi";
import { formatRelative } from "@/lib/shared/formatTimestamp";
import { NetworkReadFailedNotice } from "@/components/shared/NetworkReadFailedNotice";

export type DesignerSeed =
    | { kind: "fresh" }
    | { kind: "blank" }
    | { kind: "draft"; slug: string };

interface InitialState {
    session: SyntheticProcessSession;
    orders: Order[];
    name: string;
    summary: string;
    description: string;
    imageURI: string;
    imageAlt: string;
    slug: string | null;
    clausesByOrderId: Record<string, Record<string, Record<string, unknown>>>;
    registeredByOrderId: Record<string, `0x${string}`>;
    processClauses: Record<string, Record<string, unknown>>;
}

function buildBlankInitial(): InitialState {
    const fresh = startSyntheticSession();
    const root = createSyntheticRootOrder(fresh);
    return {
        session: fresh,
        orders: [root.order],
        // Empty editorial — the placeholder shows; naming is optional (display
        // falls back to the content-derived slug when these are blank).
        name: "",
        summary: "",
        description: "",
        imageURI: "",
        imageAlt: "",
        slug: null,
        clausesByOrderId: {},
        registeredByOrderId: {},
        processClauses: {},
    };
}

function snapshotToInitial(snap: DesignSnapshot): InitialState {
    return {
        session: {
            processId: snap.processId as `0x${string}`,
            buyerAddress: (snap.orders[0]?.buyer ?? ZERO_ADDRESS) as `0x${string}`,
            nextOrderIndex: snap.nextOrderIndex,
            nextSellerIndex: snap.nextSellerIndex,
        },
        orders: snap.orders,
        name: snap.name,
        summary: snap.summary ?? "",
        description: snap.description ?? "",
        imageURI: snap.imageURI ?? "",
        imageAlt: snap.imageAlt ?? "",
        slug: snap.slug || null,
        clausesByOrderId: snap.clausesByOrderId ?? {},
        registeredByOrderId: snap.registeredByOrderId ?? {},
        processClauses: snap.processClauses ?? {},
    };
}

/**
 * Spec gate. `buildBlankInitial` — and every subsequent canvas edit — builds
 * synthetic agreements whose clauses are projected and hashed through the
 * chain-loaded clause specs (default fill, sentinel filtering, range checks
 * all live in the spec, never in code). Built against a half-warm cache the
 * clauses come out unprojected and the hash path rejects them — so the
 * canvas honors the `useClauseSpecs` contract and gates its render on
 * `loaded`. Latched: a clause registered mid-session flips `loaded` false on
 * the registry append, which must never unmount a live canvas.
 */
export function DesignerCanvas({ seed }: { seed: DesignerSeed }) {
    const { loaded, failed, readFailed } = useClauseSpecs();
    // The latch is state, set during render the first time `loaded` is true.
    const [everLoaded, setEverLoaded] = useState(false);
    if (loaded && !everLoaded) setEverLoaded(true);
    const latched = everLoaded || loaded;
    // A registry read that ended with no clauses shows no canvas and no
    // loading line for a read that is not in flight; when the read failed,
    // the one line that says the network could not be read.
    if (failed && !latched) return readFailed ? <NetworkReadFailedNotice what="the registered clauses" testId="designer-specs-read-failed" /> : null;
    if (!latched) {
        return (
            <p className="text-sm text-ink-muted" data-testid="designer-specs-loading">
                Loading registered clauses…
            </p>
        );
    }
    return <DesignerCanvasInner seed={seed} />;
}

function DesignerCanvasInner({ seed }: { seed: DesignerSeed }) {
    const router = useRouter();
    const searchParams = useSearchParams();

    // Initial render must match SSR — start blank and hydrate from the
    // appropriate seed in a mount effect.
    const [initial] = useState<InitialState>(buildBlankInitial);

    const [session] = useState<SyntheticProcessSession>(() => initial.session);
    const [orders, setOrders] = useState<Order[]>(() => initial.orders);
    // Per-order clause selection (the Registry checkboxes). Keyed by order id;
    // values are the clause keys picked on that order. Feeds the assembly
    // assembly's per-order `clauses`, and persists into the draft snapshot.
    const [clausesByOrderId, setClausesByOrderId] = useState<
        Record<string, Record<string, Record<string, unknown>>>
    >(() => initial.clausesByOrderId);
    // Per-order registered agreement (the drawer's "registered agreement"
    // pick): order id → the agreement key in the list of keys the agreement binds as is.
    const [registeredByOrderId, setRegisteredByOrderId] = useState<
        Record<string, `0x${string}`>
    >(() => initial.registeredByOrderId);
    // The bound agreements' documents are read from the registry (chain →
    // IPFS) into the session cache the build reads; a read re-derives the
    // identity and the canvas's per-node clauses.
    const registeredAgreementsVersion = useRegisteredAgreementsVersion();
    useEffect(() => {
        for (const key of Object.values(registeredByOrderId)) warmRegisteredAgreement(key);
    }, [registeredByOrderId]);
    // The assembly-scoped terms, clause key → the designer's values.
    const [processClauses, setAssemblyClauses] = useState<
        Record<string, Record<string, unknown>>
    >(() => initial.processClauses);
    // Editorial metadata — the designer's own words (free-form, NOT a taxonomy).
    // Carried into the assembly but EXCLUDED from the content hash, so
    // renaming never forks the slug. Blank = unnamed; display falls back to slug.
    const [name, setName] = useState<string>(initial.name);
    const [summary, setSummary] = useState<string>(() => initial.summary);
    const [description, setDescription] = useState<string>(() => initial.description);
    // The designer's own image and its words — presentation, hash-excluded
    // like the prose. Blank = no image, and no card shows one in its place.
    const [imageURI, setImageURI] = useState<string>(() => initial.imageURI);
    const [imageAlt, setImageAlt] = useState<string>(() => initial.imageAlt);

    // Character limits on the editorial identity — enforced (maxLength) and shown.
    const NAME_MAX = 80;
    const SUMMARY_MAX = 140;
    const DESCRIPTION_MAX = 600;
    const chainId = useChainId();
    const publicClient = usePublicClient();
    // Chain-aware cap on assembly node count. The hard cap is the RESOLVE
    // ceiling — every order must resolve in one atomic resolveProcess within a
    // transaction (about 550 under the chain's cap on one transaction's gas,
    // the block's budget where that is smaller), the same ceiling the publish-time guard
    // enforces. The COMMIT ceiling is NOT a size limit but a landing rate:
    // committing N orders takes ~ceil(N / commits-per-block) blocks (multi-tx
    // checkout), surfaced as a soft signal, never a gate. null = ceilings not
    // read yet (no client cap; the publish-time guard still applies).
    const [orderCaps, setOrderCaps] = useState<{ commit: number; resolve: number } | null>(null);
    const maxOrders = orderCaps ? orderCaps.resolve : null;
    const commitBlocks = orderCaps && orderCaps.commit > 0
        ? Math.ceil(orders.length / orderCaps.commit)
        : null;
    const [slug, setSlug] = useState<string | null>(initial.slug);

    const [mergeNotice, setMergeNotice] = useState<string | null>(null);
    const [savedAt, setSavedAt] = useState<number | null>(null);
    const [seedError, setSeedError] = useState<string | null>(null);
    /** Belt-and-suspenders against double-publish: flips true the moment a
     *  publish succeeds and stays true for the rest of this canvas
     *  session. The redirect that fires on success removes the user from
     *  the canvas anyway, but if the redirect is interrupted the flag
     *  keeps the Publish button disabled. */

    // The designer is an in-flow page now (header + canvas + footer), not a
    // fixed full-screen overlay — so no body-scroll lock and no header-height
    // measuring. It fills its layout's <main> via flex.

    // Apply the seed on mount. localStorage is client-only, so this can't run
    // during render. `hydrated` gates autosave to avoid clobbering stored state
    // with a blank seed before restore completes.
    const [hydrated, setHydrated] = useState(false);
    // Whose autosave this canvas writes: the new design (null) or the named
    // draft it opened. Save moves it to the draft it wrote; Reset and an
    // import move it to the new design (`holdNewDesign`).
    const autosaveOwnerRef = useRef<AutosaveOwner>(null);
    // The named draft as last saved; a canvas state equal to it is not
    // unsaved work.
    const savedDraftRef = useRef<DesignSnapshot | null>(null);
    // From here the canvas holds an unnamed design, not the draft it opened: its
    // work autosaves as the new design's, and the draft, with its own
    // autosave, stays as it was.
    const holdNewDesign = useCallback(() => {
        autosaveOwnerRef.current = null;
        savedDraftRef.current = null;
    }, []);
    useEffect(() => {
        if (seed.kind === "blank") {
            clearAutosave(null);
            setHydrated(true);
            return;
        }
        if (seed.kind === "draft") {
            const resumed = resumeNamedDraft(seed.slug);
            if (!resumed) {
                setSeedError(`Draft "${seed.slug}" not found in this browser's local storage.`);
                setHydrated(true);
                return;
            }
            autosaveOwnerRef.current = seed.slug;
            savedDraftRef.current = resumed.saved;
            const restored = snapshotToInitial(resumed.open);
            Object.assign(session, restored.session);
            setOrders(restored.orders);
            setName(restored.name);
            setSummary(restored.summary);
            setDescription(restored.description);
            setImageURI(restored.imageURI);
            setImageAlt(restored.imageAlt);
            setSlug(restored.slug);
            setClausesByOrderId(restored.clausesByOrderId);
            setRegisteredByOrderId(restored.registeredByOrderId);
            setAssemblyClauses(restored.processClauses);
            setHydrated(true);
            return;
        }
        // 'fresh': resume the new design's autosave.
        const restored = loadAutosave(null);
        if (restored && restored.orders.length > 0) {
            const init = snapshotToInitial(restored);
            Object.assign(session, init.session);
            setOrders(init.orders);
            setName(init.name);
            setSummary(init.summary);
            setDescription(init.description);
            setImageURI(init.imageURI);
            setImageAlt(init.imageAlt);
            setSlug(init.slug);
            setClausesByOrderId(init.clausesByOrderId);
            setRegisteredByOrderId(init.registeredByOrderId);
            setAssemblyClauses(init.processClauses);
        }
        setHydrated(true);
        // Mount-only; subsequent seed changes are ignored.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Autosave after hydration.
    useEffect(() => {
        if (!hydrated) return;
        if (seedError) return;
        const snap: DesignSnapshot = {
            slug: slug ?? "",
            name,
            summary: summary || undefined,
            description: description || undefined,
            ...(imageURI ? { imageURI } : {}),
            ...(imageURI && imageAlt ? { imageAlt } : {}),
            processId: session.processId,
            nextOrderIndex: session.nextOrderIndex,
            nextSellerIndex: session.nextSellerIndex,
            orders,
            clausesByOrderId,
            ...(Object.keys(registeredByOrderId).length > 0 ? { registeredByOrderId } : {}),
            ...(Object.keys(processClauses).length > 0 ? { processClauses } : {}),
            createdAt: Date.now(),
            updatedAt: Date.now(),
        };
        if (matchesSaved(snap, savedDraftRef.current)) clearAutosave(autosaveOwnerRef.current);
        else saveAutosave(autosaveOwnerRef.current, snap);
        setSavedAt(Date.now());
    }, [hydrated, seedError, orders, clausesByOrderId, registeredByOrderId, processClauses, name, summary, description, imageURI, imageAlt, slug, session.processId, session.nextOrderIndex, session.nextSellerIndex]);

    // Read both chain gas ceilings (each depends on the live block gas limit, so
    // it's a runtime read; recompute when the chain changes).
    useEffect(() => {
        if (!publicClient) return;
        let canceled = false;
        Promise.all([
            maxCommitsLandableInOneBlock(publicClient),
            maxOrdersResolvablePerProcess(publicClient),
        ])
            .then(([commit, resolve]) => { if (!canceled) setOrderCaps({ commit, resolve }); })
            .catch(() => { /* leave null → no client cap; publish-time guard still applies */ });
        return () => { canceled = true; };
    }, [publicClient, chainId]);

    const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);

    const toggleClause = useCallback((orderId: string, clauseKey: string, next: boolean) => {
        // The same toggle as the assembly terms, by key; an order's fresh pick
        // starts empty.
        const out = toggleClauseByKey(clausesByOrderId[orderId] ?? {}, clauseKey, next, {});
        setClausesByOrderId((prev) => ({ ...prev, [orderId]: out }));
    }, [clausesByOrderId]);

    /** Bind a registered agreement to an agreement as is, or unbind it
     *  (`null`). Binding leaves the order's composed clauses where they are:
     *  an agreement that both binds and composes is the build's refusal,
     *  surfaced in the identity readout and the review. */
    const bindAgreement = useCallback((orderId: string, agreementHash: `0x${string}` | null) => {
        setRegisteredByOrderId((prev) => {
            const next = { ...prev };
            if (agreementHash) next[orderId] = agreementHash;
            else delete next[orderId];
            return next;
        });
    }, []);

    /** Register one order's agreement on its own (the drawer's
     *  action): the order's clauses compose through the SDK's one rule, pin,
     *  stake and register on the list of keys under the agreement kind; then the agreement binds
     *  the registered key and its composed clauses clear — a entry binds OR
     *  composes, never both. */
    const { registerDesignedAgreement } = useRegisterDesignedAgreement();
    type ComposedClauses = Parameters<typeof registerDesignedAgreement>[0]["clauses"];
    const registerOrderAgreement = useCallback(async (orderId: string): Promise<`0x${string}`> => {
        const index = orders.findIndex((o) => o.orderHash === orderId);
        const { agreementHash } = await registerDesignedAgreement({
            clauses: (clausesByOrderId[orderId] ?? {}) as ComposedClauses,
            ...(name ? { name: `${name} · order ${index + 1}` } : {}),
        });
        setClausesByOrderId((prev) => {
            const next = { ...prev };
            delete next[orderId];
            return next;
        });
        bindAgreement(orderId, agreementHash);
        return agreementHash;
    }, [orders, clausesByOrderId, name, registerDesignedAgreement, bindAgreement]);

    const setClauseField = useCallback(
        (orderId: string, clauseKey: string, field: string, value: unknown) => {
            setClausesByOrderId((prev) => {
                const order = { ...(prev[orderId] ?? {}) };
                const clause = { ...(order[clauseKey] ?? {}) };
                const isEmpty =
                    value === undefined ||
                    value === null ||
                    value === "" ||
                    (Array.isArray(value) && value.length === 0);
                if (isEmpty) delete clause[field];
                else clause[field] = value;
                order[clauseKey] = clause;
                return { ...prev, [orderId]: order };
            });
        },
        [],
    );

    // True when the assembly already holds the most orders this chain can
    // resolve atomically in one block. null maxOrders (ceiling not yet read, or
    // read failed) means no client-side cap — the publish-time guard still bites.
    const atOrderCapacity = maxOrders !== null && orders.length >= maxOrders;

    const handleAddSubOrder = useCallback(
        (parentOrderId: string) => {
            if (atOrderCapacity) {
                setMergeNotice(
                    `${maxOrders} orders is the most the SDK plans to fit in one atomic resolveProcess on this chain (its own estimate, not a limit the chain enforces). Remove a node to add another, or compose multiple processes.`,
                );
                setTimeout(() => setMergeNotice(null), 5000);
                return;
            }
            const parent = orders.find((o) => o.orderHash === parentOrderId);
            if (!parent) return;
            const sub = createSyntheticSubOrder(session, parent);
            setOrders((prev) => [...prev, sub.order]);
        },
        [atOrderCapacity, maxOrders, orders, session],
    );

    const handleDeleteNode = useCallback(
        (orderId: string) => {
            setOrders((prev) => {
                const target = prev.find((o) => o.orderHash === orderId);
                if (!target) return prev;
                if (isRootOrder(orderId, prev)) {
                    setMergeNotice("Root orders can't be deleted from the canvas. Use \"Reset\" to clear the design.");
                    setTimeout(() => setMergeNotice(null), 4000);
                    return prev;
                }
                const toRemove = collectDescendants(orderId, prev);
                if (toRemove.size > 1) {
                    const ok = typeof window === "undefined"
                        ? true
                        : window.confirm(
                            `Delete this order and ${toRemove.size - 1} descendant${toRemove.size === 2 ? "" : "s"}?`,
                        );
                    if (!ok) return prev;
                }
                if (selectedOrderId && toRemove.has(selectedOrderId)) {
                    setSelectedOrderId(null);
                }
                setRegisteredByOrderId((bound) => Object.fromEntries(
                    Object.entries(bound).filter(([id]) => !toRemove.has(id)),
                ));
                return prev.filter((o) => !toRemove.has(o.orderHash));
            });
        },
        [selectedOrderId],
    );

    const handleAddParent = useCallback((childOrderId: string, parentOrderId: string) => {
        setOrders((prev) => {
            const child = prev.find((o) => o.orderHash === childOrderId);
            if (!child) return prev;
            const result = mergeSyntheticParent(child, parentOrderId, prev);
            if (!result.ok) {
                const messages: Record<typeof result.reason, string> = {
                    "self-loop": "A node can't be its own parent.",
                    "duplicate-parent": "That node is already a parent.",
                    "would-create-cycle": "That would create a cycle.",
                };
                setMergeNotice(messages[result.reason]);
                setTimeout(() => setMergeNotice(null), 3000);
                return prev;
            }
            setMergeNotice(null);
            return prev.map((o) => (o.orderHash === childOrderId ? result.child : o));
        });
    }, []);

    const handleReset = useCallback(() => {
        // Reset clears the canvas and starts over: the orders, every composed
        // clause, every bound agreement, the assembly's terms and the
        // editorial identity. The blank canvas is an unnamed design, as on
        // `/processes/designer/new?fresh=1`, so the autosave effect writes
        // it under the new design's key; a named draft the canvas had open
        // keeps its saved state and its own autosave.
        holdNewDesign();
        const fresh = startSyntheticSession();
        const root = createSyntheticRootOrder(fresh);
        Object.assign(session, fresh);
        setOrders([root.order]);
        // Empty editorial — same as buildBlankInitial; naming is optional.
        setName("");
        setSummary("");
        setDescription("");
        setImageURI("");
        setImageAlt("");
        setSlug(null);
        setClausesByOrderId({});
        setRegisteredByOrderId({});
        setAssemblyClauses({});
        setSelectedOrderId(null);
    }, [session, holdNewDesign]);

    /** Apply a assembly imported through composition-assist to the live
     *  canvas — the same hydration the draft seed and the fork bridge use.
     *  Replaces the current composition (confirmed when it's non-trivial);
     *  the result is ordinary unsaved canvas state, so review/edit/publish
     *  stay the designer's act. Throws on a assembly the chain-loaded specs
     *  can't project — the assist panel surfaces it before state is touched.
     *  Returns false when the designer declines the replace-confirmation. */
    const handleImportAssembly = useCallback((hydratedImport: HydratedProcessDesign, composeKeys: ReadonlySet<string>): boolean => {
        const assembly = hydratedImport.assembly;
        // Hydrate FIRST — a throw here (unregistered clause, bad topology)
        // must leave the canvas untouched.
        const draft = assemblyToDraft(hydratedImport, { slug: "", name: assembly.name ?? "", composeKeys });
        const nonTrivial = orders.length > 1
            || Object.values(clausesByOrderId).some((c) => Object.keys(c).length > 0);
        if (nonTrivial) {
            const ok = typeof window === "undefined"
                ? true
                : window.confirm("Replace the current canvas with the imported process design? The current state stays autosaved until then.");
            if (!ok) return false;
        }
        // The imported assembly is an unnamed design: its work autosaves as
        // the new design's, and a named draft the canvas had open is left as
        // it was.
        holdNewDesign();
        const restored = snapshotToInitial(draft);
        Object.assign(session, restored.session);
        setOrders(restored.orders);
        // The agent fills the editorial identity per the assembly shape —
        // carry it; blanks fall back exactly like a hand-typed draft.
        setName(assembly.name ?? "");
        setSummary(assembly.summary ?? "");
        setDescription(assembly.description ?? "");
        setImageURI(assembly.imageURI ?? "");
        setImageAlt(assembly.imageAlt ?? "");
        setSlug(null);
        setClausesByOrderId(restored.clausesByOrderId);
        setRegisteredByOrderId(restored.registeredByOrderId);
        setAssemblyClauses(restored.processClauses);
        setSelectedOrderId(null);
        return true;
    }, [session, orders, clausesByOrderId, holdNewDesign]);

    /** Validation result for `buildSnapshot`. Distinguishes the failure
     *  modes so the caller can surface a specific error before opening
     *  the wallet. */
    type SnapshotResult =
        | { ok: true; snapshot: DesignSnapshot }
        | { ok: false; reason: "empty-composition" };

    const buildSnapshot = useCallback((): SnapshotResult => {
        if (orders.length === 0) return { ok: false, reason: "empty-composition" };
        // The draft gets a stable local handle (assigned once, reused on every
        // save) that keys the local draft + its /edit and /view routes. The
        // PUBLISHED slug is derived from the composition's content at publish
        // time (deriveProcessDesignSlug) — independent of the editorial `name`, which
        // is the designer's own words and may be blank.
        const handle = slug ?? `asm-draft-${crypto.randomUUID().slice(0, 8)}`;
        return {
            ok: true,
            snapshot: {
                slug: handle,
                name,
                summary: summary || undefined,
                description: description || undefined,
                ...(imageURI ? { imageURI } : {}),
                ...(imageURI && imageAlt ? { imageAlt } : {}),
                processId: session.processId,
                nextOrderIndex: session.nextOrderIndex,
                nextSellerIndex: session.nextSellerIndex,
                orders,
                clausesByOrderId,
                ...(Object.keys(registeredByOrderId).length > 0 ? { registeredByOrderId } : {}),
                ...(Object.keys(processClauses).length > 0 ? { processClauses } : {}),
                createdAt: Date.now(),
                updatedAt: Date.now(),
            },
        };
    }, [slug, name, summary, description, imageURI, imageAlt, orders, clausesByOrderId, registeredByOrderId, processClauses, session]);

    function explainSnapshotReason(_reason: "empty-composition"): string {
        return "Add at least one order before publishing.";
    }

    const handleSaveDraft = useCallback(() => {
        const result = buildSnapshot();
        if (!result.ok) {
            window.alert(explainSnapshotReason(result.reason));
            return;
        }
        // If the slug changed (rename), drop the old localStorage entry so
        // we don't leave a stale duplicate behind.
        if (slug && slug !== result.snapshot.slug) {
            deleteNamedDraft(slug);
        }
        saveNamedDraft(result.snapshot);
        // After a save, the saved draft is the newest copy of this work: neither the
        // autosave the canvas wrote nor the draft's own autosave stays, and
        // the canvas autosaves under the draft from here on.
        clearAutosave(autosaveOwnerRef.current);
        clearAutosave(result.snapshot.slug);
        autosaveOwnerRef.current = result.snapshot.slug;
        savedDraftRef.current = result.snapshot;
        setName(result.snapshot.name);
        setSlug(result.snapshot.slug);
        // Same post-action navigation as Review — land on the assemblies
        // list where the newly-saved draft appears under "Your drafts".
        // Preserve a ?e2e= mode flag so a test run stays in devnet/mock mode.
        const e2e = searchParams.get("e2e");
        router.push(e2e ? `/processes/designer?e2e=${encodeURIComponent(e2e)}` : "/processes/designer");
    }, [buildSnapshot, router, searchParams, slug]);

    // The designer "Review" button only NAVIGATES to the review page; the
    // actual publish (IPFS pin + the registration stake + the list of keys' register) happens
    // there via `review-confirm-publish`. No publish state lives here.
    const handleReview = useCallback(() => {
        // Pre-review validation: the review page resolves by slug, so the
        // snapshot must be a valid named draft. Surface the specific reason
        // before navigation if not.
        const result = buildSnapshot();
        if (!result.ok) {
            window.alert(explainSnapshotReason(result.reason));
            return;
        }
        // If the slug changed (rename), drop the old localStorage entry so
        // the review page doesn't resolve a stale snapshot.
        if (slug && slug !== result.snapshot.slug) {
            deleteNamedDraft(slug);
        }
        // Save the draft so the review page (which loads by slug) sees the
        // exact bytes that will be published. The wallet does NOT open here
        // — the review page's "Confirm publish" is the only place it opens.
        saveNamedDraft(result.snapshot);
        // After the review's save, the draft's own autosave is older than what was saved. The new
        // design's autosave stays, so the back button returns to the canvas.
        clearAutosave(result.snapshot.slug);
        if (autosaveOwnerRef.current === result.snapshot.slug) savedDraftRef.current = result.snapshot;
        // Preserve a ?e2e= mode flag — the review page must stay in
        // devnet/mock mode across this canvas redirect.
        const e2e = searchParams.get("e2e");
        const reviewPath = `/processes/designer/view?slug=${encodeURIComponent(result.snapshot.slug)}&intent=publish`;
        router.push(e2e ? `${reviewPath}&e2e=${encodeURIComponent(e2e)}` : reviewPath);
    }, [buildSnapshot, router, searchParams, slug]);

    // A draft saves as soon as there's a node to save. Publishing, though, puts
    // the assembly on the network for others to discover — so it REQUIRES the
    // editorial identity: name + short + long description. None are optional.
    // The slug stays content-derived; these are pinned alongside it and excluded
    // from the hash, so editing them never re-slugs.
    const canSaveDraft = orders.length > 0;
    const publishBlockedReason = orders.length === 0
        ? "Add at least one order to the canvas."
        : name.trim() === "" ? "Name your process design."
        : summary.trim() === "" ? "Add a short description."
        : description.trim() === "" ? "Add a full description."
        : null;
    const canPublish = publishBlockedReason === null;

    // The composition as publish would build it — the input to the live
    // identity readout. Null while the canvas is empty (nothing to identify).
    const identitySnapshot = useMemo(() => {
        const result = buildSnapshot();
        return result.ok ? result.snapshot : null;
    }, [buildSnapshot]);

    // What each node shows on the canvas: the clauses composed on it, or —
    // for an agreement binding a registered agreement — that agreement's
    // clauses.
    const canvasClausesByOrderId = useMemo(() => {
        const out = { ...clausesByOrderId };
        for (const [orderId, key] of Object.entries(registeredByOrderId)) {
            const doc = getRegisteredAgreement(key);
            if (!doc) continue;
            out[orderId] = {
                ...doc.clauses,
                ...(clausesByOrderId[orderId] ?? {}),
            };
        }
        return out;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [clausesByOrderId, registeredByOrderId, registeredAgreementsVersion]);

    const savedHint = useMemo(() => {
        if (!savedAt) return null;
        if (slug) return `Saved "${name || slug}" · ${formatRelative(savedAt)}`;
        return `Autosaved ${formatRelative(savedAt)} · not yet named`;
    }, [savedAt, slug, name]);

    const resetLabel = "Reset";

    if (seedError) {
        return (
            <div
                className="flex-1 min-h-0 bg-canvas flex flex-col items-center justify-center px-6"
                data-testid="designer-seed-error"
            >
                <div className="max-w-md text-center">
                    <h1 className="text-heading-h2 text-ink-heading mb-4">Draft not found</h1>
                    <p className="text-sm text-ink-body mb-6">{seedError}</p>
                    <div className="flex gap-3 justify-center">
                        <Link
                            href="/processes/designer"
                            className="text-xs px-3 py-1.5 rounded border border-default bg-paper hover:border-default-strong"
                        >
                            ← Back to process designs
                        </Link>
                        <Link
                            href="/processes/designer/new?fresh=1"
                            className="text-xs px-3 py-1.5 rounded border border-ink-primary bg-ink-primary text-paper hover:bg-ink-body font-semibold"
                        >
                            Start a blank process design
                        </Link>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="flex-1 min-h-0 bg-canvas flex flex-col overflow-hidden">
            <div
                data-testid="designer-canvas-toolbar"
                className="h-[48px] shrink-0 px-6 border-b border-default bg-paper flex items-center gap-3 overflow-hidden"
            >
                <Link
                    href="/processes/designer"
                    className="text-xs px-3 py-1.5 rounded border border-default bg-paper hover:border-default-strong shrink-0"
                >
                    ← Process designs
                </Link>
                <CompositionAssist
                    getSnapshot={() => {
                        const result = buildSnapshot();
                        return result.ok ? result.snapshot : null;
                    }}
                    onImportAssembly={handleImportAssembly}
                />
                {savedHint && (
                    <span className="ml-auto text-[11px] text-ink-muted truncate" data-testid="designer-saved-hint">
                        {savedHint}
                    </span>
                )}
                {/* The toolbar's three controls act on the canvas beside them,
                    so the whole row takes `size="compact"` (the precedence in
                    `Button.tsx`) — together, so no control in it stands at a different height.
                    `Save` keeps its amber outline through `className`: the
                    outline variant's border is the neutral strong one, and the
                    amber marks this as the draft-state action beside the dark
                    `Review`. Reset stays deliberately quiet in `ink-muted`. */}
                <Button
                    type="button"
                    variant="outline"
                    size="compact"
                    onClick={handleSaveDraft}
                    disabled={!canSaveDraft}
                    data-testid="designer-save"
                    className={`border-ink-heading text-ink-heading font-semibold shrink-0 ${savedHint ? "" : "ml-auto"}`}
                    title={slug ? "Update the saved draft" : "Save this canvas as a draft"}
                >
                    {slug ? "Update" : "Save"}
                </Button>
                <Button
                    type="button"
                    size="compact"
                    onClick={handleReview}
                    disabled={!canPublish}
                    data-testid="designer-review"
                    className="font-semibold shrink-0"
                    title={publishBlockedReason ?? "Review the process design, then publish from the review page (where the stake is paid and the slug is anchored on-chain)."}
                >
                    Review
                </Button>
                <Button
                    type="button"
                    variant="ghost"
                    size="compact"
                    onClick={handleReset}
                    data-testid="designer-reset"
                    className="text-ink-muted hover:text-ink-heading shrink-0"
                    title="Clear the canvas and start over"
                >
                    {resetLabel}
                </Button>
            </div>
            <div className="flex-1 overflow-hidden flex flex-row">
                {/* LEFT — assembly inspector: the REQUIRED editorial identity
                    (name + short + long description). Assembly-scoped and
                    whole-session, so it lives beside the canvas — not as a band
                    above it — and the graph keeps its full height. Required to
                    publish; pinned to IPFS but excluded from the slug hash. */}
                <aside
                    data-testid="designer-inspector"
                    className="w-[300px] shrink-0 overflow-y-auto border-r border-default bg-paper px-5 py-4"
                >
                    {/* Guidance leads the form — ink-primary (dark warm) so it
                        stands apart from the amber ink-heading field labels.
                        No background; the emphasis is color + size + weight. */}
                    <p className="mb-4 text-sm font-medium text-ink-primary leading-relaxed">
                        Compose a process design — a group of bonded orders representing one scenario.
                        Each order is a buyer↔seller relationship; draw the orders and their
                        connections, then click one to compose its terms. Keep each process design
                        specific — offer variety with more process designs, not more options.
                    </p>
                    <PublishTargetNotice className="mb-4" />
                    <div data-testid="designer-editorial" className="space-y-2">
                    <label className="block">
                        <div className="flex items-baseline justify-between">
                            <span className="text-xs font-semibold text-ink-heading">Process design name</span>
                            <span className="text-[10px] text-ink-muted tabular-nums">{name.length}/{NAME_MAX}</span>
                        </div>
                        <Input
                            type="text"
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            maxLength={NAME_MAX}
                            placeholder="A short, memorable name for this process design"
                            aria-label="Process design name"
                            data-testid="designer-name-input"
                            className="mt-1 text-xs px-2 py-1.5 rounded bg-paper text-ink-heading"
                        />
                    </label>
                    <label className="block">
                        <div className="flex items-baseline justify-between">
                            <span className="text-xs font-semibold text-ink-heading">Short description</span>
                            <span className="text-[10px] text-ink-muted tabular-nums">{summary.length}/{SUMMARY_MAX}</span>
                        </div>
                        <Input
                            type="text"
                            value={summary}
                            onChange={(e) => setSummary(e.target.value)}
                            maxLength={SUMMARY_MAX}
                            placeholder="One line on what this process design is for"
                            aria-label="Process design summary"
                            data-testid="designer-summary-input"
                            className="mt-1 text-xs px-2 py-1.5 rounded bg-paper text-ink-heading"
                        />
                    </label>
                    <label className="block">
                        <div className="flex items-baseline justify-between">
                            <span className="text-xs font-semibold text-ink-heading">Full description</span>
                            <span className="text-[10px] text-ink-muted tabular-nums">{description.length}/{DESCRIPTION_MAX}</span>
                        </div>
                        <Textarea
                            value={description}
                            onChange={(e) => setDescription(e.target.value)}
                            maxLength={DESCRIPTION_MAX}
                            placeholder="What the buyer receives, and how the parties coordinate"
                            aria-label="Process design description"
                            rows={3}
                            data-testid="designer-description-input"
                            className="mt-1 text-xs px-2 py-1.5 rounded bg-paper text-ink-heading resize-y"
                        />
                    </label>
                    <div className="block" data-testid="designer-image">
                        <span className="block text-xs font-semibold text-ink-heading">Image</span>
                        <div className="mt-1 flex">
                            <IpfsImageUpload
                                value={imageURI}
                                onChange={(uri) => { setImageURI(uri); if (!uri) setImageAlt(""); }}
                                label="Upload image"
                            />
                        </div>
                        <p className="mt-1 text-[10px] text-ink-muted">
                            Optional. Your own picture, pinned to IPFS and shown on this process design&rsquo;s cards. With none, the cards show no picture. Not part of the hash.
                        </p>
                    </div>
                    {imageURI && (
                        <label className="block">
                            <span className="text-xs font-semibold text-ink-heading">Image description</span>
                            <Input
                                type="text"
                                value={imageAlt}
                                onChange={(e) => setImageAlt(e.target.value)}
                                maxLength={SUMMARY_MAX}
                                placeholder="What the image shows, for a reader who cannot see it"
                                aria-label="Image description"
                                data-testid="designer-image-alt-input"
                                className="mt-1 text-xs px-2 py-1.5 rounded bg-paper text-ink-heading"
                            />
                        </label>
                    )}
                    </div>

                    {/* The single order counter — consolidated from the old
                        toolbar pill and the canvas subtitle. */}
                    <div className="mt-5 pt-4 border-t border-default">
                        {maxOrders !== null && (
                            <p
                                data-testid="designer-node-capacity"
                                className={`text-[11px] tabular-nums ${atOrderCapacity ? "text-error-fg font-semibold" : "text-ink-muted"}`}
                                title={orderCaps ? `${maxOrders} orders is the most the SDK plans to fit in one atomic resolveProcess on this chain (its own estimate from the block's gas limit, not a limit the chain enforces). Committing them lands ~${orderCaps.commit}/block ≈ ${commitBlocks} block(s) at checkout.` : undefined}
                            >
                                {orders.length} / {maxOrders} orders{commitBlocks && commitBlocks > 1 ? ` · ~${commitBlocks} blocks to commit` : ""}
                            </p>
                        )}
                    </div>

                    {/* The live composition identity — derived from the same
                        walk publish anchors, so a composed value's change
                        (a disclosure regime, a pinned token) is VISIBLY a
                        different assembly, not a silent mutation of this one. */}
                    <AssemblyIdentity snapshot={identitySnapshot} />

                    {/* Assembly-level composition — clauses declaring
                        design.scope: "process"; the drawer excludes them, so
                        the two surfaces partition the registry by scope. */}
                    <AssemblyTermsPanel
                        values={processClauses}
                        onToggleClause={(clauseKey, next) => {
                            // The same toggle as an order's terms; a fresh
                            // assembly term starts from the spec's declared defaults.
                            setAssemblyClauses(toggleClauseByKey(processClauses, clauseKey, next, assemblyClauseDefaults(clauseKey)));
                        }}
                        onSetClauseField={(clauseKey, field, value) => {
                            setAssemblyClauses((prev) => ({
                                ...prev,
                                [clauseKey]: { ...prev[clauseKey], [field]: value },
                            }));
                        }}
                    />
                </aside>
                <div className="flex-1 overflow-hidden">
                    <div className="h-full px-6 py-4 flex flex-col">
                        <TopologyCanvas
                            orders={orders}
                            clauseValuesByOrderId={canvasClausesByOrderId}
                            designerMode
                            onAddSubOrder={handleAddSubOrder}
                            onAddParent={handleAddParent}
                            onSelectNode={setSelectedOrderId}
                            onDeleteNode={handleDeleteNode}
                        />
                        {mergeNotice && (
                            <p className="mt-2 text-xs text-warning-fg shrink-0" data-testid="designer-merge-notice">
                                {mergeNotice}
                            </p>
                        )}
                    </div>
                </div>
                <AgreementDrawer
                    order={selectedOrderId ? (orders.find((o) => o.orderHash === selectedOrderId) ?? null) : null}
                    orders={orders}
                    onSelectOrder={setSelectedOrderId}
                    onClose={() => setSelectedOrderId(null)}
                    selectedClauseValues={
                        selectedOrderId ? (clausesByOrderId[selectedOrderId] ?? {}) : undefined
                    }
                    onToggleClause={(clauseKey, next) => {
                        if (selectedOrderId) toggleClause(selectedOrderId, clauseKey, next);
                    }}
                    boundAgreementHash={selectedOrderId ? registeredByOrderId[selectedOrderId] : undefined}
                    onBindAgreement={(agreementHash) => {
                        if (selectedOrderId) bindAgreement(selectedOrderId, agreementHash);
                    }}
                    onRegisterAgreement={
                        selectedOrderId ? () => registerOrderAgreement(selectedOrderId) : undefined
                    }
                    onSetClauseField={(clauseKey, field, value) => {
                        // No clause selection spawns a node — the designer draws nodes
                        // (grievance #3). There is no "delivery" activation; delivery is
                        // a second order the designer draws, not a modality side-effect.
                        if (selectedOrderId) setClauseField(selectedOrderId, clauseKey, field, value);
                    }}
                    embedded
                />
            </div>
        </div>
    );
}

