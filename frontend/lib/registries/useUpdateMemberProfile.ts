/**
 * lib/registries/useUpdateMemberProfile.ts
 *
 * Shared edit-side write path for the four member-managed
 * surfaces (profile / catalog-link / process designs / agents).
 * Each of these resolves on-chain through one mechanism —
 * `MembersRegistry.updateProfile(metadataURI)` — so they share
 * the same workflow:
 *
 *   1. Take a partial draft of the fields the user just edited.
 *   2. Merge with the wallet's current on-chain profile so
 *      unchanged fields (catalogURI, processDesignBindings,
 *      services, branding, etc.) survive the round-trip.
 *   3. Validate the merged document via `parseMemberProfileDocument`
 *      so a malformed update fails before it leaves the browser, and
 *      refuse a value of a private field (`assertPublicClauseValues`).
 *   4. Pin the new JSON to IPFS.
 *   5. Call `updateProfile(newURI)` on the registry. Stake and
 *      lock period are not touched (`updateProfile` is the
 *      caller-only metadata-only path, by contract design).
 *   6. After the supersede confirms, best-effort unpin the prior
 *      profile CID and any published artifact the successor
 *      no longer references (wallet pins → wallet erases). A
 *      refused unpin is the save's error and `isSaved` stays
 *      false; the confirmed update stands.
 *
 * Hook returns a `save(partial)` function plus progress state. The
 * caller is responsible for redirect / success UI; the hook only
 * owns the state of the write.
 */
"use client";

import { useState } from "react";
import { toError } from "@/lib/shared/errors";
import { useDepsChanged } from "@/lib/shared/useDepsChanged";
import { DEFAULT_IPFS_SERVICE } from "@/lib/shared/ipfsService";
import { unpinSupersededProfileArtifacts } from "@/lib/registries/profileErasure";
import {
    parseMemberProfileDocument,
    type MemberProfileMetadata,
} from "@/lib/registries/memberProfileMetadata";
import { useUpdateProfile } from "@/lib/registries/useMembersRegistry";
import { specSource } from "@/lib/shared/clauseSpecSource";
import { assertPublicClauseValues } from "@figaro-protocol/sdk";
import type { ContractCall } from "@/lib/shared/contractWrite";

type MemberProfilePatch = Partial<MemberProfileMetadata>;

/** Thrown by `save` when the profile update confirmed on the chain and a
 *  later step failed: the unpin of the files the new profile replaces. The
 *  new profile stands; `step` names what failed and `reason` why. Any other
 *  error from `save` means the update did not confirm. */
export class ProfileUpdatedStepFailedError extends Error {
    readonly step = "unpin";
    readonly reason: string;
    constructor(reason: string) {
        super(`Your profile is updated; its superseded files stay pinned. ${reason}`);
        this.name = "ProfileUpdatedStepFailedError";
        this.reason = reason;
    }
}

interface SaveOptions {
    /**
     * Fields to explicitly clear in the merged profile. Useful for
     * destructive actions that remove a pointer (e.g. clearing
     * `catalogURI` to delete the catalog link from the profile)
     * without touching the rest of the document.
     *
     * `undefined` in `patch` means "leave existing alone"; this
     * `clear` list is the explicit "set to undefined" channel.
     */
    clear?: Array<keyof MemberProfileMetadata>;
}

export interface UseUpdateMemberProfileResult {
    /**
     * Build the merged profile, validate, pin, and dispatch
     * `updateProfile`. Resolves once the on-chain transaction has
     * confirmed and the superseded files are unpinned; rejects with
     * `ProfileUpdatedStepFailedError` when the update confirmed and the
     * unpin failed, and with another error when the update did not confirm.
     */
    save: (patch: MemberProfilePatch, options?: SaveOptions) => Promise<void>;
    /** True while pinning OR while the on-chain transaction is in flight. */
    isPending: boolean;
    /** True only while the transaction is awaiting confirmation. */
    isConfirming: boolean;
    /** True after the transaction has confirmed. */
    isSuccess: boolean;
    /**
     * True once the most-recent save has completed whole: the transaction
     * confirmed AND the superseded profile files were unpinned. A refused
     * unpin leaves it false (the update stands; `error` names the refusal).
     */
    isSaved: boolean;
    /** Most-recent error from any phase (pin / parse / write / confirmation). */
    error: Error | null;
    /** Pinned IPFS URI from the most-recent successful save. */
    publishedURI: string | null;
    /** The `updateProfile` call a save is sending, from the moment the pin
     *  gives it its URI until the send ends; null otherwise. Its gas cost is
     *  shown while the wallet asks (`GasCostLine`). */
    sendingCall: ContractCall | null;
}

