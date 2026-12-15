/**
 * The offer sealed on the SDK's agent channels (`sdk/src/agent/sealedOffer.ts`,
 * used by `HttpChannel`, `A2aChannel`, `BitchatChannel` and their responders).
 *
 * Two agents run their real offer logic: the buyer builds and signs the
 * offer, the seller's handler runs the anti-tamper gate and counter-signs.
 * Every byte between them passes a recording carrier: a fetch that keeps each
 * request and response body, or a Bitchat mesh that keeps each frame. The
 * suite checks that the carrier never holds the agreement's text, the
 * parties' addresses beyond what the transport itself needs, or the order
 * hash; that a seller with no published key is sent nothing, whatever option
 * the sender passes; that a party holding a copy of a signed order and
 * sealing it again with a reply key of its own draws no answer it can open;
 * that an agent whose signer refuses `HandoffMessage` typed data still
 * completes the exchange, its answer sealed to its own published key; and that
 * an oversize message is refused before it is decoded.
 */
import { describe, expect, it, vi } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import { createWalletClient, http, verifyTypedData, type Address, type Hex } from "viem";
import { buildBuyerOffer, counterSignOffer } from "../src/agent/originate.js";
import { HttpChannel, makeHttpOfferResponder } from "../src/agent/httpChannel.js";
import { A2aChannel, makeA2aOfferResponder } from "../src/agent/a2aChannel.js";
import {
    BitchatChannel,
    BitchatReassembler,
    decodeBitchatPacket,
    serveBitchatOffers,
    MAX_BITCHAT_OFFER_PACKET_BYTES,
    type BitchatPeerDirectory,
    type BitchatTransport,
} from "../src/agent/bitchatChannel.js";
import type { CommitmentPayload, OfferHandler } from "../src/agent/coordination.js";
import { MAX_COMMITMENT_PAYLOAD_BYTES, serializeCommitmentPayload } from "../src/agent/coordination.js";
import {
    answerOffer,
    answerRefusalText,
    MAX_OFFER_WIRE_BYTES,
    prepareOffer,
    type OfferAnswer,
    type OfferResponderOptions,
    type OfferSealing,
    type ReplyKeyTypedData,
} from "../src/agent/sealedOffer.js";
import {
    generateOrderKeypair,
    MAX_SEALED_ORDER_MESSAGE_BYTES,
    NoSealingKeyError,
    openSealedOrder,
    parseSealedOrderMessage,
    SEALING_KEY_SCHEME,
    sealedReplyKeyTypedData,
    sealingKeyTypedData,
    SealedOpenError,
    sealOrder,
    serializeSealedOrderMessage,
    signedSealingKey,
    UnboundSealingKeyError,
    verifyPublishedSealingKey,
    type HandoffDeployment,
} from "../src/handoff/index.js";
import { signedKeyField, signedKeyFieldFor } from "./sealingKeyFixtures.js";
import { parseMemberProfileDocument, profileSealingKey, type MemberProfileReader } from "../src/memberProfile.js";
import { COMMITMENT_TYPES, buildDomain, computeOrderHash } from "../src/commitments.js";
import { evaluateTypedData, validatePolicy, type SignerPolicy } from "../src/signer/index.js";
import { keyOf, specSourceFromFixtures } from "./specFixtures.js";
import { hydrateAuthored, profileBinding } from "./hydrate.js";

// ── Fixtures (no chain: signing is local, the carrier records) ───────────────

const CHAIN_ID = 31337;
const CORE = "0x5FbDB2315678afecb367f032d93F642f64180aa3" as Address;
const CURRENCY = "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512" as Address;
const DEPLOYMENT: HandoffDeployment = { chainId: CHAIN_ID, contract: CORE };
const BUYER = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"); // anvil[0]
const SELLER = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"); // anvil[1]
const ATTACKER = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a"); // anvil[2]

const buyerW = createWalletClient({ account: BUYER, transport: http("http://127.0.0.1:0") });
const sellerW = createWalletClient({ account: SELLER, transport: http("http://127.0.0.1:0") });

const design = hydrateAuthored({
    agreements: [{ id: "root", clauses: { [keyOf("figaro-commerce")]: { lineItems: [] } } }],
});
const SPECS = specSourceFromFixtures(["figaro-commerce"]);

async function buildOffer(): Promise<CommitmentPayload> {
    return buildBuyerOffer(buyerW, {
        assembly: design, buyer: BUYER.address, seller: SELLER.address,
        currency: CURRENCY, payment: 1000n, chainId: CHAIN_ID, core: CORE, salt: 7n, deadline: 0n,
        specs: SPECS,
    });
}

/** The seller's handler, counting its runs: it counter-signs a clean offer. */
function countingHandler(): { handler: OfferHandler; runs: () => number } {
    let runs = 0;
    return {
        handler: async (offer) => {
            runs += 1;
            return counterSignOffer(
                sellerW, offer, { chainId: CHAIN_ID, core: CORE, chainNow: 0n }, SPECS, () => true,
                { requireRootShape: true, currencyAllowlist: [CURRENCY], maxValue: 10_000n },
                design, profileBinding(design),
            );
        },
        runs: () => runs,
    };
}

/** Each member's sealing key: the private half stays with the member. */
const SELLER_KEY = generateOrderKeypair();
const BUYER_KEY = generateOrderKeypair();

/**
 * The caller's profile reader, as the SDK expects to be handed one: it stands
 * for a reader that found the member's profile through the members registry's
 * latest event and checked the bytes against the content address. Here the
 * "fetched bytes" are each member's JSON document, parsed by the SDK's parser.
 */
function profiles(published: Partial<Record<string, string>>): MemberProfileReader {
    return async (member) => {
        const key = published[member.toLowerCase()];
        const document = { name: "Member", ...(key ? { handoffSealingKey: await signedKeyFieldFor([BUYER, SELLER], member, key) } : {}) };
        return parseMemberProfileDocument(JSON.parse(JSON.stringify(document)), `profile of ${member}`);
    };
}

const BOTH_PUBLISH = profiles({
    [SELLER.address.toLowerCase()]: SELLER_KEY.publicKeyHex,
    [BUYER.address.toLowerCase()]: BUYER_KEY.publicKeyHex,
});
const SELLER_PUBLISHES = profiles({ [SELLER.address.toLowerCase()]: SELLER_KEY.publicKeyHex });
const NOBODY_PUBLISHES = profiles({});

