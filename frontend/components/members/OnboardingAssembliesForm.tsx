"use client";

import { useCallback, useEffect, useState } from "react";
import { isAddress } from "viem";
import { Card } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { bindingIdOf } from "@/lib/shared/bindingId";
import { ZERO_ADDRESS, hexEqual } from "@/lib/shared/evm";
import type { ResolutionUniverse } from "@figaro-protocol/sdk";
import { getClauseSpec } from "@/lib/shared/clauseSpecSource";
import { useRegisteredCatalogs } from "@/lib/registries/useRegisteredCatalogs";
import { findListingByAddress } from "@/lib/registries/memberListing";
import { onboardingPrevHref } from "@/lib/registries/onboardingState";
import type {
    ProcessBindingRecord,
    CoSellerBinding,
} from "@/lib/registries/memberProfileMetadata";
import {
    type AssemblyChoice,
    requiredCoSellerClauses,
} from "@/lib/registries/assemblyChoices";
import { AssemblyChoiceRow } from "@/components/members/AssemblyChoiceRow";
import { PinnedTokenNote } from "@/components/members/PinnedTokenNote";
import { ProfileClauseValues } from "@/components/members/ProfileClauseValues";
import { NetworkReadFailedNotice } from "@/components/shared/NetworkReadFailedNotice";
import { OnboardingLoadingCard, OnboardingStepFooter, PUBLISHED_DESIGNS_READ, finishStep, type OnboardingStepChromeProps, toggledSet, useListedAssemblyChoices, useOnboardingStepState } from "@/components/members/OnboardingStepChrome";

/**
 * The assemblies step of the onboarding wizard. The member picks which published
 * assemblies they participate in. Each selected assembly becomes an
 * `ProcessBindingRecord` on `state.assemblies`.
 *
 * Per-binding co-seller editing: assemblies whose hydrated assembly contains
 * a non-root order with a per-role process clause (e.g. a courier
 * sub-order carrying a co-seller's process clause) require the member
 * to designate at least one wallet for that role. The picker surfaces an
 * inline editor when those rows are checked. Without these addresses
 * the cart has nowhere to read the co-seller's seller field from at
 * checkout time. For each designated wallet the member may name one item
 * from that wallet's OWN catalog (`itemIds`, keyed by the lowercased
 * address), chosen from a live read of the catalog; checkout prices the
 * co-seller's sub-order from it. With none named, the co-seller's first
 * available item prices it.
 *
 * The seller side is optional. A profile names at least one process design
 * on its seller side or on its buyer side: in the wizard the review step
 * refuses a draft with neither, since the buyer step comes after this one;
 * in edit mode this step refuses to save an empty seller side when the
 * profile's buyer side is empty too. A member with no seller side is still
 * a member and is listed; it is offered no order, since an order is offered
 * to a member only under a process design it binds.
 */

function buildBinding(
    wallet: `0x${string}`,
    choice: Pick<AssemblyChoice, "processDesignHash">,
    coSellerBindings: CoSellerBinding[],
    paths: ResolutionUniverse[] | undefined,
): ProcessBindingRecord {
    return {
        bindingId: bindingIdOf(wallet, choice.processDesignHash),
        subjectAddress: wallet,
        processDesignHash: choice.processDesignHash,
        coSellerBindings: coSellerBindings.length > 0 ? coSellerBindings : undefined,
        // The member's declaration, written as it stands; absent, the direct
        // path alone (`acceptedPaths`).
        ...(paths && paths.length > 0 ? { paths } : {}),
    };
}

/** Build the full bindings array from the live selection + co-seller
 *  state. Used both for the autosave effect and the submit handler so
 *  they can't drift. The selection and the co-seller state are keyed by
 *  each assembly's full assembly hash, lowercased — the identity a
 *  binding carries; the slug is only shown. */
// A draft made before a wallet connects carries this subject; the review step
// re-stamps every binding with the wallet that signs the registration.
const DRAFT_SUBJECT = ZERO_ADDRESS;

/** The paths a binding can accept, in the order a declaration lists them. */
const RESOLUTION_PATHS: readonly ResolutionUniverse[] = ["direct", "batch"];

