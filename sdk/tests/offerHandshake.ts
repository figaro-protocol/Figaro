/**
 * The order handshake every channel's test carries: one buyer, one seller,
 * one order under a design of one agreement, and a seller's handler that runs
 * the anti-tamper gate and counter-signs. No chain: signing is local.
 */
import { createServer, type Server } from "node:http";
import { createWalletClient, http, verifyTypedData, type Hex, type WalletClient } from "viem";
import { expect } from "vitest";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { buildBuyerOffer, counterSignOffer, type OfferPolicy } from "../src/agent/originate.js";
import type { CommitmentPayload, OfferHandler } from "../src/agent/coordination.js";
import { COMMITMENT_TYPES, buildDomain, hashCommitmentStruct } from "../src/commitments.js";
import type { SpecSource } from "../src/projection.js";
import type { HydratedProcessDesign } from "../src/process.js";
import type { Commitment } from "../src/types.js";
import { buildSellerDidDocument, type DIDDocument } from "../src/agent/did.js";
import type { OfferResponderOptions } from "../src/agent/sealedOffer.js";
import { generateOrderKeypair } from "../src/handoff/index.js";
import { parseMemberProfileDocument, type MemberProfileReader } from "../src/memberProfile.js";
import { ANVIL_KEYS } from "../../test/fixtures/anvilAccounts.js";
import { CHAIN_ID, CORE, DEADLINE, DEPLOYMENT, TOKEN } from "./parties.js";
import { hydrateAuthored, profileBinding } from "./hydrate.js";
import { signedKeyFieldFor } from "./sealingKeyFixtures.js";
import { keyOf, specSourceFromFixtures } from "./specFixtures.js";

export const PAYMENT = 1000n;
export const BUYER = privateKeyToAccount(ANVIL_KEYS[0]);
export const SELLER = privateKeyToAccount(ANVIL_KEYS[1]);

/** Both wallets publish a sealing key in their member profiles: the offer
 *  goes sealed to the seller's key and the answer to the reply key the
 *  buyer signs. No offer and no answer ever goes unsealed. The exchange's
 *  refusals are tests/agentSealedOffer.test.ts. */
export const SELLER_KEY = generateOrderKeypair();
export const BUYER_KEY = generateOrderKeypair();
/**
 * A profile reader as the SDK expects to be handed one: it stands for a
 * reader that found the member's profile through the members registry's
 * latest event and checked the bytes against the content address. Here the
 * fetched bytes are each member's JSON document, parsed by the SDK's parser.
 * `published` holds the sealing key of each member that publishes one, by its
 * address in lowercase; `accounts` are the wallets that sign their own.
 */
export function profiles(published: Partial<Record<string, string>>, accounts: PrivateKeyAccount[] = [BUYER, SELLER]): MemberProfileReader {
    return async (member) => {
        const key = published[member.toLowerCase()];
        const document = { name: "Member", ...(key ? { handoffSealingKey: await signedKeyFieldFor(accounts, member, key) } : {}) };
        return parseMemberProfileDocument(JSON.parse(JSON.stringify(document)), `profile of ${member}`);
    };
}
export const PUBLISHED = profiles({
    [SELLER.address.toLowerCase()]: SELLER_KEY.publicKeyHex,
    [BUYER.address.toLowerCase()]: BUYER_KEY.publicKeyHex,
});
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

/** A wallet client for `account`. Signing with a local account sends no
 *  request, so the transport reaches nothing. */
export const walletOf = (account: PrivateKeyAccount) => createWalletClient({ account, transport: http("http://127.0.0.1:0") });
export const buyerW = walletOf(BUYER);
export const sellerW = walletOf(SELLER);

/** The commit deadline the offers carry, and the chain's time an hour before it. */
export { DEADLINE };
export const CHAIN_NOW = DEADLINE - 3600n;
/** What a seller's leg is told of the chain: the deployment and that time. */
export const CTX = { chainId: CHAIN_ID, core: CORE, chainNow: CHAIN_NOW };
/** The chain clock a mounted handler reads at each payload, standing at CHAIN_NOW. */
export const CLOCK = { getBlock: async () => ({ timestamp: CHAIN_NOW }) };

