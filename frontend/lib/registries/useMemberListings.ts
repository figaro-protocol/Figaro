/**
 * lib/registries/useMemberListings.ts
 *
 * The `/discover` listings: a projection of the one member read
 * (`useRegisteredMembers`) into the generic `Listing` shape `MemberDiscovery`
 * renders. It reads nothing itself. The live stake is the one condition for a
 * member to list: a profile with a seller side, a buyer side or both lists
 * alike. The seller side's claimed process designs are checked against the
 * list of keys (process design kind), and only the ones it holds render; a
 * member left with none still lists (`projectCheckedMembers`). A member whose
 * profile could not be read is not listed.
 */
"use client";

import { useMemo } from "react";
import { profileToListing, type Listing } from "@/lib/registries/memberListing";
import { projectCheckedMembers, useRegisteredMembers, type ProfiledMemberRow } from "@/lib/registries/useRegisteredMembers";
import { usePublishedProcessDesigns } from "@/lib/registries/useProcessDesignRegistry";
import type { NetworkRead } from "@/lib/shared/networkRead";

const listingOf = (row: ProfiledMemberRow): Listing => profileToListing(row.profile, row.address.toLowerCase());

export function useMemberListings(): { read: NetworkRead<Listing[]> } {
    const { read: members } = useRegisteredMembers();
    const { read: published } = usePublishedProcessDesigns(undefined);
    const read = useMemo(() => projectCheckedMembers(members, published, listingOf), [members, published]);
    return { read };
}