/** A plain wallet client signs the reply key. */
const walletSigns = (td: ReplyKeyTypedData) => BUYER.signTypedData(td);

const SELLER_SEALING: OfferResponderOptions["sealing"] = {
    address: SELLER.address,
    sealingPrivateKeyHex: SELLER_KEY.privateKeyHex,
    deployment: DEPLOYMENT,
};

/** Every string a carrier must never hold, each in lowercase. */
function secretsOf(offer: CommitmentPayload, signed?: CommitmentPayload | null): string[] {
    const out = new Set<string>();
    const strip = (h: string) => h.toLowerCase().replace(/^0x/, "");
    out.add(JSON.stringify(offer.agreement).toLowerCase());
    const walk = (v: unknown): void => {
        if (typeof v === "string" && v.length >= 8) out.add(strip(v));
        else if (Array.isArray(v)) v.forEach(walk);
        else if (v && typeof v === "object") Object.values(v).forEach(walk);
    };
    walk(offer.agreement);
    out.add(strip(BUYER.address));
    out.add(strip(SELLER.address));
    out.add(strip(computeOrderHash(offer.commitment, CHAIN_ID, CORE)));
    out.add(strip(offer.commitment.checkoutHash));
    out.add(strip(offer.buyerSig!));
    if (signed?.sellerSig) out.add(strip(signed.sellerSig));
    return [...out];
}

function expectNoSecrets(recorded: string[], secrets: string[]): void {
    expect(recorded.length).toBeGreaterThan(0);
    const all = recorded.join("\n").toLowerCase();
    for (const s of secrets) expect(all.includes(s), `the carrier holds ${s.slice(0, 24)}…`).toBe(false);
}

/** A carrier over fetch: it hands each request body to the responder in this
 *  process and keeps every body it carries, both ways. */
function recordingFetch(responder: (body: string) => Promise<{ status: number; body: string }>) {
    const recorded: string[] = [];
    const fetchFn = (async (_url: unknown, init?: { body?: unknown }) => {
        const body = String(init?.body ?? "");
        recorded.push(body);
        const out = await responder(body);
        recorded.push(out.body);
        return new Response(out.status === 204 ? null : out.body, { status: out.status });
    }) as unknown as typeof fetch;
    return { recorded, fetchFn };
}

async function expectSellerSigned(signed: CommitmentPayload | null, offer: CommitmentPayload): Promise<void> {
    expect(signed?.sellerSig).toBeTruthy();
    expect(signed!.commitment.checkoutHash).toBe(offer.commitment.checkoutHash);
    expect(await verifyTypedData({
        address: SELLER.address, domain: buildDomain(CHAIN_ID, CORE), types: COMMITMENT_TYPES,
        primaryType: "Commitment", message: signed!.commitment as never, signature: signed!.sellerSig as Hex,
    })).toBe(true);
}

// ── The exchange between two agents ──────────────────────────────────────────

describe("an offer between two agents travels sealed", () => {
    it("over HTTP: sealed to the seller's published key, answered to the buyer's signed reply key; the carrier reads none of it", async () => {
        const { handler } = countingHandler();
        const answers: OfferAnswer[] = [];
        const respond = makeHttpOfferResponder(handler, { sealing: SELLER_SEALING, readProfile: SELLER_PUBLISHES });
        const carrier = recordingFetch(async (body) => {
            const out = await respond(body);
            answers.push(out.answer);
            return out;
        });
        const sealing: OfferSealing = { readProfile: SELLER_PUBLISHES, deployment: DEPLOYMENT, signReplyKey: walletSigns };
        const channel = new HttpChannel({ resolveEndpoint: async () => "https://seller.example/offer", fetchFn: carrier.fetchFn, sealing });

        const offer = await buildOffer();
        const signed = await channel.sendOffer(SELLER.address, offer);

        await expectSellerSigned(signed, offer);
        expect(answers.map((a) => a.outcome === "signed" && a.answeredAs)).toEqual(["reply-key"]);
        const [request, response] = carrier.recorded.map((b) => parseSealedOrderMessage(b));
        expect(response.threadId).toBe(request.threadId);
        expectNoSecrets(carrier.recorded, secretsOf(offer, signed));
    });

    it("over A2A: the data part carries the sealed offer and the sealed answer", async () => {
        const { handler } = countingHandler();
        const respond = makeA2aOfferResponder(handler, { sealing: SELLER_SEALING, readProfile: SELLER_PUBLISHES });
        const carrier = recordingFetch(respond);
        const channel = new A2aChannel({
            resolveEndpoint: async () => "https://seller.example/a2a",
            fetchFn: carrier.fetchFn,
            sealing: { readProfile: SELLER_PUBLISHES, deployment: DEPLOYMENT, signReplyKey: walletSigns },
        });
        const offer = await buildOffer();
        const signed = await channel.sendOffer(SELLER.address, offer);
        await expectSellerSigned(signed, offer);
        expect(carrier.recorded).toHaveLength(2);
        expectNoSecrets(carrier.recorded, secretsOf(offer, signed));
    });

    it("over Bitchat: a relay that reassembles every frame reads the peer IDs and nothing of the order", async () => {
        const { handler } = countingHandler();
        const mesh = recordingMesh();
        const stop = serveBitchatOffers({
            transport: mesh.seller, localPeerId: SELLER_PEER, messageType: 0x7f, peers: PEERS, handler,
            sealing: SELLER_SEALING, readProfile: SELLER_PUBLISHES,
        });
        try {
            const channel = new BitchatChannel({
                transport: mesh.buyer, localPeerId: BUYER_PEER, messageType: 0x7f, peers: PEERS, replyTimeoutMs: 5_000,
                sealing: { readProfile: SELLER_PUBLISHES, deployment: DEPLOYMENT, signReplyKey: walletSigns },
            });
            const offer = await buildOffer();
            const signed = await channel.sendOffer(SELLER.address, offer);
            await expectSellerSigned(signed, offer);
            const packets = mesh.reassembled();
            expect(packets.length).toBe(2);
            expectNoSecrets(packets, secretsOf(offer, signed));
        } finally {
            stop();
        }
    });
});

// ── No published key ─────────────────────────────────────────────────────────

