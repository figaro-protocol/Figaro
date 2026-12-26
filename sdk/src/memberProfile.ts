/**
 * memberProfile.ts — the member PROFILE document (off-chain).
 *
 * The profile is the stable identity envelope a member pins to IPFS and
 * points `MembersRegistry.metadataURI` at: name, branding, location,
 * accepted-token list, default pricing token, process design bindings, agent
 * endpoints, the public key an order is sealed to, and the URI of the
 * volatile catalog document. Item lists
 * live in the catalog (`memberCatalog.ts` — the member's price list:
 * goods, services, and data) so item edits re-pin one
 * small JSON instead of the whole identity envelope.
 *
 * Token acceptance is an identity declaration: each token signals which
 * value system the member coordinates with — legal-system alignment
 * (stablecoins), community membership (DAO tokens), resolution-layer
 * alignment (ETH), or value anchoring (commodity-backed). It is not a
 * financial-market position.
 *
 * Carries no role / archetype / category / cuisine taxonomy field —
 * `specialty` below is free PROSE (a self-description), never a closed
 * vocabulary, and nothing dispatches on it. Buyers infer what a seller
 * does from the items in the catalog; protocol-tier role attribution is
 * event-derived via the indexer.
 *
 * This module owns the document TYPES and the strict + lenient PARSERS.
 * After `reconstructDiscovery` hands you a `RegisteredMember.metadataURI`,
 * fetch that JSON and call `parseMemberProfileDocument` (throwing) or
 * `tryParseMemberProfileDocument` (null on failure) to read it.
 */

import {
    asAddress,
    asArrayOf,
    asBytes32,
    asClauseKey,
    asOptionalAddress,
    asOptionalString,
    asRecord,
    asString,
    type UnknownRecord,
} from "./documentParse.js";
import { hexEqual, isPlainRecord, isSignature65Hex } from "./types.js";
import { isGeohash } from "./derive/geo.js";
import type { Address } from "./types.js";
import type { ResolutionUniverse } from "./events.js";
import type { Agreement } from "./agreement.js";
import { deriveProcessDesignSlug } from "./process.js";
import { isCanonicalPublicKey, SEALING_KEY_SCHEME } from "./handoff/sealingKey.js";
import { verifyPublishedSealingKey, type PublishedSealingKey } from "./handoff/auth.js";

// ── Dependent identity types ──────────────────────────────────────────────────

/**
 * The tokens a member accepts for resolution. Token acceptance IS identity —
 * the set of tokens a member bonds in defines their coordination surface and
 * value system. Distinct from the catalog (the items they offer).
 */
export interface AcceptedTokenMetadata {
    /** ERC-20 contract address. */
    address: `0x${string}`;
    /** Token symbol, e.g. "USDC", "EURC". */
    symbol: string;
    /** Human-readable name. */
    name?: string;
    /** URI (IPFS or HTTP) to the token logo. */
    logoURI?: string;
}

/**
 * The member's branding (identity / presentation). A distinct concern from the
 * catalog (the items they offer) and the rest of the profile.
 */
export interface MemberBrandingMetadata {
    logoURI?: string;
    /** The member's own cover image, a locator as `logoURI` is, and its
     *  words for a reader who cannot see it. Presentation only: a profile
     *  that names none has no cover, and a reader supplies none. */
    coverImageURI?: string;
    coverImageAlt?: string;
}

// ── Profile sub-types ─────────────────────────────────────────────────────────

/** Service endpoints a member declares (ERC-8004 interop), keyed by
 *  transport: an open set — `mcp`, `a2a`, `rest`, `did`, `ens` or any other
 *  transport the profile names — each mapped to its endpoint or identifier. */
export type MemberAgentServices = Record<string, string>;

/** Asset URIs associated with the member's branding. */
export interface MemberAssetReferences {
    imageBaseURI?: string;
}

