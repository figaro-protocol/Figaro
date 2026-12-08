/**
 * lib/registries/catalogFetcher.ts
 *
 * Fetches the full MemberCatalogMetadata document from a member's
 * metadataURI (on-chain pointer → IPFS/HTTP → parsed catalog).
 *
 * This is the read path. The write path (pin + updateProfile) lives in
 * `catalogPublisher.ts`. Backed by the generic `createUriFetcher`
 * pipeline in `lib/registries/uriFetcher.ts`.
 */

import type { MemberCatalogMetadata } from "@/lib/registries/memberCatalogMetadata";
import { parseMemberCatalogDocument } from "@/lib/registries/memberCatalogMetadataParser";
import { createUriFetcher } from "@/lib/registries/uriFetcher";

const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes

const catalogFetcher = createUriFetcher<MemberCatalogMetadata>({
    cacheTtlMs: CACHE_TTL_MS,
    parse: (doc, sourceLabel) => parseMemberCatalogDocument(doc, sourceLabel),
});

/**
 * Fetch and parse the full member metadata (including the catalog)
 * from a content URI. Null when there is no document to read
 * (`createUriFetcher`); rejects when no gateway answered with it. Results are
 * cached in-memory by URI with a 15-minute TTL.
 */
export const fetchMemberCatalog = catalogFetcher.fetch;

/**
 * Invalidate a specific URI from the catalog cache.
 * Call after publishing an update so the next read gets the new version.
 */
export const invalidateCatalogCache = catalogFetcher.invalidate;