/** A seller's policy for a root offer in the test token: a cap above the payment. */
export const POLICY: OfferPolicy = { requireRootShape: true, tokenAllowlist: [TOKEN], maxValue: 10_000n };

/** The policy of a seller that also takes sub-orders: no root shape is asked. */
export const SUB_ORDER_POLICY: OfferPolicy = { tokenAllowlist: [TOKEN], maxValue: 10_000n };

/** `wallet`'s signature over `commitment`, under the test Core's domain unless
 *  `domain` is another: no gate reads the commitment first. */
export const signCommitment = (wallet: WalletClient, commitment: Commitment, domain = buildDomain(CHAIN_ID, CORE)): Promise<Hex> =>
    wallet.signTypedData({ account: wallet.account!, domain, types: COMMITMENT_TYPES, primaryType: "Commitment", message: commitment });

/** `commitment` with `change` made to it, twice: one hashes above the true
 *  struct and one below, so a check that orders the two hashes where it must
 *  tell them apart lets one through. The salt is varied until both stand. */
export function alteredBothWays(commitment: Commitment, change: Partial<Commitment>): Commitment[] {
    const held = BigInt(hashCommitmentStruct(commitment));
    const sides = new Map<boolean, Commitment>();
    for (let n = 1n; sides.size < 2; n++) {
        const altered = { ...commitment, ...change, salt: commitment.salt + n };
        sides.set(BigInt(hashCommitmentStruct(altered)) > held, altered);
    }
    return [...sides.values()];
}

/** A process design of one agreement that composes the commerce clause and
 *  fixes none of its values: the offer's overrides give the line. */
export const COMMERCE_DESIGN = hydrateAuthored({
    agreements: [{ id: "agreement-0", clauses: { [keyOf("figaro-commerce")]: {} }, follows: [] }],
});

/** The same design with a second clause, `clauseKey`, in its agreement. */
export const commerceDesignWith = (clauseKey: Hex) => hydrateAuthored({
    agreements: [{ id: "agreement-0", clauses: { [keyOf("figaro-commerce")]: {}, [clauseKey]: {} }, follows: [] }],
});

/** The commerce clause's values for one item at `unitPrice`. */
export const itemLine = (unitPrice: bigint | string) => ({ lineItems: [{ itemId: "x", name: "Item", quantity: 1, unitPrice: unitPrice.toString() }] });

/** The commerce clause's values for one bespoke job at `unitPrice`: what a
 *  quote request carries. */
export const jobLine = (unitPrice: string) => ({ lineItems: [{ itemId: "job", name: "Bespoke job", quantity: 1, unitPrice }] });

/** What the buyer offers the seller over `processDesign`: `payment` of the test
 *  token, `overrides` in the clauses. */
export const offerOver = (processDesign: HydratedProcessDesign, overrides: Record<Hex, Record<string, unknown>>, specs: SpecSource, payment = PAYMENT) => ({
    processDesign, seller: SELLER.address, token: TOKEN, payment, chainId: CHAIN_ID, core: CORE, deadline: DEADLINE, overrides, specs,
});

/** What the buyer offers the seller at `payment` over `commerceDesignWith(clauseKey)`,
 *  the second clause holding `data`. */
export const offerWithClause = (clauseKey: Hex, data: Record<string, unknown>, payment: bigint, specs: SpecSource) =>
    offerOver(commerceDesignWith(clauseKey), { [keyOf("figaro-commerce")]: itemLine(payment), [clauseKey]: data }, specs, payment);

/** The buyer's offer over `params`, without its signature: the draft a
 *  candidate seller is sent. */
export async function buyerDraft(params: Parameters<typeof buildBuyerOffer>[1]): Promise<CommitmentPayload> {
    const { buyerSig: _stripped, ...draft } = await buildBuyerOffer(buyerW, params);
    return draft;
}

export const processDesign = hydrateAuthored({
    agreements: [{
        id: "root",
        clauses: { [keyOf("figaro-commerce")]: { lineItems: [] } },
    }],
});

export const SPECS = specSourceFromFixtures(["figaro-commerce"]);

