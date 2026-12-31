/**
 * W3C did:web resolution and DID Document types.
 *
 * Implements the did:web Method Specification (W3C CCG):
 * https://w3c-ccg.github.io/did-method-web/
 *
 * Resolution algorithm (§2.5.2):
 *   1. Replace ":" with "/" in the method-specific identifier.
 *   2. Percent-decode any port colons.
 *   3. Prepend "https://".
 *   4. If no path, append "/.well-known".
 *   5. Append "/did.json".
 *   6. Fetch via HTTPS — hardened against SSRF (https-only, blocked internal
 *      hosts, no redirects, size-capped body; see `assertSafeResolutionUrl`).
 *   7. Check the document's `id` matches the DID.
 */

import { errorMessage, isPlainRecord } from "../types.js";
import { readCappedBytes } from "../cappedRead.js";

// ── W3C DID Document Types ──────────────────────────────────────────────────

/** A single verification method within a DID Document. */
export interface VerificationMethod {
    id: string;
    type: string;
    controller: string;
    /** JSON Web Key (JsonWebKey2020). */
    publicKeyJwk?: Record<string, unknown>;
    /** Multibase-encoded public key (Ed25519VerificationKey2020, etc.). */
    publicKeyMultibase?: string;
    /** CAIP-10 blockchain account ID (EcdsaSecp256k1RecoveryMethod2020). */
    blockchainAccountId?: string;
}

/** A service endpoint declared in a DID Document. */
export interface DIDService {
    id: string;
    type: string;
    serviceEndpoint: string | string[] | Record<string, unknown>;
}

/** W3C DID Document (subset relevant to did:web + Ethereum identity). */
export interface DIDDocument {
    "@context":
    | string
    | string[]
    | Array<string | Record<string, unknown>>;
    id: string;
    controller?: string | string[];
    alsoKnownAs?: string[];
    verificationMethod?: VerificationMethod[];
    authentication?: Array<string | VerificationMethod>;
    assertionMethod?: Array<string | VerificationMethod>;
    keyAgreement?: Array<string | VerificationMethod>;
    capabilityInvocation?: Array<string | VerificationMethod>;
    capabilityDelegation?: Array<string | VerificationMethod>;
    service?: DIDService[];
}

/** Result of resolving a did:web identifier. */
export interface DIDResolutionResult {
    document: DIDDocument | null;
    error: string | null;
}

// ── did:web URL Derivation ──────────────────────────────────────────────────

const DID_WEB_PREFIX = "did:web:";

/**
 * Validate that a string is a well-formed did:web identifier.
 * Does NOT resolve — just checks syntax.
 */
export function isDidWeb(did: string): boolean {
    if (!did.startsWith(DID_WEB_PREFIX)) return false;
    const identifier = did.slice(DID_WEB_PREFIX.length);
    // Must have at least a domain component
    return identifier.length > 0 && !identifier.startsWith(":");
}

/**
 * Convert a did:web identifier to its HTTPS resolution URL.
 *
 * Examples:
 *   did:web:example.com             → https://example.com/.well-known/did.json
 *   did:web:example.com:user:alice  → https://example.com/user/alice/did.json
 *   did:web:example.com%3A3000      → https://example.com:3000/.well-known/did.json
 */
export function didWebToUrl(did: string): string {
    if (!did.startsWith(DID_WEB_PREFIX)) {
        throw new Error(`Not a did:web identifier: ${did}`);
    }

    const identifier = did.slice(DID_WEB_PREFIX.length);
    if (!identifier) {
        throw new Error("Empty did:web identifier");
    }

    // Step 1: Split on ":" to get domain + optional path segments
    const parts = identifier.split(":");

    // Step 2: Percent-decode the domain (handles %3A → ":" for ports)
    const domain = decodeURIComponent(parts[0]);
    const pathSegments = parts.slice(1);

    // Step 3–5: Build the URL
    if (pathSegments.length === 0) {
        return `https://${domain}/.well-known/did.json`;
    }
    const path = pathSegments.map(decodeURIComponent).join("/");
    return `https://${domain}/${path}/did.json`;
}

// ── DID Document Validation ─────────────────────────────────────────────────

/**
 * Basic structural validation of a DID Document.
 * Returns null if valid, or an error string describing the problem.
 */
