/**
 * Shared IPFS transport and URI resolution.
 *
 * Owns the publish of JSON, blobs and files through the visitor's own node
 * or pinning service (the publishers of `contentPublishers.ts`), the one check
 * of each address they report, URI construction, and gateway fetch resolution,
 * so runtime surfaces do not duplicate any of it.
 */

import { type SafeJsonResponse } from "@/lib/shared/safeJson";
import { readUserEndpoints, sanitizeEndpointUrl } from "@/lib/shared/userEndpoints";
import { checkContentAddress, parseIpfsUri } from "@figaro-protocol/sdk";
import {
    DEFAULT_PIN_SERVICE_INTERFACE,
    nodePublisher,
    pinServiceInterface,
    type AddressPinner,
    type ContentPublisher,
} from "@/lib/shared/contentPublishers";
import { readCappedBytes } from "@figaro-protocol/sdk";
import { sleep } from "@figaro-protocol/sdk";

// Build-baked DEFAULT for reads only — a user's runtime gateway override wins
// at call time via the accessors below.
const IPFS_GATEWAY_URL =
    process.env.NEXT_PUBLIC_IPFS_GATEWAY_URL ?? "http://127.0.0.1:8080";

/**
 * Where a publish from this browser pins, at call time. No build carries a
 * pinning account: each publishing wallet pins through a node or a service of
 * its own (`docs/SHIP_READINESS.md` Task 6).
 *
 * - The bytes go to the wallet's own node; else to its own pinning service,
 *   when that service takes uploads; else to the node the build names
 *   (`NEXT_PUBLIC_IPFS_API_URL`: the devnet's local Kubo; a public build
 *   names none).
 * - A pinning service that pins an address (`contentPublishers.ts`) takes no
 *   bytes. It pins, beside the node that took them, the address that node
 *   provides. With no node it cannot serve, and the publish is refused with
 *   `ADDRESS_SERVICE_NEEDS_NODE_LINE`.
 * - With nowhere to pin, the publish is refused with `NO_PUBLISH_TARGET_LINE`
 *   and nothing is sent anywhere.
 */
export interface PublishTarget {
    /** The node's API, or the upload service's base URL: where the bytes go. */
    publisher: ContentPublisher;
    /** The node's API when the bytes go to a node, else null. */
    node: string | null;
    /** The visitor's pinning service in use, and the interface it speaks. */
    service: { api: string; interface: string } | null;
    /** The service that pins the node's address, or null. */
    pinner: AddressPinner | null;
}

/** The one line a publishing page shows when this browser has nowhere to pin. */
export const NO_PUBLISH_TARGET_LINE =
    "This browser has no IPFS node or pinning service set, so it cannot publish.";

/** The line when the pinning service set pins addresses and no node is set. */
export const ADDRESS_SERVICE_NEEDS_NODE_LINE =
    "The pinning service set pins an address a node provides and takes no upload, so it needs an IPFS node of your own to publish.";

/** The refusal of a publish or an erasure with nowhere to pin. */
export class NoPublishTargetError extends Error {
    constructor(line: string = NO_PUBLISH_TARGET_LINE) {
        super(line);
        this.name = "NoPublishTargetError";
    }
}

/** The publish target at call time, or the one line that says why there is none. */
export function activePublishTarget(): PublishTarget | { refused: string } {
    const own = readUserEndpoints();
    const built = sanitizeEndpointUrl(process.env.NEXT_PUBLIC_IPFS_API_URL);
    const atNode = (api: string, service: PublishTarget["service"] = null, pinner: AddressPinner | null = null): PublishTarget =>
        ({ publisher: nodePublisher(api), node: api, service, pinner });
    if (own.pinServiceUrl && own.pinServiceToken) {
        const name = own.pinServiceInterface ?? DEFAULT_PIN_SERVICE_INTERFACE;
        const iface = pinServiceInterface(name);
        if (!iface) return { refused: `No publisher is registered for the pinning service interface "${name}".` };
        const access = { api: own.pinServiceUrl, token: own.pinServiceToken };
        const service = { api: own.pinServiceUrl, interface: name };
        if (iface.takes === "address") {
            const node = own.ipfsApiUrl ?? built;
            return node ? atNode(node, service, iface.pinner(access)) : { refused: ADDRESS_SERVICE_NEEDS_NODE_LINE };
        }
        if (!own.ipfsApiUrl) return { publisher: iface.publisher(access), node: null, service, pinner: null };
    }
    if (own.ipfsApiUrl) return atNode(own.ipfsApiUrl);
    return built ? atNode(built) : { refused: NO_PUBLISH_TARGET_LINE };
}

