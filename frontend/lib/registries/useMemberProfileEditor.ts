/**
 * lib/registries/useMemberProfileEditor.ts
 *
 * Shared scaffold for the `/members/edit/*` surfaces. Each of those
 * re-uses a wizard Onboarding*Form to edit one slice of the wallet's
 * on-chain profile, and they all share the same lifecycle:
 *
 *   1. Fetch the wallet's current on-chain metadataURI (from the
 *      indexer's event-derived state) and the profile JSON behind
 *      it (from IPFS).
 *   2. Seed `useOnboardingState` with the fetched fields (the
 *      caller's `seed`) so the shared form hydrates pre-populated.
 *   3. The caller renders the form with an `onSave` that calls
 *      `useUpdateMemberProfile.save(...)` — pin merged JSON,
 *      dispatch `updateProfile`.
 *   4. Once the save has completed whole (the update confirmed and the
 *      superseded files unpinned), redirect back to `/members/manage`.
 *      A refused unpin keeps the member here with the refusal shown.
 *
 * A wallet the registry has never seen is redirected to `/members/manage`
 * (mirrors the redirect-on-miss pattern at `/members` itself). A wallet
 * that is not connected is NOT redirected: the wallet is a signer, not a
 * login, and a wallet may connect after the page mounts (the injected
 * devnet wallet does; a person's does when they open it) — the gate waits
 * for it instead. The hook owns the redirect discipline and the pre-form
 * gate ladder (`gate`, rendered by `MemberEditGate`); the caller owns
 * seeding, `handleSave`, and the form JSX.
 */
"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useAccount } from "wagmi";
import { useMounted } from "@/lib/shared/useMounted";
import { useMemberProfile } from "@/lib/registries/useMembersRegistry";
import {
    useOnboardingState,
    type UseOnboardingStateResult,
} from "@/lib/registries/onboardingState";
import {
    useUpdateMemberProfile,
    type UseUpdateMemberProfileResult,
} from "@/lib/registries/useUpdateMemberProfile";
import { useMemberProfileDocument } from "@/lib/registries/useMemberProfileDocument";
import { useDepsChanged } from "@/lib/shared/useDepsChanged";
import type { MemberProfileMetadata } from "@/lib/registries/memberProfileMetadata";

/** What `MemberEditGate` renders while the editor isn't ready: a wait while
 *  a read is in flight; the line that says the network could not be read when
 *  a read the form depends on failed; nothing at all when the registry had
 *  nothing to read. No form renders in either of the last two
 *  (a blind save would clobber what the
 *  read would have shown). */
export type MemberEditGateState =
    | { kind: "waiting"; message: string }
    | { kind: "failed" }
    | { kind: "absent" };

export interface UseMemberProfileEditorOptions {
    /**
     * Seed the wizard's localStorage-backed state with the fetched
     * profile so the shared form hydrates pre-populated. Runs exactly
     * once, after the profile is fetched, `useOnboardingState` reports
     * `loaded` (the form's hydration gate is honored), and any
     * `extraFetch` has completed.
     */
    seed: (
        profile: MemberProfileMetadata,
        update: UseOnboardingStateResult["update"],
    ) => void;
    /**
     * Extra in-flight state (e.g. a catalog pin) that must also hold
     * off the redirect guard and be reflected in `saveInFlight`.
     */
    extraSaveInFlight?: boolean;
    /**
     * An extra fetch the caller performs before seeding can run (e.g.
     * the catalog JSON behind `profile.catalogURI`). While
     * `pending`, the gate shows `message` and seeding waits.
     */
    extraFetch?: { pending: boolean; message: string };
}

export interface UseMemberProfileEditorResult {
    address: `0x${string}` | undefined;
    /** The fetched on-chain profile JSON; null until fetched. */
    existingProfile: MemberProfileMetadata | null;
    /** The shared write path (merge → validate → pin → updateProfile). */
    updater: UseUpdateMemberProfileResult;
    /** True while any part of a save is in flight (pin, tx, extra). */
    saveInFlight: boolean;
    /** `updater.error` rendered for the form's `externalError` prop. */
    externalError: string | null;
    /** Report a caller-owned read (e.g. the catalog) that came back with
     *  nothing usable: the gate is then `absent` and the form never renders. */
    markReadAbsent: () => void;
    /** Report a failed caller-owned read (e.g. the catalog): the gate is
     *  then `failed` and the form never renders. */
    markReadFailed: () => void;
    /** Non-null while the form must not render; give it to `MemberEditGate`. */
    gate: MemberEditGateState | null;
}

