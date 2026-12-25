"use client";

/**
 * ViewProcessDesignClient — read-only inspect view for a process design. Resolves
 * a slug from one of two sources, in priority order:
 *
 *   1. localStorage draft (loadNamedDraft) — work-in-progress in this
 *      browser.
 *   2. On-chain published process design — the registry reader's registration
 *      (`usePublishedProcessDesigns`, withdrawn stakes included) matched by its
 *      derived slug (a pure function of the indexed processDesignHash),
 *      then the process design fetched from IPFS via contentURI and verified
 *      against the anchored processDesignHash, and every agreement's
 *      registered agreement read from the list of keys under the agreement kind by key and verified
 *      against it (absent ⇒ the process design is not shown).
 *
 * If the slug exists in both places, the draft wins (it's more current
 * by definition; the on-chain one is the prior snapshot). If the chain
 * answers that no registration derives the slug, the page says so; a read
 * that FAILS renders nothing (docs/OPEN_WORLD.md § 1 "No fallbacks").
 *
 * Renders the same `TopologyCanvas` as /new and /edit/[slug] in
 * designerMode (so each node's clauses and values surface), but with
 * no edit handlers — drag-add, delete, drawer
 * mutations all absent. The `AgreementDrawer` mounts in read-only
 * mode so clicking a node surfaces its clauses without
 * permitting edits. The action button at the right of the toolbar is
 * "Edit" for drafts and "Fork" for published process designs.
 *
 * WHAT IT SHOWS IS WHAT IT PUBLISHES. Every composed term on this page —
 * the per-node clauses, the drawer's ticks, the process-design-scoped terms — is
 * read out of the PROCESS DESIGN: for a draft, the one built by the same
 * `draftToProcessDesign` walk publish anchors; for a published process design,
 * the pinned bytes. And in review mode publish is reachable only while that
 * process design builds and the stored draft still hashes to the composition on
 * screen, so an irreversible anchor can never carry terms this page did not
 * show.
 */

import Link from "@/components/shared/Link";
import { PublishTargetNotice } from "@/components/shared/PublishTargetNotice";
import { useBusyAction } from "@/lib/shared/useBusyAction";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDepsChanged } from "@/lib/shared/useDepsChanged";
import { useRouter, useSearchParams } from "next/navigation";
import { useAccount, usePublicClient } from "wagmi";
import { TopologyCanvas } from "@/components/runtime/TopologyCanvas";
import { Button } from "@/components/ui/Button";
import { TransactionReceipt } from "@/components/shared/TransactionReceipt";
import { AgreementDrawer } from "../_components/AgreementDrawer";
import { ProcessDesignClausesPanel } from "../_components/ProcessDesignClausesPanel";
import { ProcessDesignIdentity } from "../_components/ProcessDesignIdentity";
import {
    discardPublishedDraft,
    loadNamedDraft,
} from "@/lib/designer/syntheticDesignStore";
import { KEY_REGISTRY_ABI, PROCESS_DESIGN_KIND, getKeyRegistry } from "@/lib/registries/contracts";
import {
    fetchHydratedProcessDesign,
    usePublishedProcessDesigns,
} from "@/lib/registries/useProcessDesignRegistry";
import { useWithdrawProcessDesign } from "@/lib/registries/useWithdrawStake";
import { processDesignImageOf } from "@/lib/registries/processDesignChoices";
import { ProcessDesignImageView } from "@/components/process-designs/ProcessDesignImageView";
import { readNetworkDocument } from "@/lib/shared/networkRead";
import { readRegistryBinding } from "@/lib/registries/registryDocument";
import { ReclaimStakeButton, ReclaimStakeNotices, useReclaimStake } from "@/components/registries/ReclaimStake";
import { usePublishProcessDesign } from "@/lib/designer/publishProcessDesign";
import { processDesignToOrders } from "@/lib/designer/processDesignToDraft";
import {
    projectSnapshotForReview,
    processDesignComposedByAgreement,
    composedClauseLabel,
    unfilledProcessDesignClauses,
} from "@/lib/designer/draftToProcessDesign";
import { useClauseSpecs } from "@/lib/registries/useClauseSpecs";
import type { HydratedProcessDesign } from "@figaro-protocol/sdk";
import { deriveProcessDesignSlug } from "@/lib/shared/processDesign";
import { truncateHex } from "@/lib/shared/formatHex";
import { useRegisteredAgreementsVersion, warmRegisteredAgreement } from "@/lib/registries/useAgreementRegistry";
import { designerEditHref, forkPublishedProcessDesign } from "@/lib/designer/forkProcessDesign";
import { hexEqual } from "@/lib/shared/evm";
import { designerViewHref } from "@/lib/shared/designerViewHref";
import { matchDesignSlug } from "@/lib/checkout/registeredDesign";
import type { Order } from "@/lib/core/store";
import { NetworkReadFailedNotice } from "@/components/shared/NetworkReadFailedNotice";
import { ProcessDesignRefusedNotice } from "@/components/shared/ProcessDesignRefusedNotice";
import { getProcessDesignRefusal } from "@/lib/registries/useAgreementRegistry";
import type { DesignSnapshot } from "@/lib/designer/syntheticDesignStore";
import { TOOL_LINK } from "../_components/toolClasses";