function requirePublishTarget(): PublishTarget {
    const target = activePublishTarget();
    if ("refused" in target) throw new NoPublishTargetError(target.refused);
    return target;
}

/**
 * The one check of an address a node or a service reports: the bytes sent
 * must hash to it (`checkContentAddress`). A mismatch, or an address in a
 * form this site cannot recompute, is refused: every reader here refuses
 * such content too.
 */
function requireAddressOf(cid: string, bytes: Uint8Array): string {
    const check = checkContentAddress(cid, bytes);
    if (check === "match") return cid;
    throw new Error(
        check === "mismatch"
            ? `The publisher reported ${cid}, which the content sent does not hash to; the publish is refused.`
            : `The publisher reported ${cid}, a form this site cannot check against the content; the publish is refused.`,
    );
}

/** Canonical Kubo gateway base URL at call time — the single source for
 *  IPFS gateway resolution (user override, else the build default). */
function activeIpfsGatewayUrl(): string {
    return readUserEndpoints().ipfsGatewayUrl ?? IPFS_GATEWAY_URL;
}

/**
 * The gateway CHAIN a read walks: the primary first, then the build's fallback
 * gateway when the primary fails the read. The split exists because no single
 * gateway serves both halves of an open registry well — a dedicated gateway on
 * a pin service answers instantly for everything that service
 * pinned but knows nothing else, while a public gateway reaches content anyone
 * pinned anywhere yet can take many minutes to find a fresh pin. A user's own
 * node override is the whole chain (their node, their choice — no read leaks
 * past it). Read at call time. `||`, not `??`: an
 * EMPTY env value (a devnet .env.local read by `next build`) means "no fallback".
 */
function activeIpfsGatewayUrls(): string[] {
    const override = readUserEndpoints().ipfsGatewayUrl;
    if (override) return [override];
    const fallback = (process.env.NEXT_PUBLIC_IPFS_FALLBACK_GATEWAY_URL || "").replace(/\/$/, "");
    return fallback && fallback !== IPFS_GATEWAY_URL ? [IPFS_GATEWAY_URL, fallback] : [IPFS_GATEWAY_URL];
}

/**
 * Delay before the n-th RE-READ of pinned content no gateway has served yet:
 * 10 s, 20 s, 40 s, then every 60 s for as long as the reader is mounted. A
 * public gateway finds a fresh pin minutes after it is made (measured on
 * ipfs.io: minutes for a profile, ~30 min for a process design), so a surface that
 * read once and gave up shows an identity in place of a name until the user
 * reloads. Readers keep asking on this schedule instead; the content arrives
 * without a reload. Permanent failures (integrity mismatch, unparseable
 * document) are the reader's to exclude — re-reading those changes nothing.
 */
export function contentRetryDelayMs(attempt: number): number {
    return Math.min(10_000 * 2 ** Math.max(0, attempt), 60_000);
}

/** Schedules `retry` after `contentRetryDelayMs(attempt)`, keeping the timer in `timers` so
 *  the reader's unmount clears it (every timer in the set is cleared there). */
export function scheduleContentRetry(timers: Set<ReturnType<typeof setTimeout>>, attempt: number, retry: () => void): void {
    const timer = setTimeout(() => {
        timers.delete(timer);
        retry();
    }, contentRetryDelayMs(attempt));
    timers.add(timer);
}

/** The same `/ipfs/<path>` on every OTHER gateway of the chain, in chain
 *  order — empty when `url` is not a gateway URL of the chain (an http(s)
 *  passthrough locator has no alternate: it names its own host). */
function gatewayAlternates(url: string): string[] {
    const chain = activeIpfsGatewayUrls();
    const owner = chain.find((g) => url.startsWith(`${g}/ipfs/`));
    if (!owner) return [];
    const path = url.slice(owner.length);
    return chain.filter((g) => g !== owner).map((g) => `${g}${path}`);
}

/** Best-effort gateway warm after a pin-service pin: up to three reads,
 *  each bounded, spaced for the gateway's own provider lookup; a miss is
 *  silent (the content is pinned regardless; the gateway serves it later). */
