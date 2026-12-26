"use client";

/**
 * MemberEditCatalog — re-uses the wizard's catalog form to
 * edit a registered member's pinned catalog. Routes from the
 * `/members` manage-list "Catalog" row.
 *
 * Two-pin save sequence:
 *   1. Pin the new catalog JSON via `publishMemberCatalog`,
 *      yielding a fresh `ipfs://<catalogCID>` URI.
 *   2. Re-pin the profile JSON with the updated `catalogURI`
 *      field via `useUpdateMemberProfile.save({ catalogURI })`,
 *      then dispatch `MembersRegistry.updateProfile(newProfileURI)`.
 *
 * Per-item delete is handled inside the form (each item row has a
 * Remove control). A member need not sell anything: saving with zero
 * items clears `catalogURI` from the profile, as the delete footer does,
 * rather than pinning an empty catalog.
 *
 * On top of the shared editor scaffold, this surface fetches a
 * SECOND document (the catalog JSON behind `profile.catalogURI`)
 * before the form can render: the profile carries `acceptedTokens` +
 * `defaultTokenAddress` (for the per-item pricing label), the
 * catalog carries the items themselves.
 */

import { useEffect, useState } from "react";
import { MemberEditStepView } from "@/components/members/MemberEditGate";
import { ConfirmInline } from "@/components/shared/ConfirmInline";
import { Button } from "@/components/ui/Button";
import { useBusyAction } from "@/lib/shared/useBusyAction";
import { useMemberProfileEditor } from "@/lib/registries/useMemberProfileEditor";
import { fetchMemberCatalog } from "@/lib/registries/catalogFetcher";
import { toError } from "@/lib/shared/errors";
import type {
    MemberCatalogMetadata,
    UnitSystem,
    CatalogItemMetadata,
} from "@figaro-protocol/sdk";
import { publishMemberCatalog } from "@/lib/registries/catalogPublisher";
import { OnboardingCatalogForm } from "@/components/members/OnboardingCatalogForm";
import { profileDraftOf } from "@/lib/registries/onboardingState";
import { DEFAULT_CATALOG_VERSION } from "@/lib/registries/defaultCatalogVersion";

