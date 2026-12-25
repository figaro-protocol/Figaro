/**
 * lib/registries/useRegisteredCatalogs.ts
 *
 * The members as `MemberCatalog`s, for `/s`, the checkout's seller picker and
 * the sign page: a projection of the one member read (`useRegisteredMembers`,
 * with each profile's catalog). It reads nothing itself. A member lists
 * whether its profile has a seller side, a buyer side or both. Its claimed
 * process designs are narrowed to the ones the list of keys holds under the
 * process design kind (`projectCheckedMembers`), and an order is offered to a
 * member only under one of those (`bindsProcessDesign`).
 *
 * A member whose profile or catalog no gateway answered with is left out on
 * its own, never listed with no items in place of the ones that could not be
 * read. A profile that names no catalog lists the member with no items.
 */
"use client";

import { useMemo } from "react";
import type { MemberCatalog } from "@/lib/registries/types";
import type { MemberProfileMetadata } from "@/lib/registries/memberProfileMetadata";
import type { MemberCatalogMetadata } from "@/lib/registries/memberCatalogMetadata";
import { projectCheckedMembers, useRegisteredMembers, type ProfiledMemberRow } from "@/lib/registries/useRegisteredMembers";
import { usePublishedProcessDesigns } from "@/lib/registries/useProcessDesignRegistry";
import { resolveMemberDocumentUri } from "@/lib/shared/ipfsService";
import { PENDING, type NetworkRead } from "@/lib/shared/networkRead";

function profileToCatalog(
    profile: MemberProfileMetadata,
    address: string,
    catalog: MemberCatalogMetadata | null,
): MemberCatalog {
    return {
        name: profile.name,
        address: profile.subjectAddress ?? address,
        description: profile.description ?? "",
        specialty: profile.specialty ?? "",
        // A logo only when the member declared one IPFS resolves: an http(s)
        // logo is a server the reader cannot verify, so it reads as absent.
        image: profile.branding?.logoURI && resolveMemberDocumentUri(profile.branding.logoURI)
            ? profile.branding.logoURI
            : undefined,
        geohash: profile.location?.geohash,
        addressText: profile.location?.addressText,
        items: catalog?.items ?? [],
        acceptedTokens: profile.acceptedTokens,
        defaultTokenAddress: profile.defaultTokenAddress,
        profileClauseValues: profile.profileClauseValues,
        agentServices: profile.services,
        processDesignBindings: profile.processDesignBindings,
        unitSystem: catalog?.unitSystem,
    };
}

function catalogOf(row: ProfiledMemberRow, publishedHashes: ReadonlySet<string>): MemberCatalog | null {
    if (row.catalog.status !== "present") return null;
    const processDesignBindings = row.profile.processDesignBindings
        ?.filter((b) => publishedHashes.has(b.processDesignHash.toLowerCase()));
    return profileToCatalog({ ...row.profile, processDesignBindings }, row.address.toLowerCase(), row.catalog.value);
}

export function useRegisteredCatalogs(options: { ownAct?: boolean } = {}): { read: NetworkRead<MemberCatalog[]> } {
    const ownAct = options.ownAct === true;
    const { read: members } = useRegisteredMembers({ catalogs: true, ownAct });
    const { read: published } = usePublishedProcessDesigns(undefined, { ownAct });
    const read = useMemo((): NetworkRead<MemberCatalog[]> => {
        // A member whose catalog's first read is in flight holds the list, as
        // its profile's does.
        if (members.status === "present" && members.value.some((r) => r.profile && r.catalog.status === "pending")) {
            return PENDING;
        }
        return projectCheckedMembers(members, published, catalogOf);
    }, [members, published]);
    return { read };
}
