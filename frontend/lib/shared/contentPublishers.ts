/**
 * contentPublishers — the ways this browser publishes content: the visitor's
 * own IPFS node, and a pinning service the visitor names in its own settings
 * (`/endpoints`, `userEndpoints.ts`).
 *
 * A pinning service is reached through the interface it speaks. Each
 * interface is registered here under a role name
 * (`registerPinServiceInterface`) and is built from the visitor's own
 * endpoint and token; the visitor's setting names the interface. Nothing
 * branches on a service's name, and a builder adds an interface by
 * registering it.
 *
 * An interface takes content in one of two ways:
 *   - `upload`: the service takes the bytes and answers the address it pinned
 *     them under. It serves a browser with no node.
 *   - `address`: the service pins an address that some node already
 *     provides, and fetches the bytes from that node. It takes no upload, so
 *     it serves only a browser with a node: the node adds and provides the
 *     content, and the service pins its address.
 *
 * Two interfaces are registered here:
 *   - `file-upload`: an upload at `/pinning/pinFileToIPFS`, answered with
 *     `IpfsHash`, and an erasure at `/pinning/unpin/<address>`.
 *   - `pinning-service-api`: the IPFS Pinning Service API
 *     (https://ipfs.github.io/pinning-services-api-spec/): `POST /pins` with
 *     the address and the node's own addresses as `origins`, then
 *     `GET /pins/<requestid>` until the pin reads `pinned` (the spec's four
 *     statuses are `queued`, `pinning`, `pinned` and `failed`), within a
 *     bounded number of reads; `GET /pins?cid=` and
 *     `DELETE /pins/<requestid>` to erase.
 *
 * The publishers report addresses. The caller (`ipfsService.ts`) checks each
 * address against the bytes it sent before anything uses it.
 */

import { safeJsonFromResponse, safeJsonParse } from "@/lib/shared/safeJson";

/** One node's or one upload service's answer to an add: the address it
 *  reports, or its refusal.
 *  @public Consumed by a builder's own upload interface. */
export type AddAnswer =
    | { ok: true; cid: string | null }
    | { ok: false; status: number; statusText: string; detail: string };

/** Where the bytes of a publish go: the visitor's node, or a service that
 *  takes uploads. */
export interface ContentPublisher {
    /** Pins `body`. Resolves to the address the node or the service reports. */
    add(body: Blob, timeoutMs: number): Promise<AddAnswer>;
    /** Pins `bytes` as one raw block multihashed with keccak-256, and resolves
     *  to the address reported. A service that takes uploads refuses it. */
    putKeccakRawBlock(bytes: Uint8Array, timeoutMs: number): Promise<string>;
    /** Removes the pin. Resolves when the content is already unpinned. */
    unpin(cid: string): Promise<void>;
    /** The node's own addresses (multiaddrs ending in `/p2p/<peer>`) that a
     *  service may fetch from; empty for a service. */
    origins(): Promise<string[]>;
    /** Whether the content sits at a remote service, so the read chain's
     *  gateways are asked for it at once. */
    remote: boolean;
}

/** A service that pins an address some node already provides. */
export interface AddressPinner {
    /** Asks the service to pin `cid`, naming `origins` as providers. A pin the
     *  service reports as failed is a refusal with its reason. */
    pin(cid: string, origins: readonly string[]): Promise<void>;
    /** Removes every pin of `cid` at the service. Resolves when none is left. */
    unpin(cid: string): Promise<void>;
}

/** The visitor's own endpoint and token for a pinning service.
 *  @public Consumed by a builder's own interface. */
export interface PinServiceAccess {
    api: string;
    token: string;
}

/** One interface a pinning service may speak, as the settings page lists it. */
export type PinServiceInterface =
    | { takes: "upload"; label: string; publisher(access: PinServiceAccess): ContentPublisher }
    | { takes: "address"; label: string; pinner(access: PinServiceAccess): AddressPinner };

const REQUEST_TIMEOUT_MS = 8000;

/** How many times a pin the Pinning Service API answers as `queued` or
 *  `pinning` is read again, and the wait between two reads: together about
 *  a minute for the service to fetch the content from the visitor's node. */
export const PIN_STATUS_READS = 30;
export const PIN_STATUS_INTERVAL_MS = 2000;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function fetchWithin(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, { ...init, signal: controller.signal });
    } finally {
        clearTimeout(timer);
    }
}

/** The first 300 characters of a refusal's body, trimmed. */
async function answerText(res: Response): Promise<string> {
    return (await res.text().catch(() => "")).trim().slice(0, 300);
}

/** A file to a multipart form under the field `file`. */
function fileForm(body: Blob): FormData {
    const form = new FormData();
    form.append("file", body);
    return form;
}