/**
 * The public key an order is sealed to before any carrier holds it
 * (`sealToKey`, `sealOrder` in `@figaro-protocol/sdk/handoff`). The member's
 * tooling makes the keypair for sealing alone and keeps the private half; the
 * profile carries the public half.
 *
 * What binds the key to the wallet: the wallet's own EIP-712 signature over
 * the key, the chain id and the wallet's address (`signature`, over
 * `sealingKeyTypedData` in `./handoff/auth.js`). `profileSealingKey` takes a
 * key only when that signature recovers to the member the caller names, so a
 * profile that reached the caller from a lying endpoint, a poisoned event
 * cache or an `https://` host names no key the member did not sign. The
 * signature does not say the profile is the member's latest: a source that
 * serves an older profile of the same member serves a key the member once
 * signed. No contract reads the key.
 */
// lint-allow-duplicate-symbol: the profile's field type; MemberSealingKeyPanel is the frontend panel that publishes one
export interface MemberSealingKey {
    /** The construction the key is sealed to: `SEALING_KEY_SCHEME`. */
    scheme: string;
    /** X-Wing key: 2,432 lowercase hex characters, no `0x`. */
    publicKeyHex: string;
    /** The member's EIP-712 signature over `sealingKeyTypedData` for this key
     *  and chain: 65 bytes as `0x` hex. A key without one is parsed and never
     *  sealed to. */
    signature?: string;
}

/** Geographic anchor for the member. */
interface MemberLocation {
    geohash: string;
    addressText?: string;
}

/**
 * Designates the wallets the member entrusts as co-sellers on
 * this process design's other orders, keyed by a clause of that order's agreement.
 *
 * Example: a member bound to `local-commerce-merchant-delivery` has
 * a `coSellerBindings[{ clauseKey: <the courier-process clause's key>,
 * addresses: [0xA, 0xB] }]` entry. At checkout, the cart fills the
 * courier sub-order's seller field from this list. Without this field
 * the cart has nowhere to read the co-seller's wallet from — the
 * process design defines the topology, but the member's profile binds it
 * to concrete wallets.
 */
export interface CoSellerBinding {
    /** Key of a clause the agreement of the sub-order this binding
     *  targets (e.g. a courier-process clause) — the structural marker for
     *  what kind of off-chain seller the sub-order needs. */
    clauseKey: `0x${string}`;
    /** Wallets the member is willing to designate. Order is
     *  significant — checkout picks the first reachable one (or
     *  surfaces the list to the buyer). */
    addresses: `0x${string}`[];
    /** The one item the member names, per designated wallet, in that
     *  wallet's OWN catalog: keyed by the co-seller's address, lowercased,
     *  each key one of `addresses`. Item ids are unique only inside one
     *  member's catalog, so an id is read against the keyed co-seller's
     *  catalog alone. Checkout prices that co-seller's sub-order from the
     *  named item and refuses the order when the item is no longer offered;
     *  a wallet with no entry prices from its first available item. */
    itemIds?: Record<string, string>;
}

/**
 * One process design the member has bound as a seller. The process design is named by
 * its full `processDesignHash` — the process design key in the list of keys, the same identity
 * a buyer's `BuyerProcessDesignSubscription` and an agreement's provenance leaf
 * carry. A slug shown anywhere is derived from it (`deriveProcessDesignSlug`),
 * never stored.
 */
export interface ProcessDesignBindingRecord {
    bindingId: string;
    subjectAddress: `0x${string}`;
    /** the list of keys (process design kind) processDesignHash of the bound process design. */
    processDesignHash: `0x${string}`;
    coSellerBindings?: CoSellerBinding[];
    /**
     * The paths the seller accepts an order of this process design on: `direct`
     * (`FigaroCore`) and `batch` (`FigaroBatchVerifier`, through a relay).
     * Absent, the seller accepts the direct path alone. The buyer picks among
     * them at checkout; the path decides the EIP-712 domain both parties sign
     * under and the contract the bonds are approved to (`acceptedPaths`).
     */
    paths?: ResolutionUniverse[];
}

/** The id of a member's binding to a process design
 *  (`ProcessDesignBindingRecord.bindingId`): the member's wallet and the
 *  design's hash, both lower case. */
