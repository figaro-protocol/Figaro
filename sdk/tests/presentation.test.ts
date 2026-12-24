/**
 * The verifier registry and the outcome of a check (`sdk/src/presentation.ts`).
 * The verifier here is a stand-in registered by this test alone, under a
 * standard name no other file uses: it reads a presentation that states the
 * challenge and audience it was made for, and refuses any other. The SDK
 * itself registers no verifier.
 */
import { describe, expect, it } from "vitest";
import type { Hex } from "viem";
import {
    checkAgreementPresentations,
    checkPresentation,
    computeCheckoutHash,
    makePresentationAttachments,
    presentationChallenge,
    registerPresentationVerifier,
    type Agreement,
    type Commitment,
    type PresentationCheckInput,
} from "../src/index.js";
import { encodePresentationRequest, type PresentationRequestV1, type PresentationV1 } from "../src/clauses/index.js";
import { keyOf, specSourceFromFixtures } from "./specFixtures.js";
import { presentationRequestsOf } from "../src/presentation.js";
import { CHAIN_ID } from "./parties.js";

const STAND_IN = "test-stand-in-presentation-v1";
registerPresentationVerifier(STAND_IN, async ({ presentation, challenge, audience }) => {
    const p = presentation.presentation as { challenge: string; audience: string; issuer: string; claims: unknown; statusAt?: number; unreadable?: true };
    if (p.unreadable) return { kind: "unchecked", reason: "the issuer document could not be read" };
    if (p.challenge !== challenge) throw new Error("the presentation was made for another challenge");
    if (p.audience !== audience) throw new Error("the presentation was made for another audience");
    return { kind: "shown", issuer: p.issuer, disclosed: p.claims, ...(p.statusAt !== undefined && { statusAt: p.statusAt }) };
});

const CHALLENGE = `0x${"ab".repeat(32)}` as Hex;
const AUDIENCE = "eip155:31337:0x000000000000000000000000000000000000c0de";
const REQUEST: PresentationRequestV1 = { holder: "seller", standard: STAND_IN, query: { claim: "licensed" }, issuers: ["issuer-a"] };
const made = (over: Record<string, unknown> = {}): PresentationV1 => ({
    standard: STAND_IN,
    presentation: { challenge: CHALLENGE, audience: AUDIENCE, issuer: "issuer-a", claims: { licensed: true }, ...over },
});
const input = (over: Partial<PresentationCheckInput> = {}): PresentationCheckInput => ({
    request: REQUEST, presentation: made(), challenge: CHALLENGE, audience: AUDIENCE,
    fetchJson: async () => { throw new Error("no fetch in this test"); }, ...over,
});

describe("checkPresentation — the outcome of one check", () => {
    it("a standard with no registered verifier is unchecked, never a pass", async () => {
        const outcome = await checkPresentation(input({
            request: { ...REQUEST, standard: "never-registered-standard" },
            presentation: { ...made(), standard: "never-registered-standard" },
        }));
        expect(outcome).toEqual({ kind: "unchecked", standard: "never-registered-standard", reason: expect.stringMatching(/no verifier/) });
    });

    it("a verifier that throws gives does-not-verify, with its reason", async () => {
        const outcome = await checkPresentation(input({ challenge: `0x${"cd".repeat(32)}` }));
        expect(outcome).toEqual({ kind: "does-not-verify", standard: STAND_IN, reason: "the presentation was made for another challenge" });
    });

    it("a presentation under another standard than the request's does not verify", async () => {
        expect((await checkPresentation(input({ presentation: { ...made(), standard: "other" } }))).kind).toBe("does-not-verify");
    });

    it("a presentation that verifies shows its issuer and what it discloses", async () => {
        expect(await checkPresentation(input())).toEqual({
            kind: "verifies-against-request", standard: STAND_IN, issuer: "issuer-a", disclosed: { licensed: true },
        });
    });

    it("an issuer the request does not accept does not verify; an empty list accepts any", async () => {
        const other = made({ issuer: "issuer-b" });
        expect((await checkPresentation(input({ presentation: other }))).kind).toBe("does-not-verify");
        expect((await checkPresentation(input({ presentation: other, request: { ...REQUEST, issuers: [] } }))).kind).toBe("verifies-against-request");
    });

    it("a verifier that cannot read what it needs leaves the outcome unchecked", async () => {
        expect((await checkPresentation(input({ presentation: made({ unreadable: true }) }))).kind).toBe("unchecked");
    });

    it("a request with maxStatusAge: no status shown or no time given is unchecked; an older status does not verify", async () => {
        const request = { ...REQUEST, maxStatusAge: 100 };
        expect((await checkPresentation({ ...input({ request }), now: 1_000 })).kind).toBe("unchecked");
        expect((await checkPresentation(input({ request, presentation: made({ statusAt: 950 }) }))).kind).toBe("unchecked");
        expect((await checkPresentation({ ...input({ request, presentation: made({ statusAt: 950 }) }), now: 1_000 })).kind).toBe("verifies-against-request");
        expect((await checkPresentation({ ...input({ request, presentation: made({ statusAt: 850 }) }), now: 1_000 })).kind).toBe("does-not-verify");
    });
});

