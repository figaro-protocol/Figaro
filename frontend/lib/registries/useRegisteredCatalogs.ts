/**
 * lib/registries/useRegisteredCatalogs.ts
 *
 * Hook that discovers every member with a live stake from MembersRegistry
 * events (via the indexer), fetches their catalogs from IPFS, and
 * projects them to the `MemberCatalog` UI type for the discovery module.
 * A member lists whether its profile has a seller side, a buyer side or
 * both. Plural-of-wallets — each wallet has at most one catalog.
 *
 * The result is a `NetworkRead<MemberCatalog[]>`: `present([])` only when
 * the registry really holds no catalog; a failed registry read, a failed
 * catalog read, or a failed cross-check against the list of keys (process
 * design kind) is `failed`, and no registry configured is `absent` — the
 * caller shows no member for either, never "no members".
 */
"use client";

import { useEffect } from "react";
import type { MemberCatalog } from "@/lib/registries/types";
import {
    DEFAULT_DISCOVERY_SERVICE,
    type DiscoveryService,
} from "@/lib/registries/discoveryService";
import { usePublishedCheckedRead } from "@/lib/registries/usePublishedCheckedRead";
import { useRefetchGeneration } from "@/lib/shared/useRefetchGeneration";
import type { NetworkRead } from "@/lib/shared/networkRead";

export interface UseRegisteredCatalogsOptions {
    service?: DiscoveryService;
    /** The caller acts on the list (checkout's choice of a member), and a
     *  disagreement with a second reading never fails the read
     *  (`HistoryReadOptions`). */
    ownAct?: boolean;
}

export function useRegisteredCatalogs(
    options: UseRegisteredCatalogsOptions = {},
): { read: NetworkRead<MemberCatalog[]> } {
    const service = options.service ?? DEFAULT_DISCOVERY_SERVICE;
    // Re-read generation — bumped when the tab regains focus so a long-open
    // discovery surface refreshes from the chain instead of going stale.
    const { generation, refetch: bump } = useRefetchGeneration();
    // Each member's claimed bindings are checked against the list of keys
    // under the process design kind, as useMemberListings checks them.
    const read = usePublishedCheckedRead(
        "useRegisteredCatalogs",
        service.isRegistryConfigured(),
        async (chainId, publishedHashes, history) => (await service.listCatalogs(chainId, publishedHashes, history)).catalogs,
        [service, generation],
        { ownAct: options.ownAct },
    );

    // A long-open tab's catalog goes stale as members register/de-surface.
    // Refresh on focus (returning to the tab) and on tab re-visibility.
    useEffect(() => {
        if (typeof window === "undefined") return;
        const onVisible = () => {
            if (document.visibilityState === "visible") bump();
        };
        window.addEventListener("focus", bump);
        document.addEventListener("visibilitychange", onVisible);
        return () => {
            window.removeEventListener("focus", bump);
            document.removeEventListener("visibilitychange", onVisible);
        };
    }, [bump]);

    return { read };
}
