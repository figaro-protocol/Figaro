import { describe, it, expect } from "vitest";
import { createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { buildBuyerOffer, type OfferPolicy } from "../src/agent/originate.js";
import {
    availabilityAnswer, buildQuoteRequest, candidateForm, makeSellerQuoteHandler, makeSellerRaceHandler, requestCounterSignatures,
    requestQuotes, startRace, verifyRaceReply,
} from "../src/agent/dispatchRace.js";
import {
    InProcessChannel, serializeCommitmentPayload, type CommitmentPayload, type CoordinationChannel, type OfferHandler,
} from "../src/agent/coordination.js";
import { assertAgreementSignable, publicForm, validatePublicFormAgreement } from "../src/projection.js";
import { withholdClauseContent, type Agreement } from "../src/agreement.js";
import { keyOf, specSourceFromFixtures, specSourceWithRegistrations, viewOf } from "./specFixtures.js";
import { hydrateAuthored, profileBinding } from "./hydrate.js";
import type { Address, Hex } from "../src/types.js";
import { HttpChannel, makeHttpOfferResponder } from "../src/agent/httpChannel.js";
import { generateOrderKeypair, parseSealedOrderMessage } from "../src/handoff/index.js";
import { signedKeyFieldFor } from "./sealingKeyFixtures.js";
import { parseMemberProfileDocument, type MemberProfileReader } from "../src/memberProfile.js";

const BUYER = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"); // anvil[0]
const A = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"); // anvil[1]
const B = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a"); // anvil[2]
const C = privateKeyToAccount("0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6"); // anvil[3]
const CURRENCY = "0xcccccccccccccccccccccccccccccccccccccccc" as Address;
const CORE = "0x000000000000000000000000000000000000c0de" as Address;
const CHAIN = 31337;
const CHAIN_NOW = 1_900_000_000n - 3600n;
const CTX = { chainId: CHAIN, core: CORE, chainNow: CHAIN_NOW };
const CLOCK = { getBlock: async () => ({ timestamp: CHAIN_NOW }) };
const walletOf = (account: typeof A) => createWalletClient({ account, transport: http("http://localhost:0") });
const buyerW = walletOf(BUYER);

const BLINDING = { name: "blinding", type: "string", format: "bytes32-hex", required: true, disposition: "private", blinding: true };
/** A clause no one has seen, whose committed set is private: where the
 *  buyer's goods are dropped off. */
const DROP_OFF = viewOf({
    clauseId: "test-private-drop-off",
    version: 1,
    title: "Drop-off place",
    description: "Where the goods are left, known to the counterparty alone.",
    fields: [{ name: "place", type: "string", required: true, disposition: "private" }, BLINDING],
});
const PRIVATE_KEY = DROP_OFF.clauseKey;
const COMMERCE = keyOf("figaro-commerce");
const SPECS = specSourceWithRegistrations(specSourceFromFixtures(["figaro-commerce"]), [DROP_OFF]);
/** The private value: a string no other byte of a payload carries. */
const SECRET = "Back door of 41 Quay Street";

const withPrivate = hydrateAuthored({
    agreements: [{ id: "agreement-0", clauses: { [COMMERCE]: {}, [PRIVATE_KEY]: {} }, follows: [] }],
});
const publicOnly = hydrateAuthored({
    agreements: [{ id: "agreement-0", clauses: { [COMMERCE]: {} }, follows: [] }],
});

const policy: OfferPolicy = { requireRootShape: true, currencyAllowlist: [CURRENCY], maxValue: 10_000n };
const RACE_CTX = { chainId: CHAIN, core: CORE, specs: SPECS };

/** A race draft for `candidate` at `payment` under `design`: built through
 *  the origination builder, which draws a fresh blinding value for each
 *  private clause, and stripped of the buyer's signature. */
async function draftFor(design: typeof withPrivate, candidate: Address, payment: bigint): Promise<CommitmentPayload> {
    const overrides: Record<string, Record<string, unknown>> = {
        [COMMERCE]: { lineItems: [{ itemId: "x", name: "Item", quantity: 1, unitPrice: payment.toString() }] },
    };
    if (design === withPrivate) overrides[PRIVATE_KEY] = { place: SECRET };
    const offer = await buildBuyerOffer(buyerW, {
        assembly: design, seller: candidate, currency: CURRENCY, payment, chainId: CHAIN, core: CORE,
        deadline: 1_900_000_000n, overrides, specs: SPECS,
    });
    const { buyerSig: _stripped, ...draft } = offer;
    return draft;
}

/** The blinding value a draft's private clause carries. */
function blindingOf(draft: CommitmentPayload): string {
    const entry = draft.agreement.clauses.find((c) => c.clause.toLowerCase() === PRIVATE_KEY.toLowerCase());
    const value = entry?.data?.blinding;
    if (typeof value !== "string") throw new Error("the draft carries no blinding value");
    return value;
}

/** The channel double: every payload sent to a candidate is recorded as the
 *  bytes that cross the wire, then handed to the candidate's own handler. */
function recordingChannel(): { channel: CoordinationChannel; register: (seller: Address, h: OfferHandler) => void; sent: Map<string, string[]> } {
    const inner = new InProcessChannel();
    const sent = new Map<string, string[]>();
    return {
        sent,
        register: (seller, handler) => inner.register(seller, handler),
        channel: {
            sendOffer: async (seller: Hex, payload: CommitmentPayload) => {
                const bytes = serializeCommitmentPayload(payload);
                const key = seller.toLowerCase();
                sent.set(key, [...(sent.get(key) ?? []), bytes]);
                return inner.sendOffer(seller, payload);
            },
        },
    };
}

const raceHandler = (account: typeof A, design: typeof withPrivate, accept: (d: CommitmentPayload) => boolean = () => true) =>
    makeSellerRaceHandler(walletOf(account), CTX, {
        chainClient: CLOCK, accept, policy, specs: SPECS, readDesign: async () => design, readProfile: profileBinding(design),
    });

/** True when every clause of the payload's agreement carries its content. */
const isWhole = (payload: CommitmentPayload) => payload.agreement.clauses.every((c) => c.data !== undefined);

describe("a race over a draft that holds a private clause: two steps", () => {
    it("no message to a losing candidate carries the private value or a blinding value; the winner receives the draft whole and counter-signs it", async () => {
        const { channel, register, sent } = recordingChannel();
        for (const account of [A, B, C]) register(account.address, raceHandler(account, withPrivate));
        const drafts = [
            await draftFor(withPrivate, A.address, 3000n),
            await draftFor(withPrivate, B.address, 1000n),
            await draftFor(withPrivate, C.address, 2000n),
        ];
        const blindings = drafts.map(blindingOf);

        const { replies, winner } = await requestCounterSignatures(channel, drafts, RACE_CTX);

        expect(replies).toHaveLength(3);
        for (const r of replies) {
            expect(r.reply.available).toBe(true);
            expect(r.reply.sellerSig).toBeUndefined();
        }
        // The cheapest answer wins, and its reply is a countersignature over
        // the draft whole, which recovers to the candidate.
        expect(winner?.draft.commitment.seller.toLowerCase()).toBe(B.address.toLowerCase());
        expect(winner?.reply.sellerSig).toBeDefined();
        expect((await verifyRaceReply(winner!.reply, drafts[1], RACE_CTX)).ok).toBe(true);
        expect(() => assertAgreementSignable(drafts[1].agreement, drafts[1].commitment.checkoutHash, SPECS, drafts[1].commitment, withPrivate)).not.toThrow();

        // What crossed the wire to each candidate.
        for (const account of [A, B, C]) {
            const first = sent.get(account.address.toLowerCase())![0];
            expect(first).not.toContain(SECRET);
            for (const b of blindings) expect(first).not.toContain(b);
        }
        // The losers received one message each; the winner a second, the draft whole.
        expect(sent.get(A.address.toLowerCase())).toHaveLength(1);
        expect(sent.get(C.address.toLowerCase())).toHaveLength(1);
        const toWinner = sent.get(B.address.toLowerCase())!;
        expect(toWinner).toHaveLength(2);
        expect(toWinner[1]).toContain(SECRET);
        expect(toWinner[1]).toContain(blindings[1]);
    });

    it("when the winner declines the draft whole, the next answer is confirmed, and the third candidate still never receives the content", async () => {
        const { channel, register, sent } = recordingChannel();
        register(A.address, raceHandler(A, withPrivate));
        // B answers the public form, then declines the draft whole.
        register(B.address, raceHandler(B, withPrivate, (d) => !isWhole(d)));
        register(C.address, raceHandler(C, withPrivate));
        const drafts = [
            await draftFor(withPrivate, A.address, 3000n),
            await draftFor(withPrivate, B.address, 1000n),
            await draftFor(withPrivate, C.address, 2000n),
        ];

        const { winner } = await requestCounterSignatures(channel, drafts, RACE_CTX);

        expect(winner?.draft.commitment.seller.toLowerCase()).toBe(C.address.toLowerCase());
        expect((await verifyRaceReply(winner!.reply, drafts[2], RACE_CTX)).ok).toBe(true);
        expect(sent.get(B.address.toLowerCase())).toHaveLength(2);
        expect(sent.get(C.address.toLowerCase())).toHaveLength(2);
        const toA = sent.get(A.address.toLowerCase())!;
        expect(toA).toHaveLength(1);
        expect(toA[0]).not.toContain(SECRET);
    });

    it("skip gives up a winner that never answers the draft whole and confirms the next answer", async () => {
        const { channel, register } = recordingChannel();
        register(A.address, raceHandler(A, withPrivate));
        const silentOnWhole = raceHandler(B, withPrivate);
        // B answers the public form, then never answers the draft whole.
        register(B.address, (d) => (isWhole(d) ? new Promise<null>(() => {}) : silentOnWhole(d)));
        const drafts = [
            await draftFor(withPrivate, A.address, 3000n),
            await draftFor(withPrivate, B.address, 1000n),
        ];
        const confirming: string[] = [];
        let run: ReturnType<typeof startRace> | undefined;
        run = startRace(() => channel, drafts, RACE_CTX, {
            onConfirming: (seller) => {
                confirming.push(seller.toLowerCase());
                if (seller.toLowerCase() === B.address.toLowerCase()) setTimeout(() => run!.skip(), 0);
            },
        });
        const { winner } = await run.done;
        expect(confirming).toEqual([B.address.toLowerCase(), A.address.toLowerCase()]);
        expect(winner?.draft.commitment.seller.toLowerCase()).toBe(A.address.toLowerCase());
    });

    it("the quote leg: each candidate quotes on the public form, the winner quotes the request whole, and no loser receives the content", async () => {
        const { channel, register, sent } = recordingChannel();
        const quoteHandler = (account: typeof A, figure: bigint) => makeSellerQuoteHandler(walletOf(account), CTX, {
            chainClient: CLOCK, quote: () => figure, policy, specs: SPECS, readDesign: async () => withPrivate, readProfile: profileBinding(withPrivate),
        });
        register(A.address, quoteHandler(A, 700n));
        register(B.address, quoteHandler(B, 500n));
        register(C.address, quoteHandler(C, 900n));
        const requestFor = (seller: Address) => buildQuoteRequest({
            assembly: withPrivate, buyer: BUYER.address, seller, currency: CURRENCY, ceiling: 1000n, chainId: CHAIN, core: CORE,
            pricedFields: [{ clause: COMMERCE, path: "lineItems.0.unitPrice" }], deadline: 1_900_000_000n, specs: SPECS,
            overrides: {
                [COMMERCE]: { lineItems: [{ itemId: "job", name: "Bespoke job", quantity: 1, unitPrice: "0" }] },
                [PRIVATE_KEY]: { place: SECRET },
            },
        });
        const drafts = [requestFor(A.address), requestFor(B.address), requestFor(C.address)];
        const blindings = drafts.map(blindingOf);

        const { winner } = await requestQuotes(channel, drafts, RACE_CTX);

        expect(winner?.draft.commitment.seller.toLowerCase()).toBe(B.address.toLowerCase());
        expect(winner?.reply.commitment.payment).toBe(500n);
        expect(winner?.reply.sellerSig).toBeDefined();
        for (const account of [A, C]) {
            const messages = sent.get(account.address.toLowerCase())!;
            expect(messages).toHaveLength(1);
            expect(messages[0]).not.toContain(SECRET);
            for (const b of blindings) expect(messages[0]).not.toContain(b);
        }
    });
});

describe("the buyer's check of an answer", () => {
    it("an answer whose commitment is not the one sent is dropped, however cheap it claims to be", async () => {
        const { channel, register } = recordingChannel();
        register(A.address, raceHandler(A, withPrivate));
        // B answers with a payment the draft never named.
        register(B.address, async (d) => ({ ...availabilityAnswer(d), commitment: { ...d.commitment, payment: 1n } }));
        const drafts = [await draftFor(withPrivate, A.address, 3000n), await draftFor(withPrivate, B.address, 1000n)];

        const { replies, winner } = await requestCounterSignatures(channel, drafts, RACE_CTX);

        expect(replies).toHaveLength(1);
        expect(winner?.draft.commitment.seller.toLowerCase()).toBe(A.address.toLowerCase());
    });
});

describe("the quote leg's confirmation holds the winner to its answer", () => {
    it("a winner that quotes the request whole above its answer gives way to the next answer", async () => {
        const { channel, register } = recordingChannel();
        const quoteHandler = (account: typeof A, figure: (d: CommitmentPayload) => bigint) => makeSellerQuoteHandler(walletOf(account), CTX, {
            chainClient: CLOCK, quote: figure, policy, specs: SPECS, readDesign: async () => withPrivate, readProfile: profileBinding(withPrivate),
        });
        register(A.address, quoteHandler(A, () => 700n));
        // B answers 500 on the public form, then quotes 950 on the request whole.
        register(B.address, quoteHandler(B, (d) => (isWhole(d) ? 950n : 500n)));
        const requestFor = (seller: Address) => buildQuoteRequest({
            assembly: withPrivate, buyer: BUYER.address, seller, currency: CURRENCY, ceiling: 1000n, chainId: CHAIN, core: CORE,
            pricedFields: [{ clause: COMMERCE, path: "lineItems.0.unitPrice" }], deadline: 1_900_000_000n, specs: SPECS,
            overrides: {
                [COMMERCE]: { lineItems: [{ itemId: "job", name: "Bespoke job", quantity: 1, unitPrice: "0" }] },
                [PRIVATE_KEY]: { place: SECRET },
            },
        });

        const { winner } = await requestQuotes(channel, [requestFor(A.address), requestFor(B.address)], RACE_CTX);

        expect(winner?.draft.commitment.seller.toLowerCase()).toBe(A.address.toLowerCase());
        expect(winner?.reply.commitment.payment).toBe(700n);
    });
});

describe("a race over a draft that holds no private clause: one step, as before", () => {
    it("each candidate receives the draft whole, answers with a countersignature, and the cheapest wins", async () => {
        const { channel, register, sent } = recordingChannel();
        for (const account of [A, B, C]) register(account.address, raceHandler(account, publicOnly));
        const drafts = [
            await draftFor(publicOnly, A.address, 3000n),
            await draftFor(publicOnly, B.address, 1000n),
            await draftFor(publicOnly, C.address, 2000n),
        ];

        const { replies, winner } = await requestCounterSignatures(channel, drafts, RACE_CTX);

        expect(replies).toHaveLength(3);
        for (const r of replies) expect(r.reply.sellerSig).toBeDefined();
        expect(winner?.draft.commitment.seller.toLowerCase()).toBe(B.address.toLowerCase());
        for (const [i, account] of [A, B, C].entries()) {
            expect(sent.get(account.address.toLowerCase())).toEqual([serializeCommitmentPayload(drafts[i])]);
        }
        expect(candidateForm(drafts[0], SPECS)).toBe(drafts[0]);
    });
});

describe("the candidate's check of a public form beside the sign gate", () => {
    it("the public form passes the candidate's check and is still refused by the gate", async () => {
        const draft = await draftFor(withPrivate, A.address, 1000n);
        const sent = candidateForm(draft, SPECS);
        const c = sent.commitment;
        expect(validatePublicFormAgreement(sent.agreement, c.checkoutHash, SPECS, c, withPrivate).ok).toBe(true);
        expect(() => assertAgreementSignable(sent.agreement, c.checkoutHash, SPECS, c, withPrivate)).toThrow(/withheld/);
    });

    it("the candidate's check refuses a public clause that arrives withheld", async () => {
        const draft = await draftFor(withPrivate, A.address, 1000n);
        const sent = publicForm(draft.agreement, SPECS);
        const hidden: Agreement = {
            ...sent,
            clauses: sent.clauses.map((e) => (e.clause.toLowerCase() === COMMERCE.toLowerCase() ? withholdClauseContent(e) : e)),
        };
        const c = draft.commitment;
        const check = validatePublicFormAgreement(hidden, c.checkoutHash, SPECS, c, withPrivate);
        expect(check.ok).toBe(false);
        expect(check.issues.map((i) => i.message).join(" ")).toMatch(/declares no private field/);
    });
});

describe("a two-step race over the HTTP channel: every message sealed", () => {
    it("the public form and the draft whole both go sealed to each candidate's published key; the winner counter-signs, and no byte on the wire carries a term", async () => {
        const deployment = { chainId: CHAIN, contract: CORE };
        const keys = new Map([A, B, C].map((a) => [a.address.toLowerCase(), generateOrderKeypair()]));
        const readSealingProfile: MemberProfileReader = async (member) => {
            const key = keys.get(member.toLowerCase());
            const document = { name: "Member", ...(key ? { handoffSealingKey: await signedKeyFieldFor([A, B, C], member, key.publicKeyHex, CHAIN) } : {}) };
            return parseMemberProfileDocument(JSON.parse(JSON.stringify(document)), `profile of ${member}`);
        };
        // What each candidate's handler was handed, once opened.
        const opened = new Map<string, CommitmentPayload[]>();
        const responders = new Map([A, B, C].map((account) => {
            const handler = raceHandler(account, withPrivate);
            const respond = makeHttpOfferResponder(async (offer) => {
                const k = account.address.toLowerCase();
                opened.set(k, [...(opened.get(k) ?? []), offer]);
                return handler(offer);
            }, {
                sealing: { address: account.address, sealingPrivateKeyHex: keys.get(account.address.toLowerCase())!.privateKeyHex, deployment },
            });
            return [`https://${account.address.toLowerCase()}.example/offer`, respond] as const;
        }));
        const onWire: string[] = [];
        const fetchFn = (async (url: unknown, init?: { body?: unknown }) => {
            const body = String(init?.body ?? "");
            onWire.push(body);
            const out = await responders.get(String(url) as `https://${string}.example/offer`)!(body);
            onWire.push(out.body);
            return new Response(out.status === 204 ? null : out.body, { status: out.status });
        }) as unknown as typeof fetch;
        const channel = new HttpChannel({
            resolveEndpoint: async (seller) => `https://${seller.toLowerCase()}.example/offer`,
            fetchFn,
            sealing: { readProfile: readSealingProfile, deployment, signReplyKey: (td) => BUYER.signTypedData(td) },
        });
        const drafts = [
            await draftFor(withPrivate, A.address, 3000n),
            await draftFor(withPrivate, B.address, 1000n),
            await draftFor(withPrivate, C.address, 2000n),
        ];

        const { replies, winner } = await requestCounterSignatures(channel, drafts, RACE_CTX);

        expect(replies.map((r) => r.reply.available)).toEqual([true, true, true]);
        expect(winner?.draft.commitment.seller.toLowerCase()).toBe(B.address.toLowerCase());
        expect((await verifyRaceReply(winner!.reply, drafts[1], RACE_CTX)).ok).toBe(true);
        // Each candidate opened the public form; the winner alone the draft whole.
        for (const account of [A, C]) {
            const got = opened.get(account.address.toLowerCase())!;
            expect(got).toHaveLength(1);
            expect(isWhole(got[0])).toBe(false);
        }
        expect(opened.get(B.address.toLowerCase())!.map(isWhole)).toEqual([false, true]);
        // Eight bodies: three asks, three answers, the confirmation and its answer.
        expect(onWire).toHaveLength(8);
        for (const body of onWire) {
            expect(() => parseSealedOrderMessage(body)).not.toThrow();
            expect(body).not.toContain(SECRET);
            expect(body.toLowerCase()).not.toContain(BUYER.address.slice(2).toLowerCase());
            expect(body.toLowerCase()).not.toContain(drafts[1].commitment.checkoutHash.slice(2).toLowerCase());
        }
    });
});