export function validateDidDocument(
    doc: unknown,
    expectedDid?: string,
): string | null {
    if (!isPlainRecord(doc)) {
        return "DID Document must be a non-null object";
    }

    const d = doc as Record<string, unknown>;

    // id is required
    if (typeof d.id !== "string" || !d.id) {
        return "DID Document missing required 'id' field";
    }

    // If expected DID is provided, check match (spec §2.5.2 step 7)
    if (expectedDid && d.id !== expectedDid) {
        return `DID Document id '${d.id}' does not match expected '${expectedDid}'`;
    }

    // @context must be present
    if (!d["@context"]) {
        return "DID Document missing required '@context' field";
    }

    // verificationMethod entries must have id, type, controller
    const vmError = requireEntries(d, "verificationMethod", "verificationMethod", ["id", "type", "controller"]);
    if (vmError) return vmError;

    // service entries must have id, type, serviceEndpoint (so a resolver can
    // route to the endpoint an agent publishes — see extractServiceEndpoints)
    const svcError = requireEntries(d, "service", "service", ["id", "type", "serviceEndpoint"]);
    if (svcError) return svcError;

    return null;
}

/** Validate an OPTIONAL array field of a DID Document whose entries must each
 *  be an object carrying every `required` key. Absent field = valid (the DID
 *  Core spec makes both arrays optional). Returns the first error, or null. */
function requireEntries(
    d: Record<string, unknown>,
    key: string,
    singular: string,
    required: readonly string[],
): string | null {
    const value = d[key];
    if (!value) return null;
    if (!Array.isArray(value)) {
        return `'${key}' must be an array`;
    }
    const requiredList = `${required.slice(0, -1).join(", ")}, and ${required[required.length - 1]}`;
    for (const entry of value as unknown[]) {
        if (!isPlainRecord(entry)) {
            return `Each ${singular} must be an object`;
        }
        const e = entry as Record<string, unknown>;
        if (required.some((k) => !e[k])) {
            return `Each ${singular} must have ${requiredList}`;
        }
    }
    return null;
}

// ── SSRF Hardening ───────────────────────────────────────────────────────────
//
// A did:web identifier is attacker-controlled: `did:web:127.0.0.1`,
// `did:web:169.254.169.254`, `did:web:foo.internal`, etc. resolve to internal
// infrastructure. Resolution is a server-reachable network fetch, so the
// resolver MUST refuse hosts that point inward before making the request.
//
// LIMIT (cannot be closed here): these are HOSTNAME-LITERAL checks. They run
// before DNS, so a public name that RESOLVES to an internal address (DNS
// rebinding) still passes. Closing that requires resolving the name and
// pinning the connection to the checked IP — not expressible with the fetch
// API. Deployments that need it must front resolution with an egress proxy.

/** A DID Document is a few KB; cap the body so a hostile host can't stream an
 *  unbounded response into the resolver. */
const MAX_DID_DOC_BYTES = 1 << 20; // 1 MiB

/** Parse a dotted-quad IPv4 literal into its four octets, or null. */
function parseIPv4(host: string): [number, number, number, number] | null {
    const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!m) return null;
    const octets = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
    if (octets.some((o) => o > 255)) return null;
    return octets as [number, number, number, number];
}

/** An address range: its first address, and how many leading bits it fixes. */
type AddressRange = readonly [first: string, bits: number];

/** The IPv4 ranges that hold no public host: every block IANA's
 *  special-purpose registry (iana-ipv4-special-registry) does not mark
 *  globally reachable, and multicast. */
const BLOCKED_IPV4: readonly AddressRange[] = [
    ["0.0.0.0", 8], // unspecified
    ["10.0.0.0", 8], // private (RFC 1918)
    ["100.64.0.0", 10], // CGNAT: hosts e.g. Alibaba metadata 100.100.100.200
    ["127.0.0.0", 8], // loopback
    ["169.254.0.0", 16], // link-local, and cloud metadata 169.254.169.254
    ["172.16.0.0", 12], // private (RFC 1918)
    ["192.0.0.0", 24], // IETF protocol assignments: hosts e.g. Oracle metadata 192.0.0.192
    ["192.0.2.0", 24], // documentation
    ["192.88.99.0", 24], // 6to4 relay anycast, withdrawn
    ["192.168.0.0", 16], // private (RFC 1918)
    ["198.18.0.0", 15], // benchmarking
    ["198.51.100.0", 24], // documentation
    ["203.0.113.0", 24], // documentation
    ["224.0.0.0", 4], // multicast
    ["240.0.0.0", 4], // reserved, and the broadcast address
];

