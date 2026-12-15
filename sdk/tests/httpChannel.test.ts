import { generateOrderKeypair } from "../src/handoff/index.js";
import { signedKeyFieldFor } from "./sealingKeyFixtures.js";
import { describe, it, expect } from "vitest";
import type { MemberProfileReader } from "../src/memberProfile.js";
import { createServer, type Server } from "node:http";
import { privateKeyToAccount } from "viem/accounts";
import { createWalletClient, http, verifyTypedData } from "viem";
import { buildBuyerOffer, counterSignOffer } from "../src/agent/originate.js";
import { HttpChannel, makeHttpOfferResponder, didWebEndpointResolver } from "../src/agent/httpChannel.js";
import type { OfferHandler, CommitmentPayload } from "../src/agent/coordination.js";
import { serializeCommitmentPayload } from "../src/agent/coordination.js";
import { prepareOffer, type OfferResponderOptions } from "../src/agent/sealedOffer.js";
import { COMMITMENT_TYPES, buildDomain } from "../src/commitments.js";
import type { DIDDocument } from "../src/agent/did.js";
import { keyOf, specSourceFromFixtures } from "./specFixtures.js";
import { hydrateAuthored, profileBinding } from "./hydrate.js";

// ── Fixtures (no chain — signing is local; the socket is real) ────────────────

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

/** A pure seller handler: verifies the buyer sig and counter-signs (no chain).
 *  Supplies both floors — an accept rule AND an economic policy (root offer, the
 *  test currency, a cap above the payment). */
const sellerHandler: OfferHandler = (offer) => counterSignOffer(
    sellerW, offer, { chainId: CHAIN_ID, core: CORE, chainNow: 0n }, SPECS, () => true,
    { requireRootShape: true, currencyAllowlist: [CURRENCY], maxValue: 10_000n },
    assembly, profileBinding(assembly),
);

/** Stand up a real node:http server running `responder`; returns its URL + a stop. */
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
        url: `http://127.0.0.1:${port}/offer`,
        stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
}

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
    const didDoc: DIDDocument = {
        "@context": ["https://www.w3.org/ns/did/v1"],
        id: "did:web:seller.example.com",
        verificationMethod: [{
            id: "did:web:seller.example.com#controller",
            type: "EcdsaSecp256k1RecoveryMethod2020",
            controller: "did:web:seller.example.com",
            blockchainAccountId: `eip155:${CHAIN_ID}:${SELLER.address.toLowerCase()}`,
        }],
        service: [{ id: "did:web:seller.example.com#mcp", type: "MCPEndpoint", serviceEndpoint: "https://seller.example.com/mcp" }],
    };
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
    const didDoc = (service: unknown[]): DIDDocument => ({
        "@context": ["https://www.w3.org/ns/did/v1"],
        id: "did:web:seller.example.com",
        verificationMethod: [{
            id: "did:web:seller.example.com#controller",
            type: "EcdsaSecp256k1RecoveryMethod2020",
            controller: "did:web:seller.example.com",
            blockchainAccountId: `eip155:${CHAIN_ID}:${SELLER.address.toLowerCase()}`,
        }],
        service,
    } as DIDDocument);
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
