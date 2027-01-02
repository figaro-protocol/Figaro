/**
 * cappedRead — the one size-capped read of a fetch `Response` body, and the
 * one walk over the IPFS gateways built on it.
 *
 * Every body this SDK, the frontend and the agent runtime read from a host
 * a counterparty or a member chose (an offer endpoint, a DID Document, a
 * gateway answering for a member's pin) is attacker-sizable: buffering it
 * whole before measuring it lets a hostile host stream an unbounded body and
 * exhaust the reader. This read stops AT the cap: a declared Content-Length
 * over it is refused before a byte is read, and a stream that runs past it
 * is canceled the moment it does. The header is only a fast reject; the
 * byte count off the stream is the enforcement, because a host can lie about
 * or omit the header.
 *
 * The walk names no gateway and opens no connection of its own: the caller
 * gives the gateways and the `fetch`.
 */

/**
 * Byte ceiling for a content-addressed document fetched from IPFS or HTTPS,
 * the one the site and the agent runtime both hold. Protocol documents (clause
 * specs, agreements, member catalogs and profiles) are KB-scale and the site's
 * 5 MB media upload is the largest file legitimately pinned, so 8 MiB clears
 * every real document while a hostile blob is refused before it is buffered
 * whole and before the hash check that would reject it.
 */
export const MAX_IPFS_DOCUMENT_BYTES = 8 * 1024 * 1024;

/**
 * How long one gateway may take over one document, in milliseconds: the limit
 * the site and the agent runtime both pass as `timeoutMs`. The walk asks the
 * next gateway only once this one has answered or failed, so a gateway that
 * takes the connection and stays silent would otherwise keep every other
 * gateway from being asked.
 */
export const IPFS_GATEWAY_TIMEOUT_MS = 30_000;

/**
 * Read `res`'s body as bytes, at most `maxBytes` of them. Returns `null` when
 * the body is over the cap (declared or streamed) — each caller names its own
 * refusal. A response with no readable stream (an injected test double, a
 * non-stream environment) is buffered through `arrayBuffer()` or `text()` and
 * the cap enforced on what came back.
 */
export async function readCappedBytes(res: Response, maxBytes: number): Promise<Uint8Array | null> {
    const declared = Number(res.headers?.get?.("content-length"));
    if (Number.isFinite(declared) && declared > maxBytes) {
        await res.body?.cancel?.().catch(() => {});
        return null;
    }
    const reader = res.body?.getReader?.();
    if (!reader) {
        const bytes = typeof res.arrayBuffer === "function"
            ? new Uint8Array(await res.arrayBuffer())
            : new TextEncoder().encode(await res.text());
        return bytes.byteLength > maxBytes ? null : bytes;
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            total += value.byteLength;
            if (total > maxBytes) {
                await reader.cancel().catch(() => {});
                return null;
            }
            chunks.push(value);
        }
    } finally {
        reader.releaseLock?.();
    }
    const joined = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        joined.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return joined;
}

/**
 * The statuses by which a gateway says it could not resolve an address, rather
 * than that it is broken. Content addressing has no proof that content does
 * not exist, and a gateway asked for a CID nobody pinned usually runs out of
 * time (504, 408) instead of answering 404. So an unresolved read means the
 * content is absent from where this reader stands, never that it does not
 * exist.
 */
const UNRESOLVED_STATUSES: ReadonlySet<number> = new Set([404, 408, 410, 451, 504, 524]);

/** What one address answered for a document. */
export type DocumentAnswer =
    /** It served the document, within the cap. */
    | { kind: "served"; status: number; statusText: string; bytes: Uint8Array }
    /** It answered that it could not resolve the address. */
    | { kind: "unresolved"; status: number; statusText: string }
    /** It answered with any other error status. */
    | { kind: "refused"; status: number; statusText: string }
    /** The document is over the cap. `declared` is the length the host stated, NaN when it stated none. */
    | { kind: "over-cap"; declared: number }
    /** It gave no answer: the connection failed or the time ran out. */
    | { kind: "unreachable"; error: unknown };

export interface DocumentReadOptions {
    /** The `fetch` the read goes through. */
    fetch: (url: string, init?: RequestInit) => Promise<Response>;
    /** Byte ceiling for the document; `MAX_IPFS_DOCUMENT_BYTES` when left out. */
    maxBytes?: number;
    /** How long each address may take, in milliseconds. No limit when left out. */
    timeoutMs?: number;
}

/** One size-capped read of the document at `url`. It never throws: a failed connection is an answer too. */
export async function readDocumentAt(url: string, options: DocumentReadOptions): Promise<DocumentAnswer> {
    const { fetch, maxBytes = MAX_IPFS_DOCUMENT_BYTES, timeoutMs } = options;
    try {
        const res = await fetch(url, timeoutMs === undefined ? {} : { signal: AbortSignal.timeout(timeoutMs) });
        const { status, statusText } = res;
        if (!res.ok) return { kind: UNRESOLVED_STATUSES.has(status) ? "unresolved" : "refused", status, statusText };
        const bytes = await readCappedBytes(res, maxBytes);
        if (bytes === null) return { kind: "over-cap", declared: Number(res.headers?.get?.("content-length") ?? NaN) };
        return { kind: "served", status, statusText, bytes };
    } catch (error) {
        return { kind: "unreachable", error };
    }
}

/**
 * Ask each address in turn for the same document, until one settles it, and
 * return every answer in order; the last is the one that settled it, or the
 * last failure. A served document settles it, and so does one over the cap:
 * the address names the content, so it is over the cap on every gateway.
 */
export async function walkDocumentAddresses(urls: readonly string[], options: DocumentReadOptions): Promise<DocumentAnswer[]> {
    const answers: DocumentAnswer[] = [];
    for (const url of urls) {
        const answer = await readDocumentAt(url, options);
        answers.push(answer);
        if (answer.kind === "served" || answer.kind === "over-cap") break;
    }
    return answers;
}

/** What an answer that brought no document says, in the words of an error message. */
export function documentFailureText(answer: Exclude<DocumentAnswer, { kind: "served" }>, maxBytes: number = MAX_IPFS_DOCUMENT_BYTES): string {
    switch (answer.kind) {
        case "unresolved":
        case "refused":
            return `answered ${answer.status}`;
        case "over-cap":
            return `served more than the ${maxBytes}-byte cap`;
        case "unreachable":
            return `gave no answer (${answer.error instanceof Error ? answer.error.name : String(answer.error)})`;
    }
}

/**
 * The raw bytes of one CID, through the caller's gateways in order. `null`
 * when every gateway answered that it could not resolve the address; a throw
 * naming each gateway when no gateway served it and at least one failed. The
 * two are different facts: a caller that cannot tell them apart reports an
 * outage as absence.
 */
export async function fetchIpfsBytes(
    cid: string,
    options: DocumentReadOptions & { gateways: readonly string[] },
): Promise<Uint8Array | null> {
    const { gateways } = options;
    if (gateways.length === 0) throw new Error("no IPFS gateway configured");
    const answers = await walkDocumentAddresses(gateways.map((gateway) => `${gateway}/ipfs/${cid}`), options);
    const failures: string[] = [];
    for (const [i, answer] of answers.entries()) {
        if (answer.kind === "served") return answer.bytes;
        if (answer.kind !== "unresolved") failures.push(`${gateways[i]} ${documentFailureText(answer, options.maxBytes)}`);
    }
    if (failures.length === 0) return null;
    throw new Error(`content ${cid} unreachable: ${failures.join("; ")}`);
}
