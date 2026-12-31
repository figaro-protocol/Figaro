"use client";

/**
 * useKnownListings — the member listings a page names wallets from
 * (`displayNameForAddress`). Names come only from listings the registry
 * returned: until the read answers, or when it fails, the list is empty and
 * names no one, and the address itself is shown.
 */
import { useMemo } from "react";
import type { Listing } from "@/lib/registries/memberListing";
import { useMemberListings } from "@/lib/registries/useMemberListings";
import { presentValue } from "@/lib/shared/networkRead";

export function useKnownListings(): Listing[] {
    const { read } = useMemberListings();
    return useMemo(() => presentValue(read) ?? [], [read]);
}