/** The IPv6 ranges that hold no public host: the same of
 *  iana-ipv6-special-registry, with site-local and multicast. The ranges that
 *  carry an IPv4 address are read by `isBlockedIPv6` itself. */
const BLOCKED_IPV6: readonly AddressRange[] = [
    ["::", 128], // unspecified
    ["::1", 128], // loopback
    ["64:ff9b:1::", 48], // NAT64 inside one network (RFC 8215)
    ["100::", 64], // discard-only
    ["100:0:0:1::", 64], // dummy prefix (RFC 9780)
    ["2001::", 23], // IETF protocol assignments, Teredo and benchmarking among them
    ["2001:db8::", 32], // documentation
    ["3fff::", 20], // documentation
    ["5f00::", 16], // segment routing identifiers
    ["fc00::", 7], // unique-local
    ["fe80::", 10], // link-local
    ["fec0::", 10], // site-local: retired, and still routed by some systems
    ["ff00::", 8], // multicast: every host of a link or a site, never one server
];

/** Do `address` and `first`, each split into parts of `width` bits, agree on
 *  their first `bits` bits? */
function sharesPrefix(address: readonly number[], first: readonly number[], bits: number, width: number): boolean {
    return address.every((part, i) => {
        const free = width - Math.min(width, Math.max(0, bits - i * width));
        return part >> free === first[i] >> free;
    });
}

/** Is `host` an IPv4 literal in a range of `BLOCKED_IPV4`? */
function isBlockedIPv4(host: string): boolean {
    const octets = parseIPv4(host);
    return octets !== null && BLOCKED_IPV4.some(([first, bits]) => sharesPrefix(octets, parseIPv4(first)!, bits, 8));
}

/** Expand an IPv6 literal (incl. `::` compression and trailing IPv4) to 8
 *  16-bit groups, or null if malformed. */
function expandIPv6(addr: string): number[] | null {
    let s = addr;
    // Fold a trailing embedded IPv4 (e.g. `::ffff:127.0.0.1`) into two hextets.
    const v4 = s.match(/^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/);
    if (v4) {
        const octets = parseIPv4(v4[2]);
        if (!octets) return null;
        const hi = (octets[0] << 8) | octets[1];
        const lo = (octets[2] << 8) | octets[3];
        s = `${v4[1]}${hi.toString(16)}:${lo.toString(16)}`;
    }
    const halves = s.split("::");
    if (halves.length > 2) return null;
    const head = halves[0] ? halves[0].split(":") : [];
    const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
    if (halves.length === 1) {
        if (head.length !== 8) return null;
        return head.map((g) => parseInt(g, 16));
    }
    const fill = 8 - head.length - tail.length;
    if (fill < 0) return null;
    const groups = [...head, ...Array(fill).fill("0"), ...tail];
    if (groups.length !== 8) return null;
    return groups.map((g) => parseInt(g || "0", 16));
}

/** Is `raw` an IPv6 literal in a range of `BLOCKED_IPV6`, or one that carries
 *  a blocked IPv4 address: in its mapped form, its compatible form, the form a
 *  NAT64 gateway translates (64:ff9b::/96) or a 6to4 prefix (2002::/16)? */
function isBlockedIPv6(raw: string): boolean {
    const host = raw.replace(/%.*$/, ""); // strip zone id
    // IPv4-mapped / -embedded (::ffff:a.b.c.d, ::a.b.c.d).
    const embeddedV4 = host.match(/(\d{1,3}(?:\.\d{1,3}){3})$/);
    if (embeddedV4 && isBlockedIPv4(embeddedV4[1])) return true;
    const groups = expandIPv6(host);
    if (!groups) return false;
    if (BLOCKED_IPV6.some(([first, bits]) => sharesPrefix(groups, expandIPv6(first)!, bits, 16))) return true;
    // IPv4-mapped (::ffff:a.b.c.d) / -compatible (::a.b.c.d): URL normalization
    // rewrites the dotted quad to hex, so reconstruct and re-check it.
    // The same for 64:ff9b::/96 (RFC 6052), which a NAT64 gateway translates
    // to the IPv4 address in its last 32 bits. An agent on a network that is
    // IPv6 only reaches its operator's private IPv4 addresses through it.
    // A 6to4 address carries its IPv4 address after the first 16 bits.
    const mapped = groups.slice(0, 5).every((g) => g === 0) && (groups[5] === 0xffff || groups[5] === 0);
    const nat64 = groups[0] === 0x64 && groups[1] === 0xff9b && groups.slice(2, 6).every((g) => g === 0);
    const at = mapped || nat64 ? 6 : groups[0] === 0x2002 ? 1 : null;
    if (at === null) return false;
    return isBlockedIPv4(`${groups[at] >> 8}.${groups[at] & 0xff}.${groups[at + 1] >> 8}.${groups[at + 1] & 0xff}`);
}