export async function buildOffer(): Promise<CommitmentPayload> {
    return buildBuyerOffer(buyerW, {
        processDesign, buyer: BUYER.address, seller: SELLER.address,
        token: TOKEN, payment: PAYMENT, chainId: CHAIN_ID, core: CORE, salt: 1n, deadline: 0n,
        specs: SPECS,
    });
}

/** A pure seller handler: verifies the buyer's signature and counter-signs (no chain).
 *  It supplies both floors: an accept rule and an economic policy (a root offer, the
 *  test token, a cap above the payment). */
export const sellerHandler: OfferHandler = (offer) => counterSignOffer(
    sellerW, offer, { chainId: CHAIN_ID, core: CORE, chainNow: 0n }, SPECS, () => true,
    POLICY,
    processDesign, profileBinding(processDesign),
);

/** Asserts that both signatures of `signed` recover over its commitment: the
 *  buyer's and the seller's. */
export async function verifies(signed: Pick<CommitmentPayload, "commitment" | "buyerSig" | "sellerSig">): Promise<void> {
    const domain = buildDomain(CHAIN_ID, CORE);
    for (const [signature, address] of [[signed.buyerSig, BUYER.address], [signed.sellerSig, SELLER.address]] as const) {
        expect(await verifyTypedData({
            address, domain, types: COMMITMENT_TYPES, primaryType: "Commitment",
            message: signed.commitment, signature: signature as `0x${string}`,
        })).toBe(true);
    }
}

/** `offer` with its payment raised after the buyer signed. */
export const repriced = (offer: CommitmentPayload): CommitmentPayload => ({
    ...offer,
    commitment: { ...offer.commitment, payment: offer.commitment.payment + 1n },
});

/** `offer` with a clause's data changed after the buyer signed: the agreement
 *  no longer hashes to the committed `checkoutHash`. */
export const reworded = (offer: CommitmentPayload): CommitmentPayload => ({
    ...offer,
    agreement: {
        ...offer.agreement,
        clauses: offer.agreement.clauses.map((clause) => ({ ...clause, data: { ...clause.data, injected: "evil" } })),
    },
});

/** The answer of a responder that refuses an offer as `refusal`. */
export const refused = (refusal: string) => ({ outcome: "refused", refusal });

/** A fetch that answers every request with one body. */
export const replying = (body: string, status = 200) => (async () => new Response(body, { status })) as unknown as typeof fetch;

/** What answers a request body: a responder's status and body. */
export type Responder = (body: string) => Promise<{ status: number; body: string }>;

/** A carrier over fetch: it hands each request body to the responder `route`
 *  gives for the URL, in this process, and keeps every body it carries, both ways. */
export function recordingFetch(route: (url: string) => Responder) {
    const recorded: string[] = [];
    const fetchFn = (async (url: unknown, init?: { body?: unknown }) => {
        const body = String(init?.body ?? "");
        recorded.push(body);
        const out = await route(String(url))(body);
        recorded.push(out.body);
        return new Response(out.status === 204 ? null : out.body, { status: out.status });
    }) as unknown as typeof fetch;
    return { recorded, fetchFn };
}

/** Stand up a real node:http server running `responder` (at any path); returns its URL and a stop. */
export async function startSellerServer(
    responder: Responder,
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

/** Runs `body` against a seller's server that answers with `responder`, and
 *  stops the server after it, whether `body` returns or throws. */
export async function withSellerServer<T>(responder: Responder, body: (url: string) => Promise<T>): Promise<T> {
    const { url, stop } = await startSellerServer(responder);
    try {
        return await body(url);
    } finally {
        await stop();
    }
}

/** The seller's did:web identity, and the endpoint its document names. */
export const SELLER_DID = "did:web:seller.example.com";
export const SELLER_ENDPOINT = "https://seller.example.com/mcp";

/** The seller's did:web document, naming one service. */
export const sellerDidDocument = (fragment: string, type: string, serviceEndpoint: string): DIDDocument =>
    buildSellerDidDocument(SELLER_DID, SELLER.address.toLowerCase(), CHAIN_ID, [{ id: `${SELLER_DID}#${fragment}`, type, serviceEndpoint }]);