describe("a seller that publishes no sealing key", () => {
    it("is sent nothing, and the refusal is the typed NoSealingKeyError", async () => {
        const { handler, runs } = countingHandler();
        const carrier = recordingFetch(makeHttpOfferResponder(handler, { readProfile: NOBODY_PUBLISHES }));
        const channel = new HttpChannel({
            resolveEndpoint: async () => "https://seller.example/offer",
            fetchFn: carrier.fetchFn,
            sealing: { readProfile: NOBODY_PUBLISHES, deployment: DEPLOYMENT, signReplyKey: walletSigns },
        });
        await expect(channel.sendOffer(SELLER.address, await buildOffer())).rejects.toBeInstanceOf(NoSealingKeyError);
        expect(carrier.recorded).toEqual([]);
        expect(runs()).toBe(0);

        const mesh = recordingMesh();
        const bitchat = new BitchatChannel({
            transport: mesh.buyer, localPeerId: BUYER_PEER, messageType: 0x7f, peers: PEERS,
            sealing: { readProfile: NOBODY_PUBLISHES, deployment: DEPLOYMENT },
        });
        await expect(bitchat.sendOffer(SELLER.address, await buildOffer())).rejects.toBeInstanceOf(NoSealingKeyError);
        expect(mesh.frames).toEqual([]);
    });

    it("is sent nothing whatever option the caller passes: no option of the SDK sends an offer unsealed", async () => {
        const offer = await buildOffer();
        const { handler, runs } = countingHandler();
        const carrier = recordingFetch(makeHttpOfferResponder(handler, { readProfile: NOBODY_PUBLISHES }));
        // An option an earlier SDK read, passed by a caller that still names it.
        const options = {
            resolveEndpoint: async () => "https://seller.example/offer",
            fetchFn: carrier.fetchFn,
            sealing: { readProfile: NOBODY_PUBLISHES, deployment: DEPLOYMENT, signReplyKey: walletSigns },
            whenNoKey: "send-readable",
        } as ConstructorParameters<typeof HttpChannel>[0];
        await expect(new HttpChannel(options).sendOffer(SELLER.address, offer)).rejects.toBeInstanceOf(NoSealingKeyError);
        await expect(prepareOffer(SELLER.address, offer, options)).rejects.toBeInstanceOf(NoSealingKeyError);
        expect(carrier.recorded).toEqual([]);
        expect(runs()).toBe(0);
    });
});

describe("a seller whose profile names a key its wallet did not sign", () => {
    /** A reader that hands over the document as given: a lying endpoint or a
     *  poisoned event cache serves whatever profile it likes. */
    const serving = (handoffSealingKey: unknown): MemberProfileReader => async (member) =>
        parseMemberProfileDocument(JSON.parse(JSON.stringify({ name: "Member", handoffSealingKey })), `profile of ${member}`);

    async function refusedAndNothingSent(reader: MemberProfileReader, reason: string) {
        const offer = await buildOffer();
        const { handler, runs } = countingHandler();
        const carrier = recordingFetch(makeHttpOfferResponder(handler, { sealing: SELLER_SEALING, readProfile: BOTH_PUBLISH }));
        const channel = new HttpChannel({
            resolveEndpoint: async () => "https://seller.example/offer",
            fetchFn: carrier.fetchFn,
            sealing: { readProfile: reader, deployment: DEPLOYMENT, signReplyKey: walletSigns },
        });
        const refusal = await channel.sendOffer(SELLER.address, offer).catch((e: unknown) => e);
        expect(refusal).toBeInstanceOf(UnboundSealingKeyError);
        expect((refusal as UnboundSealingKeyError).reason).toBe(reason);
        await expect(prepareOffer(SELLER.address, offer, { sealing: { readProfile: reader, deployment: DEPLOYMENT, signReplyKey: walletSigns } }))
            .rejects.toBeInstanceOf(UnboundSealingKeyError);
        expect(carrier.recorded).toEqual([]);
        expect(runs()).toBe(0);
    }

    it("is sent nothing when another wallet signed the key: the attacker's key with the attacker's signature", async () => {
        const attackerKey = generateOrderKeypair();
        // The attacker signs its own key as if it were the seller's.
        const signature = await ATTACKER.signTypedData(sealingKeyTypedData({ member: SELLER.address, chainId: CHAIN_ID, publicKeyHex: attackerKey.publicKeyHex }));
        await refusedAndNothingSent(serving({ scheme: SEALING_KEY_SCHEME, publicKeyHex: attackerKey.publicKeyHex, signature }), "bad-signature");
    });

    it("is sent nothing when the seller's own signature is carried over to another key", async () => {
        const genuine = await signedKeyField(SELLER, SELLER_KEY.publicKeyHex);
        await refusedAndNothingSent(serving({ ...genuine, publicKeyHex: generateOrderKeypair().publicKeyHex }), "bad-signature");
    });

    it("is sent nothing when the seller signed the key for another chain", async () => {
        await refusedAndNothingSent(serving(await signedKeyField(SELLER, SELLER_KEY.publicKeyHex, CHAIN_ID + 1)), "bad-signature");
    });

    it("is sent nothing when the key carries no signature", async () => {
        await refusedAndNothingSent(serving({ scheme: SEALING_KEY_SCHEME, publicKeyHex: SELLER_KEY.publicKeyHex }), "unsigned");
    });

    it("draws no answer to a buyer whose published key is unsigned, and the carrier is told no value", async () => {
        const offer = await buildOffer();
        const { handler, runs } = countingHandler();
        const out = await makeHttpOfferResponder(handler, {
            sealing: SELLER_SEALING,
            readProfile: serving({ scheme: SEALING_KEY_SCHEME, publicKeyHex: BUYER_KEY.publicKeyHex }),
        })(serializeCommitmentPayload(offer));
        expect(out.answer).toEqual({ outcome: "no-answer-key", replyRefusal: "absent", buyerProfile: "unsigned" });
        expect(runs()).toBe(0);
    });
});