export function bindingIdOf(wallet: string, processDesignHash: string): string {
    return `binding:${wallet.toLowerCase()}:${processDesignHash.toLowerCase()}`;
}

/**
 * One buyer-side process design SUBSCRIPTION — the process design this
 * member buys through and sells the data of. Subscribing is the buyer's verb;
 * BINDING (`ProcessDesignBindingRecord`) stays the seller's, and the two lists
 * are independent: a wallet does not buy through the process designs it sells
 * through. Deliberately minimal — no co-seller bindings, no role
 * machinery; those belong to seller binding.
 */
export interface BuyerProcessDesignSubscription {
    /** the list of keys (process design kind) processDesignHash of the subscribed process design. */
    processDesignHash: `0x${string}`;
}

/**
 * The member profile document.
 *
 * `name` is required; everything else is optional. The form's submit
 * path writes only the fields the member filled in. Discovery URLs
 * are address-shaped (`/s/<address>`) — the wallet is the member's
 * canonical identifier, not a human-readable handle.
 */
export interface MemberProfileMetadata {
    /**
     * Wallet address that owns this profile. Optional in the on-chain-pinned
     * shape (`MembersRegistry` binds wallet → metadataURI; the profile does not
     * need to repeat the wallet). Present when the profile is materialized
     * by an indexer or fixture loader, where multiple profiles live in a
     * single array and the address is the join key.
     */
    subjectAddress?: `0x${string}`;
    /** Human-readable name. */
    name: string;
    /** Free-form description. */
    description?: string;
    /** Free-form self-description ("Italian café", "immigration law", "bicycle repair"). Not a closed taxonomy. */
    specialty?: string;
    /**
     * The member's tax number, written as its jurisdiction writes it, country
     * prefix included where it has one ("IT01234567890", "DE123456789"). Free
     * text: the SDK checks no format, since each jurisdiction has its own.
     * It stays the same over a member's trades, so it is a fact of the member
     * and not of a clause. An invoice names it as the seller's or the buyer's
     * tax identifier. The profile is public and pinned for good: a sole
     * trader whose tax number is personal leaves it out.
     */
    taxNumber?: string;
    /** Geographic anchor — geohash plus optional human-readable address. */
    location?: MemberLocation;
    /** Branding (logo, hero, accent, theme class). Pinned on the profile so buyer frontends can skin against the member's identity. */
    branding?: MemberBrandingMetadata;
    /** External asset references (CSS, image base URI). Pinned on the profile. */
    assets?: MemberAssetReferences;
    /**
     * The set of ERC-20s the member accepts for resolution. Token
     * acceptance is an identity declaration: each token signals which
     * value system the member coordinates with — stablecoins for
     * legal-system alignment, DAO governance tokens for community
     * membership in that DAO, ETH for resolution-layer alignment,
     * commodity-backed tokens for value anchoring. It is not a
     * financial-market position.
     */
    acceptedTokens?: AcceptedTokenMetadata[];
    /**
     * The token the catalog is priced in, and the only one: every catalog
     * price is in this token. Must be the address of one of the entries in
     * `acceptedTokens`. The buyer picks the process denomination from
     * `acceptedTokens`; the amount in that pick is what the buyer and the
     * seller sign.
     */
    defaultTokenAddress?: `0x${string}`;
    /**
     * PROFILE-authored clause values — the member's master data for any registered
     * clause declaring `block.checkout.profileFills` (the member-level sibling of the
     * catalog's per-item `clauseValues`): keyed clauseKey → field → value,
     * restricted by each spec's declared profile-authored subset. Examples:
     * `figaro-dimweight`'s `divisor` (the member's shipping convention, e.g.
     * ~5000 metric), `figaro-credential`'s `credentialRegisterUri`,
     * `credentialTitle` and `credentialId` (the register of the institution
     * that issued the member's credential, the credential's name and the
     * member's identifier there). Checkout folds these onto composed
     * profile-sourced leaves.
     * Absent when the member authors none.
     */
    profileClauseValues?: Record<string, Record<string, unknown>>;
    /**
     * Process design bindings — one entry per process design the wallet
     * participates in. Co-seller wallet designations live inside
     * each binding's `coSellerBindings`. The role the seller
     * plays in a process design is event-derived, not declared here. See
     * `ProcessDesignBindingRecord` above for the shape.
     */
    processDesignBindings?: ProcessDesignBindingRecord[];
    /**
     * The buyer's process design subscriptions — which registered process
     * designs this member buys through and sells the data of. Independent
     * of `processDesignBindings` (the seller's list).
     */
    buyerProcessDesigns?: BuyerProcessDesignSubscription[];
    /** ERC-8004 agent service endpoints, keyed by transport (an open set). */
    services?: MemberAgentServices;
    /** The public key an order is sealed to (`MemberSealingKey`); read it
     *  with `profileSealingKey`. */
    handoffSealingKey?: MemberSealingKey;
    /** IPFS URI of the wallet's catalog document. */
    catalogURI?: string;
}

