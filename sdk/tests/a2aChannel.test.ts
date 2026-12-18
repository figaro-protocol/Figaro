/**
 * A2A coordination transport — the Agent2Agent-shaped CoordinationChannel.
 *
 * Same discipline as the HTTP-transport test: the handshake is REAL (buyer
 * builds + signs the offer locally, the seller's handler runs the actual
 * anti-tamper gate and counter-signs, signatures verify as typed data) and
 * the socket is real (node:http) — only the chain is absent. What this file
 * adds over the HTTP sibling is the WIRE assertion: the envelope rides as an
 * A2A `message/send` data part, a decline is a result message WITHOUT a data
 * part, and a tampered offer is a JSON-RPC ERROR, never a silent decline.
 */
import {
    generateOrderKeypair,
    openSealedOrder,
    parseSealedOrderMessage,
    sealAnswer,
    serializeSealedOrderMessage,
} from "../src/handoff/index.js";
import { signedKeyFieldFor } from "./sealingKeyFixtures.js";
import { describe, it, expect } from "vitest";
import type { MemberProfileReader } from "../src/memberProfile.js";
import { createServer, type Server } from "node:http";
import { privateKeyToAccount } from "viem/accounts";
import { createWalletClient, http, verifyTypedData } from "viem";
import { buildBuyerOffer, counterSignOffer } from "../src/agent/originate.js";
import {
    A2aChannel,
    a2aMessageFromWire,
    makeA2aOfferResponder,
    wireFromA2aMessage,
} from "../src/agent/a2aChannel.js";
import type { OfferHandler, CommitmentPayload } from "../src/agent/coordination.js";
import { deserializeCommitmentPayload, serializeCommitmentPayload } from "../src/agent/coordination.js";
import type { OfferResponderOptions } from "../src/agent/sealedOffer.js";
import { MAX_OFFER_WIRE_BYTES, prepareOffer } from "../src/agent/sealedOffer.js";
import { COMMITMENT_TYPES, buildDomain } from "../src/commitments.js";

const CHAIN_ID = 31337;
const CORE = "0x5FbDB2315678afecb367f032d93F642f64180aa3";
const CURRENCY = "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512";
const PAYMENT = 1000n;
const BUYER = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"); // anvil[0]
const SELLER = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"); // anvil[1]

/** Both wallets publish a sealing key in their member profiles: the offer
 *  goes sealed to the seller's key and the answer to the reply key the
 *  buyer signs. No offer and no answer ever goes unsealed. The exchange's
 *  refusals are tests/agentSealedOffer.test.ts. */
const SELLER_KEY = generateOrderKeypair();
const BUYER_KEY = generateOrderKeypair();
const PUBLISHED: MemberProfileReader = async (member) => {
    const key = member.toLowerCase() === SELLER.address.toLowerCase() ? SELLER_KEY.publicKeyHex
        : member.toLowerCase() === BUYER.address.toLowerCase() ? BUYER_KEY.publicKeyHex
        : null;
    return key ? { name: "Member", handoffSealingKey: await signedKeyFieldFor([BUYER, SELLER], member, key) } : null;
};
const DEPLOYMENT = { chainId: CHAIN_ID, contract: CORE as `0x${string}` };
const SEALED_SEND = {
    sealing: {
        readProfile: PUBLISHED,
        deployment: DEPLOYMENT,
        signReplyKey: (td: Parameters<typeof BUYER.signTypedData>[0]) => BUYER.signTypedData(td),
    },
};
const SEALED_ANSWER: OfferResponderOptions = {
    sealing: { address: SELLER.address, sealingPrivateKeyHex: SELLER_KEY.privateKeyHex, deployment: DEPLOYMENT },
    readProfile: PUBLISHED,
};

const buyerW = createWalletClient({ account: BUYER, transport: http("http://127.0.0.1:0") });
const sellerW = createWalletClient({ account: SELLER, transport: http("http://127.0.0.1:0") });

