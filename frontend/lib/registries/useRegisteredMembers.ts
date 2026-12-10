"use client";

/**
 * The one reader of the member list: every member the members registry
 * holds, read WALLETLESSLY through the shared registry scan
 * (`createRegistryEventScan`), as the list of keys' families are read.
 *
 * The scan reads three streams of `MembersRegistry`: `MemberRegistered`,
 * `MemberProfileUpdated` and `MemberWithdrawalRequested`. The SDK parses them
 * and folds them (`parseMembersRegistryLogs`, `reconstructDiscovery`): the
 * latest lifecycle event of an address wins, and a withdrawal REQUEST ends
 * the live stake, as `requestWithdrawal` clears it in the contract. Surfacing
 * derives from the live stake alone: a member whose withdrawal was requested
 * is dropped, unless the caller asks for the withdrawn set (`includeWithdrawn`,
 * the registry explorer's archival view).
 *
 * Each member's pinned profile, and on request the catalog it names, is read
 * lazily, one member at a time, so one slow gateway never blocks the list.
 * A document no gateway has served yet is read again on `contentRetryDelayMs`'s
 * schedule, so the member names itself without a reload. A member whose
 * profile could not be read is listed with `profile: null`, and every
 * projection leaves it out.
 *
 * The projections derive from this read: the `/discover` listings
 * (`useMemberListings`), the catalogs of `/s` and of the checkout's seller
 * picker (`useRegisteredCatalogs`), and the registry counts
 * (`RegistryCountLink`). The list re-reads when the tab regains focus.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import type { Log } from "viem";
import { parseMembersRegistryLogs, reconstructDiscovery } from "@figaro-protocol/sdk";
import { MEMBERS_REGISTRY_ABI, getMembersRegistry } from "@/lib/registries/contracts";
import { createRegistryEventScan, useDesurfaced } from "@/lib/registries/registryEventScan";
import { fetchMemberProfile } from "@/lib/registries/profileFetcher";
import { fetchMemberCatalog } from "@/lib/registries/catalogFetcher";
import { scheduleContentRetry } from "@/lib/shared/ipfsService";
import { ABSENT, FAILED, PENDING, mapRead, present, unreadOf, type NetworkRead } from "@/lib/shared/networkRead";
import type { MemberProfileMetadata } from "@/lib/registries/memberProfileMetadata";
import type { MemberCatalogMetadata } from "@/lib/registries/memberCatalogMetadata";

/** One registration the members registry holds, as its events fold it. */
interface MemberRegistration {
    address: `0x${string}`;
    /** The live profile pointer (a profile update moves it), or the latest
     *  registration's pointer once the stake is withdrawn. */
    metadataURI: string;
    /** The block of the member's LATEST registration event. */
    blockNumber: bigint;
    stakeWithdrawn: boolean;
}

export interface RegisteredMemberRow extends MemberRegistration {
    /** The pinned profile, once read; null while its first read is in flight,
     *  or when no gateway has served a document that parses as a profile. */
    profile: MemberProfileMetadata | null;
    /** True while the first read of the profile is in flight. */
    profilePending: boolean;
    /** The catalog the profile names (`catalogURI`): `present(null)` when the
     *  profile names none or the network holds no such document; `failed`
     *  while no gateway has answered with it; `absent` when the caller did not
     *  ask for catalogs. */
    catalog: NetworkRead<MemberCatalogMetadata | null>;
}

/** Fold the members registry's streams into one row per address that ever
 *  registered. The SDK's fold decides liveness and the live profile pointer;
 *  the block is the address's latest `MemberRegistered`. */