describe("a published sealing key, signed by its own wallet", () => {
    it("round-trips: the field signedSealingKey makes is the key verifyPublishedSealingKey takes, for that wallet and chain alone", async () => {
        const field = await signedKeyField(SELLER, SELLER_KEY.publicKeyHex);
        const parsed = parseMemberProfileDocument(JSON.parse(JSON.stringify({ name: "Member", handoffSealingKey: field })), "profile");
        expect(await profileSealingKey(parsed, { member: SELLER.address, chainId: CHAIN_ID }))
            .toEqual({ status: "present", publicKeyHex: SELLER_KEY.publicKeyHex });
        expect(await verifyPublishedSealingKey(field, { member: BUYER.address, chainId: CHAIN_ID }))
            .toEqual({ status: "unbound", reason: "bad-signature" });
        expect(await verifyPublishedSealingKey(field, { member: SELLER.address, chainId: CHAIN_ID + 1 }))
            .toEqual({ status: "unbound", reason: "bad-signature" });
    });

    it("is not made when the signer signs for another wallet", async () => {
        await expect(signedSealingKey({
            member: SELLER.address, chainId: CHAIN_ID, publicKeyHex: SELLER_KEY.publicKeyHex,
            sign: (td) => ATTACKER.signTypedData(td),
        })).rejects.toThrow(/does not recover/);
    });

    it("is refused by the policy signer's gate: a binding is the principal's to sign, outside the agent", async () => {
        const policy = validatePolicy({
            chainId: CHAIN_ID, verifyingContracts: [CORE], contracts: { [CORE]: ["0xaaaaaaaa"] }, token: CURRENCY,
            ceilings: { perAction: "2000000", perPeriod: "5000000", periodSecs: 86400 },
            egress: ["https://rpc.example"], rpcUrl: "https://rpc.example",
        });
        if (!policy.ok) throw new Error(policy.errors.join("; "));
        const td = sealingKeyTypedData({ member: BUYER.address, chainId: CHAIN_ID, publicKeyHex: BUYER_KEY.publicKeyHex });
        expect(evaluateTypedData(policy.policy, BUYER.address, td as never, { token: 0n, native: 0n }).allow).toBe(false);
    });
});

describe("a rejection's reason", () => {
    it("never reaches the carrier, whatever form the offer came in", async () => {
        const offer = await buildOffer();
        const SECRET = "HANDLER-SECRET-TERM-4242";
        const handler: OfferHandler = async () => { throw new Error(`price ${SECRET} is below the floor`); };
        for (const wire of [serializeCommitmentPayload(offer)]) {
            const out = await makeHttpOfferResponder(handler, { sealing: SELLER_SEALING, readProfile: BOTH_PUBLISH })(wire);
            expect(out.answer).toMatchObject({ outcome: "rejected", inbound: "readable" });
            expect(out.body).toBe("offer rejected");
            expect(out.body).not.toContain(SECRET);
            // The detail stays with the responder.
            expect((out.answer as Extract<OfferAnswer, { outcome: "rejected" }>).reason).toContain(SECRET);
        }
    });
});

describe("an offer that came unsealed, from another builder's sender", () => {
    it("draws no answer when the buyer publishes no key, whatever option the responder passes", async () => {
        const offer = await buildOffer();
        const { handler, runs } = countingHandler();
        const options = { sealing: SELLER_SEALING, readProfile: NOBODY_PUBLISHES, whenNoAnswerKey: "answer-readable" } as OfferResponderOptions;
        const out = await makeHttpOfferResponder(handler, options)(serializeCommitmentPayload(offer));
        expect(out.status).toBe(412);
        expect(out.answer).toEqual({ outcome: "no-answer-key", replyRefusal: "absent" });
        expect(runs()).toBe(0);
        expectNoSecrets([out.body], secretsOf(offer));
    });

    it("is answered sealed to the buyer's published key, and the carrier reads none of the answer", async () => {
        const offer = await buildOffer();
        const { handler, runs } = countingHandler();
        const answer = await answerOffer(serializeCommitmentPayload(offer), handler, { sealing: SELLER_SEALING, readProfile: BOTH_PUBLISH });
        if (answer.outcome !== "signed") throw new Error(`expected a signed answer, got ${answer.outcome}`);
        expect(answer.answeredAs).toBe("profile-key");
        expect(runs()).toBe(1);
        const opened = await openSealedOrder({
            message: parseSealedOrderMessage(answer.wire),
            recipientAddress: BUYER.address,
            recipientPrivateKeyHex: BUYER_KEY.privateKeyHex,
            deployment: DEPLOYMENT,
        });
        expectNoSecrets([answer.wire], secretsOf(offer, opened.order));
    });
});

// ── The re-sealing attack ────────────────────────────────────────────────────

describe("a party that seals a copy of a signed order again", () => {
    /** The attacker holds a copy of the buyer-signed offer and seals it to the seller with a reply key its own wallet signed. */
    async function resealed(offer: CommitmentPayload) {
        const keypair = generateOrderKeypair();
        const ts = 1_700_000_000_000;
        const sig = await ATTACKER.signTypedData(sealedReplyKeyTypedData({
            orderHash: computeOrderHash(offer.commitment, CHAIN_ID, CORE),
            sender: ATTACKER.address,
            recipient: SELLER.address,
            ts,
            replyPublicKeyHex: keypair.publicKeyHex,
        }, DEPLOYMENT));
        const message = await sealOrder({
            recipientAddress: SELLER.address,
            recipientPublicKeyHex: SELLER_KEY.publicKeyHex,
            payload: serializeCommitmentPayload(offer),
            reply: { publicKeyHex: keypair.publicKeyHex, senderAddress: ATTACKER.address, ts, sig },
        });
        return { wire: serializeSealedOrderMessage(message), replyPrivateKeyHex: keypair.privateKeyHex };
    }

    it("draws no answer when the buyer publishes no key", async () => {
        const offer = await buildOffer();
        const { handler, runs } = countingHandler();
        const respond = makeHttpOfferResponder(handler, { sealing: SELLER_SEALING, readProfile: SELLER_PUBLISHES });
        const out = await respond((await resealed(offer)).wire);
        expect(out.status).toBe(412);
        expect(out.answer).toEqual({ outcome: "no-answer-key", replyRefusal: "wrong-sender" });
        expect(runs()).toBe(0);
        expectNoSecrets([out.body], secretsOf(offer));
    });

    it("draws an answer sealed to the buyer's own key, which the attacker cannot open", async () => {
        const offer = await buildOffer();
        const { handler } = countingHandler();
        const respond = makeHttpOfferResponder(handler, { sealing: SELLER_SEALING, readProfile: BOTH_PUBLISH });
        const attack = await resealed(offer);
        const out = await respond(attack.wire);
        expect(out.status).toBe(200);
        expect(out.answer.outcome === "signed" && out.answer.answeredAs).toBe("profile-key");
        const message = parseSealedOrderMessage(out.body);
        // The attacker's reply key opens nothing, under either address.
        for (const address of [ATTACKER.address, BUYER.address]) {
            const opened = openSealedOrder({ message, recipientAddress: address, recipientPrivateKeyHex: attack.replyPrivateKeyHex, deployment: DEPLOYMENT });
            await expect(opened).rejects.toBeInstanceOf(SealedOpenError);
        }
        // The buyer, whose key it is, opens its own order counter-signed.
        const own = await openSealedOrder({ message, recipientAddress: BUYER.address, recipientPrivateKeyHex: BUYER_KEY.privateKeyHex, deployment: DEPLOYMENT });
        await expectSellerSigned(own.order, offer);
        expectNoSecrets([out.body], secretsOf(offer));
    });
});

