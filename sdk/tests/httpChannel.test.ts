import { generateOrderKeypair } from "../src/handoff/index.js";
import { describe, it, expect } from "vitest";
import { createServer, type Server } from "node:http";
import { verifyTypedData } from "viem";
import { HttpChannel, makeHttpOfferResponder, didWebEndpointResolver, postOffer } from "../src/agent/httpChannel.js";
import type { OfferHandler, CommitmentPayload } from "../src/agent/coordination.js";
import { serializeCommitmentPayload } from "../src/agent/coordination.js";
import { prepareOffer } from "../src/agent/sealedOffer.js";
import { COMMITMENT_TYPES, buildDomain } from "../src/commitments.js";
import type { DIDDocument } from "../src/agent/did.js";
import { BUYER, SELLER, PUBLISHED, SEALED_SEND, SEALED_ANSWER, buildOffer, sellerHandler, startSellerServer, sellerDidDocument } from "./offerHandshake.js";
import { CHAIN_ID, CORE } from "./parties.js";

// ── Fixtures (no chain — signing is local; the socket is real) ────────────────

// ── HttpChannel over a real socket ────────────────────────────────────────────

describe("HttpChannel — offer round-trip over a real HTTP socket", () => {
    it("carries a buyer offer to the seller and returns a verifiable counter-signature", async () => {
        const { url, stop } = await startSellerServer(makeHttpOfferResponder(sellerHandler, SEALED_ANSWER));
        try {
            const channel = new HttpChannel({ resolveEndpoint: async () => url, ...SEALED_SEND });
            const offer = await buildOffer();
            const signed = await channel.sendOffer(SELLER.address, offer);

            expect(signed?.sellerSig).toBeTruthy();
            // Out-of-band: the returned seller signature recovers to the seller over
            // the exact struct — proving the envelope survived serialize → socket →
            // deserialize → counter-sign → socket → deserialize intact.
            const ok = await verifyTypedData({
                address: SELLER.address, domain: buildDomain(CHAIN_ID, CORE),
                types: COMMITMENT_TYPES, primaryType: "Commitment",
                message: signed!.commitment, signature: signed!.sellerSig!,
            });
            expect(ok).toBe(true);
            // The buyer's original signature is untouched by the wire.
            expect(signed!.buyerSig).toBe(offer.buyerSig);
        } finally {
            await stop();
        }
    });

    it("returns null when the seller declines a clean offer (204)", async () => {
        const declineAll: OfferHandler = async () => null;
        const { url, stop } = await startSellerServer(makeHttpOfferResponder(declineAll, SEALED_ANSWER));
        try {
            const channel = new HttpChannel({ resolveEndpoint: async () => url, ...SEALED_SEND });
            expect(await channel.sendOffer(SELLER.address, await buildOffer())).toBeNull();
        } finally {
            await stop();
        }
    });

    it("throws (not declines) when the seller rejects a tampered offer (422)", async () => {
        const { url, stop } = await startSellerServer(makeHttpOfferResponder(sellerHandler, SEALED_ANSWER));
        try {
            const channel = new HttpChannel({ resolveEndpoint: async () => url, ...SEALED_SEND });
            const offer = await buildOffer();
            // Mutate the agreement after signing → it no longer hashes to the committed
            // checkoutHash → the anti-tamper gate throws → 422, not a silent decline.
            const tampered: CommitmentPayload = {
                ...offer,
                agreement: {
                    ...offer.agreement,
                    clauses: offer.agreement.clauses.map((s) => ({ ...s, data: { ...s.data, injected: "evil" } })),
                },
            };
            await expect(channel.sendOffer(SELLER.address, tampered)).rejects.toThrow(/HTTP 422/);
        } finally {
            await stop();
        }
    });

    it("returns null when the seller has no reachable endpoint (absence)", async () => {
        const channel = new HttpChannel({ resolveEndpoint: async () => null });
        expect(await channel.sendOffer(SELLER.address, await buildOffer())).toBeNull();
    });
});

// ── The endpoint cannot turn the POST inward ─────────────────────────────────