/** The visitor's own IPFS node, through the node's HTTP API (`/api/v0/…`). */
export function nodePublisher(api: string): ContentPublisher {
    return {
        remote: false,
        async add(body, timeoutMs) {
            const res = await fetchWithin(`${api}/api/v0/add?pin=true`, { method: "POST", body: fileForm(body) }, timeoutMs);
            if (!res.ok) return { ok: false, status: res.status, statusText: res.statusText, detail: "" };
            const result = await safeJsonFromResponse<{ Hash?: unknown }>(res);
            return { ok: true, cid: typeof result?.Hash === "string" && result.Hash ? result.Hash : null };
        },
        async putKeccakRawBlock(bytes, timeoutMs) {
            const res = await fetchWithin(
                `${api}/api/v0/block/put?cid-codec=raw&mhtype=keccak-256&mhlen=-1&pin=true`,
                { method: "POST", body: fileForm(new Blob([bytes as BlobPart])) },
                timeoutMs,
            );
            if (!res.ok) throw new Error(`IPFS block put failed: ${res.status} ${res.statusText}`);
            const result = await safeJsonFromResponse<{ Key?: unknown }>(res);
            if (typeof result?.Key !== "string" || result.Key.length === 0) throw new Error("IPFS block put returned no CID");
            return result.Key;
        },
        async unpin(cid) {
            const res = await fetchWithin(`${api}/api/v0/pin/rm?arg=${encodeURIComponent(cid)}`, { method: "POST" }, REQUEST_TIMEOUT_MS);
            if (res.ok) return;
            // The node answers 500 with a typed message when the pin is already
            // absent: that is the state an unpin exists to reach.
            const body = safeJsonParse<{ Message?: unknown }>(await res.text().catch(() => ""));
            const message = typeof body?.Message === "string" ? body.Message : "";
            if (message.includes("not pinned")) return;
            throw new Error(`IPFS unpin failed: ${res.status} ${res.statusText}${message ? ` — ${message}` : ""}`);
        },
        async origins() {
            // Provider hints are best effort (the specification's own rule): a
            // node that does not answer leaves the service to find providers
            // through the network's routing.
            try {
                const res = await fetchWithin(`${api}/api/v0/id`, { method: "POST" }, REQUEST_TIMEOUT_MS);
                if (!res.ok) return [];
                const body = await safeJsonFromResponse<{ Addresses?: unknown }>(res);
                const addresses = Array.isArray(body?.Addresses) ? body.Addresses : [];
                return addresses.filter((a): a is string => typeof a === "string" && isPublicP2pAddress(a)).slice(0, 20);
            } catch {
                return [];
            }
        },
    };
}

/** A multiaddr a service outside this machine may dial: it names its peer
 *  and is no loopback or private-range address. */
function isPublicP2pAddress(addr: string): boolean {
    if (!addr.includes("/p2p/")) return false;
    return !/^\/ip4\/(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)|^\/ip6\/(::1|fe80:|fc|fd)/i.test(addr);
}

/** The upload interface answered at `/pinning/pinFileToIPFS`. */
const FILE_UPLOAD: PinServiceInterface = {
    takes: "upload",
    label: "Takes uploads at /pinning/pinFileToIPFS and erasures at /pinning/unpin/<address>. Needs no node of your own.",
    publisher: ({ api, token }) => ({
        remote: true,
        async add(body, timeoutMs) {
            const res = await fetchWithin(
                `${api}/pinning/pinFileToIPFS`,
                { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: fileForm(body) },
                timeoutMs,
            );
            if (!res.ok) return { ok: false, status: res.status, statusText: res.statusText, detail: "" };
            const result = await safeJsonFromResponse<{ IpfsHash?: unknown }>(res);
            return { ok: true, cid: typeof result?.IpfsHash === "string" && result.IpfsHash ? result.IpfsHash : null };
        },
        async putKeccakRawBlock() {
            // The caller's publish stays absent by its own design
            // (`witnessContent.ts`: the on-chain fingerprint stays verifiable).
            throw new Error("A pinning service that takes uploads does not take keccak raw blocks; set an IPFS node to publish this content.");
        },
        async unpin(cid) {
            const res = await fetchWithin(
                `${api}/pinning/unpin/${encodeURIComponent(cid)}`,
                { method: "DELETE", headers: { Authorization: `Bearer ${token}` } },
                REQUEST_TIMEOUT_MS,
            );
            // 404: already absent. Any other answer, 403 included (a token
            // scoped to pinning), leaves the content pinned.
            if (res.ok || res.status === 404) return;
            const answer = await answerText(res);
            throw new Error(
                `The pin service refused to unpin ${cid}: ${res.status} ${res.statusText}${answer ? ` — ${answer}` : ""}. The content stays pinned.`,
            );
        },
        async origins() {
            return [];
        },
    }),
};