// ── An agent behind the policy signer ────────────────────────────────────────

describe("an agent whose signer refuses HandoffMessage typed data", () => {
    const POLICY: SignerPolicy = (() => {
        const r = validatePolicy({
            chainId: CHAIN_ID,
            verifyingContracts: [CORE],
            contracts: { [CORE]: ["0xaaaaaaaa"] },
            token: CURRENCY,
            ceilings: { perAction: "2000000", perPeriod: "5000000", periodSecs: 86400 },
            egress: ["https://rpc.example"],
            rpcUrl: "https://rpc.example",
        });
        if (!r.ok) throw new Error(r.errors.join("; "));
        return r.policy;
    })();

    it("completes the exchange: the answer comes sealed to its own published key", async () => {
        const refusals: string[] = [];
        // The signer's gate decides each request; the agent never holds the key.
        const gatedSign = async (td: ReplyKeyTypedData): Promise<Hex> => {
            const decision = evaluateTypedData(POLICY, BUYER.address, td as never, { token: 0n, native: 0n });
            if (!decision.allow) {
                refusals.push(decision.reason);
                throw new Error(`refused: ${decision.reason}`);
            }
            return BUYER.signTypedData(td);
        };
        const { handler } = countingHandler();
        const answers: OfferAnswer[] = [];
        const respond = makeHttpOfferResponder(handler, { sealing: SELLER_SEALING, readProfile: BOTH_PUBLISH });
        const carrier = recordingFetch(async (body) => {
            const out = await respond(body);
            answers.push(out.answer);
            return out;
        });
        const channel = new HttpChannel({
            resolveEndpoint: async () => "https://seller.example/offer",
            fetchFn: carrier.fetchFn,
            sealing: { readProfile: BOTH_PUBLISH, deployment: DEPLOYMENT, signReplyKey: gatedSign, openingKeyHex: BUYER_KEY.privateKeyHex },
        });
        const offer = await buildOffer();
        const signed = await channel.sendOffer(SELLER.address, offer);

        expect(refusals.length).toBe(1);
        expect(refusals[0]).toMatch(/unknown primaryType HandoffMessage/);
        await expectSellerSigned(signed, offer);
        expect(answers.map((a) => a.outcome === "signed" && a.answeredAs)).toEqual(["profile-key"]);
        expectNoSecrets(carrier.recorded, secretsOf(offer, signed));
    });
});

// ── Size ─────────────────────────────────────────────────────────────────────

describe("an oversize message", () => {
    it("is refused before it is decoded or parsed, and the handler never runs", async () => {
        const { handler, runs } = countingHandler();
        // Not JSON at all: a parser that ran first would call it malformed.
        const huge = "x".repeat(MAX_SEALED_ORDER_MESSAGE_BYTES + 1);
        const parse = vi.spyOn(JSON, "parse");
        let http: Awaited<ReturnType<ReturnType<typeof makeHttpOfferResponder>>>;
        let a2a: Awaited<ReturnType<ReturnType<typeof makeA2aOfferResponder>>>;
        try {
            http = await makeHttpOfferResponder(handler, { sealing: SELLER_SEALING })(huge);
            a2a = await makeA2aOfferResponder(handler, { sealing: SELLER_SEALING })("y".repeat(MAX_OFFER_WIRE_BYTES + 8192));
            expect(parse).not.toHaveBeenCalled();
        } finally {
            parse.mockRestore();
        }
        expect(http.status).toBe(413);
        expect(http.answer).toEqual({ outcome: "refused", refusal: "too-large" });
        expect(a2a.answer).toEqual({ outcome: "refused", refusal: "too-large" });
        expect(runs()).toBe(0);
        expect(MAX_BITCHAT_OFFER_PACKET_BYTES).toBeGreaterThan(MAX_OFFER_WIRE_BYTES);
    });

    it("as an answer, is refused by the buyer at the read cap", async () => {
        const fetchFn = (async () => new Response("z".repeat(MAX_OFFER_WIRE_BYTES + 1), { status: 200 })) as unknown as typeof fetch;
        const channel = new HttpChannel({
            resolveEndpoint: async () => "https://seller.example/offer",
            fetchFn,
            sealing: { readProfile: SELLER_PUBLISHES, deployment: DEPLOYMENT, signReplyKey: walletSigns },
        });
        await expect(channel.sendOffer(SELLER.address, await buildOffer())).rejects.toThrow(/cap/);
    });
});

// ── The recording Bitchat mesh ───────────────────────────────────────────────

const BUYER_PEER = "1122334455667788";
const SELLER_PEER = "99aabbccddeeff00";

const PEERS: BitchatPeerDirectory = {
    peerOf: (a) => (a.toLowerCase() === SELLER.address.toLowerCase() ? SELLER_PEER : a.toLowerCase() === BUYER.address.toLowerCase() ? BUYER_PEER : null),
    addressOf: (p) => (p === SELLER_PEER ? SELLER.address : p === BUYER_PEER ? BUYER.address : null),
};

/** Two ends joined in memory with a small frame limit, so every message is
 *  fragmented. The mesh keeps every frame; `reassembled` puts the fragments
 *  back together, as a relay could, and returns each whole packet's payload
 *  as text. */
function recordingMesh() {
    const frames: Uint8Array[] = [];
    const make = () => {
        const handlers = new Set<(f: Uint8Array) => void>();
        const end: BitchatTransport & { other?: { deliver(f: Uint8Array): void }; deliver(f: Uint8Array): void } = {
            maxFrameBytes: 512,
            async send(_peer, frame) {
                frames.push(frame);
                setTimeout(() => end.other!.deliver(frame), 0);
            },
            onFrame(h) {
                handlers.add(h);
                return () => handlers.delete(h);
            },
            deliver(f) {
                for (const h of [...handlers]) h(f);
            },
        };
        return end;
    };
    const buyer = make();
    const seller = make();
    buyer.other = seller;
    seller.other = buyer;
    return {
        buyer,
        seller,
        frames,
        reassembled(): string[] {
            const relay = new BitchatReassembler({ maxPacketBytes: MAX_BITCHAT_OFFER_PACKET_BYTES });
            const out: string[] = [];
            for (const f of frames) {
                const whole = relay.accept(decodeBitchatPacket(f));
                if (whole) out.push(new TextDecoder().decode(whole.payload));
            }
            return out;
        },
    };
}

