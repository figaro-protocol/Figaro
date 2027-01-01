/**
 * userEndpoints — per-user runtime endpoint overrides.
 *
 * The endpoints a build names are only DEFAULTS. The chain endpoint a build
 * names for a chain is a free public one, a courtesy for a first look and
 * never a provider key; a visitor who needs more brings its own access and
 * pays for it. A build for a public chain names no IPFS node (wallet pins →
 * wallet pays → wallet erases). These overrides are the user's, stored in
 * localStorage, consulted at call time by the IpfsService seam and at
 * module load by the public client (`publicClient.ts`), whose RPC wagmi's
 * config also reads (an RPC change applies on reload).
 */
import { readJsonStorage, writeJsonStorage } from "@/lib/shared/storage";
import { activeChain } from "@/lib/shared/chains";

/** The local storage key of the reader's own endpoints. */
export const USER_ENDPOINTS_STORAGE_KEY = "figaro.user-endpoints";

/** The route where any visitor enters its own endpoints. */
export const OWN_ENDPOINTS_HREF = "/endpoints";

/** Whether `pathname` is a page of that form: `/endpoints`, or the member
 *  step `/members/endpoints`, with or without the trailing slash. */
export function isOwnEndpointsPath(pathname: string): boolean {
    return pathname.replace(/\/$/, "").endsWith(OWN_ENDPOINTS_HREF);
}

export interface UserEndpointOverrides {
    /** JSON-RPC endpoint for chain reads (the user's own provider key), on
     *  ONE chain: an endpoint serves the chain it is on and no other, so it
     *  is stored under its chain id and read for the page's chain. */
    rpcUrl?: string;
    /** A second JSON-RPC endpoint the reader names for the same chain, stored
     *  under its chain id as `rpcUrl` is. The data explorer asks it for the
     *  same order events over the same blocks and says whether the two
     *  endpoints agree (`crossCheckEmitters`); nothing is ever read from it in
     *  the place of `rpcUrl`. Unset = no comparison. */
    crossCheckRpcUrl?: string;
    /** Kubo API endpoint pins land on (the user's own node — they pay, they erase). */
    ipfsApiUrl?: string;
    /** A pinning service the user chose: the base URL of its API, reached
     *  under a bearer token through the interface `pinServiceInterface` names
     *  (`contentPublishers.ts`). Used only with `pinServiceToken`. A service
     *  that takes uploads serves when no node is set; a service that pins an
     *  address serves beside a node, which provides the content. */
    pinServiceUrl?: string;
    /** The name of the interface the service at `pinServiceUrl` speaks, as
     *  registered by `registerPinServiceInterface`. */
    pinServiceInterface?: string;
    /** The user's own token for `pinServiceUrl`: sent only to that URL, never
     *  shipped in a build, never pinned or published. */
    pinServiceToken?: string;
    /** IPFS gateway content is read through. */
    ipfsGatewayUrl?: string;
    /** Nominatim-compatible search endpoint typed addresses resolve
     *  through — called directly from the browser (no operator server in
     *  between); OpenStreetMap's public instance by default, the user's
     *  own instance if set. */
    geocodeUrl?: string;
    /** An ANALYST to ask free-form questions of on `/data/explore`. An analyst
     *  is an agent anyone runs over the public event log — operator-hosted
     *  for a site's public analyses, user-run for analyses that also read the
     *  private substance that user OWNS or BOUGHT (the first-class case, which
     *  is why this is a per-reader endpoint and not a site service). Unset =
     *  no prompt box; the page's deterministic views are read by this browser
     *  either way. */
    analystUrl?: string;
    /** The bearer token the analyst at `analystUrl` wrote at its start (its
     *  `/prompt` route asks for it). A per-reader convenience stored beside the
     *  URL it belongs to: sent only to the reader's own `analystUrl`, never to
     *  a deployment default, never pinned or published. */
    analystToken?: string;
}

/** The host of an endpoint's URL, for a page to name it: never the whole
 *  address, which may carry a key in its path or query. Null when there is no
 *  URL or it does not parse. */
export function hostOf(url: string | null | undefined): string | null {
    if (!url) return null;
    try {
        return new URL(url).host;
    } catch {
        return null;
    }
}