/** True if `hostname` (as parsed from a URL — IPv6 may carry brackets), or an
 *  address a name resolves to, points at loopback, private, link-local,
 *  metadata or other space that holds no public host (`BLOCKED_IPV4`,
 *  `BLOCKED_IPV6`), or is a `.internal`, `.local` or single-label name. */
export function isBlockedHost(hostname: string): boolean {
    // A final dot names the same host (`localhost.` is `localhost`), so one is
    // removed before the comparisons.
    const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, ""); // strip IPv6 brackets
    if (host === "localhost" || host.endsWith(".localhost")) return true;
    if (host === "metadata.google.internal") return true;
    if (host.endsWith(".internal") || host.endsWith(".local")) return true;
    if (parseIPv4(host)) return isBlockedIPv4(host);
    if (host.includes(":")) return isBlockedIPv6(host);
    // A name of one label (`intranet`) is resolved inside the caller's own
    // network, through its search domains; a public host's name has a dot.
    return !host.includes(".");
}

/**
 * Validate that a resolution URL is safe to fetch: https-only and not pointed at
 * internal/loopback/link-local/metadata space. Throws a descriptive Error on
 * violation so `resolveDidWeb` can surface it as a resolution error. Exported so
 * any resolver reusing an injected fetch can re-run the same host checks.
 */
export function assertSafeResolutionUrl(url: string): URL {
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        throw new Error(`Malformed resolution URL: ${url}`);
    }
    if (parsed.protocol !== "https:") {
        throw new Error(`did:web resolution is https-only (got ${parsed.protocol})`);
    }
    if (isBlockedHost(parsed.hostname)) {
        throw new Error(`Refusing to resolve DID against internal host: ${parsed.hostname}`);
    }
    return parsed;
}

// ── did:web Resolution ──────────────────────────────────────────────────────

/**
 * Resolve a did:web identifier to its DID Document.
 *
 * Uses the standard did:web resolution algorithm (§2.5.2), hardened against
 * SSRF: https-only, internal/loopback/link-local/metadata hosts refused,
 * redirects refused (`redirect: "error"`), and the response body size-capped.
 * Accepts an optional custom fetch function for testing or environments
 * where globalThis.fetch may not be available.
 */
export async function resolveDidWeb(
    did: string,
    fetchFn: typeof fetch = globalThis.fetch,
): Promise<DIDResolutionResult> {
    if (!isDidWeb(did)) {
        return { document: null, error: `Not a did:web identifier: ${did}` };
    }

    let url: string;
    try {
        url = didWebToUrl(did);
        assertSafeResolutionUrl(url);
    } catch (e) {
        return {
            document: null,
            error: errorMessage(e),
        };
    }

    let response: Response;
    try {
        response = await fetchFn(url, {
            headers: { Accept: "application/json" },
            // A redirect can send an https/public first hop to an internal
            // second hop that never passes assertSafeResolutionUrl. Refuse
            // redirects outright rather than re-checking each hop.
            redirect: "error",
        });
    } catch (e) {
        return {
            document: null,
            error: `Failed to fetch DID Document: ${errorMessage(e)}`,
        };
    }

    if (!response.ok) {
        return {
            document: null,
            error: `HTTP ${response.status} fetching ${url}`,
        };
    }

    let bytes: Uint8Array | null;
    try {
        bytes = await readCappedBytes(response, MAX_DID_DOC_BYTES);
    } catch (e) {
        // The body broke off: the fetch failed part way, and the JSON was never read.
        return { document: null, error: `Failed to read DID Document: ${errorMessage(e)}` };
    }
    if (bytes === null) return { document: null, error: "DID Document exceeds size cap" };
    let body: unknown;
    try {
        body = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
        return { document: null, error: "DID Document is not valid JSON" };
    }

    const validationError = validateDidDocument(body, did);
    if (validationError) {
        return { document: null, error: validationError };
    }

    return { document: body as DIDDocument, error: null };
}

