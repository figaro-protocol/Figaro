/**
 * lib/registries/useMemberListings.ts
 *
 * Discover-side counterpart to `useRegisteredCatalogs`. Reads the members
 * with a live stake in the on-chain `MembersRegistry` (via event logs),
 * fetches each member's profile JSON from IPFS, and projects it into the
 * generic `Listing` shape consumed by `MemberDiscovery`. The live stake is
 * the one condition for a member to list: a profile with a seller side, a
 * buyer side or both lists alike. The seller side's claimed process designs
 * are checked against the list of keys (process design kind), and only the
 * ones it holds render; a member left with none still lists. The listings
 * are a `NetworkRead`: `present([])` when no member is registered (the
 * consumer renders its plain empty state); `failed` when the MembersRegistry
 * read, or the list of keys read the bindings are checked against, failed,
 * and `absent` when no registry is configured — the consumer shows no member
 * for either.
 */
"use client";

import {
    profileToListing,
    type Listing,
} from "@/lib/registries/memberListing";
import { getActiveMembers } from "@/lib/registries/membersRegistryIndexer";
import { fetchMemberProfile } from "@/lib/registries/profileFetcher";
import { REGISTRY_CONTRACTS } from "@/lib/registries/contracts";
import { usePublishedCheckedRead } from "@/lib/registries/usePublishedCheckedRead";
import type { NetworkRead } from "@/lib/shared/networkRead";

function isRegistryConfigured(): boolean {
    return !!REGISTRY_CONTRACTS.membersRegistry
        && REGISTRY_CONTRACTS.membersRegistry.length === 42;
}

async function fetchProfileAsListing(
    address: string,
    metadataURI: string,
    publishedHashes: Set<string>,
): Promise<Listing | null> {
    const profile = await fetchMemberProfile(metadataURI);
    if (!profile) return null;
    const listing = profileToListing(profile, address);
    // Cross-check the profile's CLAIMED bindings against the list of keys
    // (process design kind): the registry is the authority, the profile an
    // assertion. Only the bindings it holds render. The member lists either
    // way: its live stake is what surfaces it.
    const anchored = listing.bindings.filter((b) => publishedHashes.has(b.assemblyHash.toLowerCase()));
    return { ...listing, bindings: anchored };
}

async function listFromRegistry(
    chainId: number,
    publishedHashes: Set<string>,
): Promise<Listing[]> {
    const members = await getActiveMembers(chainId);
    if (members.length === 0) return [];
    // A member whose profile no gateway answered with is left out on its own:
    // any wallet can register a document no gateway serves, so one member
    // never fails the list. A failed read of the members registry rejects.
    const results = await Promise.all(
        members.map((op) => fetchProfileAsListing(op.address, op.metadataURI, publishedHashes).catch(() => null)),
    );
    return results.filter((l): l is Listing => l !== null);
}

export function useMemberListings(): { read: NetworkRead<Listing[]> } {
    // The profile bindings are cross-checked against the list of keys under
    // the process design kind: a failed read of it never strips every
    // binding into "binds nothing".
    const read = usePublishedCheckedRead(
        "useMemberListings",
        isRegistryConfigured(),
        listFromRegistry,
        [],
    );
    return { read };
}