describe("checkAgreementPresentations / makePresentationAttachments — one order's requests", () => {
    const SPECS = specSourceFromFixtures(["figaro-credential-proof"]);
    const KEY = keyOf("figaro-credential-proof");
    const BUYER = "0x0376AAc07Ad725E01357B1725B5ceC61aE10473c" as Hex;
    const SELLER = "0xAd29D7a8aD3639F97798c768202F27C1dE81DC55" as Hex;
    const CORE = "0x000000000000000000000000000000000000c0de" as Hex;
    const agreement: Agreement = {
        version: "a1", buyer: BUYER, seller: SELLER,
        clauses: [{ clause: KEY, data: { presentationRequest: encodePresentationRequest(REQUEST) } }],
    };
    const order = (salt: bigint): Commitment => ({
        processId: `0x${"00".repeat(32)}`, buyer: BUYER, seller: SELLER, token: "0x5615dEB798BB3E4dFa0139dFa1b3D433Cc23b72f",
        payment: 100n, runningTotal: 100n, checkoutHash: computeCheckoutHash(agreement), salt, commitDeadline: 2000n,
    });
    const present = async ({ challenge, audience }: { challenge: Hex; audience: string }): Promise<PresentationV1> => ({
        standard: STAND_IN, presentation: { challenge, audience, issuer: "issuer-a", claims: { licensed: true } },
    });
    const ctx = (c: Commitment) => ({ commitment: c, agreement, specs: SPECS, chainId: CHAIN_ID, contract: CORE });

    it("the holder's attachment for an order verifies for that order and does not verify for another", async () => {
        const a = order(1n);
        const attachments = await makePresentationAttachments({ ...ctx(a), role: "seller", present });
        expect(attachments).toHaveLength(1);
        expect(attachments[0]!.stage).toBe(1);
        const fetchJson = async () => null;
        const forA = await checkAgreementPresentations({ ...ctx(a), attachments, fetchJson, holder: "seller" });
        expect(forA.map((o) => o.outcome.kind)).toEqual(["verifies-against-request"]);
        const forB = await checkAgreementPresentations({ ...ctx(order(2n)), attachments, fetchJson, holder: "seller" });
        expect(forB.map((o) => o.outcome.kind)).toEqual(["does-not-verify"]);
        expect(presentationChallenge(order(2n), CHAIN_ID, CORE).challenge).not.toBe(presentationChallenge(a, CHAIN_ID, CORE).challenge);
    });

    it("a request with no attachment is unchecked; a holder filter keeps only that party's requests", async () => {
        const none = await checkAgreementPresentations({ ...ctx(order(1n)), attachments: undefined, fetchJson: async () => null });
        expect(none.map((o) => o.outcome.kind)).toEqual(["unchecked"]);
        expect(await checkAgreementPresentations({ ...ctx(order(1n)), attachments: [], fetchJson: async () => null, holder: "buyer" })).toEqual([]);
        expect(await makePresentationAttachments({ ...ctx(order(1n)), role: "buyer", present })).toEqual([]);
    });

    it("an agreement that does not hash to the commitment's checkoutHash leaves the outcome unchecked", async () => {
        const c = { ...order(1n), checkoutHash: `0x${"11".repeat(32)}` as Hex };
        const attachments = await makePresentationAttachments({ ...ctx(c), role: "seller", present });
        const out = await checkAgreementPresentations({ ...ctx(c), attachments, fetchJson: async () => null });
        expect(out[0]!.outcome).toMatchObject({ kind: "unchecked", reason: expect.stringMatching(/checkoutHash/) });
    });
});