export function MemberEditCatalog() {
    const [existingCatalog, setExistingCatalog] = useState<MemberCatalogMetadata | null>(null);
    const [pinningCatalog, setPinningCatalog] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);

    const editor = useMemberProfileEditor({
        extraSaveInFlight: pinningCatalog,
        extraFetch: { pending: !existingCatalog, message: "Fetching catalog from IPFS…" },
        // Seed both halves so the catalog form renders pre-populated.
        // The form reads `state.profile.defaultTokenAddress` +
        // `state.profile.acceptedTokens` for the price-token symbol, and
        // `state.catalog.items` for the item list. `extraFetch` holds
        // seeding until `existingCatalog` is fetched.
        seed: (existingProfile, update) => {
            if (!existingCatalog) return;
            update({
                profile: profileDraftOf(existingProfile),
                catalog: { items: existingCatalog.items, unitSystem: existingCatalog.unitSystem },
                // The member's bindings — read-only here (they are edited on
                // the process designs surface), and the form needs them: the item
                // properties it asks for are the catalog-filled fields of
                // the clauses those bound process designs compose.
                processDesignBindings: existingProfile.processDesignBindings ?? [],
                // Feed the data-for-sale select's options — the member's
                // declared data offers; read-only here (the policy is
                // edited on the process designs / buyer surfaces).
            });
        },
    });
    const { existingProfile, markReadAbsent, markReadFailed, address } = editor;

    // Whose catalog this is: the profile's own subject, else the wallet.
    const subjectAddress = (existingProfile?.subjectAddress ?? address) as `0x${string}`;

    // Fetch the catalog JSON the profile references via
    // `catalogURI`, once the shared scaffold has the profile.
    useEffect(() => {
        if (!existingProfile) return;
        let canceled = false;
        (async () => {
            try {
                if (!existingProfile.catalogURI) {
                    // Edge: a profile without a catalog. Treat as
                    // an empty starting point for editing.
                    setExistingCatalog({
                        subjectAddress,
                        items: [],
                        version: DEFAULT_CATALOG_VERSION,
                    });
                    return;
                }

                // The ONE cached catalog read path (lib/registries/catalogFetcher).
                const catalog = await fetchMemberCatalog(existingProfile.catalogURI);
                if (canceled) return;
                // A catalog read that threw is a failed read: the gate says the
                // network could not be read. One that came back with nothing
                // usable is absent: nothing. Neither renders the form (a
                // blind save would clobber its items).
                if (catalog) setExistingCatalog(catalog);
                else markReadAbsent();
            } catch {
                if (!canceled) markReadFailed();
            }
        })();
        return () => {
            canceled = true;
        };
    }, [existingProfile, subjectAddress, markReadAbsent, markReadFailed]);

    async function handleSave(items: CatalogItemMetadata[], unitSystem: UnitSystem): Promise<void> {
        setSaveError(null);
        if (!address) {
            const e = new Error("Wallet disconnected mid-save.");
            setSaveError(e.message);
            throw e;
        }

        // No item: the member sells nothing, so the profile links no
        // catalog — the same act as the delete footer below.
        if (items.length === 0) {
            await editor.updater.save({}, { clear: ["catalogURI"] });
            return;
        }

        // Step 1: pin the new catalog JSON.
        setPinningCatalog(true);
        let newCatalogURI: string;
        try {
            const newCatalog: MemberCatalogMetadata = {
                subjectAddress,
                items: items,
                version: existingCatalog?.version ?? DEFAULT_CATALOG_VERSION,
                unitSystem,
            };
            const result = await publishMemberCatalog(newCatalog);
            newCatalogURI = result.uri;
        } catch (err) {
            const e = toError(err);
            setSaveError(`Couldn't pin catalog: ${e.message}`);
            setPinningCatalog(false);
            throw e;
        }
        setPinningCatalog(false);

        // Step 2: re-pin the profile with the new catalogURI and
        // dispatch updateProfile. The hook handles its own errors;
        // any failure flows through `updater.error`.
        await editor.updater.save({ catalogURI: newCatalogURI });
    }

    return (
        <MemberEditStepView editor={editor} className="space-y-12">
            {(_editor, chrome) => (
                <>
                    <OnboardingCatalogForm
                        onSave={handleSave}
                        {...chrome}
                        externalError={saveError ?? editor.externalError}
                    />
                    <DeleteCatalogFooter
                        disabled={editor.saveInFlight}
                        onDelete={async () => {
                            setSaveError(null);
                            await editor.updater.save({}, { clear: ["catalogURI"] });
                        }}
                        error={editor.updater.error?.message ?? null}
                    />
                </>
            )}
        </MemberEditStepView>
    );
}

/**
 * Bottom-of-page destructive footer: a muted link that opens the inline
 * confirmation (`ConfirmInline`). Action clears `catalogURI` from
 * the profile (one-pin sequence); once that save confirms, the
 * replaced catalog document is unpinned (`profileErasure.ts`).
 */
function DeleteCatalogFooter({
    disabled,
    onDelete,
    error,
}: {
    disabled: boolean;
    onDelete: () => Promise<void>;
    error: string | null;
}) {
    const [confirming, setConfirming] = useState(false);
    // The delete's in-flight flag. Its failure line is the profile update's
    // own (`error`, from the editor); a throw the update did not record
    // shows as the action's.
    const { busy: running, error: deleteError, run } = useBusyAction();

    if (!confirming) {
        return (
            <div className="pt-4 border-t border-default text-xs text-ink-muted">
                <Button
                    type="button"
                    variant="quietLink"
                    size="sm"
                    onClick={() => setConfirming(true)}
                    disabled={disabled}
                >
                    Delete catalog entirely
                </Button>
            </div>
        );
    }

    return (
        <ConfirmInline
            className="pt-4 border-t border-default space-y-2 text-sm text-ink-body"
            explanation="Removes the catalog from your profile, so buyers no longer find it there, then asks your IPFS node or pinning service to unpin the catalog document. A copy someone else keeps stays readable. To sell again, add your items again. Your stake and its lock period are unaffected."
            confirmLabel="Confirm delete"
            busyLabel="Deleting…"
            confirmClassName="text-sm border-default rounded py-1.5 text-error-fg"
            busy={running}
            disabled={disabled}
            onConfirm={() => void run("Deleting the catalog failed.", onDelete)}
            onCancel={() => setConfirming(false)}
            error={error ?? deleteError}
        />
    );
}