function membersFromLogs(registeredLogs: Log[], withdrawnLogs: Log[]): MemberRegistration[] {
    const registered = parseMembersRegistryLogs(registeredLogs).registered;
    const withdrawn = parseMembersRegistryLogs(withdrawnLogs).withdrawn;
    const graph = reconstructDiscovery({
        clauseRegistered: [],
        clauseWithdrawn: [],
        memberRegistered: registered,
        memberWithdrawn: withdrawn,
        assemblyRegistered: [],
        assemblyWithdrawn: [],
        agreementRegistered: [],
        agreementWithdrawn: [],
    });
    const liveUri = new Map(graph.getMembers().map((m) => [m.member.toLowerCase(), m.metadataURI]));
    const latest = new Map<string, { address: `0x${string}`; metadataURI: string; blockNumber: number; logIndex: number }>();
    for (const r of registered) {
        if (r.updated) continue;
        const key = r.member.toLowerCase();
        const prev = latest.get(key);
        if (!prev || r.blockNumber > prev.blockNumber || (r.blockNumber === prev.blockNumber && r.logIndex > prev.logIndex)) {
            latest.set(key, { address: r.member, metadataURI: r.metadataURI, blockNumber: r.blockNumber, logIndex: r.logIndex });
        }
    }
    return Array.from(latest.entries()).map(([key, r]) => ({
        address: r.address,
        metadataURI: liveUri.get(key) ?? r.metadataURI,
        blockNumber: BigInt(r.blockNumber),
        stakeWithdrawn: !liveUri.has(key),
    }));
}

const useMembersRegistryScan = createRegistryEventScan<MemberRegistration>({
    getRegistry: getMembersRegistry,
    abi: MEMBERS_REGISTRY_ABI,
    registeredEventName: "MemberRegistered",
    updatedEventName: "MemberProfileUpdated",
    // The DE-SURFACING event, never `MemberWithdrawn`: the request ends the
    // live stake at once, and the claim can land a cooldown later.
    withdrawnEventName: "MemberWithdrawalRequested",
    label: "useRegisteredMembers",
    toRows: (registeredLogs, withdrawnLogs) => membersFromLogs(registeredLogs, withdrawnLogs),
});

type DocumentReads<T> = Readonly<Record<string, NetworkRead<T | null>>>;

/** Read each URI once, lazily, and again on the content-retry schedule while
 *  the read failed (`retryAbsent`: also while the network held no such
 *  document). The reads live as long as the component. */
function useDocumentReads<T>(
    uris: readonly string[],
    fetchDocument: (uri: string) => Promise<T | null>,
    retryAbsent: boolean,
): DocumentReads<T> {
    const [reads, setReads] = useState<DocumentReads<T>>({});
    const started = useRef(new Set<string>());
    const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
    const mounted = useRef(true);

    useEffect(() => {
        mounted.current = true;
        const pending = timers.current;
        return () => {
            mounted.current = false;
            for (const timer of pending) clearTimeout(timer);
            pending.clear();
        };
    }, []);

    useEffect(() => {
        const read = (uri: string, attempt: number) => {
            void fetchDocument(uri).then(
                (doc) => {
                    if (!mounted.current) return;
                    if (doc === null && retryAbsent) {
                        setReads((prev) => ({ ...prev, [uri]: present(null) }));
                        scheduleContentRetry(timers.current, attempt, () => read(uri, attempt + 1));
                        return;
                    }
                    setReads((prev) => ({ ...prev, [uri]: present(doc) }));
                },
                () => {
                    if (!mounted.current) return;
                    setReads((prev) => ({ ...prev, [uri]: FAILED }));
                    scheduleContentRetry(timers.current, attempt, () => read(uri, attempt + 1));
                },
            );
        };
        for (const uri of uris) {
            if (started.current.has(uri)) continue;
            started.current.add(uri);
            read(uri, 0);
        }
    }, [uris, fetchDocument, retryAbsent]);

    return reads;
}

const NO_URIS: readonly string[] = [];

interface UseRegisteredMembersOptions {
    /** Keep the members whose stake was withdrawn, flagged: the registry
     *  explorer's archival view. Every other reader leaves them out. */
    includeWithdrawn?: boolean;
    /** The caller acts on the list (the checkout's choice of a member): a
     *  disagreement with a second reading never fails the read
     *  (`HistoryReadOptions`). */
    ownAct?: boolean;
    /** Also read the catalog each profile names (`catalogURI`). */
    catalogs?: boolean;
}

/** Every registered member as a `NetworkRead`: `failed` when the registry
 *  read failed, `absent` when no registry is configured, never `[]`. */