// ── Where an answer may go, and to whom an offer may be sealed ───────────────

describe("a sealed offer and its answer", () => {
    /** The buyer's sealed offer with no reply key: its signer cannot sign one,
     *  and it opens the answer with its own published key. */
    async function sealedWithoutReplyKey(offer: CommitmentPayload) {
        return prepareOffer(SELLER.address, offer, {
            sealing: { readProfile: SELLER_PUBLISHES, deployment: DEPLOYMENT, openingKeyHex: BUYER_KEY.privateKeyHex },
        });
    }

    it("is never answered unsealed when the responder reads no key for the buyer", async () => {
        const offer = await buildOffer();
        const { handler, runs } = countingHandler();
        // The responder's reader finds the buyer's profile, and no key in it.
        const answer = await answerOffer((await sealedWithoutReplyKey(offer)).wire, handler, {
            sealing: SELLER_SEALING, readProfile: SELLER_PUBLISHES,
        });
        expect(answer).toEqual({ outcome: "no-answer-key", replyRefusal: "absent" });
        expect(runs()).toBe(0);
    });

    it("sealed again by a holder of a copy with no reply key draws no answer", async () => {
        const offer = await buildOffer();
        const { handler, runs } = countingHandler();
        const copy = await sealOrder({
            recipientAddress: SELLER.address,
            recipientPublicKeyHex: SELLER_KEY.publicKeyHex,
            payload: serializeCommitmentPayload(offer),
        });
        const answer = await answerOffer(serializeSealedOrderMessage(copy), handler, {
            sealing: SELLER_SEALING, readProfile: SELLER_PUBLISHES,
        });
        expect(answer.outcome).toBe("no-answer-key");
        expect(runs()).toBe(0);
    });

    it("an old sealed answer from the same seller, moved onto a later offer's thread id, is refused", async () => {
        const offer = await buildOffer();
        const { handler } = countingHandler();
        const first = await sealedWithoutReplyKey(offer);
        const answer = await answerOffer(first.wire, handler, { sealing: SELLER_SEALING, readProfile: BOTH_PUBLISH });
        if (answer.outcome !== "signed") throw new Error(`expected a signed answer, got ${answer.outcome}`);
        expect(answer.answeredAs).toBe("profile-key");
        // The first answer opens as the answer to the first offer.
        await expect(first.readAnswer(answer.wire)).resolves.toBeTruthy();
        // A later offer to the same seller; the old answer, opened by the same
        // published key, is re-sent on the later offer's thread id.
        const later = await sealedWithoutReplyKey(offer);
        const laterThread = parseSealedOrderMessage(later.wire).threadId;
        const replayed = serializeSealedOrderMessage({ ...parseSealedOrderMessage(answer.wire), threadId: laterThread });
        await expect(later.readAnswer(replayed)).rejects.toMatchObject({ refusal: "wrong-thread" });
    });

    it("draws no unsealed answer on the buyer's side either", async () => {
        const offer = await buildOffer();
        const prepared = await prepareOffer(SELLER.address, offer, {
            sealing: { readProfile: SELLER_PUBLISHES, deployment: DEPLOYMENT, signReplyKey: walletSigns },
        });
        await expect(prepared.readAnswer(serializeCommitmentPayload(offer))).rejects.toBeInstanceOf(SealedOpenError);
    });

    it("is refused by a responder that is not the seller its commitment names, and the handler never runs", async () => {
        const offer = await buildOffer();
        const { handler, runs } = countingHandler();
        // Sealed to the BUYER's key: the buyer's responder is a party, never the seller.
        const toBuyer = await sealOrder({
            recipientAddress: BUYER.address,
            recipientPublicKeyHex: BUYER_KEY.publicKeyHex,
            payload: serializeCommitmentPayload(offer),
        });
        const answer = await answerOffer(serializeSealedOrderMessage(toBuyer), handler, {
            sealing: { address: BUYER.address, sealingPrivateKeyHex: BUYER_KEY.privateKeyHex, deployment: DEPLOYMENT },
            readProfile: BOTH_PUBLISH,
        });
        expect(answer).toEqual({ outcome: "refused", refusal: "not-a-party" });
        expect(runs()).toBe(0);
    });
});

describe("prepareOffer", () => {
    it("seals to no wallet but the seller the commitment names, and reads no profile for another", async () => {
        const offer = await buildOffer();
        const read = vi.fn(profiles({ [ATTACKER.address.toLowerCase()]: generateOrderKeypair().publicKeyHex }));
        await expect(prepareOffer(ATTACKER.address, offer, {
            sealing: { readProfile: read, deployment: DEPLOYMENT, signReplyKey: walletSigns },
        })).rejects.toThrow(/another seller/);
        expect(read).not.toHaveBeenCalled();
    });

    it("sends nothing when the profile reader throws", async () => {
        const { handler, runs } = countingHandler();
        const carrier = recordingFetch(makeHttpOfferResponder(handler, { readProfile: NOBODY_PUBLISHES }));
        const channel = new HttpChannel({
            resolveEndpoint: async () => "https://seller.example/offer",
            fetchFn: carrier.fetchFn,
            sealing: { readProfile: async () => { throw new Error("gateway timeout"); }, deployment: DEPLOYMENT, signReplyKey: walletSigns },
        });
        await expect(channel.sendOffer(SELLER.address, await buildOffer())).rejects.toThrow(/gateway timeout/);
        expect(carrier.recorded).toEqual([]);
        expect(runs()).toBe(0);
    });

    it("sends nothing when no profile reader is given", async () => {
        const { handler, runs } = countingHandler();
        const carrier = recordingFetch(makeHttpOfferResponder(handler, { readProfile: NOBODY_PUBLISHES }));
        const channel = new HttpChannel({
            resolveEndpoint: async () => "https://seller.example/offer",
            fetchFn: carrier.fetchFn,
        });
        // The seller publishes a key the sender never read: whether to seal
        // is never decided without the read.
        await expect(channel.sendOffer(SELLER.address, await buildOffer())).rejects.toThrow(/No profile reader is given/);
        await expect(prepareOffer(SELLER.address, await buildOffer())).rejects.toThrow(/No profile reader is given/);
        expect(carrier.recorded).toEqual([]);
        expect(runs()).toBe(0);
    });
});