const assembly = hydrateAuthored({
    agreements: [{
        id: "root",
        clauses: { [keyOf("figaro-commerce")]: { lineItems: [] } },
    }],
});

const SPECS = specSourceFromFixtures(["figaro-commerce"]);

async function buildOffer(): Promise<CommitmentPayload> {
    return buildBuyerOffer(buyerW, {
        assembly: assembly, buyer: BUYER.address, seller: SELLER.address,
        currency: CURRENCY, payment: PAYMENT, chainId: CHAIN_ID, core: CORE, salt: 1n, deadline: 0n,
        specs: SPECS,
    });
}

const sellerHandler: OfferHandler = (offer) => counterSignOffer(
    sellerW, offer, { chainId: CHAIN_ID, core: CORE, chainNow: 0n }, SPECS, () => true,
    { requireRootShape: true, currencyAllowlist: [CURRENCY], maxValue: 10_000n },
    assembly, profileBinding(assembly),
);

async function startSellerServer(
    responder: (body: string) => Promise<{ status: number; body: string }>,
): Promise<{ url: string; stop: () => Promise<void> }> {
    const server: Server = createServer((req, res) => {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", async () => {
            const out = await responder(body);
            res.writeHead(out.status, { "content-type": "application/json" });
            res.end(out.body);
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    return {
        url: `http://127.0.0.1:${port}/a2a`,
        stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
}

describe("the A2A envelope codec", () => {
    it("round-trips the carrier string through an A2A message's data part", async () => {
        const offer = await buildOffer();
        const message = a2aMessageFromWire(serializeCommitmentPayload(offer), "user", "m-1");
        expect(message.kind).toBe("message");
        expect(message.parts[0].kind).toBe("data");
        const wire = wireFromA2aMessage(message);
        expect(wire).not.toBeNull();
        const back = deserializeCommitmentPayload(wire!);
        expect(back.commitment.checkoutHash).toBe(offer.commitment.checkoutHash);
        expect(back.commitment.payment).toBe(offer.commitment.payment);
        expect(back.buyerSig).toBe(offer.buyerSig);
    });

    it("a message with no data part is absence (null); a data part that is no offer is refused by the responder", async () => {
        expect(wireFromA2aMessage({
            role: "agent", parts: [{ kind: "text", text: "offer declined" }], messageId: "m", kind: "message",
        })).toBeNull();
        const out = await makeA2aOfferResponder(sellerHandler, SEALED_ANSWER)(JSON.stringify({
            jsonrpc: "2.0", id: 1, method: "message/send",
            params: { message: { role: "user", parts: [{ kind: "data", data: { not: "an envelope" } }], messageId: "m", kind: "message" } },
        }));
        expect(out.answer).toEqual({ outcome: "refused", refusal: "malformed" });
        expect(JSON.parse(out.body).error.code).toBe(-32602);
    });
});

describe("A2aChannel over a real socket", () => {
    it("carries the full origination handshake — offer out, counter-signed envelope back, both sigs verify", async () => {
        const { url, stop } = await startSellerServer(makeA2aOfferResponder(sellerHandler, SEALED_ANSWER));
        try {
            const channel = new A2aChannel({ resolveEndpoint: async () => url, ...SEALED_SEND });
            const offer = await buildOffer();
            const signed = await channel.sendOffer(SELLER.address, offer);
            expect(signed).not.toBeNull();
            const domain = buildDomain(CHAIN_ID, CORE);
            for (const [sig, signer] of [
                [signed!.buyerSig!, BUYER.address],
                [signed!.sellerSig!, SELLER.address],
            ] as const) {
                expect(await verifyTypedData({
                    address: signer, domain, types: COMMITMENT_TYPES,
                    primaryType: "Commitment", message: signed!.commitment as never, signature: sig,
                })).toBe(true);
            }
        } finally {
            await stop();
        }
    });

    it("a policy decline is a result message with no envelope — sendOffer returns null", async () => {
        const decliner: OfferHandler = async () => null;
        const { url, stop } = await startSellerServer(makeA2aOfferResponder(decliner, SEALED_ANSWER));
        try {
            const channel = new A2aChannel({ resolveEndpoint: async () => url, ...SEALED_SEND });
            expect(await channel.sendOffer(SELLER.address, await buildOffer())).toBeNull();
        } finally {
            await stop();
        }
    });

    it("a tampered offer is a JSON-RPC error, never a silent decline — sendOffer throws", async () => {
        const { url, stop } = await startSellerServer(makeA2aOfferResponder(sellerHandler, SEALED_ANSWER));
        try {
            const channel = new A2aChannel({ resolveEndpoint: async () => url, ...SEALED_SEND });
            const offer = await buildOffer();
            // Tamper: repoint the payment after the buyer signed.
            const tampered: CommitmentPayload = {
                ...offer,
                commitment: { ...offer.commitment, payment: offer.commitment.payment + 1n },
            };
            await expect(channel.sendOffer(SELLER.address, tampered)).rejects.toThrow(/rejected/);
        } finally {
            await stop();
        }
    });

    it("an unresolvable endpoint is absence — null, no throw", async () => {
        const channel = new A2aChannel({ resolveEndpoint: async () => null });
        expect(await channel.sendOffer(SELLER.address, await buildOffer())).toBeNull();
    });

    it("a third-party A2A reply (hand-built JSON-RPC, no SDK) interoperates", async () => {
        // A seller with no A2A library: it answers message/send by
        // hand-building the JSON-RPC result, the offer opened with its own
        // sealing key and sent back sealed to the buyer's reply key, as the
        // published format states (counter-signature elided — interop here
        // is about the WIRE). The SDK's sealing functions stand in for the
        // seller's own implementation of that format.
        const { url, stop } = await startSellerServer(async (body) => {
            const req = JSON.parse(body);
            const opened = await openSealedOrder({
                message: parseSealedOrderMessage(JSON.stringify(req.params.message.parts[0].data)),
                recipientAddress: SELLER.address,
                recipientPrivateKeyHex: SELLER_KEY.privateKeyHex,
                deployment: DEPLOYMENT,
            });
            const answer = await sealAnswer({ opened, payload: serializeCommitmentPayload(opened.order) });
            return {
                status: 200,
                body: JSON.stringify({
                    jsonrpc: "2.0", id: req.id,
                    result: {
                        role: "agent", kind: "message", messageId: "third-party-reply",
                        parts: [{ kind: "data", data: JSON.parse(serializeSealedOrderMessage(answer)) }],
                    },
                }),
            };
        });
        try {
            const channel = new A2aChannel({ resolveEndpoint: async () => url, ...SEALED_SEND });
            const offer = await buildOffer();
            const echoed = await channel.sendOffer(SELLER.address, offer);
            expect(echoed?.commitment.checkoutHash).toBe(offer.commitment.checkoutHash);
        } finally {
            await stop();
        }
    });
});

// ── didWebEndpointResolver over A2A — discovery closes the loop here too ─────
//
// The HTTP sibling proves the resolver; this proves the COMPOSITION the
// A2aChannelOptions doc promises (`didWebEndpointResolver(...,
// { serviceType: "A2AEndpoint" })`): a seller's DID document declares its A2A
// endpoint, the resolver verifies the wallet binding, and a full offer →
// counter-sign handshake rides the resolved endpoint. This is the A2A leg's
// resolver coverage (channel-seam audit, finding 10).

import { didWebEndpointResolver } from "../src/agent/httpChannel.js";
import type { DIDDocument } from "../src/agent/did.js";
import { keyOf, specSourceFromFixtures } from "./specFixtures.js";
import { hydrateAuthored, profileBinding } from "./hydrate.js";

describe("A2aChannel + didWebEndpointResolver", () => {
    it("resolves the seller's declared A2AEndpoint and completes the handshake over it", async () => {
        const responder = makeA2aOfferResponder(sellerHandler, SEALED_ANSWER);
        const { url, stop } = await startSellerServer(responder);
        try {
            const didDoc: DIDDocument = {
                "@context": ["https://www.w3.org/ns/did/v1"],
                id: "did:web:seller.example.com",
                verificationMethod: [{
                    id: "did:web:seller.example.com#controller",
                    type: "EcdsaSecp256k1RecoveryMethod2020",
                    controller: "did:web:seller.example.com",
                    blockchainAccountId: `eip155:${CHAIN_ID}:${SELLER.address.toLowerCase()}`,
                }],
                service: [{ id: "did:web:seller.example.com#a2a", type: "A2AEndpoint", serviceEndpoint: url }],
            };
            // The DID document is served over the injected fetch; the OFFER
            // rides the real socket — only discovery is stubbed, the wire is not.
            const didFetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
                const target = String(input);
                if (target.includes("did.json")) return new Response(JSON.stringify(didDoc), { status: 200 });
                return fetch(input, init);
            }) as typeof fetch;
            const channel = new A2aChannel({
                resolveEndpoint: didWebEndpointResolver(() => "did:web:seller.example.com", {
                    serviceType: "A2AEndpoint", chainId: CHAIN_ID, fetchFn: didFetch,
                }),
                fetchFn: didFetch,
                ...SEALED_SEND,
            });
            const offer = await buildOffer();
            const reply = await channel.sendOffer(SELLER.address, offer);
            expect(reply?.sellerSig).toBeTruthy();
            const domain = buildDomain(CHAIN_ID, CORE);
            expect(await verifyTypedData({
                address: SELLER.address, domain, types: COMMITMENT_TYPES,
                primaryType: "Commitment", message: reply!.commitment, signature: reply!.sellerSig as `0x${string}`,
            })).toBe(true);
        } finally {
            await stop();
        }
    });

    it("refuses to route when the DID does not bind the seller address", async () => {
        const didDoc: DIDDocument = {
            "@context": ["https://www.w3.org/ns/did/v1"],
            id: "did:web:other.example.com",
            verificationMethod: [{
                id: "did:web:other.example.com#controller",
                type: "EcdsaSecp256k1RecoveryMethod2020",
                controller: "did:web:other.example.com",
                blockchainAccountId: `eip155:${CHAIN_ID}:${BUYER.address.toLowerCase()}`,
            }],
            service: [{ id: "did:web:other.example.com#a2a", type: "A2AEndpoint", serviceEndpoint: "https://other.example.com/a2a" }],
        };
        const fetchFn = (async () => new Response(JSON.stringify(didDoc), { status: 200 })) as unknown as typeof fetch;
        const channel = new A2aChannel({
            resolveEndpoint: didWebEndpointResolver(() => "did:web:other.example.com", {
                serviceType: "A2AEndpoint", chainId: CHAIN_ID, fetchFn,
            }),
            fetchFn,
        });
        const offer = await buildOffer();
        // Unresolvable endpoint = absence, no counterparty — null, never a throw.
        expect(await channel.sendOffer(SELLER.address, offer)).toBeNull();
    });
});

describe("the A2A channel — the edges of each check", () => {
    /** The bytes the responder and the channel allow around an offer. */
    const CEILING = MAX_OFFER_WIRE_BYTES + 4096;
    const MALFORMED = { outcome: "refused", refusal: "malformed" };
    const EXPECTED = "expected message/send with a message param";
    const textMessage = { role: "user", parts: [{ kind: "text", text: "hello" }], messageId: "m", kind: "message" };
    const respond = makeA2aOfferResponder(sellerHandler, SEALED_ANSWER);
    const ask = async (request: unknown, responder = respond) => {
        const out = await responder(typeof request === "string" ? request : JSON.stringify(request));
        return { status: out.status, body: JSON.parse(out.body), answer: out.answer };
    };
    const error = (id: unknown, code: number, message: string, answer: unknown) =>
        ({ status: 200, body: { jsonrpc: "2.0", id, error: { code, message } }, answer });
    /** A fetch that answers every request with one body. */
    const replying = (body: string, status = 200) => (async () => new Response(body, { status })) as unknown as typeof fetch;
    const channelOver = (fetchFn: typeof fetch) =>
        new A2aChannel({ resolveEndpoint: async () => "https://seller.example.com/a2a", fetchFn, nextId: () => "corr-1", ...SEALED_SEND });
    const decline = (pad = "") => JSON.stringify({ jsonrpc: "2.0", id: "corr-1", result: { ...textMessage, role: "agent", parts: [{ kind: "text", text: pad }] } });
    const paddedTo = (length: number) => decline("x".repeat(length - decline().length));

    it("reads the data part past a part of a kind it does not know", () => {
        const message = { role: "user", parts: [{ kind: "audio" }, { kind: "data", data: { a: 1 } }], messageId: "m", kind: "message" };
        expect(wireFromA2aMessage(message as never)).toBe('{"a":1}');
    });

    it("posts with redirects refused, and sends nothing to an endpoint its lookup finds internal", async () => {
        const sent: RequestInit[] = [];
        const fetchFn = (async (_url: string, init: RequestInit) => {
            sent.push(init);
            return new Response(decline(), { status: 200 });
        }) as unknown as typeof fetch;
        const over = (address: string) => new A2aChannel({
            resolveEndpoint: async () => "https://seller.example.com/a2a", fetchFn, lookupHost: async () => [address], ...SEALED_SEND,
        });
        const offer = await buildOffer();
        await expect(over("169.254.169.254").sendOffer(SELLER.address, offer)).rejects.toThrow(/internal address 169\.254\.169\.254/);
        expect(sent).toEqual([]);
        expect(await over("93.184.216.34").sendOffer(SELLER.address, offer)).toBeNull();
        expect(sent.map((init) => init.redirect)).toEqual(["error"]);
    });

    it("refuses a request one character past the ceiling before parsing it, and parses one at the ceiling", async () => {
        expect(await ask("x".repeat(CEILING + 1))).toEqual(error(null, -32602, "offer refused: too-large", { outcome: "refused", refusal: "too-large" }));
        expect(await ask("x".repeat(CEILING))).toEqual(error(null, -32700, "request is not JSON", MALFORMED));
    });

    it("refuses a JSON value that is no request object, with no id", async () => {
        for (const value of [[], "text", 7, null]) {
            expect(await ask(JSON.stringify(value))).toEqual(error(null, -32602, EXPECTED, MALFORMED));
        }
    });

    it("echoes a string or a number id, and no other kind", async () => {
        const withId = (id: unknown) => ask({ jsonrpc: "2.0", id, method: "tasks/get", params: { message: textMessage } });
        expect(await withId("abc")).toEqual(error("abc", -32602, EXPECTED, MALFORMED));
        expect(await withId(5)).toEqual(error(5, -32602, EXPECTED, MALFORMED));
        for (const id of [true, {}, null, undefined]) {
            expect(await withId(id)).toEqual(error(null, -32602, EXPECTED, MALFORMED));
        }
    });

    it("refuses another method, on either side of message/send in the alphabet", async () => {
        for (const method of ["a/b", "tasks/get"]) {
            expect(await ask({ jsonrpc: "2.0", id: 1, method, params: { message: textMessage } })).toEqual(error(1, -32602, EXPECTED, MALFORMED));
        }
    });

    it("refuses a message that is null, and parts that are no objects, without reading a field of them", async () => {
        const withMessage = (message: unknown) => ask({ jsonrpc: "2.0", id: 1, method: "message/send", params: { message } });
        expect(await withMessage(null)).toEqual(error(1, -32602, EXPECTED, MALFORMED));
        for (const part of [7, true, "text", null]) {
            expect(await withMessage({ ...textMessage, parts: [part] })).toEqual(error(1, -32602, EXPECTED, MALFORMED));
        }
    });

    it("refuses a message with no data part by name", async () => {
        expect(await ask({ jsonrpc: "2.0", id: "q", method: "message/send", params: { message: textMessage } }))
            .toEqual(error("q", -32602, "message carries no offer", MALFORMED));
    });

    it("gives an offer past the carrier's ceiling the invalid-params code, and every refusal to open the rejected code", async () => {
        const request = (data: unknown) => ({ jsonrpc: "2.0", id: 9, method: "message/send", params: { message: { ...textMessage, parts: [{ kind: "data", data }] } } });
        const tooLarge = await ask(request({ pad: "x".repeat(MAX_OFFER_WIRE_BYTES) }));
        expect(tooLarge).toEqual(error(9, -32602, "offer refused: too-large", { outcome: "refused", refusal: "too-large" }));

        const { wire } = await prepareOffer(SELLER.address, await buildOffer(), SEALED_SEND);
        const sealed = request(JSON.parse(wire));
        const otherKey = makeA2aOfferResponder(sellerHandler, {
            ...SEALED_ANSWER, sealing: { ...SEALED_ANSWER.sealing!, sealingPrivateKeyHex: generateOrderKeypair().privateKeyHex },
        });
        expect(await ask(sealed, otherKey)).toEqual(error(9, -32002, "offer refused: cannot-open", { outcome: "refused", refusal: "cannot-open" }));
        const otherAddress = makeA2aOfferResponder(sellerHandler, {
            ...SEALED_ANSWER, sealing: { ...SEALED_ANSWER.sealing!, address: BUYER.address },
        });
        expect(await ask(sealed, otherAddress)).toEqual(error(9, -32002, "offer refused: wrong-recipient", { outcome: "refused", refusal: "wrong-recipient" }));
        const thrower: OfferHandler = async () => { throw new Error("no"); };
        expect(await ask(sealed, makeA2aOfferResponder(thrower, SEALED_ANSWER))).toEqual(error(9, -32002, "offer rejected", { outcome: "rejected", inbound: "sealed", reason: "no" }));
    });

    it("sends the offer as the user, and the responder answers as the agent under the request's id", async () => {
        const seen: { request?: Record<string, never>; reply?: Record<string, never> } = {};
        const fetchFn = (async (_url: string, init: { body: string }) => {
            const out = await respond(init.body);
            seen.request = JSON.parse(init.body);
            seen.reply = JSON.parse(out.body);
            return new Response(out.body, { status: out.status });
        }) as unknown as typeof fetch;
        expect(await channelOver(fetchFn).sendOffer(SELLER.address, await buildOffer())).not.toBeNull();
        const sent = (seen.request as never as { id: string; params: { message: Record<string, unknown> } });
        expect([sent.id, sent.params.message.role, sent.params.message.messageId]).toEqual(["corr-1", "user", "corr-1"]);
        const reply = (seen.reply as never as { id: string; result: Record<string, unknown> });
        expect([reply.id, reply.result.role, reply.result.messageId]).toEqual(["corr-1", "agent", "corr-1-reply"]);
    });

    it("throws on a status that is not a success, whatever the body says", async () => {
        await expect(channelOver(replying(decline(), 500)).sendOffer(SELLER.address, await buildOffer())).rejects.toThrow(/HTTP 500/);
    });

    it("throws by name on a reply with neither a result nor an error", async () => {
        await expect(channelOver(replying(JSON.stringify({ jsonrpc: "2.0", id: "corr-1" }))).sendOffer(SELLER.address, await buildOffer()))
            .rejects.toThrow("A2aChannel: response carries neither result nor error");
    });

    it("reads a reply at the ceiling, and refuses one a character past it", async () => {
        const offer = await buildOffer();
        expect(await channelOver(replying(paddedTo(CEILING))).sendOffer(SELLER.address, offer)).toBeNull();
        await expect(channelOver(replying(paddedTo(CEILING + 1))).sendOffer(SELLER.address, offer)).rejects.toThrow();
    });
});