export function useRegisteredMembers(options: UseRegisteredMembersOptions = {}): {
    read: NetworkRead<RegisteredMemberRow[]>;
    refetch: () => void;
} {
    const { includeWithdrawn = false, ownAct = false, catalogs = false } = options;
    const scan = useDesurfaced(useMembersRegistryScan({ ownAct }), undefined, { includeWithdrawn });

    const profileUris = useMemo(
        () => (scan.read.status === "present" ? scan.read.value.map((r) => r.metadataURI).filter(Boolean) : NO_URIS),
        [scan.read],
    );
    // A profile the network does not hold yet is read again: a public gateway
    // finds a fresh pin minutes after it is made.
    const profiles = useDocumentReads(profileUris, fetchMemberProfile, true);
    const catalogUris = useMemo(() => {
        if (!catalogs) return NO_URIS;
        const out: string[] = [];
        for (const doc of Object.values(profiles)) {
            const uri = doc.status === "present" ? doc.value?.catalogURI : undefined;
            if (uri) out.push(uri);
        }
        return out;
    }, [catalogs, profiles]);
    // A catalog the network answered without is a member with no items; only
    // a catalog no gateway answered with is read again.
    const catalogReads = useDocumentReads(catalogUris, fetchMemberCatalog, false);

    const read = useMemo(
        () => mapRead(scan.read, (rows) => rows.map((r): RegisteredMemberRow => {
            const profileRead = profiles[r.metadataURI] ?? PENDING;
            const profile = profileRead.status === "present" ? profileRead.value : null;
            let catalog: NetworkRead<MemberCatalogMetadata | null> = ABSENT;
            if (catalogs) {
                if (!profile) catalog = PENDING;
                else if (!profile.catalogURI) catalog = present(null);
                else catalog = catalogReads[profile.catalogURI] ?? PENDING;
            }
            return { ...r, profile, profilePending: profileRead.status === "pending", catalog };
        })),
        [scan.read, profiles, catalogReads, catalogs],
    );

    // A long-open tab's list goes stale as members register and leave: it
    // re-reads when the tab regains focus or becomes visible again.
    const { refetch } = scan;
    useEffect(() => {
        if (typeof window === "undefined") return;
        const onVisible = () => {
            if (document.visibilityState === "visible") refetch();
        };
        window.addEventListener("focus", refetch);
        document.addEventListener("visibilitychange", onVisible);
        return () => {
            window.removeEventListener("focus", refetch);
            document.removeEventListener("visibilitychange", onVisible);
        };
    }, [refetch]);

    return useMemo(() => ({ read, refetch }), [read, refetch]);
}

/** A live member whose profile was read. */
export type ProfiledMemberRow = RegisteredMemberRow & { profile: MemberProfileMetadata };

/**
 * Project the live members into a list whose claimed bindings are checked
 * against the process designs the list of keys holds (the registry is the
 * authority; a member's profile only claims its bindings). The projection is
 * pending while the members read, the list of keys read, or any member's first
 * profile read is in flight; failed or absent when either read is. A member
 * whose profile could not be read, or that `project` returns null for, is left
 * out on its own: any wallet can register a document no gateway serves.
 */
export function projectCheckedMembers<T>(
    members: NetworkRead<readonly RegisteredMemberRow[]>,
    published: NetworkRead<readonly { processDesignHash: string }[]>,
    project: (row: ProfiledMemberRow, publishedHashes: ReadonlySet<string>) => T | null,
): NetworkRead<T[]> {
    if (members.status !== "present" || published.status !== "present") return unreadOf([members, published]);
    if (members.value.some((r) => r.profilePending && !r.stakeWithdrawn)) return PENDING;
    const publishedHashes = new Set(published.value.map((a) => a.processDesignHash.toLowerCase()));
    const out: T[] = [];
    for (const row of members.value) {
        if (row.stakeWithdrawn || !row.profile) continue;
        const projected = project(row as ProfiledMemberRow, publishedHashes);
        if (projected !== null) out.push(projected);
    }
    return present(out);
}