type ResolvedSource =
    | { kind: "loading" }
    | { kind: "draft"; name: string; orders: Order[]; snapshot: DesignSnapshot }
    | {
        kind: "published";
        /** The designer's editorial name, when the pinned process design carries one. */
        name: string | undefined;
        orders: Order[];
        hydratedProcessDesign: HydratedProcessDesign;
        processDesignHash: `0x${string}`;
        /** The on-chain binding — who registered it (gates the registeredBy-only
         *  reclaim) and whether the stake was reclaimed. Only a read binding
         *  surfaces: a failed read shows no process design. */
        binding: { registeredBy: `0x${string}`; stakeWithdrawn: boolean };
    }
    /** The slug resolved to nothing on chain (a read that answered). */
    | { kind: "notFound"; slug: string }
    /** More than one registered design derives the slug. */
    | { kind: "shared"; slug: string }
    /** A read answered with nothing usable (no registry named, a binding not
     *  found, content that does not hash to its key): the page renders nothing. */
    | { kind: "absent" }
    /** The SDK refuses the design for what it holds: the page says so with
     *  the SDK's reason, shows no process design and offers no act. */
    | { kind: "refused"; processDesignHash: `0x${string}`; reason: string }
    /** A read failed: the page says that the network could not be read, and
     *  shows no process design and offers no act. */
    | { kind: "failed" };

/** A notice of the page, in a strip of its own under the toolbar. */
const PAGE_STRIP = "px-6 py-3 border-b border-default bg-subtle";