describe("postOffer — an endpoint that leads inward", () => {
    it("refuses a redirect: a 307 to a second server never delivers the offer there", async () => {
        // The second server is a working seller: a POST that reached it would be
        // answered and counter-signed. A 307 keeps the method and the body, so a
        // fetch that followed it would hand the sealed offer on.
        let reachedSecond = 0;
        const second = await startSellerServer(async (body) => {
            reachedSecond += 1;
            return makeHttpOfferResponder(sellerHandler, SEALED_ANSWER)(body);
        });
        const first: Server = createServer((_req, res) => {
            res.writeHead(307, { location: second.url });
            res.end();
        });
        await new Promise<void>((resolve) => first.listen(0, "127.0.0.1", resolve));
        const addr = first.address();
        const firstUrl = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}/offer`;
        try {
            await expect(postOffer(firstUrl, await buildOffer(), SEALED_SEND)).rejects.toThrow();
            expect(reachedSecond).toBe(0);
        } finally {
            await new Promise<void>((resolve) => first.close(() => resolve()));
            await second.stop();
        }
    });

    it("refuses a host name that resolves to a loopback or link-local address, before any request", async () => {
        const fetched: string[] = [];
        const fetchFn = (async (input: RequestInfo | URL) => {
            fetched.push(String(input));
            return new Response(null, { status: 204 });
        }) as typeof fetch;
        const answers: Record<string, string[]> = {
            "loop.example": ["127.0.0.1"],
            "metadata.example": ["93.184.216.34", "169.254.169.254"],
            "v6loop.example": ["::1"],
            "public.example": ["93.184.216.34"],
        };
        const lookupHost = async (host: string) => answers[host] ?? [];
        const offer = await buildOffer();
        for (const host of ["loop.example", "metadata.example", "v6loop.example"]) {
            await expect(postOffer(`https://${host}/offer`, offer, { ...SEALED_SEND, fetchFn, lookupHost }), host)
                .rejects.toThrow(/internal address/);
        }
        await expect(postOffer("https://unknown.example/offer", offer, { ...SEALED_SEND, fetchFn, lookupHost }))
            .rejects.toThrow(/no address/);
        expect(fetched).toEqual([]);
        // A name that leads outward is posted to: the check stops only the inward ones.
        expect(await postOffer("https://public.example/offer", offer, { ...SEALED_SEND, fetchFn, lookupHost })).toBeNull();
        expect(fetched).toEqual(["https://public.example/offer"]);
    });

    it("HttpChannel hands its lookup to the wire: a seller whose endpoint leads to loopback is sent nothing", async () => {
        let fetched = 0;
        const fetchFn = (async () => {
            fetched += 1;
            return new Response(null, { status: 204 });
        }) as typeof fetch;
        const channel = new HttpChannel({
            resolveEndpoint: async () => "https://seller.example/offer",
            fetchFn,
            lookupHost: async () => ["127.0.0.1"],
            ...SEALED_SEND,
        });
        await expect(channel.sendOffer(SELLER.address, await buildOffer())).rejects.toThrow(/internal address 127\.0\.0\.1/);
        expect(fetched).toBe(0);
    });
});

// ── The responder's status contract ───────────────────────────────────────────

describe("makeHttpOfferResponder", () => {
    it("maps a malformed body to 400", async () => {
        const out = await makeHttpOfferResponder(sellerHandler, SEALED_ANSWER)("not-json{");
        expect(out.status).toBe(400);
    });

    it("maps a policy decline to 204 and an acceptance to 200", async () => {
        const accepted = await makeHttpOfferResponder(sellerHandler, SEALED_ANSWER)(serializeCommitmentPayload(await buildOffer()));
        expect(accepted.status).toBe(200);

        const declined = await makeHttpOfferResponder(async () => null, SEALED_ANSWER)(serializeCommitmentPayload(await buildOffer()));
        expect(declined.status).toBe(204);
    });
});

// ── didWebEndpointResolver — the discovery→handshake loop-closer ───────────────

