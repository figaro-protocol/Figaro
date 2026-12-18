/**
 * @figaro-protocol/sdk/agent — HTTP coordination transport
 *
 * The first REAL `CoordinationChannel` (the sibling of the in-process test
 * transport): it carries the origination offer over an actual socket.
 * `sendOffer` is request/response — the buyer POSTs the offer to the seller's
 * published endpoint and awaits the counter-signed offer — so plain HTTP fits
 * it exactly, and the endpoint is the very `service` URL a seller advertises
 * in its DID Document (see `extractServiceEndpoints`).
 *
 * The body each way is the string `./sealedOffer.js` produces: the offer
 * sealed to the seller's published sealing key, and the answer sealed to the
 * buyer's signed reply key or to its published key (`prepareOffer`,
 * `answerOffer`). No offer and no answer travels unsealed: with no key to
 * seal to, nothing is sent.
 *
 * The SDK ships no server: `makeHttpOfferResponder` is a framework-agnostic
 * request handler that any HTTP server (node:http, express, a serverless
 * function) drives. Transport is provider-agnostic by doctrine — HTTP here, XMTP
 * or A2A elsewhere; all implement the same one-method interface.
 */

import type { Hex } from "../types.js";
import type { CommitmentPayload, CoordinationChannel, OfferHandler } from "./coordination.js";
import { resolveDidWeb, didDocumentMatchesAddress, extractServiceEndpoints, isBlockedHost } from "./did.js";
import { readCappedBytes } from "../cappedRead.js";
import {
    answerOffer,
    answerRefusalText,
    MAX_OFFER_WIRE_BYTES,
    prepareOffer,
    type OfferAnswer,
    type OfferResponderOptions,
    type OfferSendOptions,
} from "./sealedOffer.js";

/**
 * Read a fetch `Response` body as text with a hard byte ceiling
 * (`readCappedBytes`), refusing a body over it. The endpoint is a
 * counterparty's ADVERTISED `service` URL — attacker-controllable by any
 * registered participant — so its response is never buffered whole before the
 * checks that would reject it. The ceiling is the one every carrier of an
 * offer has, `MAX_OFFER_WIRE_BYTES`, unless the caller names another.
 */
export async function readCappedResponseText(
    res: Response,
    maxBytes: number = MAX_OFFER_WIRE_BYTES,
): Promise<string> {
    const bytes = await readCappedBytes(res, maxBytes);
    if (bytes === null) throw new Error(`offer response exceeds ${maxBytes}-byte cap`);
    return new TextDecoder().decode(bytes);
}

// ── Endpoint resolution ───────────────────────────────────────────────────────

/**
 * Resolve a seller ADDRESS to the URL where it accepts offers. Kept separate from
 * the channel so resolution is pluggable: compose one from did:web
 * ({@link didWebEndpointResolver}), back it with a static map, or read it from a
 * registry. Returning `null` means "no reachable endpoint" — the buyer treats it
 * as absence (no counterparty), exactly like an unregistered seller on the
 * in-process channel.
 */
export type EndpointResolver = (seller: Hex) => Promise<string | null>;

export interface DidWebResolverOptions {
    /** The `service.type` to route to: the transport the caller speaks, named
     *  by the caller (the doc convention uses `MCPEndpoint` / `A2AEndpoint` /
     *  `RESTEndpoint`; any type a document publishes is valid). No transport
     *  is assumed: a resolver without one routes nowhere. */
    serviceType: string;
    /** Require the DID's wallet binding to match on this chain (recommended). */
    chainId?: number;
    /** Injectable fetch (testing / non-global-fetch environments). */
    fetchFn?: typeof fetch;
}

/**
 * An {@link EndpointResolver} backed by did:web — the loop-closer over the
 * discovery half. Given a way to look up a seller's DID (from its
 * `MembersRegistry` metadata, an ENS record, or a static map), it resolves the DID
 * Document, CHECKS the document names this seller address — a consistency check,
 * not proof of control, since a DID document is self-published (never route an
 * offer to an endpoint from a DID that does not name the seller) — and returns the
 * coordination `service` endpoint of the requested type.
 */