describe("answerOffer, for an offer that came unsealed", () => {
    it("draws no answer when the read of the buyer's profile throws", async () => {
        const offer = await buildOffer();
        const { handler, runs } = countingHandler();
        const answer = await answerOffer(serializeCommitmentPayload(offer), handler, {
            sealing: SELLER_SEALING,
            readProfile: async () => { throw new Error("gateway timeout"); },
        });
        expect(answer).toEqual({ outcome: "no-answer-key", replyRefusal: "absent", buyerProfile: "failed" });
        expect(runs()).toBe(0);
        expect(answerRefusalText(answer as Extract<typeof answer, { outcome: "no-answer-key" }>)).toMatch(/could not be read/);
    });

    it("draws no answer when the responder is given no profile reader", async () => {
        const offer = await buildOffer();
        const { handler, runs } = countingHandler();
        const answer = await answerOffer(serializeCommitmentPayload(offer), handler, {});
        expect(answer).toEqual({ outcome: "no-answer-key", replyRefusal: "absent", buyerProfile: "no-reader" });
        expect(runs()).toBe(0);
    });

    it("draws no answer when the responder names no chain to check the buyer's key on", async () => {
        const offer = await buildOffer();
        const { handler, runs } = countingHandler();
        const answer = await answerOffer(serializeCommitmentPayload(offer), handler, { readProfile: BOTH_PUBLISH });
        expect(answer).toEqual({ outcome: "no-answer-key", replyRefusal: "absent", buyerProfile: "no-chain" });
        expect(runs()).toBe(0);
    });
});

describe("the A2A responder", () => {
    it("answers a request of any JSON shape with a JSON-RPC error, and never throws", async () => {
        const { handler, runs } = countingHandler();
        const respond = makeA2aOfferResponder(handler, { sealing: SELLER_SEALING });
        for (const body of ["null", "[]", "7", '{"method":"message/send","params":null}', '{"method":"message/send","params":{"message":{"parts":[null]}}}']) {
            const out = await respond(body);
            expect(JSON.parse(out.body).error, body).toBeTruthy();
            expect(out.answer).toEqual({ outcome: "refused", refusal: "malformed" });
        }
        expect(runs()).toBe(0);
    });
});