describe("didWebEndpointResolver", () => {
    const didDoc = sellerDidDocument("mcp", "MCPEndpoint", "https://seller.example.com/mcp");
    const fetchFn = (async () => new Response(JSON.stringify(didDoc), { status: 200 })) as unknown as typeof fetch;

    it("resolves a bound seller's DID to its coordination endpoint", async () => {
        const resolve = didWebEndpointResolver(() => "did:web:seller.example.com", { serviceType: "MCPEndpoint", chainId: CHAIN_ID, fetchFn });
        expect(await resolve(SELLER.address)).toBe("https://seller.example.com/mcp");
    });

    it("refuses to route to a DID that does not bind the seller address", async () => {
        const resolve = didWebEndpointResolver(() => "did:web:seller.example.com", { serviceType: "MCPEndpoint", chainId: CHAIN_ID, fetchFn });
        // The doc binds SELLER; asking for BUYER's endpoint must not leak SELLER's.
        expect(await resolve(BUYER.address)).toBeNull();
    });

    it("returns null when no DID is known for the seller", async () => {
        const resolve = didWebEndpointResolver(() => null, { serviceType: "MCPEndpoint", fetchFn });
        expect(await resolve(SELLER.address)).toBeNull();
    });

    it("routes only to the transport the caller names — no transport is assumed", async () => {
        // A caller (a plain-JS one) that names no serviceType gets no endpoint,
        // even from a document that publishes one.
        const opts = { chainId: CHAIN_ID, fetchFn } as unknown as Parameters<typeof didWebEndpointResolver>[1];
        const resolve = didWebEndpointResolver(() => "did:web:seller.example.com", opts);
        expect(await resolve(SELLER.address)).toBeNull();
    });
});

describe("the HTTP channel — the edges of each check", () => {
    const didDoc = (service: unknown[]) => ({ ...sellerDidDocument("", "", ""), service }) as DIDDocument;
    const serving = (doc: unknown, status = 200) => (async () => new Response(JSON.stringify(doc), { status })) as unknown as typeof fetch;
    const mcp = { id: "did:web:seller.example.com#mcp", type: "MCPEndpoint", serviceEndpoint: "https://seller.example.com/mcp" };

    it("waits for a DID lookup that answers later", async () => {
        const resolve = didWebEndpointResolver(async () => "did:web:seller.example.com", { serviceType: "MCPEndpoint", chainId: CHAIN_ID, fetchFn: serving(didDoc([mcp])) });
        expect(await resolve(SELLER.address)).toBe("https://seller.example.com/mcp");
    });

    it("gives null, and throws nothing, for a DID whose document cannot be read, publishes no service of the type, or publishes one that is no URL", async () => {
        const opts = { serviceType: "MCPEndpoint", chainId: CHAIN_ID };
        expect(await didWebEndpointResolver(() => "did:web:seller.example.com", { ...opts, fetchFn: serving({}, 404) })(SELLER.address)).toBeNull();
        expect(await didWebEndpointResolver(() => "did:web:seller.example.com", { ...opts, serviceType: "A2AEndpoint", fetchFn: serving(didDoc([mcp])) })(SELLER.address)).toBeNull();
        const structured = { ...mcp, serviceEndpoint: { uri: "https://seller.example.com/mcp" } };
        expect(await didWebEndpointResolver(() => "did:web:seller.example.com", { ...opts, fetchFn: serving(didDoc([structured])) })(SELLER.address)).toBeNull();
    });

    it("answers 422 to a sealed offer it has no key for, to one sealed to another key, and to one sealed for another address", async () => {
        const { wire } = await prepareOffer(SELLER.address, await buildOffer(), SEALED_SEND);
        const noKey = await makeHttpOfferResponder(sellerHandler, { readProfile: PUBLISHED })(wire);
        expect([noKey.status, noKey.answer]).toEqual([422, { outcome: "refused", refusal: "cannot-open" }]);
        const otherKey = await makeHttpOfferResponder(sellerHandler, {
            ...SEALED_ANSWER, sealing: { ...SEALED_ANSWER.sealing!, sealingPrivateKeyHex: generateOrderKeypair().privateKeyHex },
        })(wire);
        expect([otherKey.status, otherKey.answer]).toEqual([422, { outcome: "refused", refusal: "cannot-open" }]);
        const otherAddress = await makeHttpOfferResponder(sellerHandler, {
            ...SEALED_ANSWER, sealing: { ...SEALED_ANSWER.sealing!, address: BUYER.address },
        })(wire);
        expect([otherAddress.status, otherAddress.answer]).toEqual([422, { outcome: "refused", refusal: "wrong-recipient" }]);
    });
});