/** A binding's declaration as it reads: with none, the direct path alone (the SDK's `acceptedPaths`). */
const declaredPaths = (declared: readonly ResolutionUniverse[] | undefined): readonly ResolutionUniverse[] => declared ?? ["direct"];

/** A declaration with `path` added or taken out, in the order direct, batch.
 *  An absent declaration reads as the direct path alone. */
export function toggledPath(declared: readonly ResolutionUniverse[] | undefined, path: ResolutionUniverse): ResolutionUniverse[] {
    const current = declaredPaths(declared);
    const toggled = current.includes(path) ? current.filter((p) => p !== path) : [...current, path];
    return RESOLUTION_PATHS.filter((p) => toggled.includes(p));
}

export function buildBindings(
    wallet: `0x${string}`,
    selected: Set<string>,
    coSellersByAssembly: Map<string, CoSellerBinding[]>,
    pathsByAssembly: Map<string, ResolutionUniverse[]>,
): ProcessBindingRecord[] {
    // Built from the selection itself — the key IS the assembly hash — so a
    // binding never depends on whether its assembly's document was read.
    return Array.from(selected).map((key) =>
        buildBinding(wallet, { processDesignHash: key as `0x${string}` }, coSellersByAssembly.get(key) ?? [], pathsByAssembly.get(key)));
}

/** The key the selection is held under: the assembly's full assembly hash. */
function assemblyKey(choice: { processDesignHash: string }): string {
    return choice.processDesignHash.toLowerCase();
}

export interface OnboardingAssembliesFormProps extends OnboardingStepChromeProps {
    /**
     * Edit-mode override. When provided, the submit handler calls
     * `onSave(bindings)` instead of routing to the next wizard step.
     */
    onSave?: (bindings: ProcessBindingRecord[]) => Promise<void>;
}

