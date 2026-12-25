import { geohashCommonPrefix } from "@figaro-protocol/sdk/derive";
import type { AcceptedTokenMetadata } from "@/lib/registries/acceptedTokenMetadata";
import type { MemberProfileMetadata } from "@/lib/registries/memberProfileMetadata";
import { hexEqual } from "@/lib/shared/evm";
import { resolveMemberDocumentUri } from "@/lib/shared/ipfsService";
import { deriveProcessDesignSlug } from "@/lib/shared/processDesign";

/**
 * Generic member-listing surface for `/discover`.
 *
 * Independent of the local-commerce-shaped `MemberCatalog` type:
 * a `Listing` is the projection of (subject + bindings + optional metadata)
 * into a shape the `MemberCard` can render across any process design. An
 * member with zero bindings still produces a `Listing`; clicking any
 * listing routes to its `/s/view?seller=<address>` detail page. A member with
 * multiple bindings carries them all
 * so the card can display process design badges and the click-through can pick
 * the primary.
 */
interface ListingBinding {
    /** the list of keys (process design kind) process design hash of the process design this binding
     *  targets; a slug shown for it is derived (`deriveProcessDesignSlug`). */
    processDesignHash: `0x${string}`;
}

export interface Listing {
    /** Member wallet address. */
    address: string;
    /** Display name. */
    name: string;
    /** Free-form one-line description. May be empty. */
    description: string;
    /** Per-listing specialty (cuisine for local-commerce-food, equipment-class for rental, etc.). */
    specialty?: string;
    /** Member logo URI (ipfs:// or https://). */
    logoURI?: string;
    /** The member's own cover image, checked as the logo is, and its words
     *  for a reader who cannot see it. Absent when the profile names none:
     *  the card then shows no picture. */
    coverImageURI?: string;
    coverImageAlt?: string;
    /** Member's home geohash. */
    geohash?: string;
    /** Human-readable location text (e.g. "Lower Manhattan, NY"). */
    addressText?: string;
    /** Tokens the member accepts for resolution. */
    acceptedTokens: AcceptedTokenMetadata[];
    /** All process design bindings this member has. May be empty (browse-only —
     *  checkout enables only for a bound profile), one, or many. */
    bindings: ListingBinding[];
}

/** The picture a profile names, when it is one this site fetches: content on
 *  IPFS, never a host the member picked (`resolveMemberDocumentUri`). */
export function memberPictureUri(uri: string | undefined): string | undefined {
    return uri && resolveMemberDocumentUri(uri) ? uri : undefined;
}

/**
 * Project an on-chain-registered member's profile into a `Listing`.
 *
 * `processDesignBindings` from the profile JSON drives the `bindings` field —
 * the wizard writes these from `OnboardingState.processDesignBindings`, so a
 * freshly-registered member appears in the process-design-filter chips. Role
 * attribution within a process design is event-derived, not declared on the
 * profile (see `feedback_state_from_events`).
 */
export function profileToListing(
    profile: MemberProfileMetadata,
    address: string,
): Listing {
    const bindings: ListingBinding[] = (profile.processDesignBindings ?? []).map((b) => ({
        processDesignHash: b.processDesignHash,
    }));

    return {
        address,
        name: profile.name,
        description: profile.description ?? "",
        specialty: profile.specialty,
        logoURI: memberPictureUri(profile.branding?.logoURI),
        coverImageURI: memberPictureUri(profile.branding?.coverImageURI),
        coverImageAlt: profile.branding?.coverImageAlt,
        geohash: profile.location?.geohash,
        addressText: profile.location?.addressText,
        acceptedTokens: profile.acceptedTokens ?? [],
        bindings,
    };
}


import { truncateHex } from "@/lib/shared/formatHex";

/** Does this member's discovered profile bind the process design with this
 *  process design hash? The buyer-side reading of the rule every seller's accept
 *  gate enforces (`checkSellerBindsProcessDesign`): a seller is offered for an
 *  order only under a process design it has bound. */
export function bindsProcessDesign(
    member: { processDesignBindings?: readonly { processDesignHash: string }[] },
    processDesignHash: string,
): boolean {
    return (member.processDesignBindings ?? []).some((b) => hexEqual(b.processDesignHash, processDesignHash));
}

/** The distinct slugs of the process designs a listing binds, in binding
 *  order. */
export function listingProcessDesignSlugs(listing: Listing): string[] {
    return Array.from(new Set(listing.bindings.map((b) => deriveProcessDesignSlug(b.processDesignHash))));
}

/** Find a member listing by wallet address. Case-insensitive. Accepts any
 *  {address}-keyed collection (Listing[], MemberCatalog[], …). */
export function findListingByAddress<T extends { address: string }>(
    listings: ReadonlyArray<T>,
    address: string,
): T | undefined {
    if (!address) return undefined;
    return listings.find((l) => hexEqual(l.address, address));
}

/** Resolve an address to a human-readable display name from any loaded
 *  {address, name} collection (registry listings, member catalogs),
 *  falling back to the truncated address when the wallet isn't in it (or
 *  it hasn't loaded yet). The ONE counterparty-name resolver — orders
 *  list, order timeline, checkout breakdown. */
export function displayNameForAddress(
    listings: ReadonlyArray<{ address: string; name: string }>,
    address: string,
): string {
    if (!address || !address.startsWith("0x")) return address ?? "";
    const found = findListingByAddress(listings, address);
    return found?.name ?? truncateHex(address);
}

/**
 * Geohash prefix-overlap check for filtering listings against a viewer's
 * device geohash: the member's declared geohash and the viewer's overlap
 * when either is a prefix of the other. A member with no geo declaration
 * always matches (e.g. remote/virtual).
 */
export function listingMatchesGeohash(listing: Listing, viewerGeohash: string): boolean {
    if (!viewerGeohash || !listing.geohash) return true;
    // Overlap = one is a prefix of the other: the common prefix runs the
    // full length of the shorter hash (SDK geo math is the single home).
    return (
        geohashCommonPrefix(listing.geohash, viewerGeohash) ===
        Math.min(listing.geohash.length, viewerGeohash.length)
    );
}

/**
 * The one place the member-page URL is written. Every surface that names or
 * links a wallet's public page — the discover card, the wizard's review step,
 * the member dashboard — reads it from here, so the route can never be quoted
 * from memory in prose and drift from the route that exists.
 *
 * `address` is interpolated verbatim, so a placeholder ("<address>") renders
 * the same shape the reader will land on.
 */
export function sellerPageHref(address: string): string {
    return `/s/view?seller=${address}`;
}

/**
 * The destination URL for a listing card click: the per-member detail
 * page. The /s page reads the member's catalog and bindings; process design
 * disambiguation happens inside that page. A member with no bindings still
 * has a page — it surfaces the catalog without a modality path.
 */
export function listingClickThroughHref(listing: Listing): string {
    return sellerPageHref(listing.address);
}