export function useMemberProfileEditor(
    options: UseMemberProfileEditorOptions,
): UseMemberProfileEditorResult {
    const {
        seed,
        extraSaveInFlight = false,
        extraFetch,
    } = options;

    const router = useRouter();
    const mounted = useMounted();
    const { address, isConnected } = useAccount();
    const { read: registration } = useMemberProfile(address);
    const metadataURI = registration.status === "present" && registration.value.registered
        ? registration.value.metadataURI
        : null;
    const { update, loaded } = useOnboardingState(address);

    const [existingProfile, setExistingProfile] = useState<MemberProfileMetadata | null>(null);
    // A document the form depends on (the profile, or a caller's such as the
    // catalog) that came back with nothing usable (`absent`) or whose read
    // threw (`failed`).
    const [documentUnread, setDocumentUnread] = useState<"absent" | "failed" | null>(null);
    const [seeded, setSeeded] = useState(false);

    const updater = useUpdateMemberProfile(existingProfile, metadataURI);
    const saveInFlight = updater.isPending || updater.isConfirming || extraSaveInFlight;

    // Redirect unregistered wallets to onboarding — but only for a wallet
    // that is CONNECTED and only on the chain's ANSWER that it is not
    // registered: a pending read (still hydrating), a failed one and an
    // absent one never redirect. A wallet
    // that has not connected yet is never sent away — it may connect a
    // moment after mount, and the gate below waits for it. And never
    // navigate away mid-save — the redirect unmounts the form and kills the
    // in-flight pin/tx.
    useEffect(() => {
        if (!mounted || saveInFlight) return;
        if (!isConnected || !address) return;
        if (registration.status === "present" && !registration.value.registered) {
            router.replace("/members/manage");
        }
    }, [mounted, saveInFlight, isConnected, address, registration, router]);

    // The on-chain profile JSON, through the one profile document read. Its
    // answer is copied into this form's own state on the render it arrives
    // in, and kept: a save changes `metadataURI`, and the form must not go
    // back to waiting while that save finishes.
    const profileDocument = useMemberProfileDocument(metadataURI);
    if (useDepsChanged([profileDocument])) {
        if (profileDocument.status === "present") setExistingProfile(profileDocument.value);
        else if (profileDocument.status === "absent") setDocumentUnread((was) => was ?? "absent");
        else if (profileDocument.status === "failed") setDocumentUnread("failed");
    }

    // Seed the wizard state once everything the caller's form reads is
    // fetched. The `seeded` flag makes the seed run exactly once even
    // though the caller's `seed` closure is a fresh identity per render.
    const extraFetchPending = extraFetch?.pending ?? false;
    useEffect(() => {
        if (seeded) return;
        if (!loaded) return;
        if (!existingProfile) return;
        if (extraFetchPending) return;
        seed(existingProfile, update);
        setSeeded(true);
    }, [seeded, loaded, existingProfile, extraFetchPending, seed, update]);

    // Redirect back to /members/manage once the save has completed whole —
    // the update confirmed AND the superseded files unpinned. On a refused
    // unpin `isSaved` stays false, so the member stays on this page where
    // `externalError` shows the refusal (the update itself stands). No refetch
    // here: `useMemberProfile` is per-call-site local state, so refetching
    // this component's instance can't refresh /members/manage (which has its
    // own) — and the synchronous re-render + re-fetch it kicked raced the
    // router.push navigation. /members/manage reads fresh on mount regardless.
    useEffect(() => {
        if (updater.isSaved) {
            router.push("/members/manage");
        }
    }, [updater.isSaved, router]);

    const markReadAbsent = useCallback(() => {
        setDocumentUnread((was) => was ?? "absent");
    }, []);
    const markReadFailed = useCallback(() => {
        setDocumentUnread("failed");
    }, []);

    let gate: MemberEditGateState | null = null;
    if (!mounted) {
        gate = { kind: "waiting", message: "Loading…" };
    } else if (!isConnected) {
        gate = { kind: "waiting", message: "Connect your wallet to edit." };
    } else if (registration.status === "failed" || documentUnread === "failed") {
        // A read the form depends on failed: the line that says so, no form.
        gate = { kind: "failed" };
    } else if (registration.status === "absent" || documentUnread === "absent" || (registration.status === "present" && !registration.value.registered)) {
        // The read answered (nothing to read or nothing usable, or "not registered", which redirects): no wait line.
        gate = { kind: "absent" };
    } else if (!metadataURI) {
        gate = { kind: "waiting", message: "Reading registry…" };
    } else if (!existingProfile) {
        gate = { kind: "waiting", message: "Fetching profile from IPFS…" };
    } else if (extraFetch?.pending) {
        gate = { kind: "waiting", message: extraFetch.message };
    } else if (!seeded) {
        gate = { kind: "waiting", message: "Setting up editor…" };
    }

    return {
        address,
        existingProfile,
        updater,
        saveInFlight,
        externalError: updater.error
            ? (updater.error.message ?? String(updater.error))
            : null,
        markReadAbsent,
        markReadFailed,
        gate,
    };
}