export function OnboardingAssembliesForm({
    onSave,
    submitLabel,
    backHref,
    backLabel,
    submitInFlight = false,
    externalError = null,
}: OnboardingAssembliesFormProps = {}) {
    const { mounted, address, state, loaded, update, hydrated, markHydrated, advance } = useOnboardingStepState("assemblies");

    // The published assemblies as a read: no choices and no autosave until
    // it is present. A failed read never writes `assemblies: []` over the
    // draft: the step says the network could not be read and saves nothing.
    const { choicesLoaded, choices, readFailed } = useListedAssemblyChoices();

    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [coSellersByAssembly, setCoSellersByAssembly] = useState<
        Map<string, CoSellerBinding[]>
    >(new Map());
    // The paths the member declares for each bound assembly, kept as read
    // so an untouched declaration is written back unchanged; an assembly with
    // no entry declares none (the direct path alone).
    const [pathsByAssembly, setPathsByAssembly] = useState<Map<string, ResolutionUniverse[]>>(new Map());
    const [submitError, setSubmitError] = useState<string | null>(null);

    // Hydrate during render, once: the draft is React state already read
    // (`loaded`), so the persistence effect below first runs with it.
    if (!hydrated && loaded) {
        const existing = state.assemblies ?? [];
        setSelected(new Set(existing.map(assemblyKey)));
        const cps = new Map<string, CoSellerBinding[]>();
        for (const b of existing) {
            if (b.coSellerBindings && b.coSellerBindings.length > 0) {
                cps.set(assemblyKey(b), b.coSellerBindings);
            }
        }
        setCoSellersByAssembly(cps);
        setPathsByAssembly(new Map(existing.filter((b) => b.paths && b.paths.length > 0).map((b) => [assemblyKey(b), [...b.paths!]])));
        markHydrated();
    }

    useEffect(() => {
        if (!hydrated || !choicesLoaded) return;
        update({
            assemblies: buildBindings(address ?? DRAFT_SUBJECT, selected, coSellersByAssembly, pathsByAssembly),
        });
    }, [selected, coSellersByAssembly, pathsByAssembly, hydrated, address, choicesLoaded, update]);

    function toggle(key: string) {
        setSelected((prev) => toggledSet(prev, key));
    }

    const updateCoSellers = useCallback(
        (key: string, clauseKey: `0x${string}`, addresses: `0x${string}`[], itemIds: Record<string, string>) => {
            setCoSellersByAssembly((prev) => {
                const next = new Map(prev);
                const existing = (next.get(key) ?? []).filter((cb) => !hexEqual(cb.clauseKey, clauseKey));
                if (addresses.length > 0) {
                    // An item is named only for a wallet the binding still
                    // designates (the profile parser refuses any other key).
                    const kept = Object.fromEntries(
                        Object.entries(itemIds).filter(([a]) => addresses.some((d) => hexEqual(d, a))),
                    );
                    existing.push({ clauseKey, addresses, ...(Object.keys(kept).length > 0 ? { itemIds: kept } : {}) });
                }
                if (existing.length > 0) next.set(key, existing);
                else next.delete(key);
                return next;
            });
        },
        [],
    );

    function handleNext(e: React.FormEvent) {
        e.preventDefault();
        if (readFailed) return;
        // A profile names a process design on at least one side. In the
        // wizard the buyer step is still ahead, so the review step holds the
        // rule; in edit mode the buyer side is already known.
        if (onSave && selected.size === 0 && (state.buyerProcessDesigns ?? []).length === 0) {
            setSubmitError("Bind at least one published process design here, or keep one on the buyer side — a member profile names at least one.");
            return;
        }
        setSubmitError(null);
        finishStep(
            onSave && (() => onSave(buildBindings(address ?? DRAFT_SUBJECT, selected, coSellersByAssembly, pathsByAssembly))),
            advance,
        );
    }

    if (!mounted) {
        return <OnboardingLoadingCard />;
    }


    return (
        <form onSubmit={handleNext} className="space-y-8">
            <Card className="p-6 space-y-3 text-sm text-ink-body">
                <p>
                    Pick the process designs you sell through. Each binding publishes
                    onto your profile as part of the document pinned at publish.
                    This step is optional. A profile names at least one process
                    design here or on the buyer step. A member with none here is
                    still listed, and is offered no order. You can add more later
                    through the member-edit surface.
                </p>
                <p>
                    Each row carries the designer&apos;s own name and summary for
                    the process design, then its shape: how many agreements it composes
                    and which clauses they carry. Inspect opens the whole
                    composition. Read the summary first &mdash; it is the sentence
                    that says which trade the process design is for.
                </p>
                <p>
                    Process designs that include sub-orders you organize (e.g. a
                    delivery courier) prompt for the wallets you trust to fill
                    those sub-orders. Without those addresses the cart has
                    nowhere to read your co-sellers from at checkout time.
                </p>
            </Card>

            {readFailed && <NetworkReadFailedNotice what={PUBLISHED_DESIGNS_READ} testId="seller-assemblies-read-failed" />}
            <div className="space-y-3">
                {choices.map((choice) => {
                    const isSelected = selected.has(assemblyKey(choice));
                    const requiredClauses =
                        choice.state === "loaded" && choice.hydratedAssembly
                            ? requiredCoSellerClauses(choice.hydratedAssembly)
                            : [];
                    const coSellers = coSellersByAssembly.get(assemblyKey(choice)) ?? [];
                    return (
                        <AssemblyChoiceRow
                            key={choice.processDesignHash}
                            choice={choice}
                            checked={isSelected}
                            onToggle={() => toggle(assemblyKey(choice))}
                            testIdPrefix="seller-assembly"
                        >
                            {/* What binding accepts, before the checkbox: a
                                designer-pinned token denominates every payment
                                and bond under the assembly. */}
                            {choice.state === "loaded" && choice.hydratedAssembly && (
                                <PinnedTokenNote assembly={choice.hydratedAssembly.assembly} slug={choice.slug} />
                            )}
                            {/* The paths the member accepts this assembly's
                                orders on. The buyer picks among them. With
                                none declared, the direct path alone. */}
                            {isSelected && RESOLUTION_PATHS.map((path) => {
                                const key = assemblyKey(choice);
                                const accepts = declaredPaths(pathsByAssembly.get(key)).includes(path);
                                return (
                                    <label key={path} className="mt-3 mr-4 inline-flex items-center gap-2 text-xs text-ink-body">
                                        <input
                                            type="checkbox"
                                            checked={accepts}
                                            onChange={() => setPathsByAssembly((prev) => new Map(prev).set(key, toggledPath(prev.get(key), path)))}
                                            data-testid={`seller-assembly-path-${path}-${choice.slug}`}
                                        />
                                        {path === "direct"
                                            ? "Accept orders on the direct path (FigaroCore)"
                                            : "Accept orders on the batch path (signed for the batch verifier, sent through a relay)"}
                                    </label>
                                );
                            })}
                            {isSelected && requiredClauses.length > 0 && (
                                <div
                                    className="mt-4 pt-4 border-t border-default space-y-4"
                                    data-testid={`seller-assembly-co-sellers-${choice.slug}`}
                                >
                                    {requiredClauses.map((clauseKey) => {
                                        const entry = coSellers.find((cb) => hexEqual(cb.clauseKey, clauseKey));
                                        const addresses = entry?.addresses ?? [];
                                        const itemIds = entry?.itemIds ?? {};
                                        return (
                                            <CoSellerClauseEditor
                                                key={clauseKey}
                                                clauseKey={clauseKey}
                                                addresses={addresses}
                                                itemIds={itemIds}
                                                onChange={(next) =>
                                                    updateCoSellers(assemblyKey(choice), clauseKey as `0x${string}`, next, itemIds)
                                                }
                                                onItemChange={(next) =>
                                                    updateCoSellers(assemblyKey(choice), clauseKey as `0x${string}`, addresses, next)
                                                }
                                            />
                                        );
                                    })}
                                </div>
                            )}
                        </AssemblyChoiceRow>
                    );
                })}
            </div>

            {/* Profile-sourced clause values (a dim-weight divisor, a declared
                credential id) — the member's master data the bound process designs read at
                checkout. Scoped to the clauses the process designs selected above
                compose, exactly as the catalog step scopes its item
                properties; filled here, where a binding exists, never on
                Identity, where nothing is bound yet. Stored on the profile
                draft, which is the document they belong to. */}
            <ProfileClauseValues
                clauseKeys={[...new Set(
                    choices.filter((c) => selected.has(assemblyKey(c))).flatMap((c) => c.clauses ?? []),
                )]}
                values={state.profile?.profileClauseValues ?? {}}
                onChange={(next) =>
                    update({
                        profile: {
                            ...(state.profile ?? {}),
                            profileClauseValues: Object.keys(next).length > 0 ? next : undefined,
                        },
                    })
                }
            />

            <OnboardingStepFooter
                error={submitError ?? externalError}
                backHref={backHref}
                backLabel={backLabel}
                submitLabel={submitLabel}
                submitInFlight={submitInFlight}
                readFailed={readFailed}
                defaultBackHref={onboardingPrevHref("assemblies")}
            />
        </form>
    );
}

