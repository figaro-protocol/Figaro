import { getActiveMembers } from '@/lib/registries/membersRegistryIndexer';
import type { HistoryReadOptions } from '@/lib/core/eventCache';
import type { MemberCatalog } from '@/lib/registries/types';
import { REGISTRY_CONTRACTS } from "@/lib/registries/contracts";
import { resolveMemberDocumentUri } from "@/lib/shared/ipfsService";
import type { MemberCatalogMetadata } from '@/lib/registries/memberCatalogMetadata';
import type { MemberProfileMetadata } from '@/lib/registries/memberProfileMetadata';
import { fetchMemberProfile } from '@/lib/registries/profileFetcher';
import { fetchMemberCatalog } from '@/lib/registries/catalogFetcher';

interface DiscoveryResult {
    catalogs: MemberCatalog[];
}

function profileToCatalog(
    profile: MemberProfileMetadata,
    catalog: MemberCatalogMetadata | undefined,
): MemberCatalog | null {
    // No address ⇒ no listing. The real path stamps the on-chain wallet onto
    // the profile (fetchSellerAsCatalog), so this only drops genuinely
    // address-less docs — never coins a 0x0 / positional id.
    const address = profile.subjectAddress ?? catalog?.subjectAddress;
    if (!address) return null;
    return {
        name: profile.name,
        address,
        description: profile.description ?? '',
        specialty: profile.specialty ?? '',
        // Absence is absence — a logo only when the member declared a resolvable
        // one (IPFS-only, checked by resolveMemberDocumentUri like every member
        // read; an http(s) logo is a server the reader cannot verify, so it
        // reads as absent); the UI renders a neutral placeholder otherwise.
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
        processBindings: profile.processBindings,
        unitSystem: catalog?.unitSystem,
    };
}

async function fetchSellerAsCatalog(
    address: string,
    metadataURI: string,
    publishedHashes: ReadonlySet<string>,
): Promise<MemberCatalog | null> {
    // The on-chain metadataURI points to the member profile document.
    // The profile carries identity / branding / accepted tokens, plus a
    // catalogURI pointing to the (separately-pinned) volatile items
    // list. Both are read through the ONE cached member-document path
    // (IPFS-only: an http(s) URI reads as absent; size-capped; parsed), and
    // a document that fails to read or parse surfaces nothing.
    const profile = await fetchMemberProfile(metadataURI);
    if (!profile) return null;

    // The frontend's surfacing rule, applied EVENLY across every projection
    // (it extends the discover rule): the
    // contracts are permissionless — anyone can anchor any profile shape —
    // but this frontend surfaces only members whose profile binds ≥1 assembly
    // anchored in the list of keys under the process design kind (the registry is the authority, the
    // profile an assertion). No anchored binding ⇒ absence, on /discover,
    // /s, and checkout alike.
    const hasAnchoredBinding = (profile.processBindings ?? [])
        .some((b) => publishedHashes.has(b.processDesignHash.toLowerCase()));
    if (!hasAnchoredBinding) return null;

    // Stamp the wallet onto the profile so downstream renderers can
    // route from the listing back to /s/view?seller=<address>.
    const stamped: MemberProfileMetadata = {
        ...profile,
        subjectAddress: profile.subjectAddress ?? (address as `0x${string}`),
    };

    // First-class items live in the catalog document at profile.catalogURI;
    // an absent catalog lists the member with no items. A catalog no gateway
    // answered with rejects, so the member is left out of the list rather
    // than listed with no items in place of the ones it could not read.
    const catalog = profile.catalogURI ? await fetchMemberCatalog(profile.catalogURI) : null;

    return profileToCatalog(stamped, catalog ?? undefined);
}

export interface DiscoveryService {
    isRegistryConfigured(): boolean;
    /** `publishedHashes` = the list of keys' anchored composition
     *  hashes, lowercased; the surfacing rule drops members without ≥1
     *  anchored binding (applied evenly across every projection). */
    listCatalogs(chainId: number, publishedHashes: ReadonlySet<string>, read?: HistoryReadOptions): Promise<DiscoveryResult>;
}

const EMPTY_RESULT: DiscoveryResult = { catalogs: [] };

export function createDiscoveryService(): DiscoveryService {
    const service: DiscoveryService = {
        isRegistryConfigured() {
            return !!REGISTRY_CONTRACTS.membersRegistry && REGISTRY_CONTRACTS.membersRegistry.length === 42;
        },
        async listCatalogs(chainId: number, publishedHashes: ReadonlySet<string>, read: HistoryReadOptions = {}) {
            if (!service.isRegistryConfigured()) {
                return EMPTY_RESULT;
            }

            // A failed read of the members registry rejects: the caller's
            // read is then `failed`, never an empty list of members.
            const sellers = await getActiveMembers(chainId, read);
            if (sellers.length === 0) return EMPTY_RESULT;

            // The catalog's items signal what business the member is
            // in; there is no nominal categorization field to filter on.
            // fetchSellerAsCatalog is the gate that drops members
            // whose document doesn't parse as a member catalog or
            // binds no anchored assembly (the surfacing rule). A member
            // whose documents did not arrive is left out on its own: any
            // wallet can register a document no gateway serves, so one
            // member never fails the list.
            const results = await Promise.all(
                sellers.map(async (seller) => {
                    try {
                        if (!seller.metadataURI) return null;
                        return await fetchSellerAsCatalog(
                            seller.address,
                            seller.metadataURI,
                            publishedHashes,
                        );
                    } catch {
                        return null;
                    }
                }),
            );

            const catalogs = results.filter((r): r is MemberCatalog => r !== null);
            return {
                catalogs,
            };
        },
    };

    return service;
}

export const DEFAULT_DISCOVERY_SERVICE: DiscoveryService = createDiscoveryService();

;