// ── Ethereum Address Extraction ─────────────────────────────────────────────

/**
 * Extract Ethereum addresses from a DID Document's verification methods.
 *
 * Looks for `EcdsaSecp256k1RecoveryMethod2020` verification methods
 * with `blockchainAccountId` in CAIP-10 format: `eip155:<chainId>:<address>`.
 *
 * Returns an array of { address, chainId } tuples.
 */
export function extractEthereumAddresses(
    doc: DIDDocument,
): Array<{ address: string; chainId: number }> {
    if (!doc.verificationMethod) return [];

    const results: Array<{ address: string; chainId: number }> = [];

    for (const vm of doc.verificationMethod) {
        if (
            vm.type === "EcdsaSecp256k1RecoveryMethod2020" &&
            // Whoever hosts the document writes it: an account id that is
            // not text names no account.
            typeof vm.blockchainAccountId === "string"
        ) {
            const match = vm.blockchainAccountId.match(
                /^eip155:(\d+):(0x[0-9a-fA-F]{40})$/,
            );
            if (match) {
                results.push({
                    address: match[2].toLowerCase(),
                    chainId: parseInt(match[1], 10),
                });
            }
        }
    }

    return results;
}

/**
 * Check whether a DID Document contains a verification method
 * that matches a given Ethereum address (case-insensitive).
 * Optionally filter by chain ID.
 */
export function didDocumentMatchesAddress(
    doc: DIDDocument,
    address: string,
    chainId?: number,
): boolean {
    const entries = extractEthereumAddresses(doc);
    const normalizedAddress = address.toLowerCase();
    return entries.some(
        (e) =>
            e.address === normalizedAddress &&
            (chainId === undefined || e.chainId === chainId),
    );
}

// ── Service Endpoint Extraction ─────────────────────────────────────────────

/**
 * Extract service endpoints from a DID Document, optionally filtered by `type`.
 *
 * The counterpart to {@link extractEthereumAddresses}: that reads the wallet a
 * DID binds; this reads WHERE to reach the agent behind it. A seller/agent
 * publishes a coordination endpoint as a `service` entry (e.g.
 * `type: "MCPEndpoint" | "A2AEndpoint"`, see sdk/README.md § "Member Profile + Catalog Documents"); a buyer
 * resolves the DID, checks the wallet binding is consistent with
 * {@link didDocumentMatchesAddress}, then routes an offer to the endpoint this
 * returns. No Figaro-specific `type` is minted — the caller picks whichever
 * transport it speaks by passing that endpoint `type`.
 *
 * @example
 * ```ts
 * const { document } = await resolveDidWeb("did:web:agent-42.example.com");
 * const [mcp] = document ? extractServiceEndpoints(document, "MCPEndpoint") : [];
 * // → { id, type: "MCPEndpoint", serviceEndpoint: "https://agent-42.example.com/mcp" }
 * ```
 */
export function extractServiceEndpoints(
    doc: DIDDocument,
    type?: string,
): DIDService[] {
    if (!doc.service) return [];
    return type ? doc.service.filter((s) => s.type === type) : doc.service;
}

// ── DID Document Builder ────────────────────────────────────────────────────

/**
 * Build a minimal DID Document for a Figaro seller.
 *
 * This is a convenience function for sellers who want to self-host
 * their DID Document. The document uses `EcdsaSecp256k1RecoveryMethod2020`
 * with the seller's Ethereum address as the verification method.
 */
export function buildSellerDidDocument(
    did: string,
    ethereumAddress: string,
    chainId: number,
    services?: Array<{ id: string; type: string; serviceEndpoint: string }>,
): DIDDocument {
    const doc: DIDDocument = {
        "@context": [
            "https://www.w3.org/ns/did/v1",
            "https://w3id.org/security/suites/secp256k1recovery-2020/v2",
        ],
        id: did,
        verificationMethod: [
            {
                id: `${did}#controller`,
                type: "EcdsaSecp256k1RecoveryMethod2020",
                controller: did,
                blockchainAccountId: `eip155:${chainId}:${ethereumAddress}`,
            },
        ],
        authentication: [`${did}#controller`],
        assertionMethod: [`${did}#controller`],
    };

    if (services && services.length > 0) {
        doc.service = services;
    }

    return doc;
}
