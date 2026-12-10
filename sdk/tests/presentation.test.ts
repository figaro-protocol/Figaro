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
    const ctx = (c: Commitment) => ({ commitment: c, agreement, specs: SPECS, chainId: 31337, contract: CORE });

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
        expect(presentationChallenge(order(2n), 31337, CORE).challenge).not.toBe(presentationChallenge(a, 31337, CORE).challenge);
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