/** Parse a clause-values map (clauseKey → field → value): a profile's and a
 *  catalog item's. Shape-checked only — per-clause content validity is the
 *  off-chain validator's job at the points that consume the values. */
export function parseClauseValueMap(
    value: unknown,
    path: string,
): Record<string, Record<string, unknown>> | undefined {
    if (value === undefined) return undefined;
    const record = asRecord(value, path);
    const out: Record<string, Record<string, unknown>> = {};
    for (const [clauseKey, fields] of Object.entries(record)) {
        out[asClauseKey(clauseKey, `${path} key ${clauseKey}`)] = asRecord(fields, `${path}.${clauseKey}`);
    }
    return out;
}

// ── Process-design-binding parser helpers ──────────────────────────────────────────

/** A binding's co-seller designations: per co-seller clause, the wallets the
 *  seller designates for it and, per wallet, the item it names from that
 *  wallet's own catalog. Absent is no designation. */
function parseCoSellerBindingArray(value: unknown, path: string): CoSellerBinding[] | undefined {
    if (value === undefined) return undefined;
    return asArrayOf(value, path, (entry, entryPath) => {
        const record = asRecord(entry, entryPath);
        const addressesRaw = record.addresses;
        if (!Array.isArray(addressesRaw)) {
            throw new Error(`${entryPath}.addresses must be an array of addresses.`);
        }
        const addresses = addressesRaw.map((addr, j) =>
            asAddress(addr, `${entryPath}.addresses[${j}]`),
        );
        const itemIds = parseCoSellerItemIds(record.itemIds, addresses, `${entryPath}.itemIds`);
        return {
            clauseKey: asClauseKey(record.clauseKey, `${entryPath}.clauseKey`),
            addresses,
            ...(itemIds ? { itemIds } : {}),
        };
    });
}

/** The named-item map: each key a designated address (stored lowercased),
 *  each value an item id in that co-seller's own catalog. A key outside
 *  `addresses` is refused — an item can be named only for a wallet the
 *  binding designates. */
function parseCoSellerItemIds(
    value: unknown,
    addresses: readonly `0x${string}`[],
    path: string,
): Record<string, string> | undefined {
    if (value === undefined) return undefined;
    const record = asRecord(value, path);
    const designated = new Set(addresses.map((a) => a.toLowerCase()));
    const out: Record<string, string> = {};
    for (const [key, itemId] of Object.entries(record)) {
        const address = key.toLowerCase();
        if (!designated.has(address)) {
            throw new Error(`${path} key ${key} is not one of the binding's addresses.`);
        }
        const id = asOptionalString(itemId, `${path}.${address}`);
        if (id === undefined) throw new Error(`${path}.${address} must be a string.`);
        out[address] = id;
    }
    return out;
}

function parseProcessDesignBindingDocument(value: unknown, sourceLabel = "institution binding"): ProcessDesignBindingRecord {
    const record = asRecord(value, sourceLabel);
    const paths = parseBindingPaths(record.paths, `${sourceLabel}.paths`);
    return {
        bindingId: asString(record.bindingId, `${sourceLabel}.bindingId`),
        subjectAddress: asAddress(record.subjectAddress, `${sourceLabel}.subjectAddress`),
        processDesignHash: asProcessDesignHash(record.processDesignHash, `${sourceLabel}.processDesignHash`),
        coSellerBindings: parseCoSellerBindingArray(record.coSellerBindings, `${sourceLabel}.coSellerBindings`),
        ...(paths ? { paths } : {}),
    };
}

