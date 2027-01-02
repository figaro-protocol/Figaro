/**
 * ipfsRead — the content read every runtime component shares: `ipfs://`
 * through the configured gateways, `https://` from its host (`fetchUriBytes`).
 *
 * The size cap, the walk over the gateways and the difference between an
 * absent document (`null`) and a failed read (a thrown `Error` naming every
 * gateway that failed) are the SDK's (`sdk/src/cappedRead.ts`), which the site
 * reads through too. This module adds what is the host's: the gateways its
 * environment names and a limit on how long each may take. Callers decide
 * what absence MEANS — a withheld payload, an erased pin, and a
 * never-published one all read the same way, and that is the correct answer,
 * not an error.
 *
 * Nothing here frames anything: framing is `dataChannel.mjs`'s job, applied
 * by whoever hands the bytes to a model.
 */

import { cidOfUri, documentFailureText, fetchIpfsBytes as fetchIpfsBytesThrough, readDocumentAt } from "@figaro-protocol/sdk";

const DEFAULT_TIMEOUT_MS = 30_000;

/** The global `fetch`, looked up at each read. */
const hostFetch = (url, init) => fetch(url, init);

/** The configured gateways, in order, DEDUPED — `IPFS_GATEWAY_URL` first, then
 *  `IPFS_FALLBACK_GATEWAY_URL`. Only what the host configured: no gateway is
 *  assumed, so an unconfigured host reads no `ipfs://` content and says so. */
export function ipfsGateways(env = process.env) {
    const seen = new Set();
    return [env.IPFS_GATEWAY_URL, env.IPFS_FALLBACK_GATEWAY_URL]
        .filter(Boolean)
        .map((g) => g.replace(/\/$/, ""))
        .filter((g) => !seen.has(g) && seen.add(g));
}

/**
 * Fetch one CID's raw bytes through the configured gateways. Returns `null`
 * when every gateway ANSWERED but could not resolve the address; throws when
 * one of them failed instead and none served it. The two are different facts,
 * and a caller that cannot tell them apart reports absence for an outage.
 */
export async function fetchIpfsBytes(cid, { gateways = ipfsGateways(), timeoutMs = DEFAULT_TIMEOUT_MS, maxBytes } = {}) {
    if (gateways.length === 0) throw new Error("no IPFS gateway configured (set IPFS_GATEWAY_URL)");
    return fetchIpfsBytesThrough(cid, { gateways, fetch: hostFetch, timeoutMs, maxBytes });
}

/**
 * A content URI's raw bytes, whatever service the publisher chose. A registry
 * stores a URI, never a promise that it is IPFS: `ipfs://` (or a bare CID) is
 * read through the configured gateways, `https://` from its own host, and any
 * other scheme is refused by name. The caller verifies the bytes against the
 * hash the chain holds, so where they were served from carries no trust.
 * `null` is absence, as for `fetchIpfsBytes`.
 */
export async function fetchUriBytes(uri, options = {}) {
    if (uri.startsWith("https://")) {
        const { timeoutMs = DEFAULT_TIMEOUT_MS, maxBytes } = options;
        const answer = await readDocumentAt(uri, { fetch: hostFetch, timeoutMs, maxBytes });
        if (answer.kind === "served") return answer.bytes;
        if (answer.kind === "unresolved") return null;
        throw new Error(`content ${uri} unreachable: its host ${documentFailureText(answer, maxBytes)}`);
    }
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(uri) && !uri.startsWith("ipfs://")) {
        throw new Error(`content ${uri}: the ${uri.split(":")[0]} scheme is not one this reader fetches (ipfs://, https://)`);
    }
    const cid = cidOfUri(uri);
    if (cid === null) throw new Error(`content ${uri}: names no CID, and no other scheme is one this reader fetches (ipfs://, https://)`);
    return fetchIpfsBytes(cid, options);
}

/** The same read, decoded as UTF-8 text. `null` is absence. */
export async function fetchUriText(uri, options = {}) {
    const bytes = await fetchUriBytes(uri, options);
    return bytes === null ? null : new TextDecoder().decode(bytes);
}