export function useUpdateMemberProfile(
    existingProfile: MemberProfileMetadata | null,
    /** The registry metadataURI the save supersedes — its CID (and any
     *  published artifact the successor drops) is unpinned after the
     *  on-chain update confirms. Omit when unknown; erasure is skipped. */
    priorProfileUri?: string | null,
): UseUpdateMemberProfileResult {
    const {
        updateProfile,
        sendingCall,
        isPending: writePending,
        isConfirming,
        isSuccess,
        error: writeError,
    } = useUpdateProfile();

    const [pinning, setPinning] = useState(false);
    const [pinError, setPinError] = useState<Error | null>(null);
    const [publishedURI, setPublishedURI] = useState<string | null>(null);
    const [saved, setSaved] = useState(false);

    // Reset transient errors whenever the underlying profile reference changes
    // (e.g. user navigates away and back). Keeps stale messages from leaking
    // into a fresh edit session. Set during render, on the render the
    // reference changes (`useDepsChanged`).
    const profileChanged = useDepsChanged([existingProfile]);
    if (profileChanged) {
        setPinError(null);
        setPublishedURI(null);
    }

    async function save(patch: MemberProfilePatch, options?: SaveOptions): Promise<void> {
        if (!existingProfile) {
            throw new Error("Can't update profile: no existing profile loaded.");
        }
        setPinError(null);
        setPublishedURI(null);
        setSaved(false);
        setPinning(true);

        let merged: MemberProfileMetadata;
        try {
            merged = mergeProfile(existingProfile, patch, options?.clear);
            // Round-trip validation — throws if the document doesn't parse.
            parseMemberProfileDocument(merged, "edit-profile");
            // The profile is pinned in public: no value of a private field,
            // and no value of a clause whose spec cannot be read, goes into it.
            assertPublicClauseValues(merged.profileClauseValues ?? {}, specSource(), "the member profile");
        } catch (err) {
            const e = toError(err);
            setPinError(e);
            setPinning(false);
            throw e;
        }

        let uri: string;
        try {
            const result = await DEFAULT_IPFS_SERVICE.publishJSON(
                merged as unknown as Record<string, unknown>,
            );
            uri = result.uri;
            setPublishedURI(uri);
            setPinning(false);
        } catch (err) {
            const e = toError(err);
            setPinError(e);
            setPinning(false);
            throw e;
        }

        try {
            await updateProfile(uri);
        } catch (err) {
            const e = toError(err);
            setPinError(e);
            throw e;
        }

        // The supersede confirmed — erase what it replaced. A refused unpin
        // is this save's error: the profile updated, the content it names
        // stays pinned.
        try {
            await unpinSupersededProfileArtifacts({
                ipfs: DEFAULT_IPFS_SERVICE,
                priorProfileUri,
                priorProfile: existingProfile,
                nextProfile: merged,
            });
        } catch (err) {
            const e = new ProfileUpdatedStepFailedError(toError(err).message);
            setPinError(e);
            throw e;
        }
        setSaved(true);
    }

    const error = pinError ?? (writeError as Error | null) ?? null;
    return {
        save,
        isPending: pinning || writePending,
        isConfirming,
        isSuccess,
        isSaved: saved,
        error,
        publishedURI,
        sendingCall,
    };
}

/**
 * Field-by-field merge: the patch overrides the existing profile,
 * but `undefined` in the patch means "leave the existing value
 * alone". Use `null` (not currently allowed by the type but worth
 * noting) if a future contract allows explicit clearing.
 *
 * Required fields (`name`, `slug`) fall back to the existing
 * values if the patch leaves them undefined — the form should
 * always provide them, but the merge guards against accidentally
 * blanking the on-chain identity.
 */
function mergeProfile(
    existing: MemberProfileMetadata,
    patch: MemberProfilePatch,
    clear: Array<keyof MemberProfileMetadata> = [],
): MemberProfileMetadata {
    const merged = {
        ...existing,
        ...Object.fromEntries(
            Object.entries(patch).filter(([, v]) => v !== undefined),
        ),
        // Preserve the wallet stamp — the patch never touches subjectAddress.
        subjectAddress: existing.subjectAddress,
    } as MemberProfileMetadata;

    // Strip explicitly-cleared fields. `subjectAddress` is non-clearable
    // (it's the on-chain identity); silently drop attempts to clear it.
    for (const key of clear) {
        if (key === "subjectAddress") continue;
        if (key === "name") continue; // required field, can't be cleared
        delete (merged as unknown as Record<string, unknown>)[key];
    }

    return merged;
}