async function warmPublicGateway(cid: string, gatewayUrl: string): Promise<void> {
    if (typeof window === "undefined" || /^https?:\/\/(127\.0\.0\.1|localhost)/.test(gatewayUrl)) return;
    for (let attempt = 0; attempt < 3; attempt++) {
        try {
            const res = await fetch(`${gatewayUrl}/ipfs/${cid}`, { signal: AbortSignal.timeout(60_000), cache: "no-store" });
            if (res.ok) return;
        } catch {
            // timeout / network — retry below
        }
        await sleep(10_000);
    }
}

/**
 * The single resolver from a content URI to a gateway HTTP URL. Handles
 * `ipfs://CID`, `/ipfs/path`, `http(s)://` passthrough, and bare CIDv0/CIDv1.
 * Returns `null` for empty or unrecognized/unsafe schemes (javascript:, data:,
 * blob:, …). The `IpfsService.resolveFetchUrl` method delegates here; free
 * callers import this directly.
 */
export function resolveContentUri(uri: string, gatewayUrl: string = activeIpfsGatewayUrl()): string | null {
    if (!uri) return null;
    // An IPFS path whose first segment is not a CID is not content: the
    // registries are permissionless, so a wallet can anchor any string as
    // its URI, and a gateway answers such a path with a 400. Absence, never
    // a request.
    if (uri.startsWith("http://") || uri.startsWith("https://")) return uri;
    // `ipfs://CID[/path]`, `/ipfs/CID[/path]` or a bare CID; RA-2: an
    // unrecognized scheme, or a path that names no CID, is refused.
    const parsed = parseIpfsUri(uri);
    return parsed ? `${gatewayUrl}/ipfs/${parsed.cid}${parsed.path}` : null;
}

/**
 * The gateway URL of content a member pinned — a member document (profile,
 * catalog, metadata) or an image `src` — IPFS-only. Identical to
 * `resolveContentUri` EXCEPT a raw `http(s)://` locator returns `null` instead
 * of passing through. Every such URI is chosen by a member through a
 * permissionless registry, and a request to a host the member picked (a
 * hotlinked `<img src="https://attacker/px.png">`, a fetched profile) sends
 * every viewer's IP, User-Agent and load timing to that host — a tracking /
 * deanonymization vector. Through IPFS the viewer's own gateway answers, so
 * the member never chooses the host. Callers read null as absence (a
 * document reads as absent; an image renders its fallback).
 */
export function resolveMemberDocumentUri(uri: string): string | null {
    if (!uri) return null;
    if (uri.startsWith("http://") || uri.startsWith("https://")) return null;
    return resolveContentUri(uri);
}

/**
 * Extract the bare CID from an `ipfs://CID`, `/ipfs/CID` path, or bare CID.
 * Returns `null` for http(s) and unrecognized schemes — only IPFS content is
 * unpinnable, so this is the erasure path's admission check.
 */
export function extractIpfsCid(uri: string): string | null {
    return parseIpfsUri(uri)?.cid ?? null;
}

// ── Capped document retrieval ────────────────────────────────────────────────

/**
 * Byte ceiling for a document body fetched from IPFS/HTTP. An attacker can pin
 * a multi-GB object at a CID and hand it to any reader; buffering it whole would
 * OOM the browser tab (or an agent process) BEFORE the content-hash check that
 * would reject it ever runs. Protocol documents — clause specs, agreements,
 * member catalogs/profiles — are KB-scale; the 5 MB media-upload ceiling
 * (`MAX_FILE_SIZE`) is the largest artifact legitimately pinned, so 8 MB clears
 * every real document with margin while turning a hostile blob into a clean
 * rejection. Pairs with the clause-load depth cap (`MAX_FIELD_DEPTH`).
 */
export const MAX_IPFS_DOCUMENT_BYTES = 8 * 1024 * 1024;

/** The refusal of a body over the cap; `declared` is the Content-Length the
 *  host stated, named when it is what crossed the cap. */
function documentTooLargeError(cap: number, declared: number): Error {
    return new Error(
        `IPFS document exceeds the maximum size of ${cap / (1024 * 1024)} MB` +
            (Number.isFinite(declared) && declared > cap ? ` (saw ${(declared / (1024 * 1024)).toFixed(1)} MB)` : ""),
    );
}

/** Whether `err` is the size cap's refusal (`documentTooLargeError`). The
 *  content is over the cap on every gateway, so it is no document, never a
 *  gateway that did not answer. */