const KNOWN_PATHS: readonly ResolutionUniverse[] = ["direct", "batch"];

/** A binding's declared paths: an array of strings, each path once, in the
 *  order written. A path this reader does not know is left out, so a profile
 *  written for a later reader still parses; an empty list is no declaration. */
function parseBindingPaths(value: unknown, path: string): ResolutionUniverse[] | undefined {
    if (value === undefined) return undefined;
    if (!Array.isArray(value)) throw new Error(`${path} must be an array.`);
    const out: ResolutionUniverse[] = [];
    value.forEach((entry, index) => {
        if (typeof entry !== "string") throw new Error(`${path}[${index}] must be a string.`);
        const known = KNOWN_PATHS.find((p) => p === entry);
        if (known && !out.includes(known)) out.push(known);
    });
    return out.length > 0 ? out : undefined;
}

/** A processDesignHash is a 32-byte keccak digest, not a 20-byte address —
 *  validate the `0x` + hex shape at digest length. */
function asProcessDesignHash(value: unknown, path: string): `0x${string}` {
    return asBytes32(value, path, "hex hash");
}

// ── Type-specific parsers ────────────────────────────────────────────────────

function parseAcceptedToken(value: unknown, path: string): AcceptedTokenMetadata {
    const record = asRecord(value, path);
    return {
        address: asAddress(record.address, `${path}.address`),
        symbol: asString(record.symbol, `${path}.symbol`),
        name: asOptionalString(record.name, `${path}.name`),
        logoURI: asOptionalString(record.logoURI, `${path}.logoURI`),
    };
}

/** The tokens the member accepts, each an entry with its address and symbol,
 *  or a bare address string, which reads as that address with no symbol.
 *  Absent is no declaration. */
function parseAcceptedTokens(value: unknown, path: string): AcceptedTokenMetadata[] | undefined {
    if (value === undefined) return undefined;
    return asArrayOf(value, path, (entry, entryPath) => {
        // Tolerate bare-address strings from legacy profiles; upgrade in place.
        if (typeof entry === "string") {
            return {
                address: asAddress(entry, entryPath),
                symbol: "",
            };
        }
        return parseAcceptedToken(entry, entryPath);
    });
}

function parseLocation(value: unknown, path: string): MemberLocation | undefined {
    if (value === undefined) return undefined;
    // A legacy profile wrote its location as a bare string: a geohash is kept
    // as one; any other string carries no location.
    if (typeof value === "string") {
        return isGeohash(value) ? { geohash: value } : undefined;
    }
    const record = asRecord(value, path);
    return {
        geohash: asString(record.geohash, `${path}.geohash`),
        addressText: asOptionalString(record.addressText, `${path}.addressText`),
    };
}

function parseAgentServicesField(value: unknown, path: string): MemberAgentServices | undefined {
    if (value === undefined) return undefined;
    return stringEndpoints(asRecord(value, path));
}

/** The transports of `services` whose value is an endpoint string. The
 *  transport set is open: a key this runtime does not know is kept when its
 *  value is an endpoint string, and a value of another shape (a structured
 *  entry for a transport of another kind, a null) is skipped. A value that
 *  cannot be used never fails the profile. */
function stringEndpoints(services: UnknownRecord): MemberAgentServices {
    return Object.fromEntries(
        Object.entries(services).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
    );
}

/** The published sealing key. A key under a scheme this reader does not know
 *  is left out, so a profile written for a later reader still parses. Under
 *  `SEALING_KEY_SCHEME`, a key in any spelling but its one
 *  (`isCanonicalPublicKey`) is refused, never rewritten. */
