/**
 * @figaro-protocol/sdk/agent — A2A coordination transport
 *
 * The Agent2Agent-shaped `CoordinationChannel`: the SAME one-method seam as
 * `HttpChannel` (transport is provider-agnostic by doctrine), speaking the
 * A2A wire instead of a bare POST. The offer rides as the `data` part of an
 * A2A message, in the form `./sealedOffer.js` gives it: a
 * `SEALED_COMMITMENT_PAYLOAD` message sealed to the seller's published
 * sealing key; a seller that publishes none is sent nothing. The JSON-RPC `message/send` request/response IS the
 * handshake's request/response, so a third-party A2A agent interoperates
 * without importing this SDK: it opens the data part with its sealing key
 * (`docs/DATA_LAYER.md` § "Sealing an order to a published key" states the
 * format), counter-signs, and replies in kind.
 *
 * The handshake's outcomes map onto A2A responses, mirroring `HttpChannel`'s
 * status contract:
 *   - counter-signed  → a result message whose data part carries the answer;
 *   - policy DECLINED → a result message with NO data part (a text part
 *                       explains; absence of the answer IS the decline);
 *   - tampered/forged, a sealed offer not opened, or no key to seal the
 *     answer to → a JSON-RPC ERROR (a rejection is never a silent decline).
 *
 * Hermetic by construction, like the HTTP triple: the responder is a pure
 * request→response function any server drives, and the channel takes an
 * injectable fetch.
 */

import type { Hex } from "../types.js";
import type { CommitmentPayload, CoordinationChannel, OfferHandler } from "./coordination.js";
import type { EndpointResolver } from "./httpChannel.js";
import { readCappedResponseText } from "./httpChannel.js";
import {
    answerOffer,
    answerRefusalText,
    MAX_OFFER_WIRE_BYTES,
    prepareOffer,
    type OfferAnswer,
    type OfferResponderOptions,
    type OfferSendOptions,
} from "./sealedOffer.js";

// ── The A2A envelope shapes (the subset this transport speaks) ───────────────

/** One part of an A2A message: the offer rides in a `data` part;
 *  human-readable notes ride in `text` parts. */
export type A2aPart =
    | { kind: "data"; data: Record<string, unknown> }
    | { kind: "text"; text: string };

/** An A2A message — the unit `message/send` carries each way. */
export interface A2aMessage {
    role: "user" | "agent";
    parts: A2aPart[];
    messageId: string;
    kind: "message";
}

interface A2aRequest {
    jsonrpc: "2.0";
    id: string | number;
    method: "message/send";
    params: { message: A2aMessage };
}

interface A2aResponse {
    jsonrpc: "2.0";
    id: string | number | null;
    result?: A2aMessage;
    error?: { code: number; message: string };
}

/** JSON-RPC error codes this transport emits (standard + A2A ranges). */
const PARSE_ERROR = -32700;
const INVALID_PARAMS = -32602;
/** The offer was refused or could not be answered — A2A's
 *  task-not-completable range; distinct from a decline, which is a RESULT
 *  without an answer. */
const OFFER_REJECTED = -32002;

/** The bytes the JSON-RPC request and the A2A message add around the offer. */
const A2A_ENVELOPE_BYTES = 4096;

// ── Codec: the offer's carrier string ⇄ A2A message ──────────────────────────

/** Wrap the string a carrier takes (`prepareOffer`'s `wire`, or an answer)
 *  as the data part of an A2A message. `messageId` is correlation metadata,
 *  not identity — what authenticates is inside the offer, and the transport
 *  is untrusted either way. */
export function a2aMessageFromWire(
    wire: string,
    role: A2aMessage["role"],
    messageId: string,
): A2aMessage {
    return {
        role,
        parts: [{ kind: "data", data: JSON.parse(wire) as Record<string, unknown> }],
        messageId,
        kind: "message",
    };
}

/** The string carried by an A2A message's first data part, or null when the
 *  message carries none (a decline, or an unrelated message). */
export function wireFromA2aMessage(message: A2aMessage): string | null {
    const dataPart = message.parts.find((p): p is Extract<A2aPart, { kind: "data" }> => p.kind === "data");
    return dataPart ? JSON.stringify(dataPart.data) : null;
}

// ── Buyer side: the channel ──────────────────────────────────────────────────

export interface A2aChannelOptions extends OfferSendOptions {
    /** Resolve a seller address to its A2A endpoint — compose
     *  `didWebEndpointResolver(..., { serviceType: "A2AEndpoint" })`, a
     *  static map, or a registry read. */
    resolveEndpoint: EndpointResolver;
    /** Injectable fetch (testing / non-global-fetch environments). */
    fetchFn?: typeof fetch;
    /** Correlation-id source — injectable so runs are reproducible. */
    nextId?: () => string;
}

/**
 * A network `CoordinationChannel` over the A2A wire. `sendOffer` resolves the
 * seller's A2A endpoint, prepares the offer (`prepareOffer`: sealed to the
 * seller's published key; a seller with none draws `NoSealingKeyError`
 * before any request), sends `message/send` with
 * the offer as the data part, and opens the answer out of the result message.
 *   - result with a data part → counter-signed (open and return);
 *   - result with no data part → the seller DECLINED (return null);
 *   - unresolvable endpoint → null (absence, no counterparty);
 *   - JSON-RPC error or non-2xx → THROW (a rejection is not a decline).
 */
export class A2aChannel implements CoordinationChannel {
    private readonly resolveEndpoint: EndpointResolver;
    private readonly fetchFn: typeof fetch;
    private readonly nextId: () => string;
    private readonly send: OfferSendOptions;
    private counter = 0;