export function isDocumentTooLarge(err: unknown): boolean {
    return err instanceof Error && err.message.startsWith("IPFS document exceeds");
}

/**
 * A capped read of the document `uri` names, with its two misses told apart
 * the one way: the answer when a gateway served the document, `null` when
 * the content is over the size cap (no document, on every gateway), and a
 * rejection when no gateway answered with it (an error status from every
 * gateway, or an unreachable pin), so the caller reads it again later.
 */
export async function gatewayAnswer<R extends { ok: boolean; status: number }>(
    uri: string,
    read: () => Promise<R>,
): Promise<R | null> {
    let answer: R;
    try {
        answer = await read();
    } catch (err) {
        if (isDocumentTooLarge(err)) return null;
        throw err;
    }
    if (!answer.ok) throw new Error(`no gateway answered with ${uri} (status ${answer.status})`);
    return answer;
}

/** A fetched, size-capped body exposed in the `safeJsonFromResponse` shape, so
 *  callers keep piping through `safeJsonFromResponse` / `res.text()` unchanged. */
export interface CappedContentResponse extends SafeJsonResponse {
    status: number;
    statusText: string;
}

export interface CappedFetchOptions {
    /** Byte ceiling for the body; defaults to `MAX_IPFS_DOCUMENT_BYTES`. */
    cap?: number;
    /** Fetch override for injected transports / tests. Defaults to global `fetch`. */
    fetch?: (url: string, init?: RequestInit) => Promise<Response>;
}

/**
 * The body, read through the one capped read (`readCappedBytes`); a body over
 * the cap aborts the request and is refused.
 */
async function readBodyBytesCapped(res: Response, cap: number, controller: AbortController): Promise<Uint8Array> {
    const declared = Number(res.headers?.get?.("content-length"));
    const bytes = await readCappedBytes(res, cap);
    if (bytes === null) {
        controller.abort();
        throw documentTooLargeError(cap, declared);
    }
    return bytes;
}

/**
 * Fetch a content-addressed document with a hard byte cap. Rejects early on a
 * declared Content-Length over the cap, and — never trusting the header —
 * counts bytes off the body stream and aborts mid-download the instant the cap
 * is crossed. Returns a `safeJsonFromResponse`-compatible result; a non-OK
 * response passes through as `{ ok: false }` with an empty body (the caller's
 * existing `!ok → null` branch handles it).
 */
export async function fetchCappedContent(
    url: string,
    options: CappedFetchOptions = {},
): Promise<CappedContentResponse> {
    return walkGatewayChain(url, (u) => fetchCappedContentOnce(u, options));
}

/**
 * Try `url`, then the same path on each other gateway of the chain, until one
 * read succeeds. A failed read is a non-OK status or a thrown network error —
 * a gateway that has not found the content yet answers 504 after its own
 * deadline (ipfs.io: ~30 s), so the fallback engages within that. The size
 * cap's own rejection (`documentTooLargeError`) is NOT a gateway failure and
 * propagates at once: the content is what it is on every gateway. When every
 * gateway fails, the LAST outcome is returned/rethrown, so callers' existing
 * `!ok → null` branches and error handling see exactly what they saw before.
 */
async function walkGatewayChain<T extends { ok: boolean }>(url: string, attempt: (u: string) => Promise<T>): Promise<T> {
    const candidates = [url, ...gatewayAlternates(url)];
    let last: T | undefined;
    let lastError: unknown;
    for (const candidate of candidates) {
        try {
            const res = await attempt(candidate);
            if (res.ok) return res;
            last = res;
            lastError = undefined;
        } catch (err) {
            if (isDocumentTooLarge(err)) throw err;
            lastError = err;
            last = undefined;
        }
    }
    if (last !== undefined) return last;
    throw lastError;
}

async function fetchCappedContentOnce(
    url: string,
    options: CappedFetchOptions,
): Promise<CappedContentResponse> {
    const res = await fetchCappedBinaryOnce(url, options);
    const body = res.bytes === null ? "" : new TextDecoder().decode(res.bytes);
    return { ok: res.ok, status: res.status, statusText: res.statusText, text: async () => body };
}

/** A fetched, size-capped BINARY body — the byte-exact sibling of
 *  `fetchCappedContent` for content whose hash binds the raw bytes (a text
 *  decode round-trip would corrupt them). Same cap enforcement, same
 *  `{ ok: false }` pass-through on a non-OK response (`bytes` null there). */
