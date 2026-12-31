import { describe, it, expect } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import {
    availabilityAnswer, buildQuoteRequest, candidateForm, makeSellerQuoteHandler, makeSellerRaceHandler, requestCounterSignatures,
    requestQuotes, startRace, verifyRaceReply, answerPublicDraft, validatePublicDraft, verifyAvailabilityAnswer, type RaceRun,
} from "../src/agent/dispatchRace.js";
import {
    InProcessChannel, serializeCommitmentPayload, type CommitmentPayload, type CoordinationChannel, type OfferHandler,
} from "../src/agent/coordination.js";
import { assertAgreementSignable, publicForm, validatePublicFormAgreement } from "../src/projection.js";
import { signCommitmentAs, type OfferPolicy } from "../src/agent/originate.js";
import { withholdClauseContent, type Agreement } from "../src/agreement.js";
import { keyOf, specSourceFromFixtures, specSourceWithRegistrations, viewOf, BLINDING_FIELD } from "./specFixtures.js";
import { profileBinding } from "./hydrate.js";
import type { Address, Hex } from "../src/types.js";
import { HttpChannel, makeHttpOfferResponder } from "../src/agent/httpChannel.js";
import { generateOrderKeypair, parseSealedOrderMessage } from "../src/handoff/index.js";
import { ANVIL_KEYS } from "../../test/fixtures/anvilAccounts.js";
import { BUYER, CLOCK, COMMERCE_DESIGN as publicOnly, CTX, DEADLINE, POLICY as policy, alteredBothWays, buyerDraft, commerceDesignWith, itemLine, jobLine, profiles, recordingFetch, walletOf } from "./offerHandshake.js";
import { BAD_TOKEN, CORE, TOKEN, CHAIN_ID, DEPLOYMENT } from "./parties.js";
import { entryOf } from "./madeUpCommitment.js";

const A = privateKeyToAccount(ANVIL_KEYS[1]);
const B = privateKeyToAccount(ANVIL_KEYS[2]);
const C = privateKeyToAccount(ANVIL_KEYS[3]);

/** A clause no one has seen, whose committed set is private: where the
 *  buyer's goods are dropped off. */
const DROP_OFF = viewOf({
    clauseId: "test-private-drop-off",
    version: 1,
    title: "Drop-off place",
    description: "Where the goods are left, known to the counterparty alone.",
    fields: [{ name: "place", type: "string", required: true, disposition: "private" }, BLINDING_FIELD],
});
const PRIVATE_KEY = DROP_OFF.clauseKey;
const COMMERCE = keyOf("figaro-commerce");
const SPECS = specSourceWithRegistrations(specSourceFromFixtures(["figaro-commerce"]), [DROP_OFF]);
/** The private value: a string no other byte of a payload carries. */
const SECRET = "Back door of 41 Quay Street";

const withPrivate = commerceDesignWith(PRIVATE_KEY);

const RACE_CTX = { chainId: CHAIN_ID, core: CORE, specs: SPECS };

/** A race draft for `candidate` at `payment` under `design`: built through
 *  the origination builder, which draws a fresh blinding value for each
 *  private clause, and stripped of the buyer's signature. */
async function draftFor(design: typeof withPrivate, candidate: Address, payment: bigint): Promise<CommitmentPayload> {
    const overrides: Record<string, Record<string, unknown>> = { [COMMERCE]: itemLine(payment) };
    if (design === withPrivate) overrides[PRIVATE_KEY] = { place: SECRET };
    return buyerDraft({
        processDesign: design, seller: candidate, token: TOKEN, payment, chainId: CHAIN_ID, core: CORE,
        deadline: DEADLINE, overrides, specs: SPECS,
    });
}

