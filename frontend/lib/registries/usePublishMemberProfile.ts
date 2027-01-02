"use client";

/**
 * usePublishMemberProfile — atomic publish flow for the member
 * wizard's final step. Mirrors `usePublishProcessDesign` in shape:
 *
 *   1. Read the wallet's registration status (`registered(wallet)`) ON
 *      DEMAND (NOT via a React hook whose `data` may still be undefined when
 *      the wizard's submit fires — the exact race that made the wizard call
 *      `register` on an already-registered wallet → `AlreadyRegistered`
 *      revert → a stuck receipt that never renders), and a registered
 *      member's published profile.
 *   2. Pin the catalog document to IPFS when the member lists items
 *      (content-addressed: the same items always pin to the same URI, so a
 *      retry costs nothing and a changed item always yields a new one). A
 *      member need not sell anything: with no item, no catalog is pinned.
 *   3. For a wallet already registered, replace the profile through the edit
 *      pages' path (`replaceMemberProfile`): merge over the published
 *      profile, pin, `updateProfile`, unpin what it replaces.
 *   4. For a first registration, build the profile document with the catalog
 *      URI embedded when one was pinned, pin it, read the on-chain
 *      `registrationDeposit`, and `register`.
 *   5. Simulate the registry call BEFORE opening the wallet, so a
 *      wrong-deposit / unauthorized revert surfaces as a typed error instead
 *      of a silent on-chain failure post-submission.
 *   6. Submit, with `chainId: activeChain.id`.
 *   7. Explicitly wait for the receipt + verify status === "success".
 *
 *   Steps 5–7 are the shared `simulateWriteVerify`; a revert is reported by
 *   the registry's error name (`membersRegistryRevertMessage`).
 *
 * Replaces the inline publish flow in `OnboardingReview` that read
 * the deposit from `useRegistrationDeposit()` (could be undefined →
 * `?? 0n` → on-chain revert), skipped simulation, and only relied on
 * `useWaitForTransactionReceipt`'s `isSuccess` without inspecting the
 * receipt status itself. The register-vs-update BRANCH is likewise read
 * on-demand from the chain, not passed in from a React query, for the
 * same undefined-when-submit-fires reason.
 */

import { useState } from "react";
import { useChainId, usePublicClient } from "wagmi";
import { requirePresent, simulateWriteVerify, type ContractCall } from "@/lib/shared/contractWrite";
import { useTrackedWrite } from "@/lib/shared/useTrackedWrite";
import { membersRegistryCall } from "@/lib/registries/useMembersRegistry";
import { getMemberMetadataURI } from "@/lib/registries/membersRegistryIndexer";
import { fetchMemberProfile } from "@/lib/registries/profileFetcher";
import { replaceMemberProfile } from "@/lib/registries/useUpdateMemberProfile";
import { MEMBERS_REGISTRY_NAME, NO_STAKE_CLIENT, readRegistrationDeposit } from "@/lib/registries/registrationDeposit";
import { DEFAULT_IPFS_SERVICE } from "@/lib/shared/ipfsService";
import { publishMemberCatalog } from "@/lib/registries/catalogPublisher";
import { MEMBERS_REGISTRY_ABI, getMembersRegistry } from "@/lib/registries/contracts";
import type { Abi } from "viem";
import {
    assertPublicClauseValues,
    parseMemberProfileDocument,
    type MemberProfileMetadata,
    type CatalogItemMetadata,
    type MemberCatalogMetadata,
    type UnitSystem,
} from "@figaro-protocol/sdk";
import { specSource } from "@/lib/shared/clauseSpecSource";
import { DEFAULT_CATALOG_VERSION } from "@/lib/registries/defaultCatalogVersion";

export interface PublishMemberInput {
    /** Profile fields collected by the wizard, MINUS the catalogURI
     *  (which the hook fills in after pinning the catalog). */
    profileMetadata: Omit<MemberProfileMetadata, "catalogURI">;
    /** Catalog items to pin. Empty for a member that sells nothing: no
     *  catalog is pinned and the profile links none. */
    items: CatalogItemMetadata[];
    /** The member's preferred unit system; goes onto the catalog doc. */
    unitSystem?: UnitSystem;
    /** Subject wallet — used as the catalog's `subjectAddress`. */
    wallet: `0x${string}`;
}

export interface PublishMemberOutcome {
    hash: `0x${string}`;
    profileURI: string;
    /** The pinned catalog's URI; absent when the member lists no item. */
    catalogURI?: string;
}

/** The refusal to replace a published profile that cannot be read. */
const PUBLISHED_PROFILE_UNREAD =
    "Your published profile could not be read, so nothing was published: replacing it unread would drop what it holds and this wizard does not ask for, such as your sealing key. Try again once it can be read.";

/** A registered member's published profile and its address. Rejects when
 *  either cannot be read, or the document is no profile this site takes. */