/** An endpoint is an http(s) base URL with a host — anything else is refused
 *  outright rather than handed to `fetch`. The one sanitizer every endpoint
 *  resolver shares (relay, analyst, and the overrides below). */
export function sanitizeEndpointUrl(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    if (!/^https?:\/\//.test(trimmed) || hostOf(trimmed) === null) return undefined;
    return trimmed.replace(/\/$/, "");
}

/** A bearer token is one run of printable ASCII — anything else is dropped
 *  rather than placed in a request header. */
function sanitizeBearerToken(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    return /^[\x21-\x7e]+$/.test(trimmed) ? trimmed : undefined;
}

/** An interface name is one run of lowercase letters, digits and hyphens. */
function sanitizeInterfaceName(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    return /^[a-z0-9][a-z0-9-]*$/.test(trimmed) ? trimmed : undefined;
}

/** What the browser stores: the reader's endpoints, the RPC ones by chain id. */
type StoredEndpoints = Omit<UserEndpointOverrides, "rpcUrl" | "crossCheckRpcUrl"> & {
    rpcUrls?: Record<string, unknown>;
    crossCheckRpcUrls?: Record<string, unknown>;
};

function readStored(): StoredEndpoints {
    return readJsonStorage<StoredEndpoints>(USER_ENDPOINTS_STORAGE_KEY, {});
}

/** The reader's endpoints, the RPC one being `chainId`'s (the page's chain by default). */
export function readUserEndpoints(chainId: number = activeChain.id): UserEndpointOverrides {
    const raw = readStored();
    return {
        rpcUrl: sanitizeEndpointUrl(raw.rpcUrls?.[String(chainId)]),
        crossCheckRpcUrl: sanitizeEndpointUrl(raw.crossCheckRpcUrls?.[String(chainId)]),
        ipfsApiUrl: sanitizeEndpointUrl(raw.ipfsApiUrl),
        pinServiceUrl: sanitizeEndpointUrl(raw.pinServiceUrl),
        pinServiceToken: sanitizeBearerToken(raw.pinServiceToken),
        pinServiceInterface: sanitizeInterfaceName(raw.pinServiceInterface),
        ipfsGatewayUrl: sanitizeEndpointUrl(raw.ipfsGatewayUrl),
        geocodeUrl: sanitizeEndpointUrl(raw.geocodeUrl),
        analystUrl: sanitizeEndpointUrl(raw.analystUrl),
        analystToken: sanitizeBearerToken(raw.analystToken),
    };
}

/** One chain's entry of a per-chain map set to `url`, every other chain's
 *  entry kept as it was; an empty `url` clears that chain's entry. */
function withChainEntry(stored: Record<string, unknown> | undefined, chainId: number, url: string | undefined): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [id, value] of Object.entries(stored ?? {})) {
        const kept = sanitizeEndpointUrl(value);
        if (kept && id !== String(chainId)) out[id] = kept;
    }
    const own = sanitizeEndpointUrl(url);
    if (own) out[String(chainId)] = own;
    return out;
}

/** Store the reader's endpoints; `next.rpcUrl` and `next.crossCheckRpcUrl`
 *  are `chainId`'s (the page's chain by default), and every other chain's
 *  entry is kept as it was. */
export function writeUserEndpoints(next: UserEndpointOverrides, chainId: number = activeChain.id): void {
    const stored = readStored();
    writeJsonStorage(USER_ENDPOINTS_STORAGE_KEY, {
        rpcUrls: withChainEntry(stored.rpcUrls, chainId, next.rpcUrl),
        crossCheckRpcUrls: withChainEntry(stored.crossCheckRpcUrls, chainId, next.crossCheckRpcUrl),
        ipfsApiUrl: sanitizeEndpointUrl(next.ipfsApiUrl),
        pinServiceUrl: sanitizeEndpointUrl(next.pinServiceUrl),
        pinServiceToken: sanitizeBearerToken(next.pinServiceToken),
        pinServiceInterface: sanitizeInterfaceName(next.pinServiceInterface),
        ipfsGatewayUrl: sanitizeEndpointUrl(next.ipfsGatewayUrl),
        geocodeUrl: sanitizeEndpointUrl(next.geocodeUrl),
        analystUrl: sanitizeEndpointUrl(next.analystUrl),
        analystToken: sanitizeBearerToken(next.analystToken),
    });
}