/** Per-clause address editor — list of address inputs with add /
 *  remove. Maintains local "rows in progress" so the user can type
 *  partial values; the parent only sees validated addresses. Basic
 *  shape validation (viem `isAddress`) only; MembersRegistry-membership
 *  lookup is deferred. */
function CoSellerClauseEditor({
    clauseKey,
    addresses,
    itemIds,
    onChange,
    onItemChange,
}: {
    clauseKey: string;
    addresses: `0x${string}`[];
    /** The item named per designated wallet, keyed by its lowercased address. */
    itemIds: Record<string, string>;
    onChange: (next: `0x${string}`[]) => void;
    onItemChange: (next: Record<string, string>) => void;
}) {
    const heading = getClauseSpec(clauseKey)?.title ?? clauseKey;
    // The designated wallets' own catalogs, read live: only a present read
    // with offered items for a wallet shows that wallet's list.
    const { read: catalogsRead } = useRegisteredCatalogs();
    // Local rows include in-progress (typed but not yet valid) entries.
    // Always pad with one trailing empty row so the user has somewhere
    // to add a new address.
    const [rows, setRows] = useState<string[]>(() =>
        addresses.length > 0 ? [...addresses, ""] : [""],
    );

    function propagate(nextRows: string[]) {
        setRows(nextRows);
        const validAddresses = nextRows
            .map((r) => r.trim())
            .filter((r) => r && isAddress(r)) as `0x${string}`[];
        // Dedupe while preserving insertion order.
        const seen = new Set<string>();
        const deduped: `0x${string}`[] = [];
        for (const a of validAddresses) {
            const key = a.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            deduped.push(a);
        }
        // Only fire onChange if the validated set actually changed; otherwise
        // we'd re-trigger the parent's autosave effect on every keystroke.
        const same =
            deduped.length === addresses.length &&
            deduped.every((a, i) => hexEqual(a, addresses[i]));
        if (!same) onChange(deduped);
    }

    function updateRow(index: number, raw: string) {
        const next = [...rows];
        next[index] = raw;
        propagate(next);
    }

    function removeRow(index: number) {
        const next = rows.filter((_, i) => i !== index);
        // Keep at least one trailing empty row.
        if (next.length === 0) next.push("");
        propagate(next);
    }

    function addRow() {
        setRows((prev) => [...prev, ""]);
    }

    return (
        <div className="space-y-2">
            <div className="flex items-baseline justify-between gap-2">
                <span className="text-xs font-semibold text-ink-heading">
                    {heading}
                </span>
                <span className="text-[11px] text-ink-muted">
                    {addresses.length} saved
                </span>
            </div>
            <p className="text-[11px] text-ink-muted">
                Wallets you designate to fill this sub-order at checkout. Order is
                significant — the cart picks the first reachable wallet.
            </p>
            <div className="space-y-2">
                {rows.map((value, i) => {
                    const trimmed = value.trim();
                    const valid = trimmed === "" || isAddress(trimmed);
                    return (
                        <div key={i} className="flex items-center gap-2">
                            <Input
                                type="text"
                                placeholder="0x…"
                                value={value}
                                onChange={(e) => updateRow(i, e.target.value)}
                                className={`flex-1 text-xs font-mono px-2 py-1.5 rounded ${
                                    valid ? "border-default" : "border-error"
                                }`}
                                data-testid={`co-seller-${clauseKey}-input-${i}`}
                            />
                            {rows.length > 1 && (
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    onClick={() => removeRow(i)}
                                    className="text-xs text-ink-muted hover:text-error-fg"
                                    aria-label={`Remove address ${i + 1}`}
                                    data-testid={`co-seller-${clauseKey}-remove-${i}`}
                                >
                                    ×
                                </Button>
                            )}
                        </div>
                    );
                })}
                {addresses.map((address) => {
                    const key = address.toLowerCase();
                    const catalog = catalogsRead.status === "present"
                        ? findListingByAddress(catalogsRead.value, address)
                        : undefined;
                    const offered = (catalog?.items ?? []).filter((item) => item.available !== false);
                    if (offered.length === 0) return null;
                    const named = itemIds[key];
                    return (
                        <label key={key} className="block space-y-1 text-[11px] text-ink-muted">
                            <span>
                                The item from <span className="font-mono">{address}</span>&apos;s own catalog
                                that prices this sub-order.
                            </span>
                            <Select
                                value={named ?? ""}
                                onChange={(e) => {
                                    const next = { ...itemIds };
                                    if (e.target.value) next[key] = e.target.value;
                                    else delete next[key];
                                    onItemChange(next);
                                }}
                                className="text-xs"
                                data-testid={`co-seller-${clauseKey}-item-${key}`}
                            >
                                <option value="">No item named: the co-seller&apos;s first available item prices the order</option>
                                {offered.map((item) => (
                                    <option key={item.id} value={item.id}>{item.name} ({item.price})</option>
                                ))}
                                {named && !offered.some((item) => item.id === named) && (
                                    <option value={named}>{named}: no longer offered</option>
                                )}
                            </Select>
                        </label>
                    );
                })}
                <Button
                    type="button"
                    variant="quiet"
                    size="sm"
                    onClick={addRow}
                    data-testid={`co-seller-${clauseKey}-add`}
                >
                    + Add another
                </Button>
            </div>
        </div>
    );
}