function parseSealingKeyField(value: unknown, path: string): MemberSealingKey | undefined {
    if (value === undefined) return undefined;
    const record = asRecord(value, path);
    const scheme = asString(record.scheme, `${path}.scheme`);
    if (scheme !== SEALING_KEY_SCHEME) return undefined;
    const publicKeyHex = record.publicKeyHex;
    if (!isCanonicalPublicKey(publicKeyHex)) {
        throw new Error(`${path}.publicKeyHex must be a public key of ${scheme}, in lowercase hex with no 0x prefix.`);
    }
    if (record.signature === undefined) return { scheme, publicKeyHex };
    if (!isSignature65Hex(record.signature)) {
        throw new Error(`${path}.signature must be a 65-byte signature as 0x hex.`);
    }
    return { scheme, publicKeyHex, signature: record.signature };
}

function parseBrandingField(value: unknown, path: string): MemberBrandingMetadata | undefined {
    if (value === undefined) return undefined;
    const record = asRecord(value, path);
    return {
        logoURI: asOptionalString(record.logoURI, `${path}.logoURI`),
        coverImageURI: asOptionalString(record.coverImageURI, `${path}.coverImageURI`),
        coverImageAlt: asOptionalString(record.coverImageAlt, `${path}.coverImageAlt`),
    };
}

function parseAssetsField(value: unknown, path: string): MemberAssetReferences | undefined {
    if (value === undefined) return undefined;
    const record = asRecord(value, path);
    return {
        imageBaseURI: asOptionalString(record.imageBaseURI, `${path}.imageBaseURI`),
    };
}

/** The process designs the member binds as a seller, each a binding record
 *  (`parseProcessDesignBindingDocument`). Absent is no binding; the registry, not
 *  this list, decides which bindings are anchored. */
function parseProcessDesignBindings(value: unknown, path: string): ProcessDesignBindingRecord[] | undefined {
    if (value === undefined) return undefined;
    return asArrayOf(value, path, parseProcessDesignBindingDocument);
}

/** The process designs the member buys through, each named by its hash: the
 *  buyer's own list, apart from the seller bindings, because a wallet does not
 *  buy through the process designs it sells through. Absent is no
 *  subscription. */
function parseBuyerProcessDesigns(value: unknown, path: string): BuyerProcessDesignSubscription[] | undefined {
    if (value === undefined) return undefined;
    return asArrayOf(value, path, (entry, entryPath) => {
        const record = asRecord(entry, entryPath);
        return {
            processDesignHash: asProcessDesignHash(record.processDesignHash, `${entryPath}.processDesignHash`),
        };
    });
}

// ── Parsers ───────────────────────────────────────────────────────────────────

/**
 * Strict parse — throws on validation failure. Use when a malformed
 * document should surface as an explicit error (e.g. round-trip
 * validation before pinning a profile).
 */
export function parseMemberProfileDocument(
    value: unknown,
    sourceLabel = "member profile metadata",
): MemberProfileMetadata {
    const record = asRecord(value, sourceLabel);

    const acceptedTokens = parseAcceptedTokens(record.acceptedTokens, `${sourceLabel}.acceptedTokens`);
    const defaultTokenAddress = asOptionalAddress(record.defaultTokenAddress, `${sourceLabel}.defaultTokenAddress`);
    // A catalog is denominated in its default token, which is one of the
    // accepted tokens: accepted tokens without a default, or a default outside
    // the accepted set, is not a profile this reader will hand on.
    if (acceptedTokens && acceptedTokens.length > 0 && !defaultTokenAddress) {
        throw new Error(`${sourceLabel}.defaultTokenAddress is required when acceptedTokens is set: the catalog is denominated in one of them.`);
    }
    if (defaultTokenAddress && !(acceptedTokens ?? []).some((t) => hexEqual(t.address, defaultTokenAddress))) {
        throw new Error(`${sourceLabel}.defaultTokenAddress must be one of acceptedTokens.`);
    }
    return {
        subjectAddress: record.subjectAddress === undefined
            ? undefined
            : asAddress(record.subjectAddress, `${sourceLabel}.subjectAddress`),
        name: asString(record.name, `${sourceLabel}.name`),
        description: asOptionalString(record.description, `${sourceLabel}.description`),
        specialty: asOptionalString(record.specialty, `${sourceLabel}.specialty`),
        taxNumber: asOptionalString(record.taxNumber, `${sourceLabel}.taxNumber`),
        location: parseLocation(record.location, `${sourceLabel}.location`),
        branding: parseBrandingField(record.branding, `${sourceLabel}.branding`),
        assets: parseAssetsField(record.assets, `${sourceLabel}.assets`),
        acceptedTokens,
        defaultTokenAddress,
        profileClauseValues: parseClauseValueMap(record.profileClauseValues, `${sourceLabel}.profileClauseValues`),
        processDesignBindings: parseProcessDesignBindings(record.processDesignBindings, `${sourceLabel}.processDesignBindings`),
        buyerProcessDesigns: parseBuyerProcessDesigns(record.buyerProcessDesigns, `${sourceLabel}.buyerProcessDesigns`),
        services: parseAgentServicesField(record.services, `${sourceLabel}.services`),
        handoffSealingKey: parseSealingKeyField(record.handoffSealingKey, `${sourceLabel}.handoffSealingKey`),
        catalogURI: asOptionalString(record.catalogURI, `${sourceLabel}.catalogURI`),
    };
}