/** The IPFS Pinning Service API: pins an address, takes no upload. */
const PINNING_SERVICE_API: PinServiceInterface = {
    takes: "address",
    label: "The IPFS Pinning Service API (POST /pins). It pins the address your own node provides and takes no upload, so it needs the IPFS node above.",
    pinner: ({ api, token }) => {
        const auth = { Authorization: `Bearer ${token}` };
        return {
            async pin(cid, origins) {
                const res = await fetchWithin(
                    `${api}/pins`,
                    {
                        method: "POST",
                        headers: { ...auth, "Content-Type": "application/json" },
                        body: JSON.stringify({ cid, origins: [...origins] }),
                    },
                    REQUEST_TIMEOUT_MS,
                );
                if (!res.ok) {
                    const answer = await answerText(res);
                    throw new Error(`The pinning service refused to pin ${cid}: ${res.status} ${res.statusText}${answer ? ` — ${answer}` : ""}`);
                }
                type PinStatus = { requestid?: unknown; status?: unknown; info?: { status_details?: unknown } };
                let answer = await safeJsonFromResponse<PinStatus>(res);
                const requestid = typeof answer?.requestid === "string" ? answer.requestid : "";
                // A pin is published only once the service reads it as
                // pinned; until then the content is retrievable only from the
                // visitor's own node.
                for (let read = 0; ; read++) {
                    const status = answer?.status;
                    if (status === "pinned") return;
                    if (status === "failed") {
                        const details = typeof answer?.info?.status_details === "string" ? ` — ${answer.info.status_details}` : "";
                        throw new Error(`The pinning service could not pin ${cid}${details}`);
                    }
                    if (status !== "queued" && status !== "pinning") {
                        throw new Error(`The pinning service answered the pin of ${cid} with a status the Pinning Service API does not define (${String(status)}), so it is not taken as pinned.`);
                    }
                    if (!requestid || read >= PIN_STATUS_READS) {
                        throw new Error(
                            `The pinning service has not fetched ${cid} yet: its pin still reads "${status}"${requestid ? ` after ${read} reads over about ${Math.round((read * PIN_STATUS_INTERVAL_MS) / 1000)} seconds` : ", and it named no request to read again"}. Nothing is published until it reads "pinned". Keep your IPFS node online, since the service fetches the content from it, and publish again.`,
                        );
                    }
                    if (read > 0) await wait(PIN_STATUS_INTERVAL_MS);
                    const next = await fetchWithin(`${api}/pins/${encodeURIComponent(requestid)}`, { method: "GET", headers: auth }, REQUEST_TIMEOUT_MS);
                    if (!next.ok) {
                        const text = await answerText(next);
                        throw new Error(`The pinning service did not answer for the pin of ${cid}: ${next.status} ${next.statusText}${text ? ` — ${text}` : ""}. Nothing is published until it reads "pinned".`);
                    }
                    answer = await safeJsonFromResponse<PinStatus>(next);
                }
            },
            async unpin(cid) {
                const list = await fetchWithin(
                    `${api}/pins?cid=${encodeURIComponent(cid)}&status=queued,pinning,pinned,failed&limit=1000`,
                    { method: "GET", headers: auth },
                    REQUEST_TIMEOUT_MS,
                );
                if (!list.ok) {
                    const answer = await answerText(list);
                    throw new Error(`The pinning service did not list the pins of ${cid}: ${list.status} ${list.statusText}${answer ? ` — ${answer}` : ""}. The content stays pinned.`);
                }
                const body = await safeJsonFromResponse<{ results?: unknown }>(list);
                const results = Array.isArray(body?.results) ? body.results : [];
                for (const result of results) {
                    const requestid = (result as { requestid?: unknown })?.requestid;
                    if (typeof requestid !== "string" || !requestid) continue;
                    const res = await fetchWithin(`${api}/pins/${encodeURIComponent(requestid)}`, { method: "DELETE", headers: auth }, REQUEST_TIMEOUT_MS);
                    if (res.ok || res.status === 404) continue;
                    const answer = await answerText(res);
                    throw new Error(`The pinning service refused to unpin ${cid}: ${res.status} ${res.statusText}${answer ? ` — ${answer}` : ""}. The content stays pinned.`);
                }
            },
        };
    },
};

const INTERFACES = new Map<string, PinServiceInterface>([
    ["file-upload", FILE_UPLOAD],
    ["pinning-service-api", PINNING_SERVICE_API],
]);

/** The interface a stored setting that names none speaks: the one this
 *  setting meant before the choice existed. */
export const DEFAULT_PIN_SERVICE_INTERFACE = "file-upload";

/** Registers the interface `name` a pinning service may speak. A later
 *  registration under the same name replaces the earlier one.
 *  @public Consumed by a builder's own code and by the tests; this site
 *  registers its two interfaces above. */
export function registerPinServiceInterface(name: string, iface: PinServiceInterface): void {
    INTERFACES.set(name, iface);
}

/** The interface registered under `name`, or undefined. */
export function pinServiceInterface(name: string): PinServiceInterface | undefined {
    return INTERFACES.get(name);
}

/** Every registered interface, in registration order, for the settings page. */
export function pinServiceInterfaces(): [string, PinServiceInterface][] {
    return [...INTERFACES.entries()];
}
