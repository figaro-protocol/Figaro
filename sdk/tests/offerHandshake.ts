/**
 * The order handshake every channel's test carries: one buyer, one seller,
 * one order under a design of one agreement, and a seller's handler that runs
 * the anti-tamper gate and counter-signs. No chain: signing is local.
 */
import { createServer, type Server } from "node:http";
import { createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { buildBuyerOffer, counterSignOffer } from "../src/agent/originate.js";
import type { CommitmentPayload, OfferHandler } from "../src/agent/coordination.js";
import type { DIDDocument } from "../src/agent/did.js";
import type { OfferResponderOptions } from "../src/agent/sealedOffer.js";
import { generateOrderKeypair } from "../src/handoff/index.js";
import type { MemberProfileReader } from "../src/memberProfile.js";
import { ANVIL_KEYS } from "../../test/fixtures/anvilAccounts.js";
import { hydrateAuthored, profileBinding } from "./hydrate.js";
import { signedKeyFieldFor } from "./sealingKeyFixtures.js";
import { keyOf, specSourceFromFixtures } from "./specFixtures.js";

export const CHAIN_ID = 31337;
export const CORE = "0x5FbDB2315678afecb367f032d93F642f64180aa3";
export const CURRENCY = "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512";
export const PAYMENT = 1000n;
export const BUYER = privateKeyToAccount(ANVIL_KEYS[0]);
export const SELLER = privateKeyToAccount(ANVIL_KEYS[1]);

/** Both wallets publish a sealing key in their member profiles: the offer
 *  goes sealed to the seller's key and the answer to the reply key the
 *  buyer signs. No offer and no answer ever goes unsealed. The exchange's
 *  refusals are tests/agentSealedOffer.test.ts. */
export const SELLER_KEY = generateOrderKeypair();
export const BUYER_KEY = generateOrderKeypair();
export const PUBLISHED: MemberProfileReader = async (member) => {
    const key = member.toLowerCase() === SELLER.address.toLowerCase() ? SELLER_KEY.publicKeyHex
        : member.toLowerCase() === BUYER.address.toLowerCase() ? BUYER_KEY.publicKeyHex
        : null;
    return key ? { name: "Member", handoffSealingKey: await signedKeyFieldFor([BUYER, SELLER], member, key) } : null;
};
export const DEPLOYMENT = { chainId: CHAIN_ID, contract: CORE as `0x${string}` };
export const SEALED_SEND = {
    sealing: {
        readProfile: PUBLISHED,
        deployment: DEPLOYMENT,
        signReplyKey: (td: Parameters<typeof BUYER.signTypedData>[0]) => BUYER.signTypedData(td),
    },
};
export const SEALED_ANSWER: OfferResponderOptions = {
    sealing: { address: SELLER.address, sealingPrivateKeyHex: SELLER_KEY.privateKeyHex, deployment: DEPLOYMENT },
    readProfile: PUBLISHED,
};

export const buyerW = createWalletClient({ account: BUYER, transport: http("http://127.0.0.1:0") });
export const sellerW = createWalletClient({ account: SELLER, transport: http("http://127.0.0.1:0") });

export const assembly = hydrateAuthored({
    agreements: [{
        id: "root",
        clauses: { [keyOf("figaro-commerce")]: { lineItems: [] } },
    }],
});

export const SPECS = specSourceFromFixtures(["figaro-commerce"]);

export async function buildOffer(): Promise<CommitmentPayload> {
    return buildBuyerOffer(buyerW, {
        assembly, buyer: BUYER.address, seller: SELLER.address,
        currency: CURRENCY, payment: PAYMENT, chainId: CHAIN_ID, core: CORE, salt: 1n, deadline: 0n,
        specs: SPECS,
    });
}

/** A pure seller handler: verifies the buyer's signature and counter-signs (no chain).
 *  It supplies both floors: an accept rule and an economic policy (a root offer, the
 *  test currency, a cap above the payment). */
export const sellerHandler: OfferHandler = (offer) => counterSignOffer(
    sellerW, offer, { chainId: CHAIN_ID, core: CORE, chainNow: 0n }, SPECS, () => true,
    { requireRootShape: true, currencyAllowlist: [CURRENCY], maxValue: 10_000n },
    assembly, profileBinding(assembly),
);

/** Stand up a real node:http server running `responder` (at any path); returns its URL and a stop. */
export async function startSellerServer(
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

/** The seller's did:web document, naming one service. */
export const sellerDidDocument = (fragment: string, type: string, serviceEndpoint: string): DIDDocument => ({
    "@context": ["https://www.w3.org/ns/did/v1"],
    id: "did:web:seller.example.com",
    verificationMethod: [{
        id: "did:web:seller.example.com#controller",
        type: "EcdsaSecp256k1RecoveryMethod2020",
        controller: "did:web:seller.example.com",
        blockchainAccountId: `eip155:${CHAIN_ID}:${SELLER.address.toLowerCase()}`,
    }],
    service: [{ id: `did:web:seller.example.com#${fragment}`, type, serviceEndpoint }],
});