async function readPublishedProfile(chainId: number, member: `0x${string}`): Promise<{ uri: string; profile: MemberProfileMetadata }> {
    let cause: unknown;
    try {
        const uri = await getMemberMetadataURI(chainId, member);
        const profile = uri ? await fetchMemberProfile(uri) : null;
        if (uri && profile) return { uri, profile };
    } catch (err) {
        cause = err;
    }
    throw Object.assign(new Error(PUBLISHED_PROFILE_UNREAD), { cause });
}

export function usePublishMemberProfile() {
    const publicClient = usePublicClient();
    const chainId = useChainId();
    const { writeContractAsync, status } = useTrackedWrite();
    // The `register` or `updateProfile` call `publish` is sending, from the
    // moment the pin gives it its URI until the send ends; null otherwise.
    // Its gas cost is shown while the wallet asks (`GasCostLine`).
    const [sendingCall, setSendingCall] = useState<ContractCall | null>(null);

    async function publish(input: PublishMemberInput): Promise<PublishMemberOutcome> {
        const registry = requirePresent(getMembersRegistry(), "MembersRegistry address not configured (NEXT_PUBLIC_MEMBERS_REGISTRY).");
        const client = requirePresent(publicClient, NO_STAKE_CLIENT);
        // The profile is pinned in public: refuse, before any pin, a value
        // of a private field or of a clause whose spec cannot be read. The
        // catalog's own items are checked where it is pinned
        // (`publishMemberCatalog`).
        assertPublicClauseValues(input.profileMetadata.profileClauseValues ?? {}, specSource(), "the member profile");
        // (a) Read the registration status ON DEMAND, and a registered
        //     member's published profile with it. A React query
        //     (`useMemberProfile`) can be undefined when the wizard's submit
        //     fires: trusting a stale `false` would call `register` on an
        //     already-registered wallet and revert `AlreadyRegistered`.
        const alreadyRegistered = (await client.readContract({
            address: registry,
            abi: MEMBERS_REGISTRY_ABI,
            functionName: "registered",
            args: [input.wallet],
        })) as boolean;
        const published = alreadyRegistered ? await readPublishedProfile(chainId, input.wallet) : null;

        // (b) Pin the catalog document from the items in hand, none for a
        //     member that lists no item.
        let catalogURI: string | undefined;
        if (input.items.length > 0) {
            const catalog: MemberCatalogMetadata = {
                subjectAddress: input.wallet,
                items: input.items,
                version: DEFAULT_CATALOG_VERSION,
                unitSystem: input.unitSystem,
            };
            catalogURI = (await publishMemberCatalog(catalog)).uri;
        }

        // Simulate → write → verify (`simulateWriteVerify`, the one write
        // sequence): a mined-but-reverted tx must surface, not flow on as
        // success, since `writeContractAsync` only confirms broadcast.
        const send = async (call: ContractCall): Promise<`0x${string}`> => {
            setSendingCall(call);
            try {
                return await simulateWriteVerify({ client, writeContractAsync, ...call, failureMessage: "The profile was not published." });
            } finally {
                setSendingCall(null);
            }
        };

        // (c) A registered member replaces its profile the way the edit pages
        //     do (`replaceMemberProfile`). The draft names every field the
        //     wizard asks for: one it leaves empty is cleared, and one it does
        //     not name (the sealing key) keeps its published value.
        if (published) {
            const patch: Partial<MemberProfileMetadata> = { ...input.profileMetadata, catalogURI };
            const { uri, sent } = await replaceMemberProfile({
                existingProfile: published.profile,
                priorProfileUri: published.uri,
                patch,
                clear: (Object.keys(patch) as (keyof MemberProfileMetadata)[]).filter((field) => patch[field] === undefined),
                updateProfile: (profileURI) => send(membersRegistryCall(registry, input.wallet, "updateProfile", [profileURI], undefined)),
            });
            return { hash: sent, profileURI: uri, catalogURI };
        }

        // (d) A first registration: build, validate and pin the profile, the
        //     catalogURI embedded when a catalog was pinned, then `register`
        //     with the stake the chain names now.
        const profile: MemberProfileMetadata = {
            ...input.profileMetadata,
            ...(catalogURI !== undefined && { catalogURI }),
        };
        parseMemberProfileDocument(profile, "onboarding-publish");
        const { uri: profileURI } = await DEFAULT_IPFS_SERVICE.publishJSON(profile as unknown as Record<string, unknown>);
        const deposit = await readRegistrationDeposit(client, registry, MEMBERS_REGISTRY_ABI as Abi, MEMBERS_REGISTRY_NAME);
        const hash = await send(membersRegistryCall(registry, input.wallet, "register", [profileURI], deposit));
        return { hash, profileURI, catalogURI };
    }

    return { publish, sendingCall, ...status };
}