export async function fetchCappedBinary(
    url: string,
    options: CappedFetchOptions = {},
): Promise<{ ok: boolean; status: number; statusText: string; bytes: Uint8Array | null }> {
    return walkGatewayChain(url, (u) => fetchCappedBinaryOnce(u, options));
}

async function fetchCappedBinaryOnce(
    url: string,
    options: CappedFetchOptions,
): Promise<{ ok: boolean; status: number; statusText: string; bytes: Uint8Array | null }> {
    const cap = options.cap ?? MAX_IPFS_DOCUMENT_BYTES;
    const doFetch = options.fetch ?? ((u: string, init?: RequestInit) => fetch(u, init));
    const controller = new AbortController();
    const res = await doFetch(url, { signal: controller.signal });

    if (!res.ok) {
        return { ok: false, status: res.status, statusText: res.statusText, bytes: null };
    }

    const bytes = await readBodyBytesCapped(res, cap, controller);
    return { ok: true, status: res.status, statusText: res.statusText, bytes };
}

const MAX_FILE_SIZE = 5 * 1024 * 1024;

// A pin/upload must never block its caller indefinitely. An unbounded fetch to
// Kubo that connects but never responds would hang the checkout's order-share
// pin (`shareSignedOrder`) forever. Bound the request so a stalled pin rejects
// and the caller can surface the failure instead of hanging.
const IPFS_REQUEST_TIMEOUT_MS = 8000;

// A small payload keeps the 8s floor above; larger payloads (media up to
// MAX_FILE_SIZE) get a per-megabyte allowance on top, so a legitimate multi-MB
// upload to a slow Kubo isn't aborted mid-flight by the same budget that bounds
// a 2 KB agreement-JSON pin.
const IPFS_TIMEOUT_PER_MB_MS = 8000;

// Ceiling so an uncapped payload can't compute an arbitrarily long timeout —
// pinBlob enforces no size cap (only uploadFile checks MAX_FILE_SIZE), so a
// pathological blob would otherwise stretch the abort budget unbounded. Clamp
// at the budget for a MAX_FILE_SIZE upload.
const IPFS_MAX_REQUEST_TIMEOUT_MS =
    IPFS_REQUEST_TIMEOUT_MS + (MAX_FILE_SIZE / (1024 * 1024)) * IPFS_TIMEOUT_PER_MB_MS;

/** Size-aware request timeout: the 8s floor plus a per-megabyte allowance,
 *  clamped to the MAX_FILE_SIZE budget so an uncapped blob can't hang forever. */
export function ipfsTimeoutForBytes(bytes: number): number {
    return Math.round(
        Math.min(
            IPFS_REQUEST_TIMEOUT_MS + (bytes / (1024 * 1024)) * IPFS_TIMEOUT_PER_MB_MS,
            IPFS_MAX_REQUEST_TIMEOUT_MS,
        ),
    );
}

/** The image types an upload takes. */
export const IMAGE_FILE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif", "image/svg+xml"] as const;

const ALLOWED_FILE_TYPES = new Set<string>([
    ...IMAGE_FILE_TYPES,
    // Affixable DOCUMENTS (a consent clause anchors legal text by keccak256;
    // the artifact pins so a counterparty can verify by rehashing).
    "application/pdf",
    "text/plain",
    "text/markdown",
    "text/html",
]);

interface IpfsPublishResult {
    cid: string;
    uri: string;
    path: string;
    gatewayUrl: string;
}

export interface IpfsService {
    pinJSON(data: unknown): Promise<string>;
    pinBlob(blob: Blob): Promise<string>;
    /** Pin raw bytes as a single RAW block multihashed with keccak-256, so the
     *  CID's digest IS `keccak256(bytes)` — an on-chain keccak fingerprint
     *  doubles as the content address, derivable by any reader with no
     *  registry or pointer. Takes a node: a service that takes uploads refuses
     *  it. Returns the CID the node reports (base32), once the bytes are
     *  checked to hash to it.
     *  Raw blocks cap at 1 MiB — callers pin KB-scale ABI payloads. */
    pinKeccakRawBlock(bytes: Uint8Array): Promise<string>;
    publishJSON(data: unknown): Promise<IpfsPublishResult>;
    uploadFile(file: File): Promise<IpfsPublishResult>;
    /** Remove the pin for a CID at the publish target, the service that pins
     *  the node's address first — the erasure half of pinJSON/pinBlob (wallet
     *  pins → wallet erases). Resolves silently when the CID is already
     *  unpinned: erasing an absence is absence. */
    unpin(cid: string): Promise<void>;
    buildURI(cid: string): string;
    buildPath(cid: string): string;
    buildGatewayUrl(cid: string): string;
    resolveFetchUrl(uri: string): string | null;
}