/**
 * Lenient parse — returns null instead of throwing. Use in discovery
 * paths where a malformed profile should be silently dropped from the
 * surface (e.g. building a member-catalog list).
 */
export function tryParseMemberProfileDocument(
    value: unknown,
    sourceLabel?: string,
): MemberProfileMetadata | null {
    try {
        return parseMemberProfileDocument(value, sourceLabel);
    } catch {
        return null;
    }
}

// ── Convenience projections (used by call-sites that need a subset) ───────────

export interface AgentServiceInfo {
    services: MemberAgentServices;
    capabilities: string[];
    /** Whether the document declares coordination services — REACHABILITY for
     *  inbound offers, never species: the protocol has no agent status to
     *  detect, and a wallet with no endpoints is simply unreachable, not
     *  human. */
    reachable: boolean;
}

/**
 * Project agent-service fields from a profile-shaped document. Tolerates
 * partial documents (the caller may have fetched something that is not a
 * full profile but still carries `services`) AND tolerates malformed
 * individual service fields (non-string values are dropped rather than
 * causing the whole projection to fail). Returns `reachable: false` when
 * no `services` object is present or the document is not an object.
 */
export function projectAgentServices(value: unknown): AgentServiceInfo {
    if (!isPlainRecord(value)) {
        return { services: {}, capabilities: [], reachable: false };
    }
    const record = value as UnknownRecord;
    const rawServices = record.services;
    if (!isPlainRecord(rawServices)) {
        return { services: {}, capabilities: [], reachable: false };
    }

    const services = stringEndpoints(rawServices);
    const capabilities = Array.isArray(record.capabilities)
        ? (record.capabilities as unknown[]).filter((c): c is string => typeof c === "string")
        : [];

    return {
        services,
        capabilities,
        reachable: true,
    };
}

// ── The paths a binding accepts, and the relay a profile names ───────────────

/**
 * The paths the profile's seller accepts an order of `processDesignHash` on:
 * the binding's declared `paths`, the direct path alone where it declares
 * none, and no path where the profile does not bind the process design.
 */
export function acceptedPaths(
    profile: Pick<MemberProfileMetadata, "processDesignBindings">,
    processDesignHash: `0x${string}`,
): ResolutionUniverse[] {
    const binding = (profile.processDesignBindings ?? [])
        .find((b) => hexEqual(b.processDesignHash, processDesignHash));
    if (!binding) return [];
    return binding.paths ?? ["direct"];
}

/** The key of a relay among a profile's `services`: its value is the base URL
 *  of a relay's HTTP interface (`relay-wire.schema.json`). One kind of entry
 *  in the open set; nothing else reads the key. */
export const RELAY_SERVICE_KEY = "relay";

/** The relay a profile names among its services, or null. A URL, never a
 *  verdict: a wallet checks the relay against the chain before it sends. */
