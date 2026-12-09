/**
 * lib/registries/catalogPublisher.ts
 *
 * Write path for member catalogs.
 * Serializes a MemberCatalogMetadata document → pins to IPFS → returns
 * the IPFS URI. The URI is then referenced from the member's profile
 * document (as `catalogURI`) which itself is pinned and registered
 * on-chain via `MembersRegistry.register(profileURI)` for first-time
 * members or `MembersRegistry.updateProfile(profileURI)` for already-
 * registered members (the latter takes no second stake and does not
 * restart the lock period). This module handles the off-chain pin only;
 * the caller orchestrates the on-chain call.
 */

import type { MemberCatalogMetadata } from "@/lib/registries/memberCatalogMetadata";
import { parseMemberCatalogDocument } from "@/lib/registries/memberCatalogMetadataParser";
import { DEFAULT_IPFS_SERVICE, type IpfsService } from "@/lib/shared/ipfsService";
import { invalidateCatalogCache } from "@/lib/registries/catalogFetcher";
import { clearBrandingCache } from "@/lib/registries/memberBranding";
import { specSource } from "@/lib/shared/clauseSpecSource";
import { assertPublicClauseValues, type SpecSource } from "@figaro-protocol/sdk";

export interface PublishResult {
    /** The IPFS CID of the pinned document */
    cid: string;
    /** The full IPFS URI (ipfs://CID) for the on-chain metadataURI field */
    uri: string;
}

/**
 * Validate, pin to IPFS, and return the URI for a member catalog.
 *
 * Performs a round-trip validation: the document is parsed through the
 * strict parser before pinning to ensure only valid documents get published.
 * The catalog is pinned in public, so an item that carries a value of a
 * private field, or of a clause whose spec cannot be read, is refused before
 * the pin (`assertPublicClauseValues`), whichever editor or tool wrote it.
 *
 * @throws If the document fails validation or IPFS pinning fails.
 */
export async function publishMemberCatalog(
    catalog: MemberCatalogMetadata,
    evidenceTransport: Pick<IpfsService, "pinJSON" | "buildURI"> = DEFAULT_IPFS_SERVICE,
    specs: SpecSource = specSource(),
): Promise<PublishResult> {
    // Round-trip validation — rejects invalid documents before pinning
    parseMemberCatalogDocument(catalog, "catalog-publish");
    for (const item of catalog.items) {
        assertPublicClauseValues(item.clauseValues ?? {}, specs, `the catalog (item ${item.name})`);
    }

    const cid = await evidenceTransport.pinJSON(catalog);
    const uri = evidenceTransport.buildURI(cid);

    // Invalidate caches so the next read picks up the new version
    invalidateCatalogCache(uri);
    clearBrandingCache();

    return { cid, uri };
}