/** The blinding value a draft's private clause carries. */
function blindingOf(draft: CommitmentPayload): string {
    const value = entryOf(draft.agreement, PRIVATE_KEY)?.data?.blinding;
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

/** `account`'s quote handler, quoting `figure` for each request on the private design. */
const quoteHandler = (account: typeof A, figure: (d: CommitmentPayload) => bigint) => makeSellerQuoteHandler(walletOf(account), CTX, {
    chainClient: CLOCK, quote: figure, policy, specs: SPECS, readDesign: async () => withPrivate, readProfile: profileBinding(withPrivate),
});

/** The buyer's quote request to `seller`, over the private design. */
const requestFor = (seller: Address) => buildQuoteRequest({
    processDesign: withPrivate, buyer: BUYER.address, seller, token: TOKEN, ceiling: 1000n, chainId: CHAIN_ID, core: CORE,
    pricedFields: [{ clause: COMMERCE, path: "lineItems.0.unitPrice" }], deadline: DEADLINE, specs: SPECS,
    overrides: {
        [COMMERCE]: jobLine("0"),
        [PRIVATE_KEY]: { place: SECRET },
    },
});

/** True when every clause of the payload's agreement carries its content. */
const isWhole = (payload: CommitmentPayload) => payload.agreement.clauses.every((c) => c.data !== undefined);

/** The drafts for A, B and C under `design`, priced 3000, 1000 and 2000: B is the cheapest. */
const threeDrafts = async (design: typeof withPrivate) => [
    await draftFor(design, A.address, 3000n),
    await draftFor(design, B.address, 1000n),
    await draftFor(design, C.address, 2000n),
];

/** A race among A, B and C under `design`: each answers with its own handler. */
async function raceOfThree(design: typeof withPrivate) {
    const { channel, register, sent } = recordingChannel();
    for (const account of [A, B, C]) register(account.address, raceHandler(account, design));
    return { channel, sent, drafts: await threeDrafts(design) };
}

describe("a race over a draft that holds a private clause: two steps", () => {
    it("no message to a losing candidate carries the private value or a blinding value; the winner receives the draft whole and counter-signs it", async () => {
        const { channel, sent, drafts } = await raceOfThree(withPrivate);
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
        const drafts = await threeDrafts(withPrivate);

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
        register(A.address, quoteHandler(A, () => 700n));
        register(B.address, quoteHandler(B, () => 500n));
        register(C.address, quoteHandler(C, () => 900n));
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
        register(A.address, quoteHandler(A, () => 700n));
        // B answers 500 on the public form, then quotes 950 on the request whole.
        register(B.address, quoteHandler(B, (d) => (isWhole(d) ? 950n : 500n)));

        const { winner } = await requestQuotes(channel, [requestFor(A.address), requestFor(B.address)], RACE_CTX);

        expect(winner?.draft.commitment.seller.toLowerCase()).toBe(A.address.toLowerCase());
        expect(winner?.reply.commitment.payment).toBe(700n);
    });
});

describe("a race over a draft that holds no private clause: one step, as before", () => {
    it("each candidate receives the draft whole, answers with a countersignature, and the cheapest wins", async () => {
        const { channel, sent, drafts } = await raceOfThree(publicOnly);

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
        const keys = new Map([A, B, C].map((a) => [a.address.toLowerCase(), generateOrderKeypair()]));
        const readSealingProfile = profiles(
            Object.fromEntries([...keys].map(([member, key]) => [member, key.publicKeyHex])),
            [A, B, C],
        );
        // What each candidate's handler was handed, once opened.
        const opened = new Map<string, CommitmentPayload[]>();
        const responders = new Map([A, B, C].map((account) => {
            const handler = raceHandler(account, withPrivate);
            const respond = makeHttpOfferResponder(async (offer) => {
                const k = account.address.toLowerCase();
                opened.set(k, [...(opened.get(k) ?? []), offer]);
                return handler(offer);
            }, {
                sealing: { address: account.address, sealingPrivateKeyHex: keys.get(account.address.toLowerCase())!.privateKeyHex, deployment: DEPLOYMENT },
            });
            return [`https://${account.address.toLowerCase()}.example/offer`, respond] as const;
        }));
        const { recorded: onWire, fetchFn } = recordingFetch((url) => responders.get(url as `https://${string}.example/offer`)!);
        const channel = new HttpChannel({
            resolveEndpoint: async (seller) => `https://${seller.toLowerCase()}.example/offer`,
            fetchFn,
            sealing: { readProfile: readSealingProfile, deployment: DEPLOYMENT, signReplyKey: (td) => BUYER.signTypedData(td) },
        });
        const drafts = await threeDrafts(withPrivate);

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

describe("the buyer's check of what the winner sends back for the draft whole", () => {
    /** `whole` with `change` made to its commitment, signed by B: a true
     *  signature over terms the buyer did not draft. */
    const signedByB = async (whole: CommitmentPayload, change: Partial<CommitmentPayload["commitment"]>) => {
        const commitment = { ...whole.commitment, ...change };
        return { ...whole, commitment, sellerSig: await signCommitmentAs(walletOf(B), CTX, commitment, "B") };
    };

    it.each<[string, (whole: CommitmentPayload) => Promise<CommitmentPayload>]>([
        ["a payment nine times the drafted one", (w) => signedByB(w, { payment: 9000n, runningTotal: 9000n })],
        ["another seller", (w) => signedByB(w, { seller: C.address })],
        ["a false signature", async (w) => ({ ...w, sellerSig: "0x12" })],
        ["an error in place of an answer", () => Promise.reject(new Error("endpoint down"))],
    ])("a winner that returns %s gives way to the next answer", async (_what, confirm) => {
        const { channel, register, sent } = recordingChannel();
        register(A.address, raceHandler(A, withPrivate));
        const honest = raceHandler(B, withPrivate);
        register(B.address, (d) => (isWhole(d) ? confirm(d) : honest(d)));
        const drafts = [await draftFor(withPrivate, A.address, 3000n), await draftFor(withPrivate, B.address, 1000n)];

        const { winner } = await requestCounterSignatures(channel, drafts, RACE_CTX);

        expect(sent.get(B.address.toLowerCase())).toHaveLength(2);
        expect(winner?.draft.commitment.seller).toBe(A.address);
        expect(winner?.reply.commitment).toEqual(drafts[0].commitment);
    });

    it("a winner that quotes the request whole below its answer wins at the lower figure", async () => {
        const { channel, register, sent } = recordingChannel();
        register(A.address, quoteHandler(A, () => 700n));
        register(B.address, quoteHandler(B, (d) => (isWhole(d) ? 400n : 500n)));

        const { winner } = await requestQuotes(channel, [requestFor(A.address), requestFor(B.address)], RACE_CTX);

        expect(winner?.draft.commitment.seller).toBe(B.address);
        expect(winner?.reply.commitment.payment).toBe(400n);
        expect(sent.get(A.address.toLowerCase())).toHaveLength(1);
    });
});

describe("the buyer's pick, and a race that closes once", () => {
    it.each([
        ["one step", publicOnly, 1],
        ["two steps", withPrivate, 2],
    ])("the buyer's pick of a dearer seller wins and no other is confirmed (%s)", async (_steps, design, toPicked) => {
        const { channel, sent, drafts } = await raceOfThree(design);
        let heard = 0;
        const run: RaceRun = startRace(() => channel, drafts, RACE_CTX, {
            onReply: () => { if (++heard === 3) run.finish(A.address); },
        });

        const { winner } = await run.done;

        expect(winner?.draft.commitment.seller).toBe(A.address);
        expect(sent.get(A.address.toLowerCase())).toHaveLength(toPicked);
        expect(sent.get(B.address.toLowerCase())).toHaveLength(1);
    });

    it("after the pick, a late answer and a second finish neither close the race again nor reach another seller", async () => {
        const { channel, register, sent } = recordingChannel();
        let releaseA = () => {};
        let releaseC = () => {};
        const heldA = new Promise<void>((resolve) => { releaseA = resolve; });
        const heldC = new Promise<void>((resolve) => { releaseC = resolve; });
        // A, the buyer's pick, is slow to sign the draft whole. C is slow to answer at all.
        const pickedHandler = raceHandler(A, withPrivate);
        register(A.address, (d) => (isWhole(d) ? heldA.then(() => pickedHandler(d)) : pickedHandler(d)));
        register(B.address, raceHandler(B, withPrivate));
        const lateHandler = raceHandler(C, withPrivate);
        let lateAnswer: Promise<CommitmentPayload | null> | undefined;
        register(C.address, (d) => (lateAnswer = heldC.then(() => lateHandler(d))));
        const drafts = await threeDrafts(withPrivate);
        const heard: string[] = [];
        const run: RaceRun = startRace(() => channel, drafts, RACE_CTX, {
            onReply: (r) => { if (heard.push(r.draft.commitment.seller) === 2) run.finish(A.address); },
        });
        await expect.poll(() => sent.get(A.address.toLowerCase())?.length).toBe(2);

        releaseC();
        await lateAnswer;
        // The race reads C's answer in the turns after the handler returns it.
        await new Promise((resolve) => setTimeout(resolve, 0));
        run.finish();

        expect(heard.sort()).toEqual([A.address, B.address].sort());
        expect(sent.get(B.address.toLowerCase())).toHaveLength(1);
        releaseA();
        const { winner } = await run.done;
        expect(winner?.draft.commitment.seller).toBe(A.address);
    });
});

describe("an answer to a public form carries no signature", () => {
    it.each<[string, Partial<CommitmentPayload>]>([
        ["a seller signature", { sellerSig: "0x12" }],
        ["both signatures", { sellerSig: "0x12", buyerSig: "0x34" }],
        ["a seller signature beside an empty buyer signature", { sellerSig: "0x12", buyerSig: "" as Hex }],
    ])("the cheapest answer with %s is dropped", async (_what, signatures) => {
        const { channel, register } = recordingChannel();
        register(A.address, raceHandler(A, withPrivate));
        register(B.address, async (d) => ({ ...availabilityAnswer(d), ...signatures }));
        const drafts = [await draftFor(withPrivate, A.address, 3000n), await draftFor(withPrivate, B.address, 1000n)];

        const { replies, winner } = await requestCounterSignatures(channel, drafts, RACE_CTX);

        expect(replies).toHaveLength(1);
        expect(winner?.draft.commitment.seller).toBe(A.address);
    });
});

/** `payload` in its public form, as a candidate receives it. */
const publicOf = (payload: CommitmentPayload) => candidateForm(payload, SPECS);

/** A's answer to `sent` under `decide` and `floor`. */
const answerOfA = (sent: CommitmentPayload, decide: Parameters<typeof answerPublicDraft>[4]) =>
    answerPublicDraft(walletOf(A), sent, CTX, SPECS, decide, policy, withPrivate, profileBinding(withPrivate));

describe("what a candidate takes for a draft in its public form", () => {
    const checkedByA = (sent: CommitmentPayload, specs?: typeof SPECS) =>
        validatePublicDraft(sent, A.address, policy, specs, withPrivate, profileBinding(withPrivate));
    const WHOLE = { ok: false, reason: "the draft withholds no clause — a whole draft is countersigned (validateDraft)" };

    it("takes a public form, and refuses a draft that withholds nothing, one whose content is null among them", async () => {
        const whole = await draftFor(withPrivate, A.address, 1000n);
        expect(await checkedByA(publicOf(whole), SPECS)).toEqual({ ok: true });
        expect(await checkedByA(whole, SPECS)).toEqual(WHOLE);
        const clauses = whole.agreement.clauses.map((c) => ({ ...c, data: null })) as unknown as Agreement["clauses"];
        expect(await checkedByA({ ...whole, agreement: { ...whole.agreement, clauses } }, SPECS)).toEqual(WHOLE);
    });

    it("refuses a public form when it holds no specs to check the clauses by", async () => {
        const sent = publicOf(await draftFor(withPrivate, A.address, 1000n));
        expect(await checkedByA(sent)).toEqual({ ok: false, reason: "no clause specs given — a draft's clauses cannot be checked" });
    });

    it("answers no draft that names another seller, and none that is whole", async () => {
        const yes = { accept: () => true };
        await expect(answerOfA(publicOf(await draftFor(withPrivate, B.address, 1000n)), yes))
            .rejects.toThrow("answerPublicDraft: refusing the draft — draft names a different seller");
        await expect(answerOfA(await draftFor(withPrivate, A.address, 1000n), yes)).rejects.toThrow(/withholds no clause/);
    });
});

describe("a candidate answers a public form only inside its own rules", () => {
    const yes = { accept: () => true };

    it.each<[string, Parameters<typeof answerPublicDraft>[4], OfferPolicy | undefined]>([
        ["has no policy", yes, undefined],
        ["does not list the token", yes, { ...policy, tokenAllowlist: [BAD_TOKEN] }],
        ["caps below the amount", yes, { ...policy, maxValue: 999n }],
        ["caps below the deadline", yes, { ...policy, maxDeadlineSeconds: 600n }],
        ["has no accept rule", {}, policy],
        ["has an accept rule that says no", { accept: () => false }, policy],
    ])("a candidate that %s does not say it is available", async (_what, decide, floor) => {
        const sent = publicOf(await draftFor(withPrivate, A.address, 1000n));
        expect((await answerOfA(sent, yes))?.available).toBe(true);

        const answer = await answerPublicDraft(walletOf(A), sent, CTX, SPECS, decide, floor, withPrivate, profileBinding(withPrivate));

        expect(answer).toBeNull();
    });
});

describe("the bounds of a quoted figure on a public form: 1 and the ceiling of 1000", () => {
    it.each<[bigint, boolean]>([[0n, false], [1n, true], [1000n, true], [1001n, false]])(
        "a figure of %s: the candidate answers it and the buyer takes it: %s",
        async (figure, within) => {
            const sent = publicOf(requestFor(A.address));

            const answered = await answerOfA(sent, { quote: () => figure });
            const checked = verifyAvailabilityAnswer(availabilityAnswer(sent, figure), sent, true);

            expect(answered?.commitment.payment).toBe(within ? figure : undefined);
            expect(checked.ok).toBe(within);
        },
    );

    it("a pricing function that declines draws no answer", async () => {
        expect(await answerOfA(publicOf(requestFor(A.address)), { quote: () => null })).toBeNull();
    });
});

describe("a surface's hook, and what a candidate's answer may carry", () => {
    /** A race of A at 3000 and B at 1000 on the private design, each by its own handler. */
    async function raceOfTwo(answerOfB?: (d: CommitmentPayload) => CommitmentPayload) {
        const { channel, register, sent } = recordingChannel();
        const honestB = raceHandler(B, withPrivate);
        register(A.address, raceHandler(A, withPrivate));
        register(B.address, async (d) => (isWhole(d) || !answerOfB ? honestB(d) : answerOfB(d)));
        const drafts = [await draftFor(withPrivate, A.address, 3000n), await draftFor(withPrivate, B.address, 1000n)];
        return { channel, sent, drafts };
    }

    it("the race ends with its winner when onConfirming throws", async () => {
        const { channel, drafts } = await raceOfTwo();
        const uncaught: unknown[] = [];
        const note = (e: unknown) => { uncaught.push(e); };
        process.on("unhandledRejection", note);
        try {
            const run = startRace(() => channel, drafts, RACE_CTX, { onConfirming: () => { throw new Error("the surface failed"); } });
            const ended = await Promise.race([run.done, new Promise<null>((resolve) => { setTimeout(() => resolve(null), 2_000); })]);
            expect(ended?.winner?.draft.commitment.seller).toBe(B.address);
            expect(uncaught).toEqual([]);
        } finally {
            process.off("unhandledRejection", note);
        }
    });

    it("skip called from inside onConfirming passes to the next answer, and the skipped candidate never receives the draft whole", async () => {
        const { channel, sent, drafts } = await raceOfTwo();
        const run: RaceRun = startRace(() => channel, drafts, RACE_CTX, {
            onConfirming: (seller) => { if (seller === B.address) run.skip(); },
        });
        expect((await run.done).winner?.draft.commitment.seller).toBe(A.address);
        expect(sent.get(B.address.toLowerCase())).toHaveLength(1);
    });

    it("an entry carries the agreement the buyer sent, whatever agreement came beside the answer", async () => {
        const { channel, drafts } = await raceOfTwo((d) => ({ ...availabilityAnswer(d), agreement: { ...d.agreement, clauses: [] } }));
        const { replies } = await requestCounterSignatures(channel, drafts, RACE_CTX);
        const ofB = replies.find((r) => r.draft.commitment.seller === B.address);
        expect(ofB?.reply.agreement).toEqual(publicOf(drafts[1]!).agreement);
    });

    it.each([["undefined", undefined], ["a number", 500], ["text", "500"]])("a pricing function that returns %s draws no answer", async (_what, figure) => {
        expect(await answerOfA(publicOf(requestFor(A.address)), { quote: () => figure as unknown as bigint })).toBeNull();
    });

    it.each([["nothing", undefined], ["false", false], ["1", 1], ["2", 2]])("the buyer takes no answer whose word on availability is %s", (_what, available) => {
        const sent = publicOf(requestFor(A.address));
        const answer = { ...availabilityAnswer(sent, 500n), available } as unknown as CommitmentPayload;
        expect(verifyAvailabilityAnswer(answer, sent, true)).toEqual({ ok: false, reason: "the answer does not say the candidate is available" });
    });

    it("the buyer refuses an answer over altered terms, whichever way the two hashes sort", () => {
        const sent = publicOf(requestFor(A.address));
        const answer = availabilityAnswer(sent, 500n);
        for (const commitment of alteredBothWays(answer.commitment, {})) {
            expect(verifyAvailabilityAnswer({ ...answer, commitment }, sent, true)).toEqual({ ok: false, reason: "the answer's commitment is not the one sent" });
        }
    });

    it("the buyer refuses a figure that arrives as text", () => {
        const sent = publicOf(requestFor(A.address));
        const answer = availabilityAnswer(sent, 500n);
        const asText = { ...answer, commitment: { ...answer.commitment, payment: "500" as unknown as bigint } };
        expect(verifyAvailabilityAnswer(answer, sent, true).ok).toBe(true);
        expect(verifyAvailabilityAnswer(asText, sent, true).ok).toBe(false);
    });
});