export function ViewProcessDesignClient({ slug }: { slug: string }) {
    const router = useRouter();
    const client = usePublicClient();
    const searchParams = useSearchParams();
    const isPublishReview = searchParams.get("intent") === "publish";
    /** Hint set by the publish-receipt's "Open public read-only view" link.
     *  When true, the on-chain lookup retries with bounded backoff to ride
     *  out the gap between Registered emission and the provider's
     *  log-query reflecting it. Without the hint, lookups single-shot so
     *  non-existent slugs 404 fast. */
    const justPublished = searchParams.get("just-published") === "1";
    const [resolved, setResolved] = useState<ResolvedSource>({ kind: "loading" });
    const { busy: confirming, error: publishError, setError: setPublishError, run: runPublish } = useBusyAction();
    const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
    // Receipt held in local state — persists until the user clicks
    // Continue. Mirrors the member wizard's post-publish pattern.
    // Replaces the prior window.alert(`Published. IPFS: … Tx: …`)
    // which got dismissed instantly and gave no persistent receipt.
    const [receipt, setReceipt] = useState<{
        hash: `0x${string}`;
        ipfsURI: string;
        slug: string;
        agreements: { agreementHash: `0x${string}`; hash: `0x${string}`; ipfsURI: string }[];
    } | null>(null);
    const { publish } = usePublishProcessDesign();
    const { address } = useAccount();
    const { withdraw } = useWithdrawProcessDesign();
    // The reclaim of this published design's stake, the registries' one
    // (`ReclaimStake`): offered to the wallet the binding names as registrant
    // and to no one else. A draft, and a page with nothing read, has no target.
    const publishedBinding = resolved.kind === "published" ? resolved.binding : null;
    const reclaim = useReclaimStake({
        target: resolved.kind === "published" ? { kind: "process-design", processDesignHash: resolved.processDesignHash } : null,
        noun: "process design",
        withdraw,
        signerIsRegistrant: !!publishedBinding && !!address && hexEqual(publishedBinding.registeredBy, address),
        stakeWithdrawn: publishedBinding?.stakeWithdrawn === true,
    });
    // `processDesignToOrders` builds synthetic agreements through the chain-loaded
    // clause specs; the on-chain resolution path below waits for the cache
    // (the `useClauseSpecs` contract). Drafts don't build, so they resolve
    // immediately regardless.
    const { loaded: clauseSpecsLoaded, failed: clauseSpecsFailed, readFailed: clauseSpecsReadFailed, version: clauseSpecsVersion } = useClauseSpecs();
    // Every registration, withdrawn stakes included (this page shows a
    // withdrawn process design with its reclaimed stake), through the one registry
    // reader; `retry` counts the post-publish re-reads for the current slug.
    const { read: publishedRead, refetch: refetchPublished } = usePublishedProcessDesigns(undefined, { includeWithdrawn: true });
    const retry = useRef<{ slug: string; attempt: number }>({ slug, attempt: 0 });

    useEffect(() => {
        // Local draft first — more current than any on-chain snapshot.
        const draft = loadNamedDraft(slug);
        if (draft) {
            setResolved({ kind: "draft", name: draft.name, orders: draft.orders, snapshot: draft });
            return;
        }
        // Fall through to on-chain lookup.
        const registry = getKeyRegistry();
        if (!client || !registry) {
            setResolved({ kind: "absent" });
            return;
        }
        // Spec gate — hold the on-chain resolution (it ends in processDesignToOrders)
        // until the clause-spec cache is warm; `resolved` stays "loading". A
        // read of the registered clauses that failed holds no loading line for
        // good: the page says the network could not be read.
        if (!clauseSpecsLoaded) {
            if (clauseSpecsFailed) setResolved({ kind: clauseSpecsReadFailed ? "failed" : "absent" });
            return;
        }
        // The registry scan in flight: `resolved` stays "loading". A scan
        // that FAILED is terminal: the page says the network could not be
        // read, and shows nothing of the process design — no retry through a
        // 500 from the provider.
        if (publishedRead.status === "pending") return;
        if (publishedRead.status === "failed") {
            setResolved({ kind: "failed" });
            return;
        }
        if (publishedRead.status === "absent") {
            setResolved({ kind: "absent" });
            return;
        }
        if (retry.current.slug !== slug) retry.current = { slug, attempt: 0 };
        // The slug is not on-chain — it is derived from the indexed
        // processDesignHash, so resolution finds the registration whose derived
        // slug matches.
        // Two designs can share a slug, its key's first 16 characters
        // (`matchDesignSlug`): no design is shown for such a one.
        const match = matchDesignSlug(publishedRead.value, slug);
        if (match.kind === "many") {
            setResolved({ kind: "shared", slug });
            return;
        }
        const row = match.kind === "one"
            ? publishedRead.value.find((r) => hexEqual(r.processDesignHash, match.processDesignHash))
            : undefined;
        if (!row) {
            // Backoff schedule for the post-publish indexer race. Single-shot
            // for cold loads (justPublished=false) so non-existent slugs 404
            // fast. Bounded total wait ~3.75s — past that we give up rather
            // than block the page indefinitely on a misfiring provider.
            const backoffsMs = justPublished ? [0, 250, 500, 1000, 2000] : [0];
            const next = retry.current.attempt + 1;
            if (next >= backoffsMs.length) {
                setResolved({ kind: "notFound", slug });
                return;
            }
            const timer = setTimeout(() => {
                retry.current = { slug, attempt: next };
                refetchPublished();
            }, backoffsMs[next]);
            return () => clearTimeout(timer);
        }

        let canceled = false;
        (async () => {
            try {
                const hydratedProcessDesign = await fetchHydratedProcessDesign(row.contentURI, row.processDesignHash);
                if (canceled) return;
                if (!hydratedProcessDesign) {
                    const reason = getProcessDesignRefusal(row.processDesignHash);
                    setResolved(reason ? { kind: "refused", processDesignHash: row.processDesignHash, reason } : { kind: "absent" });
                    return;
                }
                // The binding is authoritative for registeredBy + withdrawn
                // state. A failed read is `failed` — never the event's
                // registeredBy with a not-withdrawn assumption.
                const binding = await readNetworkDocument("ViewProcessDesignClient.bindings", async () => {
                    const b = await readRegistryBinding(registry, KEY_REGISTRY_ABI, PROCESS_DESIGN_KIND, row.processDesignHash, client);
                    return b && { registeredBy: b[0], stakeWithdrawn: b[2] };
                });
                if (canceled) return;
                // Only a registration whose stake is read surfaces.
                if (binding.status !== "present") {
                    setResolved({ kind: binding.status === "failed" ? "failed" : "absent" });
                    return;
                }
                // A design read whole that does not build is no failed read:
                // it renders nothing, as absence does.
                let orders: Order[];
                try {
                    orders = processDesignToOrders(hydratedProcessDesign);
                } catch (err) {
                    console.warn("[ViewProcessDesignClient] process design does not build:", err);
                    setResolved({ kind: "absent" });
                    return;
                }
                setResolved({
                    kind: "published",
                    name: hydratedProcessDesign.processDesign.name,
                    orders,
                    hydratedProcessDesign,
                    processDesignHash: row.processDesignHash,
                    binding: binding.value,
                });
            } catch (err) {
                if (canceled) return;
                // A thrown read is terminal: the network could not be read.
                console.warn("[ViewProcessDesignClient] process design read failed:", err);
                setResolved({ kind: "failed" });
            }
        })();

        return () => {
            canceled = true;
        };
    }, [slug, client, publishedRead, refetchPublished, justPublished, clauseSpecsLoaded, clauseSpecsFailed, clauseSpecsReadFailed]);

    /**
     * THE composition this screen shows — read out of the very bytes the
     * publish call will anchor (a draft, projected through the one
     * draft→process design walk) or out of the pinned bytes themselves (a published
     * process design). Never a second reading of the draft: a review that projected
     * the composition its own way could — and did — show an order as empty
     * while publish anchored its terms.
     *
     * The spec cache is an input to the walk (every composed and picked
     * clause is read from it, and scope is verified against it), so a warm
     * re-runs the projection.
     */
    // The registered agreements a draft binds are an input to the walk too:
    // read each from the list of keys under the agreement kind (chain → IPFS, verified against its
    // key) into the session the build reads; each read re-runs it.
    const agreementsVersion = useRegisteredAgreementsVersion();
    useEffect(() => {
        if (resolved.kind !== "draft") return;
        for (const key of Object.values(resolved.snapshot.registeredByOrderId ?? {})) warmRegisteredAgreement(key);
    }, [resolved]);
    const review = useMemo(
        () => (resolved.kind === "draft" ? projectSnapshotForReview(resolved.snapshot) : null),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [resolved, clauseSpecsVersion, agreementsVersion],
    );
    /** canvas order id → clause key → composed values, exactly as the process design states it. */
    const composedByOrderId = useMemo(() => {
        if (resolved.kind === "published") return processDesignComposedByAgreement(resolved.hydratedProcessDesign);
        return review?.ok ? review.composedByOrderId : {};
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [resolved, review, clauseSpecsVersion]);
    /** The process-design-scoped terms the composition carries — composed once for the
     *  whole design, folded into every agreement at checkout. */
    const composedProcessDesignClauses = useMemo(() => {
        if (resolved.kind === "published") return resolved.hydratedProcessDesign.processDesign.processDesignClauses ?? {};
        return review?.ok ? review.processDesignClauses : {};
    }, [resolved, review]);
    // A required process design clause the process design carries empty — the review says
    // which, and Confirm stays closed until the editor fills it.
    const missingTerms = useMemo(
        () => (resolved.kind === "draft" && review?.ok
            ? unfilledProcessDesignClauses(review.processDesignClauses)
            : []),
        [resolved.kind, review],
    );
    /**
     * The registry's answer for the composition under review, read at the edge
     * (the list of keys' `bindings(processDesignHash)`): `null` is resolved-empty —
     * nothing anchored, publish stays open; a binding means this composition is
     * already anchored (an unchanged fork, say: the name and descriptions sit
     * outside the hash), so publish could only revert. `undefined` is not yet
     * read, or a read that failed — publish stays open and its simulate remains
     * the backstop (`processDesignRegisterRevertMessage`).
     */
    const reviewedHash = isPublishReview && review?.ok ? review.processDesignHash : null;
    const [anchoredBinding, setAnchoredBinding] = useState<{ registeredBy: `0x${string}` } | null | undefined>(undefined);
    // Not yet read, from the render the composition or client changes in
    // (`useDepsChanged`); the effect reads the registry only.
    // Keyed on whether a client is there, with the chain: the wallet library
    // keeps one client per chain, and a render may be handed a fresh object
    // for the same client (the export's prerender is), which as a key would
    // never end.
    const bindingInputsChanged = useDepsChanged([reviewedHash, !!client, client?.chain?.id]);
    if (bindingInputsChanged) setAnchoredBinding(undefined);
    useEffect(() => {
        const registry = getKeyRegistry();
        if (!reviewedHash || !client || !registry) return;
        let canceled = false;
        readRegistryBinding(registry, KEY_REGISTRY_ABI, PROCESS_DESIGN_KIND, reviewedHash, client).then((binding) => {
            if (canceled) return;
            setAnchoredBinding(binding && { registeredBy: binding[0] });
        }).catch(() => { /* unknown — publish's simulate stays the backstop */ });
        return () => {
            canceled = true;
        };
    }, [reviewedHash, client]);

    const handleConfirmPublish = useCallback(async () => {
        if (resolved.kind !== "draft") return;
        // One process design, one hash. `review` is the composition this screen
        // rendered; the anchor is permanent, so publish is only reachable when
        // that composition still builds AND the stored draft still hashes to
        // it. Either check failing means the terms on screen are not the terms
        // that would go out — refuse before the wallet, never publish blind.
        if (!review?.ok) {
            setPublishError(
                review?.error
                    ?? "This composition could not be built, so there is nothing verified to publish.",
            );
            return;
        }
        if (missingTerms.length > 0) {
            setPublishError(
                `Still to fill: ${missingTerms.map((m) => `${m.clauseTitle} · ${m.fieldLabel}`).join("; ")}. `
                + "A required process design term is empty; go back to the editor and fill it.",
            );
            return;
        }
        const stored = loadNamedDraft(resolved.snapshot.slug);
        const storedReview = stored ? projectSnapshotForReview(stored) : null;
        if (storedReview && (!storedReview.ok
            || !hexEqual(storedReview.processDesignHash, review.processDesignHash))) {
            setPublishError(
                "This draft changed after it was opened for review, so what is on screen is no "
                + "longer what would be published. Nothing was published — go back to the editor "
                + "and review it again.",
            );
            return;
        }
        // A failure stays on the review page so the user can hit "← Back to
        // editor" and fix the underlying problem (e.g. rename the slug).
        await runPublish("Publishing the process design failed.", async () => {
            const outcome = await publish(resolved.snapshot, review.processDesignHash);
            // publish() waits for receipt-confirmed status:success, so
            // it's safe to remove the named draft and its autosaves here.
            discardPublishedDraft(resolved.snapshot);
            // Hold the receipt; the seller clicks Continue to leave.
            setReceipt({
                hash: outcome.hash,
                ipfsURI: outcome.ipfsURI,
                slug: outcome.slug,
                agreements: outcome.agreements,
            });
        });
    }, [resolved, publish, review, missingTerms, runPublish, setPublishError]);

    const handleContinueAfterPublish = useCallback(() => {
        // Don't clear receipt locally — that triggers a re-render of the
        // underlying review canvas (banner + Confirm publish button) for
        // one paint before router.push completes, which reads as
        // "shoots me through another page". Letting the component unmount
        // on route change is sufficient cleanup.
        router.push("/processes/designer");
    }, [router]);

    const handleFork = useCallback(() => {
        if (resolved.kind !== "published") return;
        forkPublishedProcessDesign(slug, resolved.hydratedProcessDesign, router);
    }, [slug, resolved, router]);

    if (resolved.kind === "loading") {
        return (
            <div className="min-h-screen bg-canvas p-8" data-testid="process-design-view-loading">
                <p className="text-sm text-ink-muted">Loading…</p>
            </div>
        );
    }

    if (resolved.kind === "absent") return null;

    if (resolved.kind === "refused") {
        return (
            <div className="min-h-screen bg-canvas p-8">
                <ProcessDesignRefusedNotice processDesignHash={resolved.processDesignHash} reason={resolved.reason} testId="process-design-view-refused" />
            </div>
        );
    }

    if (resolved.kind === "failed") {
        return (
            <div className="min-h-screen bg-canvas p-8">
                <NetworkReadFailedNotice what="this process design" testId="process-design-view-read-failed" />
            </div>
        );
    }

    if (resolved.kind === "notFound" || resolved.kind === "shared") {
        return (
            <div
                className="min-h-screen bg-canvas p-8 flex flex-col items-start gap-4"
                data-testid="process-design-view-error"
            >
                <h1 className="text-heading-h2 text-ink-heading">{resolved.kind === "shared" ? "More than one process design" : "Process design not found"}</h1>
                <p className="text-sm text-ink-body max-w-2xl">
                    {resolved.kind === "shared"
                        ? <>More than one registered process design derives the slug &ldquo;{resolved.slug}&rdquo;, so none is shown. Open the one you mean by its full key.</>
                        : <>No draft in this browser and no on-chain registration derives the slug &ldquo;{resolved.slug}&rdquo;.</>}
                </p>
                <Link
                    href="/processes/designer"
                    className={TOOL_LINK}
                >
                    ← Back to process designs
                </Link>
            </div>
        );
    }

    // Receipt state: publish succeeded, awaiting the designer's dismissal.
    // Mirrors the member wizard's post-publish receipt: a persistent
    // receipt of the tx hash + IPFS URI, not a dismissible alert.
    if (receipt) {
        return (
            <TransactionReceipt
                testId="process-design-publish-receipt"
                className="min-h-screen bg-canvas p-8 flex flex-col items-start gap-6 max-w-2xl mx-auto"
                heading="Published."
                headingAs="h1"
                headingClassName="text-heading-h2 text-ink-heading"
                prose={
                    <>
                        The slug <code data-testid="receipt-slug">{receipt.slug}</code> is now anchored on
                        the list of keys (process design kind). The process design is pinned to IPFS;
                        the slug binding is irreversible.
                        {receipt.agreements.length > 0 && (
                            <> {receipt.agreements.length === 1 ? "One new agreement was" : `${receipt.agreements.length} new agreements were`}{" "}
                                registered on the list of keys under the agreement kind first, one stake each.</>
                        )}
                    </>
                }
                proseClassName="text-sm text-ink-body"
                rows={[
                    ...receipt.agreements.flatMap((a, i) => [
                        { label: `Agreement ${i + 1} key`, value: a.agreementHash },
                        { label: `Agreement ${i + 1} transaction`, value: a.hash, transaction: a.hash },
                        { label: `Agreement ${i + 1} IPFS URI`, value: a.ipfsURI },
                    ]),
                    { label: "Transaction", value: receipt.hash, transaction: receipt.hash },
                    { label: "IPFS URI", value: receipt.ipfsURI },
                ]}
                rowsClassName="text-xs text-ink-body space-y-2 pt-2 border-t border-default w-full"
                actions={
                    <div className="flex items-center gap-3 pt-2">
                        <Link
                            href={designerViewHref(receipt.slug, "just-published=1")}
                            className="text-sm text-ink-muted hover:text-ink-heading underline"
                            title={`Opens the public read-only view at ${designerViewHref(receipt.slug)}`}
                        >
                            Open public read-only view →
                        </Link>
                        <Button
                            type="button"
                            size="sm"
                            onClick={handleContinueAfterPublish}
                            className="font-semibold"
                            data-testid="receipt-continue"
                        >
                            Continue to process designs
                        </Button>
                    </div>
                }
            />
        );
    }

    const orders = resolved.orders;
    // Editorial prose the designer attached — read from the pinned process design
    // (published) or the local snapshot (draft). Both optional.
    const editorial =
        resolved.kind === "published"
            ? resolved.hydratedProcessDesign.processDesign
            : resolved.kind === "draft"
                ? resolved.snapshot
                : undefined;
    // The designer's own image, as the pinned document (or the draft) names
    // it; none when it names none or names a locator the page would not load.
    const editorialImage = processDesignImageOf(editorial);
    // `intent=publish` is only meaningful for drafts (publishing an
    // on-chain process design is a no-op — slug bindings are immutable). For
    // any other resolved.kind, fall back to plain inspect.
    const inReviewMode = isPublishReview && resolved.kind === "draft";
    const sourceLabel = inReviewMode
        ? "review · pending publish"
        : resolved.kind === "draft"
            ? "draft"
            : "on-chain";
    const actionButton = inReviewMode ? (
        <div className="ml-auto flex items-center gap-2">
            <Link
                href={designerEditHref(slug)}
                className={`${TOOL_LINK} text-ink-heading`}
                data-testid="review-back-to-editor"
            >
                ← Back to editor
            </Link>
            {missingTerms.length > 0 && (
                <p className="text-xs text-warning-fg" data-testid="review-missing-terms">
                    Still to fill: {missingTerms.map((m) => `${m.clauseTitle} · ${m.fieldLabel}`).join("; ")}
                </p>
            )}
            <Button
                type="button"
                size="compact"
                onClick={handleConfirmPublish}
                // Gated on the spec cache: the publish build reads every
                // composed and picked clause from loaded specs — confirming
                // before the chain→IPFS warm completes would throw "spec is not loaded".
                // And gated on the composition BUILDING: a draft whose
                // process design this screen could not derive is one whose terms it
                // could not show, so it must not be anchorable from here.
                // And closed once the registry answers that this composition is
                // already anchored: the publish could only revert.
                disabled={confirming || !clauseSpecsLoaded || !review?.ok || missingTerms.length > 0 || !!anchoredBinding}
                className="font-semibold"
                data-testid="review-confirm-publish"
                title="Pin the process design to IPFS, place the stake, anchor the slug on-chain. Irreversible."
            >
                {confirming
                    ? "Publishing…"
                    : !clauseSpecsLoaded
                        ? (clauseSpecsFailed ? "Publish" : "Loading clause specs…")
                        : anchoredBinding
                            ? "Already anchored"
                        : review?.ok && missingTerms.length > 0
                            ? "Fill the required process design terms"
                        : review?.ok
                            ? "Confirm publish — irreversible"
                            : "Composition unavailable"}
            </Button>
        </div>
    ) : resolved.kind === "draft" ? (
        <Link
            href={designerEditHref(slug)}
            className="ml-auto text-xs px-3 py-1.5 rounded border border-ink-heading bg-paper hover:bg-subtle text-ink-heading font-semibold"
            data-testid="view-edit-button"
        >
            Edit
        </Link>
    ) : (
        <div className="ml-auto flex items-center gap-2">
            {/* The notices of this reclaim stand in the page strips below the toolbar. */}
            <ReclaimStakeButton reclaim={reclaim} testId="view-withdraw-button" className="border-default text-ink-heading font-semibold" />
            <Button
                type="button"
                variant="outline"
                size="compact"
                onClick={handleFork}
                className="border-ink-heading text-ink-heading font-semibold"
                data-testid="view-fork-button"
            >
                Fork
            </Button>
        </div>
    );

    // The process design hash and each agreement's agreement hash — read from
    // the pinned process design (published) or the review's build (draft).
    const entryProcessDesign = resolved.kind === "published"
        ? resolved.hydratedProcessDesign.processDesign
        : review?.ok ? review.processDesign : null;
    const composition = entryProcessDesign
        ? {
            processDesignHash: resolved.kind === "published"
                ? resolved.processDesignHash
                : (review?.ok ? review.processDesignHash : ("0x" as `0x${string}`)),
            agreementHashes: entryProcessDesign.agreements.map((entry) => entry.agreementHash),
        }
        : null;
    // canvas order id → the agreement hash its agreement binds: a published
    // process design's canvas orders carry the agreement ids; a draft's are the
    // canvas orders in process design order.
    const agreementHashByOrderId: Record<string, `0x${string}`> = Object.fromEntries(
        orders.flatMap((order, index) => {
            const entry = resolved.kind === "published"
                ? entryProcessDesign?.agreements.find((a) => a.id === order.orderHash)
                : entryProcessDesign?.agreements[index];
            return entry ? [[order.orderHash, entry.agreementHash]] : [];
        }),
    );

    const selectedOrder = selectedOrderId
        ? (orders.find((o) => o.orderHash === selectedOrderId) ?? null)
        : null;

    return (
        <div className="h-screen bg-canvas flex flex-col" data-testid="process-design-view-page">
            <h1 className="sr-only">Process design</h1>
            {inReviewMode && (
                <div
                    className="px-8 py-3 border-b border-warning/30 bg-warning/10 shrink-0"
                    data-testid="review-banner"
                    role="status"
                >
                    <p className="text-sm font-semibold text-warning-fg">
                        Review before publish — this action is irreversible.
                    </p>
                    <p className="text-xs text-warning-fg mt-1 max-w-3xl leading-relaxed">
                        Confirming will register each newly agreement on the
                        the list of keys (agreement kind) (one stake each), pin the process design to
                        IPFS, place the stake, and anchor the slug{" "}
                        <code className="font-mono">/{slug}</code> on-chain. The slug
                        binding is permanent — once registered it cannot be reassigned,
                        renamed, or transferred. The canvas below is read-only;
                        click <strong>← Back to editor</strong> to make changes
                        before confirming.
                    </p>
                    {review && !review.ok && (
                        <p
                            className="text-xs text-error-fg mt-2 max-w-3xl leading-relaxed"
                            role="alert"
                            data-testid="review-composition-error"
                        >
                            This composition could not be built, so its terms cannot be shown and
                            it cannot be published from here: {review.error}
                        </p>
                    )}
                    {review?.ok && (
                        <div className="mt-2 max-w-3xl space-y-1" data-testid="review-agreements">
                            <p className="text-xs text-warning-fg leading-relaxed">
                                Process design root{" "}
                                <code className="font-mono" data-testid="review-composition-root" title={review.processDesignHash}>
                                    {review.processDesignHash}
                                </code>
                                . Each agreement binds one agreement by key:
                            </p>
                            <ul className="text-xs text-warning-fg font-mono space-y-0.5">
                                {review.entries.map((entry, index) => (
                                    <li key={entry.orderId} data-testid={`review-entry-${index}`} data-agreement-hash={entry.agreementHash}>
                                        <span className="font-sans">Order {index + 1}: </span>
                                        <span title={entry.agreementHash}>{truncateHex(entry.agreementHash, { head: 10, tail: 6 })}</span>
                                        <span className="font-sans">
                                            {entry.bound
                                                ? " — registered agreement, bound as is"
                                                : " — composed here; registered on publish"}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                    {review?.ok && Object.values(review.composedClausesByOrderId).some((picks) => picks.length > 0) && (
                        <div className="mt-2 max-w-3xl space-y-1" data-testid="review-composed-clauses">
                            <p className="text-xs text-warning-fg leading-relaxed">
                                Your clauses, by order:
                            </p>
                            <ul className="text-xs text-warning-fg font-mono space-y-0.5">
                                {orders.map((order, index) => {
                                    const picks = review.composedClausesByOrderId[order.orderHash] ?? [];
                                    if (picks.length === 0) return null;
                                    return (
                                        <li key={order.orderHash} data-testid={`review-composed-order-${index}`}>
                                            <span className="font-sans">Order {index + 1}: </span>
                                            {picks.map((clause, i) => (
                                                <span key={clause.clauseKey} data-testid={`review-composed-${clause.clauseKey}`}>
                                                    {i > 0 ? ", " : ""}{composedClauseLabel(clause)}
                                                </span>
                                            ))}
                                        </li>
                                    );
                                })}
                            </ul>
                        </div>
                    )}
                    {review?.ok && anchoredBinding && (
                        <p
                            className="text-xs text-warning-fg mt-2 max-w-3xl leading-relaxed"
                            role="status"
                            data-testid="review-already-anchored"
                        >
                            This composition is already anchored on the list of keys under the process design kind as{" "}
                            <Link
                                href={designerViewHref(deriveProcessDesignSlug(review.processDesignHash))}
                                className="font-mono underline"
                            >
                                {deriveProcessDesignSlug(review.processDesignHash)}
                            </Link>
                            . Its identity is the composition, and the name and descriptions sit outside
                            it, so publishing would anchor nothing new. To publish a different process design,
                            change a composed clause or one of its values in the editor.
                        </p>
                    )}
                </div>
            )}
            <div
                data-testid="view-toolbar"
                className="px-8 py-4 border-b border-default bg-paper flex items-center gap-3 flex-wrap shrink-0"
            >
                <Link
                    href="/processes/designer"
                    className={TOOL_LINK}
                >
                    ← Process designs
                </Link>
                <span className="text-sm font-semibold text-ink-heading">{resolved.name}</span>
                <span className="font-mono text-xs text-ink-muted">/{slug}</span>
                <span
                    className={`text-[10px] uppercase tracking-widest rounded px-2 py-0.5 ${inReviewMode ? "bg-warning/20 text-warning-fg border border-warning/30" : "text-ink-muted bg-subtle"}`}
                    data-testid="view-source-badge"
                >
                    {sourceLabel}
                </span>
                {actionButton}
            </div>
            {/* No frame of its own: an image that fails to load leaves nothing. */}
            <ProcessDesignImageView image={editorialImage} className="mx-8 my-3 w-full max-w-md h-40 rounded object-cover shrink-0" />

            {(editorial?.summary || editorial?.description) && (
                <div
                    data-testid="view-editorial"
                    className="px-8 py-3 border-b border-default bg-paper space-y-1 shrink-0"
                >
                    {editorial.summary && (
                        <p className="text-sm text-ink-heading" data-testid="view-summary">
                            {editorial.summary}
                        </p>
                    )}
                    {editorial.description && (
                        <p className="text-xs text-ink-muted whitespace-pre-line" data-testid="view-description">
                            {editorial.description}
                        </p>
                    )}
                </div>
            )}
            {isPublishReview && <PublishTargetNotice className={PAGE_STRIP} />}
            {publishError && (
                <div className={PAGE_STRIP}>
                    <p className="text-sm text-error-fg" role="alert" data-testid="publish-error">
                        Publish failed: {publishError}
                    </p>
                </div>
            )}
            <ReclaimStakeNotices reclaim={reclaim} testIdPrefix="withdraw" stripClassName={PAGE_STRIP} />
            <div className="flex-1 overflow-hidden flex flex-row">
                {/* LEFT — the composition's whole-process-design face: the identity a
                    designer compared on the canvas, and the process-design-scoped
                    terms (a dispute forum, an applicable law, a pinned
                    denomination) that fold into EVERY agreement at
                    checkout. Read-only here; without it a review would omit
                    terms the designer composed. */}
                {(inReviewMode || resolved.kind === "published" || Object.keys(composedProcessDesignClauses).length > 0) && (
                    <aside
                        data-testid="view-process-design-clauses"
                        className="w-[300px] shrink-0 overflow-y-auto border-r border-default bg-paper px-5 py-4 space-y-4"
                    >
                        {resolved.kind === "draft" && (
                            <ProcessDesignIdentity snapshot={resolved.snapshot} />
                        )}
                        <ProcessDesignClausesPanel
                            values={composedProcessDesignClauses}
                            onToggleClause={() => { /* read-only */ }}
                            onSetClauseField={() => { /* read-only */ }}
                            readOnly
                            composition={composition ?? undefined}
                        />
                    </aside>
                )}
                <div className="flex-1 overflow-hidden">
                    <div className="h-full px-6 py-4 flex flex-col">
                        <TopologyCanvas
                            orders={orders}
                            clauseValuesByOrderId={composedByOrderId}
                            title={resolved.name ? `${resolved.name} (read-only)` : "(read-only)"}
                            designerMode
                            onSelectNode={setSelectedOrderId}
                        />
                    </div>
                </div>
                <AgreementDrawer
                    order={selectedOrder}
                    onClose={() => setSelectedOrderId(null)}
                    selectedClauseValues={
                        selectedOrderId ? (composedByOrderId[selectedOrderId] ?? {}) : undefined
                    }
                    boundAgreementHash={selectedOrderId ? agreementHashByOrderId[selectedOrderId] : undefined}
                    embedded
                    readOnly
                />
            </div>
        </div>
    );
}