export function profileRelayUrl(profile: Pick<MemberProfileMetadata, "services">): string | null {
    const url = profile.services?.[RELAY_SERVICE_KEY];
    return typeof url === "string" && url.trim() !== "" ? url.trim() : null;
}

// ── The key an order is sealed to ────────────────────────────────────────────

/**
 * The key `member`'s profile publishes for sealing, checked
 * (`verifyPublishedSealingKey`): `present` only when the key's signature
 * recovers to `member` on `chainId`; `absent` when the profile publishes none,
 * one under another scheme, or one in any spelling but the canonical one;
 * `unbound` when it publishes a key its wallet did not sign. A key is
 * returned as published and never rewritten.
 */
export function profileSealingKey(
    profile: Pick<MemberProfileMetadata, "handoffSealingKey">,
    expect: { member: string; chainId: number },
): Promise<PublishedSealingKey> {
    return verifyPublishedSealingKey(profile.handoffSealingKey, expect);
}

// ── The seller's bound process designs, checked at acceptance ─────────────────────

/** Reads a member's OWN profile document at the edge: MembersRegistry →
 *  the member's current metadataURI → the pinned document, parsed. Null only
 *  when the chain answers that the member publishes no live profile. A read
 *  that reaches no answer (no chain connection, a fetch that fails, bytes
 *  that are not the content address's, a document the parser refuses)
 *  throws: a failed read is never a profile that publishes nothing, since a
 *  caller reads "no profile" as "no sealing key". */
export type MemberProfileReader = (member: Address) => Promise<MemberProfileMetadata | null>;

/** The bound-process-design check's verdict; `reason` names a refusal. */
export interface ProcessDesignBindingCheck {
    ok: boolean;
    reason?: string;
}

/**
 * Does the seller's own profile bind the process design the order instantiates?
 * Every process instantiates a process design: the order's agreement names it in
 * its provenance leaf (`processDesignHash`), and a seller accepts only orders
 * under process designs it has bound. Run on EVERY seller acceptance path — the
 * offer, the race draft, the quote request — before any signature.
 *
 * The bound set is read through `readProfile` at acceptance time, from the
 * seller's own profile; it is never a value the caller passes in. Refuses an
 * agreement with no provenance leaf, a missing reader, a profile that cannot
 * be read, and a process design the profile does not bind. Given `path`, also
 * refuses an order on a path the binding does not accept (`acceptedPaths`).
 * A refusal names the process design by its derived slug and its full hash.
 */
export async function checkSellerBindsProcessDesign(
    agreement: Agreement,
    seller: Address,
    readProfile?: MemberProfileReader,
    path?: ResolutionUniverse,
): Promise<ProcessDesignBindingCheck> {
    const processDesignHash = agreement.provenance?.processDesignHash;
    if (!processDesignHash) {
        return { ok: false, reason: "the order names no process design: its agreement carries no provenance leaf, and every process instantiates a process design" };
    }
    const named = `process design ${deriveProcessDesignSlug(processDesignHash)} (${processDesignHash})`;
    if (!readProfile) {
        return { ok: false, reason: `no member-profile reader is given, so whether the seller has bound ${named} cannot be read` };
    }
    let profile: MemberProfileMetadata | null;
    try {
        profile = await readProfile(seller);
    } catch {
        return { ok: false, reason: `the seller's profile could not be read (MembersRegistry → metadataURI → IPFS), so whether it has bound ${named} cannot be checked` };
    }
    if (!profile) {
        return { ok: false, reason: `the seller ${seller} publishes no member profile, so it has bound no process design, ${named} included` };
    }
    const bound = (profile.processDesignBindings ?? [])
        .some((b) => hexEqual(b.processDesignHash, processDesignHash));
    if (!bound) {
        return { ok: false, reason: `the seller ${seller} has not bound ${named} in its member profile` };
    }
    if (path !== undefined && !acceptedPaths(profile, processDesignHash).includes(path)) {
        return { ok: false, reason: `the seller ${seller}'s binding of ${named} does not accept the ${path} path` };
    }
    return { ok: true };
}
