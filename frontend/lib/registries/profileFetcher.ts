/**
 * lib/registries/profileFetcher.ts
 *
 * Fetches the MemberProfileMetadata document from a member's on-chain
 * metadataURI (pointer → IPFS/HTTP → parsed profile) — the ONE cached
 * profile read path, shared by the listings hook and every profile-edit
 * surface.
 * The write path (pin + updateProfile) lives in `useUpdateMemberProfile`.
 * Backed by the generic `createUriFetcher` pipeline, sibling of
 * `catalogFetcher.ts`.
 *
 * Cache is keyed by URI: a profile update re-pins to a NEW URI, so reads
 * after a write are fresh without explicit invalidation.
 */

import type { MemberProfileMetadata } from "@/lib/registries/memberProfileMetadata";
import { tryParseMemberProfileDocument } from "@/lib/registries/memberProfileMetadata";
import { createUriFetcher } from "@/lib/registries/uriFetcher";
import { getMemberMetadataURI } from "@/lib/registries/membersRegistryIndexer";
import type { MemberProfileReader } from "@figaro-protocol/sdk";

const profileFetcher = createUriFetcher<MemberProfileMetadata>({
    parse: (doc) => tryParseMemberProfileDocument(doc),
});

/** Fetch and parse a member profile document from a content URI. Null when
 *  there is no document to read (`createUriFetcher`); rejects when no gateway
 *  answered with it. Cached by URI — a
 *  profile update re-pins to a NEW URI, so no invalidation surface is
 *  needed (or exported). */
export const fetchMemberProfile = profileFetcher.fetch;

/** A member's OWN profile, read at the edge when it is needed — the
 *  `MemberProfileReader` a seller's accept gate takes
 *  (`checkSellerBindsProcessDesign`): MembersRegistry's current metadataURI for
 *  the member, folded from the registry's events on this read, then the
 *  pinned document through the cached parse above. Null only when the
 *  member has no live profile; rejects when the registry's events could not
 *  be read, no gateway answered with the document, or the profile the
 *  registry names cannot be taken (bytes that are not its content address's,
 *  an `https://` URI, a shape the parser refuses), which the gate reports as
 *  a profile that could not be read: a failed read is never a member with no
 *  profile (`MemberProfileReader`). The registry's events are compared with
 *  a second reading, and a disagreement rejects: the chain never checks a
 *  seller's binding again, and a dropped profile update would pass a process
 *  design the seller has unbound. */
export function profileReaderForChain(chainId: number): MemberProfileReader {
    return async (member) => {
        const metadataURI = await getMemberMetadataURI(chainId, member);
        if (!metadataURI) return null;
        const profile = await fetchMemberProfile(metadataURI);
        if (!profile) throw new Error(`The member profile at ${metadataURI} could not be taken: it is not a document this reader accepts.`);
        return profile;
    };
}