export function didWebEndpointResolver(
    sellerToDid: (seller: Hex) => string | null | Promise<string | null>,
    opts: DidWebResolverOptions,
): EndpointResolver {
    const { serviceType } = opts;
    return async (seller) => {
        if (!serviceType) return null;
        const did = await sellerToDid(seller);
        if (!did) return null;
        const { document } = await resolveDidWeb(did, opts.fetchFn);
        if (!document) return null;
        if (!didDocumentMatchesAddress(document, seller, opts.chainId)) return null;
        const [endpoint] = extractServiceEndpoints(document, serviceType);
        return typeof endpoint?.serviceEndpoint === "string" ? endpoint.serviceEndpoint : null;
    };
}

// ── Buyer side: the channel ───────────────────────────────────────────────────

/**
 * A host-name lookup: every address `hostname` resolves to. In Node,
 * `async (h) => (await dns.promises.lookup(h, { all: true })).map((a) => a.address)`.
 * A browser has none to give.
 */
export type HostLookup = (hostname: string) => Promise<readonly string[]>;

/** How a body is posted to a counterparty's advertised endpoint. */
export interface EndpointPostOptions {
    /** Injectable fetch (testing / non-global-fetch environments). */
    fetchFn?: typeof fetch;
    /** With a lookup, the endpoint's host name is resolved before the POST,
     *  and an endpoint whose name or any of whose addresses is loopback,
     *  private, link-local or metadata space is refused. */
    lookupHost?: HostLookup;
}

/** Where an offer goes, and how: the seal (`OfferSendOptions`) and the post. */
export interface OfferPostOptions extends OfferSendOptions, EndpointPostOptions {}

export interface HttpChannelOptions extends OfferPostOptions {
    resolveEndpoint: EndpointResolver;
}

/**
 * A network `CoordinationChannel` over HTTP. `sendOffer` resolves the seller's
 * endpoint, POSTs the offer as `postOffer` does (sealed to the seller's
 * published key; nothing goes to a seller that publishes none), and returns the
 * counter-signed offer. Status contract mirrors the handshake's own semantics:
 *   - `200` + body → the seller counter-signed (return the opened answer),
 *     or, for a race draft sent in its public form, answered unsigned with
 *     `available` set (`CommitmentPayload.available`);
 *   - `204`        → the seller DECLINED a clean offer (return `null`);
 *   - unreachable endpoint → `null` (absence, no counterparty);
 *   - any other non-2xx → THROW (a transport/protocol error, a refusal, or
 *     no key to seal the answer to, is not a decline).
 */
export class HttpChannel implements CoordinationChannel {
    private readonly resolveEndpoint: EndpointResolver;
    private readonly send: OfferPostOptions;

    constructor(opts: HttpChannelOptions) {
        this.resolveEndpoint = opts.resolveEndpoint;
        this.send = { sealing: opts.sealing, fetchFn: opts.fetchFn ?? globalThis.fetch, lookupHost: opts.lookupHost };
    }

    async sendOffer(seller: Hex, offer: CommitmentPayload): Promise<CommitmentPayload | null> {
        const url = await this.resolveEndpoint(seller);
        if (!url) return null;
        return postOffer(url, offer, this.send);
    }
}

/**
 * THE offer wire, as a free function: prepare the offer for the seller its
 * commitment names (`prepareOffer`: sealed to the seller's published key;
 * a seller with none draws `NoSealingKeyError` before any request), POST it to an endpoint URL, and
 * read the answer — 200-with-body = the counter-signed reply (or the unsigned
 * answer to a race draft sent in its public form), opened and checked to come
 * from that seller; 204 (or an empty body) = a clean decline; any other
 * non-2xx = a thrown transport/protocol error. `HttpChannel.sendOffer` is this
 * plus the `EndpointResolver` seam.
 *
 * Every other endpoint policy (https only, say) lives at each caller's edge;
 * the WIRE lives once. `postToEndpoint` guards the request.
 */
export async function postOffer(
    url: string,
    offer: CommitmentPayload,
    opts: OfferPostOptions = {},
): Promise<CommitmentPayload | null> {
    const prepared = await prepareOffer(offer.commitment.seller, offer, opts);
    const res = await postToEndpoint(url, prepared.wire, opts);
    if (res.status === 204) return null;
    if (!res.ok) throw new Error(`offer to ${url} failed — HTTP ${res.status}`);
    const text = await readCappedResponseText(res, MAX_OFFER_WIRE_BYTES);
    return text ? prepared.readAnswer(text) : null;
}