describe("presentation — the edges of each check", () => {
    const SPECS = specSourceFromFixtures(["figaro-credential-proof"]);
    const KEY = keyOf("figaro-credential-proof");
    /** A second clause key that resolves to the same spec, so one agreement
     *  can carry two requests. */
    const KEY2 = `0x${"7e".repeat(32)}` as Hex;
    const UNKNOWN = `0x${"7f".repeat(32)}` as Hex;
    const TWO = { ...SPECS, get: (k: Hex) => SPECS.get(k.toLowerCase() === KEY2 ? KEY : k) } as typeof SPECS;
    const BUYER = "0x0376AAc07Ad725E01357B1725B5ceC61aE10473c" as Hex;
    const SELLER = "0xAd29D7a8aD3639F97798c768202F27C1dE81DC55" as Hex;
    const CORE = "0x000000000000000000000000000000000000c0de" as Hex;
    const entry = (clause: Hex, request: PresentationRequestV1 | string) =>
        ({ clause, data: { presentationRequest: typeof request === "string" ? request : encodePresentationRequest(request) } });
    const orderOf = (agreement: Agreement, checkoutHash: Hex = computeCheckoutHash(agreement)) => ({
        commitment: {
            processId: `0x${"00".repeat(32)}`, buyer: BUYER, seller: SELLER, token: "0x5615dEB798BB3E4dFa0139dFa1b3D433Cc23b72f",
            payment: 100n, runningTotal: 100n, checkoutHash, salt: 1n, commitDeadline: 2000n,
        } as Commitment,
        agreement, specs: TWO, chainId: CHAIN_ID, contract: CORE,
    });
    const present = async ({ challenge, audience }: { challenge: Hex; audience: string }): Promise<PresentationV1> => ({
        standard: STAND_IN, presentation: { challenge, audience, issuer: "issuer-a", claims: { licensed: true } },
    });
    const fetchJson = async () => null;
    const one: Agreement = { version: "a1", buyer: BUYER, seller: SELLER, clauses: [entry(KEY, REQUEST)] };

    it("a verifier is registered under a name, never under the empty string", () => {
        expect(() => registerPresentationVerifier("", async () => ({ kind: "unchecked", reason: "" }))).toThrow(/non-empty string/);
    });

    it("a presentation under another standard does not verify, wherever that standard's name sorts", async () => {
        expect(await checkPresentation(input({ presentation: { ...made(), standard: "zzz-other" } }))).toEqual({
            kind: "does-not-verify", standard: STAND_IN, reason: `the presentation is of standard "zzz-other", the request asks for "${STAND_IN}"`,
        });
    });

    it("a status exactly as old as the request accepts verifies, and an older one is refused with its age", async () => {
        const request = { ...REQUEST, maxStatusAge: 100 };
        expect((await checkPresentation({ ...input({ request, presentation: made({ statusAt: 900 }) }), now: 1_000 })).kind).toBe("verifies-against-request");
        expect(await checkPresentation({ ...input({ request, presentation: made({ statusAt: 300 }) }), now: 1_000 })).toEqual({
            kind: "does-not-verify", standard: STAND_IN, reason: "the status is 700 seconds old, older than the 100 the request accepts",
        });
    });

    it("finds a request after a clause whose spec is not resolved, and none in an entry whose data is withheld or null", () => {
        const after: Agreement = { version: "a1", buyer: BUYER, seller: SELLER, clauses: [{ clause: UNKNOWN, data: {} }, entry(KEY, REQUEST)] };
        expect(presentationRequestsOf(after, TWO).map((r) => r.clause)).toEqual([KEY]);
        const withheld: Agreement = { version: "a1", buyer: BUYER, seller: SELLER, clauses: [{ clause: KEY, dataHash: `0x${"11".repeat(32)}` }] };
        expect(presentationRequestsOf(withheld, TWO)).toEqual([]);
        const nulled = { version: "a1", buyer: BUYER, seller: SELLER, clauses: [{ clause: KEY, data: null }, entry(KEY, REQUEST)] } as unknown as Agreement;
        expect(presentationRequestsOf(nulled, TWO).map((r) => r.clause)).toEqual([KEY]);
    });

    it("an agreement that does not hash to the commitment leaves the outcome unchecked, whichever hash sorts first", async () => {
        for (const wrong of [`0x${"00".repeat(32)}`, `0x${"ff".repeat(32)}`] as Hex[]) {
            const ctx = orderOf(one, wrong);
            const attachments = await makePresentationAttachments({ ...ctx, role: "seller", present });
            const out = await checkAgreementPresentations({ ...ctx, attachments, fetchJson });
            expect(out.map((o) => o.outcome)).toEqual([{ kind: "unchecked", standard: STAND_IN, reason: "the agreement does not hash to the commitment's checkoutHash" }]);
        }
    });

    it("a committed request that does not parse is unchecked for a reader of every request, left out for one party's, and the request after it is read", async () => {
        const agreement: Agreement = { version: "a1", buyer: BUYER, seller: SELLER, clauses: [entry(KEY, "not a request"), entry(KEY2, REQUEST)] };
        const ctx = orderOf(agreement);
        const attachments = await makePresentationAttachments({ ...ctx, role: "seller", present });
        expect(attachments.map((a) => a.clause)).toEqual([KEY2]);
        const all = await checkAgreementPresentations({ ...ctx, attachments, fetchJson });
        expect(all.map((o) => [o.clause, o.holder, o.outcome.kind, o.outcome.standard])).toEqual([
            [KEY, undefined, "unchecked", ""],
            [KEY2, "seller", "verifies-against-request", STAND_IN],
        ]);
        expect(all[0]!.outcome).toMatchObject({ reason: expect.stringMatching(/^the committed request does not parse: /) });
        const sellers = await checkAgreementPresentations({ ...ctx, attachments, fetchJson, holder: "seller" });
        expect(sellers.map((o) => [o.clause, o.outcome.kind])).toEqual([[KEY2, "verifies-against-request"]]);
    });

    it("a buyer's request is no seller's: it is passed over, and the seller's request after it is read", async () => {
        const agreement: Agreement = { version: "a1", buyer: BUYER, seller: SELLER, clauses: [entry(KEY, { ...REQUEST, holder: "buyer" }), entry(KEY2, REQUEST)] };
        const ctx = orderOf(agreement);
        const attachments = await makePresentationAttachments({ ...ctx, role: "seller", present });
        expect(attachments.map((a) => a.clause)).toEqual([KEY2]);
        const sellers = await checkAgreementPresentations({ ...ctx, attachments, fetchJson, holder: "seller" });
        expect(sellers.map((o) => [o.clause, o.holder, o.outcome.kind])).toEqual([[KEY2, "seller", "verifies-against-request"]]);
    });

    it("reads the one attachment of the request's clause and stage, whatever is attached beside it", async () => {
        const ctx = orderOf(one);
        const [real] = await makePresentationAttachments({ ...ctx, role: "seller", present });
        const beside = [
            { ...real!, clause: `0x${"00".repeat(32)}` as Hex },
            { ...real!, clause: `0x${"ff".repeat(32)}` as Hex },
            { ...real!, stage: real!.stage - 1 },
            { ...real!, stage: real!.stage + 1 },
        ];
        const out = await checkAgreementPresentations({ ...ctx, attachments: [...beside, real!], fetchJson });
        expect(out.map((o) => o.outcome.kind)).toEqual(["verifies-against-request"]);
    });

    it("says which it is when no presentation, or more than one, is attached for a request", async () => {
        const ctx = orderOf(one);
        const [real] = await makePresentationAttachments({ ...ctx, role: "seller", present });
        const none = await checkAgreementPresentations({ ...ctx, attachments: [], fetchJson });
        expect(none[0]!.outcome).toEqual({ kind: "unchecked", standard: STAND_IN, reason: "no presentation is attached for this request" });
        const two = await checkAgreementPresentations({ ...ctx, attachments: [real!, real!], fetchJson });
        expect(two[0]!.outcome).toEqual({ kind: "unchecked", standard: STAND_IN, reason: "more than one presentation is attached for this request" });
    });

    it("an attached presentation that does not parse does not verify, and nothing is thrown", async () => {
        const ctx = orderOf(one);
        const [real] = await makePresentationAttachments({ ...ctx, role: "seller", present });
        const field = Object.keys(real!.content)[0]!;
        const out = await checkAgreementPresentations({ ...ctx, attachments: [{ ...real!, content: { [field]: "not a presentation" } }], fetchJson });
        expect(out[0]!.outcome).toMatchObject({ kind: "does-not-verify", standard: STAND_IN, reason: expect.stringMatching(/^the presentation does not parse: /) });
    });

    it("hands the verifier the text reader and the time of check when they are given, and neither when they are not", async () => {
        const CAPTURING = "test-capturing-presentation-v1";
        const seen: PresentationCheckInput[] = [];
        registerPresentationVerifier(CAPTURING, async (given) => { seen.push(given); return { kind: "shown", issuer: "issuer-a", disclosed: null }; });
        const agreement: Agreement = { version: "a1", buyer: BUYER, seller: SELLER, clauses: [entry(KEY, { ...REQUEST, standard: CAPTURING })] };
        const ctx = orderOf(agreement);
        const attachments = await makePresentationAttachments({ ...ctx, role: "seller", present: async () => ({ standard: CAPTURING, presentation: {} }) });
        const fetchText = async () => "text";
        await checkAgreementPresentations({ ...ctx, attachments, fetchJson, fetchText, now: 1_234 });
        await checkAgreementPresentations({ ...ctx, attachments, fetchJson });
        expect(seen).toHaveLength(2);
        expect(seen[0]!.fetchText).toBe(fetchText);
        expect(seen[0]!.now).toBe(1_234);
        expect(seen[0]!.fetchJson).toBe(fetchJson);
        expect("fetchText" in seen[1]!).toBe(false);
        expect("now" in seen[1]!).toBe(false);
    });
});