function buildPublishResult(service: DefaultIpfsService, cid: string): IpfsPublishResult {
    return {
        cid,
        uri: service.buildURI(cid),
        path: service.buildPath(cid),
        gatewayUrl: service.buildGatewayUrl(cid),
    };
}

function validateUploadableFile(file: File): void {
    if (file.size > MAX_FILE_SIZE) {
        throw new Error(`File too large: ${(file.size / 1024 / 1024).toFixed(1)} MB (max ${MAX_FILE_SIZE / 1024 / 1024} MB)`);
    }

    if (!ALLOWED_FILE_TYPES.has(file.type)) {
        throw new Error(`Unsupported file type: ${file.type}`);
    }
}

class DefaultIpfsService implements IpfsService {
    // Resolved per call, not at construction — a runtime endpoint override
    // must apply without a rebuild or reload.
    private get gatewayUrl(): string {
        return activeIpfsGatewayUrl().replace(/\/$/, "");
    }

    async pinJSON(data: unknown): Promise<string> {
        return this.pinBlob(new Blob([JSON.stringify(data)], { type: "application/json" }));
    }

    async pinBlob(blob: Blob): Promise<string> {
        return this.add(blob, "IPFS pin failed", "IPFS pin returned no CID");
    }

    async pinKeccakRawBlock(bytes: Uint8Array): Promise<string> {
        const target = requirePublishTarget();
        const cid = requireAddressOf(
            await target.publisher.putKeccakRawBlock(bytes, ipfsTimeoutForBytes(bytes.byteLength)),
            bytes,
        );
        await this.pinAtService(target, cid);
        return cid;
    }

    async publishJSON(data: unknown): Promise<IpfsPublishResult> {
        return buildPublishResult(this, await this.pinJSON(data));
    }

    async uploadFile(file: File): Promise<IpfsPublishResult> {
        validateUploadableFile(file);
        const cid = await this.add(file, "IPFS upload failed", "IPFS upload returned no CID");
        return buildPublishResult(this, cid);
    }

    async unpin(cid: string): Promise<void> {
        const target = requirePublishTarget();
        if (target.pinner) await target.pinner.unpin(cid);
        await target.publisher.unpin(cid);
    }

    buildURI(cid: string): string {
        return `ipfs://${cid}`;
    }

    buildPath(cid: string): string {
        return `/ipfs/${cid}`;
    }

    buildGatewayUrl(cid: string): string {
        return `${this.gatewayUrl}/ipfs/${cid}`;
    }

    resolveFetchUrl(uri: string): string | null {
        return resolveContentUri(uri, this.gatewayUrl);
    }

    private async add(body: Blob, failureMessage: string, emptyCidMessage: string): Promise<string> {
        const target = requirePublishTarget();
        const answer = await target.publisher.add(body, ipfsTimeoutForBytes(body.size));
        if (!answer.ok) {
            throw new Error(`${failureMessage}: ${answer.status} ${answer.statusText}${answer.detail ? ` — ${answer.detail}` : ""}`);
        }
        if (answer.cid === null) throw new Error(emptyCidMessage);
        const cid = requireAddressOf(answer.cid, new Uint8Array(await body.arrayBuffer()));
        await this.pinAtService(target, cid);
        return cid;
    }

    /**
     * After the address is checked: a service that pins addresses pins it,
     * naming the node's own addresses as providers, and the read chain's
     * gateways are asked for content that sits at a service. A pin-service
     * pin is durable at once, but a PUBLIC gateway serves it only after
     * finding the provider, so each gateway is asked now, in the background,
     * and caches it before anyone else asks; best-effort, never awaited.
     */
    private async pinAtService(target: PublishTarget, cid: string): Promise<void> {
        if (target.pinner) await target.pinner.pin(cid, await target.publisher.origins());
        if (target.publisher.remote || target.pinner) {
            for (const gateway of activeIpfsGatewayUrls()) void warmPublicGateway(cid, gateway);
        }
    }
}

export const DEFAULT_IPFS_SERVICE: IpfsService = new DefaultIpfsService();