/**
 * The one POST to a counterparty's advertised URL, whatever the body's wire
 * (`postOffer`, `A2aChannel`). It refuses two ways such a URL could be turned
 * inward. A redirect is refused (`redirect: "error"`):
 * a public first hop cannot hand the POST on to an internal second one. With
 * `opts.lookupHost`, the endpoint's host name is resolved first, and a name
 * that leads to a loopback, private, link-local or metadata address is
 * refused before anything is sent. Without a lookup (a browser has none), and
 * against a name that answers one address to the lookup and another to the
 * fetch (DNS rebinding), the caller's sandbox or egress proxy is the one
 * guard.
 */
export async function postToEndpoint(url: string, body: string, opts: EndpointPostOptions = {}): Promise<Response> {
    const fetchFn = opts.fetchFn ?? globalThis.fetch;
    if (opts.lookupHost) await assertEndpointResolvesOutward(url, opts.lookupHost);
    return fetchFn(url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body,
        redirect: "error",
    });
}

/** Refuse an endpoint whose host name, or any address `lookupHost` resolves
 *  it to, is loopback, private, link-local or metadata space. */
async function assertEndpointResolvesOutward(url: string, lookupHost: HostLookup): Promise<void> {
    const host = new URL(url).hostname;
    if (isBlockedHost(host)) throw new Error(`offer endpoint ${host} is an internal host`);
    const addresses = await lookupHost(host.replace(/^\[|\]$/g, ""));
    if (addresses.length === 0) throw new Error(`offer endpoint ${host} resolves to no address`);
    const inward = addresses.find(isBlockedHost);
    if (inward !== undefined) throw new Error(`offer endpoint ${host} resolves to the internal address ${inward}`);
}

// ── Seller side: the responder ────────────────────────────────────────────────

/** A status + body for the seller's HTTP server to write back, and the
 *  responder's result (`answer`), which stays with the seller. */
export interface HttpOfferResponse {
    status: number;
    body: string;
    answer: OfferAnswer;
}

/**
 * Turn a seller's {@link OfferHandler} into a framework-agnostic HTTP responder.
 * Any server passes the raw request body; this opens it, picks where the
 * answer goes, runs the handler and seals the answer (`answerOffer`), then
 * maps the result to the status contract `HttpChannel` expects:
 *   - body longer than `MAX_SEALED_ORDER_MESSAGE_BYTES` → `413`, before it is
 *     decoded or parsed;
 *   - malformed offer                                    → `400`;
 *   - a sealed offer this seller cannot open, or is no party to → `422`;
 *   - no key to seal the answer to                       → `412`; the
 *     handler is not run;
 *   - handler THREW (tampered/forged offer — the anti-tamper gate) → `422`;
 *     for a sealed offer the body says only "offer rejected";
 *   - handler returned `null` (policy declined a clean offer)      → `204`;
 *   - handler returned a signed offer, or an unsigned answer
 *     (`available`) to a race draft sent in its public form        → `200`,
 *     sealed to the buyer's reply key or published key.
 * A tampered offer is a `422`, never a silent `204` — the buyer must see the
 * difference between "declined" and "rejected as forged".
 */
export function makeHttpOfferResponder(
    handler: OfferHandler,
    opts: OfferResponderOptions = {},
): (requestBody: string) => Promise<HttpOfferResponse> {
    return async (requestBody) => {
        const answer = await answerOffer(requestBody, handler, opts);
        switch (answer.outcome) {
            case "signed":
                return { status: 200, body: answer.wire, answer };
            case "declined":
                return { status: 204, body: "", answer };
            case "refused": {
                const status = answer.refusal === "too-large" ? 413 : answer.refusal === "malformed" ? 400 : 422;
                return { status, body: answerRefusalText(answer), answer };
            }
            case "no-answer-key":
                return { status: 412, body: answerRefusalText(answer), answer };
            case "rejected":
                return { status: 422, body: answerRefusalText(answer), answer };
        }
    };
}