    constructor(opts: A2aChannelOptions) {
        this.resolveEndpoint = opts.resolveEndpoint;
        this.fetchFn = opts.fetchFn ?? globalThis.fetch;
        this.nextId = opts.nextId ?? (() => `figaro-offer-${++this.counter}`);
        this.send = { sealing: opts.sealing };
    }

    async sendOffer(seller: Hex, offer: CommitmentPayload): Promise<CommitmentPayload | null> {
        const url = await this.resolveEndpoint(seller);
        if (!url) return null;
        const prepared = await prepareOffer(seller, offer, this.send);
        const id = this.nextId();
        const request: A2aRequest = {
            jsonrpc: "2.0",
            id,
            method: "message/send",
            params: { message: a2aMessageFromWire(prepared.wire, "user", id) },
        };
        const res = await this.fetchFn(url, {
            method: "POST",
            headers: { "content-type": "application/json", accept: "application/json" },
            body: JSON.stringify(request),
        });
        if (!res.ok) throw new Error(`A2aChannel: offer to ${url} failed — HTTP ${res.status}`);
        // The endpoint is an attacker-authorable advertised URL: cap the body
        // read as the HTTP sibling does. The cap is the one carrier ceiling
        // plus the JSON-RPC wrapper's bytes.
        const reply = JSON.parse(await readCappedResponseText(res, MAX_OFFER_WIRE_BYTES + A2A_ENVELOPE_BYTES)) as A2aResponse;
        if (reply.error) {
            throw new Error(`A2aChannel: offer rejected — ${reply.error.message} (code ${reply.error.code})`);
        }
        if (!reply.result) throw new Error("A2aChannel: response carries neither result nor error");
        const wire = wireFromA2aMessage(reply.result);
        return wire === null ? null : prepared.readAnswer(wire);
    }
}

// ── Seller side: the responder ───────────────────────────────────────────────

/** A status + body for the seller's server to write back (A2A errors still
 *  ride HTTP 200 — JSON-RPC carries the failure), and the responder's result
 *  (`answer`), which stays with the seller. */
export interface A2aOfferResponse {
    status: number;
    body: string;
    answer: OfferAnswer;
}

function errorResponse(id: string | number | null, code: number, message: string, answer: OfferAnswer): A2aOfferResponse {
    const body: A2aResponse = { jsonrpc: "2.0", id, error: { code, message } };
    return { status: 200, body: JSON.stringify(body), answer };
}

/**
 * Turn a seller's {@link OfferHandler} into a framework-agnostic A2A
 * responder — the sibling of `makeHttpOfferResponder`, with the same options
 * and the same result (`answerOffer`), mapped onto the A2A wire:
 *   - a request longer than the carrier ceiling → JSON-RPC error, before it
 *     is parsed;
 *   - unparsable / non-`message/send` / no data part / malformed offer
 *     → JSON-RPC error `-32602`;
 *   - a sealed offer not opened, no key to seal the answer to, or the
 *     handler THREW (the anti-tamper gate) → JSON-RPC error `-32002`;
 *   - handler returned null (policy decline) → result message, no data part;
 *   - handler returned a signed offer → result message carrying the answer.
 */
export function makeA2aOfferResponder(
    handler: OfferHandler,
    opts: OfferResponderOptions = {},
): (requestBody: string) => Promise<A2aOfferResponse> {
    return async (requestBody) => {
        if (requestBody.length > MAX_OFFER_WIRE_BYTES + A2A_ENVELOPE_BYTES) {
            const answer: OfferAnswer = { outcome: "refused", refusal: "too-large" };
            return errorResponse(null, INVALID_PARAMS, answerRefusalText(answer), answer);
        }
        let request: A2aRequest;
        try {
            request = JSON.parse(requestBody) as A2aRequest;
        } catch {
            return errorResponse(null, PARSE_ERROR, "request is not JSON", { outcome: "refused", refusal: "malformed" });
        }
        // Any JSON value parses: a request, its message and each part are
        // checked to be objects before a field of them is read.
        const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
        if (!isObject(request)) {
            return errorResponse(null, INVALID_PARAMS, "expected message/send with a message param", { outcome: "refused", refusal: "malformed" });
        }
        const id = typeof request.id === "string" || typeof request.id === "number" ? request.id : null;
        if (
            request.method !== "message/send" ||
            !isObject(request.params) ||
            !isObject(request.params.message) ||
            !Array.isArray(request.params.message.parts) ||
            !request.params.message.parts.every(isObject)
        ) {
            return errorResponse(id, INVALID_PARAMS, "expected message/send with a message param", { outcome: "refused", refusal: "malformed" });
        }
        const wire = wireFromA2aMessage(request.params.message);
        if (wire === null) {
            return errorResponse(id, INVALID_PARAMS, "message carries no offer", { outcome: "refused", refusal: "malformed" });
        }
        const answer = await answerOffer(wire, handler, opts);
        const replyId = `${request.params.message.messageId}-reply`;
        switch (answer.outcome) {
            case "signed": {
                const body: A2aResponse = { jsonrpc: "2.0", id, result: a2aMessageFromWire(answer.wire, "agent", replyId) };
                return { status: 200, body: JSON.stringify(body), answer };
            }
            case "declined": {
                const result: A2aMessage = { role: "agent", parts: [{ kind: "text", text: "offer declined" }], messageId: replyId, kind: "message" };
                const body: A2aResponse = { jsonrpc: "2.0", id, result };
                return { status: 200, body: JSON.stringify(body), answer };
            }
            case "refused":
                return errorResponse(
                    id,
                    answer.refusal === "malformed" || answer.refusal === "too-large" ? INVALID_PARAMS : OFFER_REJECTED,
                    answerRefusalText(answer),
                    answer,
                );
            case "no-answer-key":
            case "rejected":
                return errorResponse(id, OFFER_REJECTED, answerRefusalText(answer), answer);
        }
    };
}