describe("the sealed offer — the edges of each check", () => {
    /** What an unsealed order that was read draws from a responder with no profile reader. */
    const READ = { outcome: "no-answer-key", replyRefusal: "absent", buyerProfile: "no-reader" };
    const refused = (refusal: string) => ({ outcome: "refused", refusal });
    const never: OfferHandler = async () => { throw new Error("the handler ran"); };
    const HIGH = `0x${"ff".repeat(20)}` as Address;
    /** The offer's serialized text padded to `length` bytes with one more field. */
    const paddedTo = (offer: CommitmentPayload, length: number): string => {
        const fields = JSON.parse(serializeCommitmentPayload(offer));
        const empty = JSON.stringify({ ...fields, pad: "" });
        const text = JSON.stringify({ ...fields, pad: "x".repeat(length - empty.length) });
        expect(new TextEncoder().encode(text).byteLength).toBe(length);
        return text;
    };
    const ownKeyOnly = (offer: CommitmentPayload) => prepareOffer(SELLER.address, offer, {
        sealing: { readProfile: SELLER_PUBLISHES, deployment: DEPLOYMENT, openingKeyHex: BUYER_KEY.privateKeyHex },
    });
    const toBuyer = async (payload: string, threadId: string) => serializeSealedOrderMessage(await sealOrder({
        recipientAddress: BUYER.address, recipientPublicKeyHex: BUYER_KEY.publicKeyHex, payload, threadId,
    }));
    const threadOf = (wire: string) => parseSealedOrderMessage(wire).threadId;

    it("reads an unsealed order from bytes, and refuses bytes that are too many or no UTF-8 by their own reason", async () => {
        const text = serializeCommitmentPayload(await buildOffer());
        expect(await answerOffer(new TextEncoder().encode(text), never, {})).toEqual(READ);
        const tooMany = new Uint8Array(MAX_SEALED_ORDER_MESSAGE_BYTES + 1).fill(0xff);
        expect(await answerOffer(tooMany, never, {})).toEqual(refused("too-large"));
        const bytes = new TextEncoder().encode('{"commitment":{},"note":"X"}');
        bytes[bytes.indexOf(0x58)] = 0xff;
        expect(await answerOffer(bytes, never, {})).toEqual(refused("malformed"));
    });

    it("reads an unsealed order at the payload ceiling, and refuses one a byte past it", async () => {
        const offer = await buildOffer();
        expect(await answerOffer(paddedTo(offer, MAX_COMMITMENT_PAYLOAD_BYTES), never, {})).toEqual(READ);
        expect(await answerOffer(paddedTo(offer, MAX_COMMITMENT_PAYLOAD_BYTES + 1), never, {})).toEqual(refused("too-large"));
    });

    it("refuses an unsealed message whose commitment is a string, a number or a boolean", async () => {
        for (const commitment of ['"abc"', "7", "true"]) {
            expect(await answerOffer(`{"commitment":${commitment}}`, never, {})).toEqual(refused("malformed"));
        }
    });

    it("prepareOffer checks the offer's length before its seller, and its seller before the profile reader", async () => {
        const offer = await buildOffer();
        const padded = (length: number) => ({ ...offer, pad: "x".repeat(length - serializeCommitmentPayload({ ...offer, pad: "" } as never).length) }) as never;
        await expect(prepareOffer(HIGH, padded(MAX_COMMITMENT_PAYLOAD_BYTES + 1))).rejects.toThrow(`The offer is longer than MAX_COMMITMENT_PAYLOAD_BYTES (${MAX_COMMITMENT_PAYLOAD_BYTES}).`);
        await expect(prepareOffer(HIGH, padded(MAX_COMMITMENT_PAYLOAD_BYTES))).rejects.toThrow(`The offer's commitment names another seller than ${HIGH}.`);
        await expect(prepareOffer(SELLER.address, padded(MAX_COMMITMENT_PAYLOAD_BYTES))).rejects.toThrow(/No profile reader is given/);
        for (const seller of [undefined, 7]) {
            const unnamed = { ...offer, commitment: { ...offer.commitment, seller } } as never;
            await expect(prepareOffer(SELLER.address, unnamed)).rejects.toThrow(`The offer's commitment names another seller than ${SELLER.address}.`);
        }
    });

    it("prepareOffer says what is missing when no key could open the answer, and passes on a signer's own refusal", async () => {
        const offer = await buildOffer();
        await expect(prepareOffer(SELLER.address, offer, { sealing: { readProfile: SELLER_PUBLISHES, deployment: DEPLOYMENT } })).rejects.toThrow(
            "A sealed offer needs a way to open its answer: a reply key the buyer's wallet signs (signReplyKey) " +
            "or the private half of the buyer's own published sealing key (openingKeyHex).",
        );
        const refusing = async (): Promise<Hex> => { throw new Error("the signer refused"); };
        await expect(prepareOffer(SELLER.address, offer, { sealing: { readProfile: SELLER_PUBLISHES, deployment: DEPLOYMENT, signReplyKey: refusing } }))
            .rejects.toThrow("the signer refused");
    });

    it("the buyer refuses an unsealed answer as malformed, and a sealed answer that is no order by that name", async () => {
        const offer = await buildOffer();
        const prepared = await ownKeyOnly(offer);
        await expect(prepared.readAnswer(serializeCommitmentPayload(offer))).rejects.toMatchObject({ refusal: "malformed" });
        await expect(prepared.readAnswer(await toBuyer("no order", threadOf(prepared.wire)))).rejects.toMatchObject({ refusal: "not-an-order" });
    });

    it("the buyer holding a reply key and its own key opens an answer sealed to its own key", async () => {
        const offer = await buildOffer();
        const prepared = await prepareOffer(SELLER.address, offer, {
            sealing: { readProfile: SELLER_PUBLISHES, deployment: DEPLOYMENT, signReplyKey: walletSigns, openingKeyHex: BUYER_KEY.privateKeyHex },
        });
        const opened = await prepared.readAnswer(await toBuyer(serializeCommitmentPayload(offer), threadOf(prepared.wire)));
        expect(opened.commitment.checkoutHash).toBe(offer.commitment.checkoutHash);
    });

    it("the buyer refuses a whole answer to another of its offers, whichever of the two thread ids sorts first", async () => {
        const offer = await buildOffer();
        const [one, two] = [await ownKeyOnly(offer), await ownKeyOnly(offer)];
        const text = serializeCommitmentPayload(offer);
        await expect(one.readAnswer(await toBuyer(text, threadOf(two.wire)))).rejects.toMatchObject({ refusal: "malformed" });
        await expect(two.readAnswer(await toBuyer(text, threadOf(one.wire)))).rejects.toMatchObject({ refusal: "malformed" });
    });

    it("the buyer refuses an answer whose order names another seller, whichever of the two addresses sorts first", async () => {
        const offer = await buildOffer();
        const prepared = await ownKeyOnly(offer);
        for (const seller of [ATTACKER.address, HIGH]) {
            const other = serializeCommitmentPayload({ ...offer, commitment: { ...offer.commitment, seller } });
            await expect(prepared.readAnswer(await toBuyer(other, threadOf(prepared.wire)))).rejects.toMatchObject({ refusal: "not-a-party" });
        }
    });

    it("a responder whose address sorts before the seller's refuses an offer that names the seller", async () => {
        const key = generateOrderKeypair();
        const copy = await sealOrder({
            recipientAddress: ATTACKER.address, recipientPublicKeyHex: key.publicKeyHex,
            payload: serializeCommitmentPayload({ ...(await buildOffer()), commitment: { ...(await buildOffer()).commitment, buyer: ATTACKER.address } }),
        });
        const answer = await answerOffer(serializeSealedOrderMessage(copy), never, {
            sealing: { address: ATTACKER.address, sealingPrivateKeyHex: key.privateKeyHex, deployment: DEPLOYMENT }, readProfile: BOTH_PUBLISH,
        });
        expect(answer).toEqual(refused("not-a-party"));
    });

    it("a responder that holds a signed reply key reads no profile for the buyer", async () => {
        const offer = await buildOffer();
        const prepared = await prepareOffer(SELLER.address, offer, { sealing: { readProfile: SELLER_PUBLISHES, deployment: DEPLOYMENT, signReplyKey: walletSigns } });
        const read = vi.fn(BOTH_PUBLISH);
        const answer = await answerOffer(prepared.wire, countingHandler().handler, { sealing: SELLER_SEALING, readProfile: read });
        expect(answer).toMatchObject({ outcome: "signed", answeredAs: "reply-key" });
        expect(read).not.toHaveBeenCalled();
    });

    it("an answer too long to seal is a rejection with its reason, never a throw", async () => {
        const offer = await buildOffer();
        const prepared = await prepareOffer(SELLER.address, offer, { sealing: { readProfile: SELLER_PUBLISHES, deployment: DEPLOYMENT, signReplyKey: walletSigns } });
        const long: OfferHandler = async (o) => ({ ...o, pad: "x".repeat(1024 * 1024 + 1) }) as never;
        const answer = await answerOffer(prepared.wire, long, { sealing: SELLER_SEALING, readProfile: BOTH_PUBLISH });
        expect(answer).toEqual({ outcome: "rejected", inbound: "sealed", reason: expect.stringMatching(/\S/) });
    });

    it("answerRefusalText gives each result its own sentence", () => {
        const noKey = "no key to seal the answer to: the buyer signed no reply key";
        const text = (answer: unknown) => answerRefusalText(answer as never);
        expect(text(refused("malformed"))).toBe("malformed offer envelope");
        expect(text(refused("cannot-open"))).toBe("offer refused: cannot-open");
        expect(text(refused("too-large"))).toBe("offer refused: too-large");
        const unanswered = (buyerProfile?: string) => text({ outcome: "no-answer-key", replyRefusal: "absent", ...(buyerProfile ? { buyerProfile } : {}) });
        expect(unanswered("failed")).toBe(`${noKey}, and its member profile could not be read`);
        expect(unanswered("no-reader")).toBe(`${noKey}, and this responder reads no member profile`);
        expect(unanswered("no-chain")).toBe(`${noKey}, and this responder names no chain to check the buyer's published key on`);
        expect(unanswered("unsigned")).toBe(`${noKey}, and its published sealing key is not signed by its wallet`);
        expect(unanswered("bad-signature")).toBe(`${noKey}, and its published sealing key is not signed by its wallet`);
        expect(unanswered()).toBe(`${noKey} and publishes no sealing key`);
        expect(text({ outcome: "rejected", inbound: "sealed", reason: "a term" })).toBe("offer rejected");
    });
});
