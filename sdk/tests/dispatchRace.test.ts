import { describe, it, expect } from "vitest";
import { recoverTypedDataAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { type OfferPolicy } from "../src/agent/originate.js";
import {
    validateDraft, counterSignDraft, verifyRaceReply, selectRaceWinner,
    substitutePricedValue, buildQuoteRequest, quoteDraft, verifyQuoteReply,
    requestQuotes, requestCounterSignatures, makeSellerRaceHandler, makeSellerQuoteHandler,
    availabilityAnswer, buildCounterDraft, type RaceReply,
} from "../src/agent/dispatchRace.js";
import { InProcessChannel, type CommitmentPayload, type PricedField } from "../src/agent/coordination.js";
import { keyOf, rawSpecOf, specSourceFromFixtures, specSourceOf, viewOf } from "./specFixtures.js";
import { buildDomain, hashCommitmentStruct, COMMITMENT_TYPES } from "../src/commitments.js";
import { computeCheckoutHash } from "../src/agreement.js";
import { derivePricedFields } from "../src/checkoutPlan.js";
import type { Address, Hex } from "../src/types.js";
import { hydrateAuthored, profileBinding } from "./hydrate.js";
import { forgeBuyerOffer } from "./forgeOffer.js";
import { processDesignHashOf, deriveProcessDesignSlug } from "../src/process.js";
import { ANVIL_KEYS } from "../../test/fixtures/anvilAccounts.js";
import { BUYER, CLOCK, COMMERCE_DESIGN as processDesign, CTX, DEADLINE, POLICY as policy, SPECS, buyerDraft, buyerW, itemLine, jobLine, walletOf } from "./offerHandshake.js";
import { BAD_TOKEN, CORE, TOKEN, CHAIN_ID } from "./parties.js";

const COURIER_A = privateKeyToAccount(ANVIL_KEYS[1]);
const COURIER_B = privateKeyToAccount(ANVIL_KEYS[2]);
/** The chain's now the seller legs bound the deadline from: the offers'
 *  deadline (1_900_000_000) is one hour past it. */

// signTypedData on a local account is offline — no RPC call — so a dummy transport is fine.
const courierAW = walletOf(COURIER_A);
const courierBW = walletOf(COURIER_B);



// Every candidate's own profile, read at acceptance time, binds the process design
// the drafts instantiate.
const BOUND = profileBinding(processDesign);

// Every signing leg runs the sign gate: the specs, and the design the drafts name.
const GATE = { specs: SPECS, readDesign: async () => processDesign };
/** The race's context: the domain, and the specs that say which clauses a
 *  candidate receives withheld (here none: every draft travels whole). */
const RACE_CTX = { chainId: CHAIN_ID, core: CORE, specs: SPECS };

/** A race draft for `candidate` at `payment` — the same payload the buyer's
 *  walk produces, with NO signatures (a draft binds nobody). Built through the
 *  origination builder and stripped: the struct/agreement construction is
 *  identical between the two legs by design. */
const draftFor = (candidate: Address, payment: bigint): Promise<CommitmentPayload> => buyerDraft({
    processDesign, seller: candidate, token: TOKEN, payment, chainId: CHAIN_ID, core: CORE, deadline: DEADLINE,
    overrides: { [keyOf("figaro-commerce")]: itemLine(payment) },
    specs: SPECS,
});

describe("validateDraft", () => {
    it("accepts a clean unsigned draft naming me", async () => {
        const draft = await draftFor(COURIER_A.address, 1000n);
        expect((await validateDraft(draft, COURIER_A.address, undefined, undefined, null, BOUND)).ok).toBe(true);
    });

    it("rejects a payload carrying a buyer signature — that is an offer, not a draft", async () => {
        const offer = await forgeBuyerOffer(buyerW, {
            processDesign: processDesign, seller: COURIER_A.address, token: TOKEN, payment: 1000n, chainId: CHAIN_ID, core: CORE, deadline: DEADLINE,
        });
        const check = await validateDraft(offer, COURIER_A.address, undefined, undefined, null, BOUND);
        expect(check.ok).toBe(false);
        expect(check.reason).toMatch(/an offer, not a race draft/);
    });

    it("rejects a draft naming a different seller", async () => {
        const draft = await draftFor(COURIER_A.address, 1000n);
        const check = await validateDraft(draft, COURIER_B.address, undefined, undefined, null, BOUND);
        expect(check.ok).toBe(false);
        expect(check.reason).toMatch(/names a different seller/);
    });

    it("rejects a draft whose agreement was swapped after hashing", async () => {
        const draft = await draftFor(COURIER_A.address, 1000n);
        // A clause's terms changed after the commitment was hashed.
        const [first, ...rest] = draft.agreement.clauses;
        const reworded = { ...draft, agreement: { ...draft.agreement, clauses: [{ ...first, data: { ...first.data, swapped: true } }, ...rest] } };
        const hashCheck = await validateDraft(reworded, COURIER_A.address, undefined, undefined, null, BOUND);
        expect(hashCheck.ok).toBe(false);
        expect(hashCheck.reason).toMatch(/agreement does not hash to the committed checkoutHash/);
        // The parties are not in the hash: a swapped buyer is refused by the
        // parties check.
        const tampered = { ...draft, agreement: { ...draft.agreement, buyer: COURIER_B.address } };
        const partyCheck = await validateDraft(tampered, COURIER_A.address, undefined, undefined, null, BOUND);
        expect(partyCheck.ok).toBe(false);
        expect(partyCheck.reason).toMatch(/agreement parties do not match the commitment/);
    });

    it("applies the operator's economic floor when a policy is supplied", async () => {
        const draft = await draftFor(COURIER_A.address, 1000n);
        expect((await validateDraft(draft, COURIER_A.address, policy, undefined, null, BOUND)).ok).toBe(true);
        const capped: OfferPolicy = { ...policy, maxValue: 10n };
        const check = await validateDraft(draft, COURIER_A.address, capped, undefined, null, BOUND);
        expect(check.ok).toBe(false);
        expect(check.reason).toMatch(/exceeds the policy cap 10/);
    });
});

describe("counterSignDraft (real signatures, no chain)", () => {
    it("countersigns a clean draft when both floors pass, and the reply verifies", async () => {
        const draft = await draftFor(COURIER_A.address, 1000n);
        const reply = await counterSignDraft(courierAW, draft, CTX, SPECS, () => true, policy, processDesign, BOUND);
        expect(reply?.sellerSig).toBeDefined();
        expect(reply?.buyerSig).toBeUndefined();
        expect((await verifyRaceReply(reply!, draft, CTX)).ok).toBe(true);
    });

    it("declines with no policy — the economic floor is opt-in", async () => {
        const draft = await draftFor(COURIER_A.address, 1000n);
        expect(await counterSignDraft(courierAW, draft, CTX, SPECS, () => true, undefined, processDesign, BOUND)).toBeNull();
    });

    it("declines when accept is absent or refuses — the refuse-all floor", async () => {
        const draft = await draftFor(COURIER_A.address, 1000n);
        expect(await counterSignDraft(courierAW, draft, CTX, SPECS, undefined, policy, processDesign, BOUND)).toBeNull();
        expect(await counterSignDraft(courierAW, draft, CTX, SPECS, () => false, policy, processDesign, BOUND)).toBeNull();
    });

    it("THROWS on a tampered draft — never countersign a bogus commitment", async () => {
        const draft = await draftFor(COURIER_A.address, 1000n);
        const tampered = { ...draft, agreement: { ...draft.agreement, seller: COURIER_B.address } };
        await expect(counterSignDraft(courierAW, tampered, CTX, SPECS, () => true, policy, processDesign, BOUND)).rejects.toThrow(/refusing the draft — agreement parties do not match/);
    });
});

describe("verifyRaceReply", () => {
    it("rejects a reply that carries no seller signature, before anything else is read", async () => {
        const draft = await draftFor(COURIER_A.address, 1000n);
        expect(await verifyRaceReply(draft, draft, CTX)).toEqual({ ok: false, reason: "reply carries no seller signature" });
    });

    it("rejects a true signature over the draft returned beside altered terms", async () => {
        const draft = await draftFor(COURIER_A.address, 1000n);
        const reply = (await counterSignDraft(courierAW, draft, CTX, SPECS, () => true, policy, processDesign, BOUND))!;
        // The signature is the drafted candidate's over the drafted struct; the struct beside it is not the draft's.
        for (const payment of [draft.commitment.payment - 1n, draft.commitment.payment + 1n]) {
            const altered = { ...reply, commitment: { ...reply.commitment, payment } };
            expect((await verifyRaceReply(altered, draft, CTX)).reason, String(payment)).toBe("reply commitment does not match the drafted struct");
        }
    });

    it("rejects a doctored reply — struct equality is checked before recovery", async () => {
        const draft = await draftFor(COURIER_A.address, 1000n);
        // The candidate returns a DIFFERENT struct (higher payment) signed by
        // themselves — the signature recovers fine, so only exact struct
        // equality against the sent draft catches it.
        const doctored = await draftFor(COURIER_A.address, 9000n);
        const reply = await counterSignDraft(courierAW, doctored, CTX, SPECS, () => true, policy, processDesign, BOUND);
        const check = await verifyRaceReply(reply!, draft, CTX);
        expect(check.ok).toBe(false);
        expect(check.reason).toMatch(/does not match the drafted struct/);
    });

    it("rejects a countersignature from a wallet other than the drafted candidate", async () => {
        const draft = await draftFor(COURIER_A.address, 1000n);
        // COURIER_B signs A's draft struct — recovery must pin to the DRAFTED candidate.
        const forged = await courierBW.signTypedData({
            account: COURIER_B,
            domain: { name: "FigaroCore", version: "3", chainId: CHAIN_ID, verifyingContract: CORE },
            types: {
                Commitment: [
                    { name: "processId", type: "bytes32" }, { name: "buyer", type: "address" },
                    { name: "seller", type: "address" }, { name: "token", type: "address" },
                    { name: "payment", type: "uint256" }, { name: "runningTotal", type: "uint256" },
                    { name: "checkoutHash", type: "bytes32" }, { name: "salt", type: "uint256" },
                    { name: "commitDeadline", type: "uint256" },
                ],
            },
            primaryType: "Commitment",
            message: draft.commitment,
        });
        const check = await verifyRaceReply({ ...draft, sellerSig: forged }, draft, CTX);
        expect(check.ok).toBe(false);
        expect(check.reason).toMatch(/does not recover to the drafted candidate/);
    });
});

describe("selectRaceWinner", () => {
    it("picks the cheapest countersigner; ties break by arrival order", async () => {
        const dA = await draftFor(COURIER_A.address, 3000n);
        const dB = await draftFor(COURIER_B.address, 1000n);
        const rA = (await counterSignDraft(courierAW, dA, CTX, SPECS, () => true, policy, processDesign, BOUND))!;
        const rB = (await counterSignDraft(courierBW, dB, CTX, SPECS, () => true, policy, processDesign, BOUND))!;
        const replies: RaceReply[] = [{ draft: dA, reply: rA }, { draft: dB, reply: rB }];
        expect(selectRaceWinner(replies)?.reply.commitment.seller.toLowerCase()).toBe(COURIER_B.address.toLowerCase());

        // Tie at the same price: the first arrival wins.
        const dB2 = await draftFor(COURIER_B.address, 3000n);
        const rB2 = (await counterSignDraft(courierBW, dB2, CTX, SPECS, () => true, policy, processDesign, BOUND))!;
        const tied: RaceReply[] = [{ draft: dA, reply: rA }, { draft: dB2, reply: rB2 }];
        expect(selectRaceWinner(tied)?.reply.commitment.seller.toLowerCase()).toBe(COURIER_A.address.toLowerCase());
    });

    it("returns null with no replies", () => {
        expect(selectRaceWinner([])).toBeNull();
    });
});

// ── RFQ — the quote leg ──────────────────────────────────────────────────────

const PRICED: readonly PricedField[] = [
    { clause: keyOf("figaro-commerce"), path: "lineItems.0.unitPrice" },
];
const CEILING = 1000n;

/** A quote request to `candidate` at the buyer's ceiling — the commitment's
 *  payment is the quoted figure, and the line's unit price carries a copy. */
function requestFor(candidate: Address): CommitmentPayload {
    return buildQuoteRequest({
        processDesign: processDesign, buyer: BUYER.address, seller: candidate, token: TOKEN,
        ceiling: CEILING, chainId: CHAIN_ID, core: CORE, pricedFields: PRICED, deadline: DEADLINE, specs: SPECS,
        overrides: {
            [keyOf("figaro-commerce")]: jobLine("0"),
        },
    });
}

const quotePolicy: OfferPolicy = { requireRootShape: true, tokenAllowlist: [TOKEN], maxValue: 10_000n };

describe("buildQuoteRequest + substitutePricedValue", () => {
    it("prices the draft at the ceiling through the shared substitution — unsigned, terms attached", async () => {
        const req = requestFor(COURIER_A.address);
        expect(req.buyerSig).toBeUndefined();
        expect(req.sellerSig).toBeUndefined();
        expect(req.commitment.payment).toBe(CEILING);
        expect(req.commitment.runningTotal).toBe(CEILING);
        expect(req.quoteRequest?.pricedFields).toEqual(PRICED);
        const commerce = req.agreement.clauses.find((s) => s.clause === keyOf("figaro-commerce"))!;
        expect(commerce.data).not.toHaveProperty("payment");
        expect((commerce.data?.lineItems as Array<{ unitPrice: string }>)[0].unitPrice).toBe(CEILING.toString());
        expect((await validateDraft(req, COURIER_A.address, undefined, undefined, null, BOUND)).ok).toBe(true);
    });

    it("refuses a hand-built design with a clause key at two levels", () => {
        const twice = { ...processDesign, processDesign: { ...processDesign.processDesign, processDesignClauses: { [keyOf("figaro-commerce")]: {} } } };
        expect(() => buildQuoteRequest({
            processDesign: twice, buyer: BUYER.address, seller: COURIER_A.address, token: TOKEN,
            ceiling: CEILING, chainId: CHAIN_ID, core: CORE, pricedFields: PRICED, deadline: DEADLINE, specs: SPECS,
            overrides: { [keyOf("figaro-commerce")]: jobLine("0") },
        })).toThrow(/a clause key stands at one level only/);
    });

    it("refuses a request whose pricedFields leaves out a priced line the spec marks, under the stranger's own field names", () => {
        // A stranger's clause: lines under `rows`, each `count` × `each`, marked
        // as priced lines in its spec's block.
        const stranger = viewOf({
            clauseId: "a-strangers-bill", version: 1, title: "A stranger's bill", description: "Rows of a bill.",
            fields: [{ name: "rows", type: "array", required: true, minItems: 0, items: { name: "row", type: "object", required: true, fields: [
                { name: "count", type: "integer", required: true, min: 1 },
                { name: "each", type: "bigint", required: true, min: "0" },
            ] } }],
            stages: {},
            block: { design: { article: "billing" }, checkout: { pricedLines: { field: "rows", quantity: "count", unitPrice: "each" } } },
        });
        const strangerProcessDesign = hydrateAuthored({ agreements: [{ id: "agreement-0", clauses: { [stranger.clauseKey]: {} }, follows: [] }] });
        const request = (pricedFields: readonly PricedField[]) => buildQuoteRequest({
            processDesign: strangerProcessDesign, buyer: BUYER.address, seller: COURIER_A.address, token: TOKEN,
            ceiling: CEILING, chainId: CHAIN_ID, core: CORE, pricedFields, deadline: DEADLINE, specs: specSourceOf([stranger]),
            overrides: { [stranger.clauseKey]: { rows: [{ count: 1, each: "0" }, { count: 2, each: "0" }] } },
        });
        expect(() => request([])).toThrow(/leaves out the unit price of 2 priced line\(s\).*rows\.0\.each.*rows\.1\.each/);
        expect(() => request([{ clause: stranger.clauseKey, path: "rows.0.each" }])).toThrow(/rows\.1\.each/);
        expect(() => request([{ clause: stranger.clauseKey, path: "rows.1.each" }])).toThrow(/rows\.0\.each/);
        const priced = request([
            { clause: stranger.clauseKey, path: "rows.0.each" },
            { clause: stranger.clauseKey, path: "rows.1.each" },
        ]);
        expect(priced.agreement.clauses[0].data).toEqual({ rows: [{ count: 1, each: CEILING.toString() }, { count: 2, each: CEILING.toString() }] });
        // The commerce clause with no mark prices no line: a field named
        // lineItems carries no meaning, so an empty list builds.
        const raw = rawSpecOf("figaro-commerce") as { block: { checkout: Record<string, unknown> } };
        const { pricedLines: _mark, ...checkout } = raw.block.checkout;
        const unmarked = specSourceOf([viewOf({ ...raw, block: { ...raw.block, checkout } })]);
        expect(buildQuoteRequest({
            processDesign, buyer: BUYER.address, seller: COURIER_A.address, token: TOKEN,
            ceiling: CEILING, chainId: CHAIN_ID, core: CORE, pricedFields: [], deadline: DEADLINE, specs: unmarked,
            overrides: { [keyOf("figaro-commerce")]: jobLine("0") },
        }).quoteRequest).toEqual({ pricedFields: [] });
    });

    it("throws when a priced path does not exist — substitution never invents structure", () => {
        const req = requestFor(COURIER_A.address);
        expect(() => substitutePricedValue(req.agreement, [{ clause: keyOf("figaro-commerce"), path: "surcharge" }], 5n))
            .toThrow(/no field "surcharge"/);
        const nope = `0x${"9e".repeat(32)}` as const;
        expect(() => substitutePricedValue(req.agreement, [{ clause: nope, path: "lineItems.0.unitPrice" }], 5n))
            .toThrow(new RegExp(`no "${nope}" clauseEntry`));
    });

    it("leaves a clause that stands before the priced one as it was", () => {
        const { agreement } = requestFor(COURIER_A.address);
        const before = { clause: `0x${"9e".repeat(32)}` as Hex, data: { note: "kept" } };
        const priced = substitutePricedValue({ ...agreement, clauses: [before, ...agreement.clauses] }, PRICED, 5n);
        expect(priced.clauses[0]).toEqual(before);
    });

    it.each(["2", "3", "-1", "foo"])("throws on a priced path ending at element %s of a list of two", (element) => {
        const clause = `0x${"9e".repeat(32)}` as Hex;
        const agreement = { ...requestFor(COURIER_A.address).agreement, clauses: [{ clause, data: { list: ["a", "b"] } }] };
        expect(() => substitutePricedValue(agreement, [{ clause, path: `list.${element}` }], 5n))
            .toThrow(/no array element/);
    });

    it("a quote keeps the process's total before the order: on a root order and on one that extends a process", () => {
        const root = requestFor(COURIER_A.address);
        const extending = { ...root, commitment: { ...root.commitment, runningTotal: CEILING + 2000n } };
        for (const [draft, total] of [[root, 500n], [extending, 2500n]] as const) {
            const answered = availabilityAnswer(draft, 500n).commitment;
            const countered = buildCounterDraft(draft, draft.quoteRequest!, 500n).commitment;
            expect([answered.payment, answered.runningTotal]).toEqual([500n, total]);
            expect([countered.payment, countered.runningTotal]).toEqual([500n, total]);
        }
    });
});

describe("quoteDraft (real signatures, no chain)", () => {
    it("quotes under the ceiling and the reply verifies by reconstruction", async () => {
        const req = requestFor(COURIER_A.address);
        const reply = await quoteDraft(courierAW, req, CTX, SPECS, () => 700n, quotePolicy, processDesign, BOUND);
        expect(reply?.sellerSig).toBeDefined();
        expect(reply?.commitment.payment).toBe(700n);
        expect(reply?.commitment.runningTotal).toBe(700n);
        const commerce = reply!.agreement.clauses.find((s) => s.clause === keyOf("figaro-commerce"))!;
        expect(commerce.data).not.toHaveProperty("payment");
        expect((commerce.data?.lineItems as Array<{ unitPrice: string }>)[0].unitPrice).toBe("700");
        expect((await verifyQuoteReply(reply!, req, CTX)).ok).toBe(true);
    });

    it("declines without a policy, without a pricing function, on a null quote, and above the ceiling", async () => {
        const req = requestFor(COURIER_A.address);
        expect(await quoteDraft(courierAW, req, CTX, SPECS, () => 700n, undefined, processDesign, BOUND)).toBeNull();
        expect(await quoteDraft(courierAW, req, CTX, SPECS, undefined, quotePolicy, processDesign, BOUND)).toBeNull();
        expect(await quoteDraft(courierAW, req, CTX, SPECS, () => null, quotePolicy, processDesign, BOUND)).toBeNull();
        expect(await quoteDraft(courierAW, req, CTX, SPECS, () => CEILING + 1n, quotePolicy, processDesign, BOUND)).toBeNull();
        expect(await quoteDraft(courierAW, req, CTX, SPECS, () => 0n, quotePolicy, processDesign, BOUND)).toBeNull();
    });

    it.each<[string, OfferPolicy]>([
        ["in a token its policy does not list", { ...quotePolicy, tokenAllowlist: [BAD_TOKEN] }],
        ["with a ceiling above its cap", { ...quotePolicy, maxValue: CEILING - 1n }],
    ])("signs no quote on a request %s", async (_what, floor) => {
        const req = requestFor(COURIER_A.address);
        expect(await quoteDraft(courierAW, req, CTX, SPECS, () => 700n, floor, processDesign, BOUND)).toBeNull();
    });

    it.each([1n, CEILING])("signs a quote of %s, at the bound, and the buyer takes it", async (figure) => {
        const req = requestFor(COURIER_A.address);
        const reply = await quoteDraft(courierAW, req, CTX, SPECS, () => figure, quotePolicy, processDesign, BOUND);
        expect(reply?.commitment.payment).toBe(figure);
        expect((await verifyQuoteReply(reply!, req, CTX)).ok).toBe(true);
    });

    it("the legs never cross: quoteDraft refuses a race draft, counterSignDraft refuses a quote request", async () => {
        const raceDraft = await draftFor(COURIER_A.address, 1000n);
        await expect(quoteDraft(courierAW, raceDraft, CTX, SPECS, () => 700n, quotePolicy, processDesign, BOUND))
            .rejects.toThrow(/no quote request/);
        const req = requestFor(COURIER_A.address);
        await expect(counterSignDraft(courierAW, req, CTX, SPECS, () => true, policy, processDesign, BOUND))
            .rejects.toThrow(/quote request/);
    });
});

describe("verifyQuoteReply — the reconstruction gate", () => {
    /** A DISHONEST candidate: builds their own artifacts and signs them —
     *  recovery succeeds, so only reconstruction can catch the smuggle. */
    async function signedBy(candidate: typeof courierAW, commitment: CommitmentPayload["commitment"]): Promise<Hex> {
        return await candidate.signTypedData({
            account: candidate.account!,
            domain: buildDomain(CHAIN_ID, CORE),
            types: COMMITMENT_TYPES, primaryType: "Commitment", message: commitment,
        }) as Hex;
    }

    it("rejects a quote that smuggles a non-price term change inside the re-hash", async () => {
        const req = requestFor(COURIER_A.address);
        // The candidate re-prices AND doctors another commerce field, then
        // re-hashes consistently and signs — internally coherent, but not the
        // buyer's reconstruction.
        const agreement = substitutePricedValue(req.agreement, PRICED, 700n);
        const doctored = {
            ...agreement,
            clauses: agreement.clauses.map((s) =>
                s.clause === keyOf("figaro-commerce")
                    ? { ...s, data: { ...s.data, lineItems: [{ ...(s.data?.lineItems as Array<Record<string, unknown>>)[0], quantity: 3 }] } }
                    : s),
        };
        const commitment = {
            ...req.commitment, payment: 700n, runningTotal: 700n,
            checkoutHash: computeCheckoutHash(doctored),
        };
        const reply: CommitmentPayload = { commitment, agreement: doctored, sellerSig: await signedBy(courierAW, commitment) };
        const check = await verifyQuoteReply(reply, req, CTX);
        expect(check.ok).toBe(false);
        expect(check.reason).toMatch(/does not match the reconstruction/);
    });

    it("rejects a signed quote above the ceiling — the cap lives in the buyer's copy", async () => {
        const req = requestFor(COURIER_A.address);
        const agreement = substitutePricedValue(req.agreement, PRICED, CEILING + 500n);
        const commitment = {
            ...req.commitment, payment: CEILING + 500n, runningTotal: CEILING + 500n,
            checkoutHash: computeCheckoutHash(agreement),
        };
        const reply: CommitmentPayload = { commitment, agreement, sellerSig: await signedBy(courierAW, commitment) };
        const check = await verifyQuoteReply(reply, req, CTX);
        expect(check.ok).toBe(false);
        expect(check.reason).toMatch(/exceeds the request's ceiling/);
    });

    it("rejects a quote signed by a wallet other than the drafted candidate", async () => {
        const req = requestFor(COURIER_A.address);
        const honest = await quoteDraft(courierAW, req, CTX, SPECS, () => 700n, quotePolicy, processDesign, BOUND);
        const forged: CommitmentPayload = { ...honest!, sellerSig: await signedBy(courierBW, honest!.commitment) };
        const check = await verifyQuoteReply(forged, req, CTX);
        expect(check.ok).toBe(false);
        expect(check.reason).toMatch(/does not recover to the drafted candidate/);
    });

    /** COURIER_A's true quote of 700 on a fresh request, beside the request. */
    async function honestQuote() {
        const req = requestFor(COURIER_A.address);
        const reply = (await quoteDraft(courierAW, req, CTX, SPECS, () => 700n, quotePolicy, processDesign, BOUND))!;
        return { req, reply };
    }

    it.each<[string, Partial<CommitmentPayload["commitment"]>]>([
        ["names another seller", { seller: COURIER_B.address }],
        ["names another token", { token: BAD_TOKEN }],
        ["raises the running total", { runningTotal: 9000n }],
    ])("rejects a reply that %s beside the right signature, whichever way the two hashes sort", async (_what, change) => {
        const { req, reply } = await honestQuote();
        const quoted = BigInt(hashCommitmentStruct(reply.commitment));
        // The salt is varied until one altered struct hashes above the true one and one below.
        const sides = new Map<boolean, CommitmentPayload["commitment"]>();
        for (let n = 1n; sides.size < 2; n++) {
            const altered = { ...reply.commitment, ...change, salt: reply.commitment.salt + n };
            sides.set(BigInt(hashCommitmentStruct(altered)) > quoted, altered);
        }
        for (const commitment of sides.values()) {
            expect((await verifyQuoteReply({ ...reply, commitment }, req, CTX)).ok).toBe(false);
        }
    });

    it.each<[string, (reply: CommitmentPayload) => CommitmentPayload]>([
        ["an agreement that is not the one signed", (r) => ({ ...r, agreement: { ...r.agreement, clauses: [] } })],
        ["no signature", ({ sellerSig: _dropped, ...r }) => r],
        ["a payment of 0 and nothing else right", (r) => ({ ...r, commitment: { ...r.commitment, payment: 0n }, sellerSig: "0x12" })],
    ])("rejects a reply with %s", async (_what, alter) => {
        const { req, reply } = await honestQuote();
        expect((await verifyQuoteReply(alter(reply), req, CTX)).ok).toBe(false);
    });

    it("rejects a quote of 0 that its candidate truly signed", async () => {
        const req = requestFor(COURIER_A.address);
        const { commitment, agreement } = buildCounterDraft(req, req.quoteRequest!, 0n);
        const reply: CommitmentPayload = { commitment, agreement, sellerSig: await signedBy(courierAW, commitment) };
        expect((await verifyQuoteReply(reply, req, CTX)).ok).toBe(false);
    });

    it("rejects a signed reply against a draft that carries no quote request", async () => {
        const { req, reply } = await honestQuote();
        const { quoteRequest: _dropped, ...plain } = req;
        expect((await verifyQuoteReply(reply, plain, CTX)).ok).toBe(false);
    });
});

describe("an agreement that composes no line items is quoted and committed on the commitment's payment", () => {
    // No clause declares `lineItems`: the quoted figure lives in the
    // commitment's payment alone, and nothing inside a clause is priced.
    // A real composed agreement whose one clause prices nothing: the
    // buyer's modality, which declares no line items.
    const bare = hydrateAuthored({
        agreements: [{ id: "agreement-0", clauses: { [keyOf("figaro-modalities")]: { modality: "pickup" } }, follows: [] }],
    });
    const BARE = profileBinding(bare);
    const NO_CLAUSES = specSourceFromFixtures(["figaro-modalities"]);

    it("the buyer drafts at its ceiling, the candidate quotes, the buyer verifies and signs the quoted commitment", async () => {
        const unpriced = buildQuoteRequest({
            processDesign: bare, buyer: BUYER.address, seller: COURIER_A.address, token: TOKEN,
            ceiling: CEILING, chainId: CHAIN_ID, core: CORE, pricedFields: [], deadline: DEADLINE, specs: NO_CLAUSES,
        });
        const priced = derivePricedFields(unpriced.agreement.clauses, NO_CLAUSES);
        expect(priced).toEqual([]);
        const req = buildQuoteRequest({
            processDesign: bare, buyer: BUYER.address, seller: COURIER_A.address, token: TOKEN,
            ceiling: CEILING, chainId: CHAIN_ID, core: CORE, pricedFields: priced, deadline: DEADLINE, specs: NO_CLAUSES,
        });
        expect(req.commitment.payment).toBe(CEILING);
        expect(req.quoteRequest).toEqual({ pricedFields: [] });

        const reply = await quoteDraft(courierAW, req, CTX, NO_CLAUSES, () => 700n, quotePolicy, bare, BARE);
        expect(reply?.commitment.payment).toBe(700n);
        // A root order: its running total is its own payment.
        expect(reply?.commitment.runningTotal).toBe(700n);
        expect(reply?.commitment.checkoutHash).toBe(req.commitment.checkoutHash);
        expect((await verifyQuoteReply(reply!, req, CTX)).ok).toBe(true);

        // The buyer commits the quoted struct: its signature and the
        // candidate's recover over one struct, the one the Core accepts.
        const buyerSig = await buyerW.signTypedData({
            account: BUYER, domain: buildDomain(CHAIN_ID, CORE),
            types: COMMITMENT_TYPES, primaryType: "Commitment", message: reply!.commitment,
        });
        const typed = { domain: buildDomain(CHAIN_ID, CORE), types: COMMITMENT_TYPES, primaryType: "Commitment" as const, message: reply!.commitment };
        expect((await recoverTypedDataAddress({ ...typed, signature: buyerSig })).toLowerCase()).toBe(BUYER.address.toLowerCase());
        expect((await recoverTypedDataAddress({ ...typed, signature: reply!.sellerSig as Hex })).toLowerCase())
            .toBe(COURIER_A.address.toLowerCase());
    });
});

describe("requestCounterSignatures over the coordination channel", () => {
    it("fans race drafts out through mounted handlers; the cheapest posted countersigner wins, silence drops out", async () => {
        const channel = new InProcessChannel();
        channel.register(COURIER_A.address, makeSellerRaceHandler(courierAW, CTX, { chainClient: CLOCK, accept: () => true, policy, ...GATE, readProfile: BOUND }));
        channel.register(COURIER_B.address, makeSellerRaceHandler(courierBW, CTX, { chainClient: CLOCK, accept: () => true, policy, ...GATE, readProfile: BOUND }));
        const silent = "0x000000000000000000000000000000000000dEaD" as Address;
        const drafts = [
            await draftFor(COURIER_A.address, 3000n),
            await draftFor(COURIER_B.address, 1000n),
            await draftFor(silent, 2000n),
        ];
        const { replies, winner } = await requestCounterSignatures(channel, drafts, RACE_CTX);
        expect(replies).toHaveLength(2);
        expect(winner?.reply.commitment.seller.toLowerCase()).toBe(COURIER_B.address.toLowerCase());
        expect(winner?.reply.commitment.payment).toBe(1000n);
    });

    it("a race handler refuses a quote request (throw → dropped), never countersigns the ceiling", async () => {
        const channel = new InProcessChannel();
        channel.register(COURIER_A.address, makeSellerRaceHandler(courierAW, CTX, { chainClient: CLOCK, accept: () => true, policy: quotePolicy, ...GATE, readProfile: BOUND }));
        const { replies, winner } = await requestCounterSignatures(channel, [requestFor(COURIER_A.address)], RACE_CTX);
        expect(replies).toHaveLength(0);
        expect(winner).toBeNull();
    });
});

describe("requestQuotes over the coordination channel", () => {
    it("collects verified quotes and the cheapest wins; silent candidates drop out", async () => {
        const channel = new InProcessChannel();
        channel.register(COURIER_A.address, makeSellerQuoteHandler(courierAW, CTX, { chainClient: CLOCK, quote: () => 700n, policy: quotePolicy, ...GATE, readProfile: BOUND }));
        channel.register(COURIER_B.address, makeSellerQuoteHandler(courierBW, CTX, { chainClient: CLOCK, quote: () => 500n, policy: quotePolicy, ...GATE, readProfile: BOUND }));
        const silent = "0x000000000000000000000000000000000000dEaD" as Address;
        const drafts = [requestFor(COURIER_A.address), requestFor(COURIER_B.address), requestFor(silent)];
        const { replies, winner } = await requestQuotes(channel, drafts, RACE_CTX);
        expect(replies).toHaveLength(2);
        expect(winner?.reply.commitment.seller.toLowerCase()).toBe(COURIER_B.address.toLowerCase());
        expect(winner?.reply.commitment.payment).toBe(500n);
        // The winner's struct hash is exactly the buyer's reconstruction at 500.
        expect(hashCommitmentStruct(winner!.reply.commitment))
            .toBe(hashCommitmentStruct((await quoteDraft(courierBW, drafts[1], CTX, SPECS, () => 500n, quotePolicy, processDesign, BOUND))!.commitment));
    });
});

describe("the merkle-leaf seam on the race + quote legs (sdk/README.md § 'Projection')", () => {
    const fullCommerce = (payment: string) => ({
        [keyOf("figaro-commerce")]: itemLine(payment),
    });
    /** Commerce restating a token — a field its spec does not declare. */
    const restatedCommerce = (token: Address, payment: string) => ({
        [keyOf("figaro-commerce")]: { ...fullCommerce(payment)[keyOf("figaro-commerce")], token },
    });
    /** A draft whose commerce clause restates another token than the
     *  struct's — the tamper shape only a SpecSource can see (the struct
     *  alone is allowlist-clean). */
    async function mismatchedDraft(candidate: Address): Promise<CommitmentPayload> {
        const offer = await forgeBuyerOffer(buyerW, {
            processDesign: processDesign, seller: candidate, token: TOKEN, payment: 1000n,
            chainId: CHAIN_ID, core: CORE, deadline: DEADLINE,
            overrides: restatedCommerce(BAD_TOKEN, "1000"),
        });
        const { buyerSig: _stripped, ...draft } = offer;
        return draft;
    }

    it("without specs the contradiction is invisible; with specs validateDraft refuses it", async () => {
        const draft = await mismatchedDraft(COURIER_A.address);
        expect((await validateDraft(draft, COURIER_A.address, undefined, undefined, null, BOUND)).ok).toBe(true);
        expect((await validateDraft(draft, COURIER_A.address, undefined, SPECS, null, BOUND)).reason).toMatch(/unknown field "token"/);
    });

    it("counterSignDraft and quoteDraft refuse to sign without specs", async () => {
        const draft = await draftFor(COURIER_A.address, 1000n);
        await expect(counterSignDraft(courierAW, draft, CTX, undefined as never, () => true, policy, processDesign, BOUND))
            .rejects.toThrow(/counterSignDraft: refusing to sign without the clause specs/);
        await expect(quoteDraft(courierAW, requestFor(COURIER_A.address), CTX, undefined as never, () => 700n, quotePolicy, processDesign, BOUND))
            .rejects.toThrow(/quoteDraft: refusing to sign without the clause specs/);
    });

    it("counterSignDraft THROWS on the contradiction when specs are supplied — the candidate never countersigns it", async () => {
        const draft = await mismatchedDraft(COURIER_A.address);
        await expect(counterSignDraft(courierAW, draft, CTX, SPECS, () => true, policy, null, BOUND))
            .rejects.toThrow(/unknown field "token"/);
    });

    it("a clean draft still countersigns with the gate on (specs via the mountable handler too)", async () => {
        const draft = await draftFor(COURIER_A.address, 1000n);
        // The gate reads the design the draft names: without it the
        // candidate refuses, with it the clean draft countersigns.
        await expect(counterSignDraft(courierAW, draft, CTX, SPECS, () => true, policy, null, BOUND))
            .rejects.toThrow(/was not read/);
        const reply = await counterSignDraft(courierAW, draft, CTX, SPECS, () => true, policy, processDesign, BOUND);
        expect(reply?.sellerSig).toBeDefined();
        const viaHandler = makeSellerRaceHandler(courierAW, CTX, { chainClient: CLOCK, accept: () => true, policy, specs: SPECS, readDesign: async () => processDesign, readProfile: BOUND });
        expect((await viaHandler(draft))?.sellerSig).toBeDefined();
        const unread = makeSellerRaceHandler(courierAW, CTX, { chainClient: CLOCK, accept: () => true, policy, specs: SPECS, readDesign: async () => null, readProfile: BOUND });
        await expect(unread(draft)).rejects.toThrow(/was not read/);
    });

    it("quoteDraft with specs: a clean request quotes (outbound gate passes), a leaf-tampered request THROWS", async () => {
        const clean = requestFor(COURIER_A.address);
        const reply = await quoteDraft(courierAW, clean, CTX, SPECS, () => 700n, quotePolicy, processDesign, BOUND);
        expect(reply?.sellerSig).toBeDefined();
        const tampered = buildQuoteRequest({
            processDesign: processDesign, buyer: BUYER.address, seller: COURIER_A.address, token: TOKEN,
            ceiling: CEILING, chainId: CHAIN_ID, core: CORE, pricedFields: PRICED, deadline: DEADLINE, specs: SPECS,
            overrides: restatedCommerce(BAD_TOKEN, "0"),
        });
        await expect(quoteDraft(courierAW, tampered, CTX, SPECS, () => 700n, quotePolicy, processDesign, BOUND))
            .rejects.toThrow(/unknown field "token"/);
    });

    /** `payload` with the commerce clause the registered agreement composes
     *  dropped, rehashed so only the missing clause is wrong. */
    function withoutCommerce(payload: CommitmentPayload): CommitmentPayload {
        const agreement = { ...payload.agreement, clauses: payload.agreement.clauses.filter((s) => s.clause !== keyOf("figaro-commerce")) };
        return { ...payload, agreement, commitment: { ...payload.commitment, checkoutHash: computeCheckoutHash(agreement) } };
    }
    const draftHash = processDesignHashOf(processDesign.processDesign);
    const missing = new RegExp(`figaro-commerce clause: the order does not carry this clause, which process design ${deriveProcessDesignSlug(draftHash)} \\(${draftHash}\\) composes`);

    it("validateDraft, counterSignDraft and quoteDraft refuse a draft missing a clause of the registered agreement it names", async () => {
        const draft = await draftFor(COURIER_A.address, 1000n);
        const short = withoutCommerce(draft);
        expect((await validateDraft(short, COURIER_A.address, undefined, SPECS, processDesign, BOUND)).reason).toMatch(missing);
        await expect(counterSignDraft(courierAW, short, CTX, SPECS, () => true, policy, processDesign, BOUND)).rejects.toThrow(missing);
        await expect(quoteDraft(courierAW, withoutCommerce(requestFor(COURIER_A.address)), CTX, SPECS, () => 700n, quotePolicy, processDesign, BOUND))
            .rejects.toThrow(missing);
    });
});

describe("the seller's bound process designs — the race and quote legs refuse a draft under a process design the candidate has not bound", () => {
    // A structurally different process design (its own clause selection), so its
    // process design hash differs from the one the orders instantiate.
    const elsewhere = hydrateAuthored({
        agreements: [{ id: "agreement-0", clauses: { [keyOf("figaro-modalities")]: {} }, follows: [] }],
    });
    const draftHash = processDesignHashOf(processDesign.processDesign);
    const NOT_BINDING = profileBinding(elsewhere);
    const named = new RegExp(`has not bound process design ${deriveProcessDesignSlug(draftHash)} \\(${draftHash}\\)`);

    it("validateDraft refuses a draft under a process design the candidate has not bound, and one whose profile is unreadable", async () => {
        const draft = await draftFor(COURIER_A.address, 1000n);
        expect((await validateDraft(draft, COURIER_A.address, undefined, undefined, null, NOT_BINDING)).reason).toMatch(named);
        expect((await validateDraft(draft, COURIER_A.address, undefined, undefined, null, async () => { throw new Error("gateway down"); })).reason).toMatch(/could not be read/);
        expect((await validateDraft(draft, COURIER_A.address)).reason).toMatch(/no member-profile reader/);
    });

    it("validateDraft refuses a draft whose agreement carries no provenance leaf", async () => {
        const draft = await draftFor(COURIER_A.address, 1000n);
        const { provenance: _dropped, ...bare } = draft.agreement;
        const unprovenanced: CommitmentPayload = { agreement: bare, commitment: { ...draft.commitment, checkoutHash: computeCheckoutHash(bare) } };
        expect((await validateDraft(unprovenanced, COURIER_A.address, undefined, undefined, null, BOUND)).reason).toMatch(/names no process design/);
    });

    it("counterSignDraft and quoteDraft THROW on a process design the candidate has not bound, before any signature", async () => {
        const draft = await draftFor(COURIER_A.address, 1000n);
        await expect(counterSignDraft(courierAW, draft, CTX, SPECS, () => true, policy, processDesign, NOT_BINDING)).rejects.toThrow(named);
        const req = requestFor(COURIER_A.address);
        await expect(quoteDraft(courierAW, req, CTX, SPECS, () => 700n, quotePolicy, processDesign, NOT_BINDING)).rejects.toThrow(named);
    });

    it("the mountable handlers read the candidate's own profile — without readProfile every draft is refused", async () => {
        const draft = await draftFor(COURIER_A.address, 1000n);
        const reads: string[] = [];
        const race = makeSellerRaceHandler(courierAW, CTX, {
            chainClient: CLOCK, accept: () => true, policy, ...GATE, readProfile: async (m) => { reads.push(m); return BOUND(m); },
        });
        expect((await race(draft))?.sellerSig).toBeDefined();
        expect(reads).toEqual([COURIER_A.address]);
        await expect(makeSellerRaceHandler(courierAW, CTX, { chainClient: CLOCK, accept: () => true, policy, ...GATE })(draft)).rejects.toThrow(/no member-profile reader/);
        await expect(makeSellerRaceHandler(courierAW, CTX, { chainClient: CLOCK, accept: () => true, policy, ...GATE, readProfile: NOT_BINDING })(draft)).rejects.toThrow(named);
        const req = requestFor(COURIER_A.address);
        expect((await makeSellerQuoteHandler(courierAW, CTX, { chainClient: CLOCK, quote: () => 700n, policy: quotePolicy, ...GATE, readProfile: BOUND })(req))?.sellerSig).toBeDefined();
        await expect(makeSellerQuoteHandler(courierAW, CTX, { chainClient: CLOCK, quote: () => 700n, policy: quotePolicy, ...GATE })(req)).rejects.toThrow(/no member-profile reader/);
        await expect(makeSellerQuoteHandler(courierAW, CTX, { chainClient: CLOCK, quote: () => 700n, policy: quotePolicy, ...GATE, readProfile: NOT_BINDING })(req)).rejects.toThrow(named);
    });

    it("a race over the channel drops a candidate that has not bound the process design — the refusal is a rejection, never a countersignature", async () => {
        const channel = new InProcessChannel();
        channel.register(COURIER_A.address, makeSellerRaceHandler(courierAW, CTX, { chainClient: CLOCK, accept: () => true, policy, ...GATE, readProfile: NOT_BINDING }));
        channel.register(COURIER_B.address, makeSellerRaceHandler(courierBW, CTX, { chainClient: CLOCK, accept: () => true, policy, ...GATE, readProfile: BOUND }));
        const { replies, winner } = await requestCounterSignatures(channel, [
            await draftFor(COURIER_A.address, 500n),
            await draftFor(COURIER_B.address, 1000n),
        ], RACE_CTX);
        expect(replies).toHaveLength(1);
        expect(winner?.reply.commitment.seller.toLowerCase()).toBe(COURIER_B.address.toLowerCase());
    });
});

describe("the candidate's deadline cap on the race and quote legs", () => {
    // The drafts above carry `DEADLINE`.
    const capped: OfferPolicy = { ...policy, maxDeadlineSeconds: 600n };
    const cappedQuote: OfferPolicy = { ...quotePolicy, maxDeadlineSeconds: 600n };
    const clockAt = (timestamp: bigint) => ({ getBlock: async () => ({ timestamp }) });

    it("counterSignDraft declines a deadline past the cap and signs one within it", async () => {
        const draft = await draftFor(COURIER_A.address, 1000n);
        expect(await counterSignDraft(courierAW, draft, { ...CTX, chainNow: DEADLINE - 601n }, SPECS, () => true, capped, processDesign, BOUND)).toBeNull();
        expect((await counterSignDraft(courierAW, draft, { ...CTX, chainNow: DEADLINE - 600n }, SPECS, () => true, capped, processDesign, BOUND))?.sellerSig).toBeDefined();
        expect(await counterSignDraft(courierAW, draft, { chainId: CHAIN_ID, core: CORE }, SPECS, () => true, capped, processDesign, BOUND)).toBeNull();
    });

    it("quoteDraft declines a deadline past the cap and quotes one within it", async () => {
        const req = requestFor(COURIER_A.address);
        expect(await quoteDraft(courierAW, req, { ...CTX, chainNow: DEADLINE - 601n }, SPECS, () => 700n, cappedQuote, processDesign, BOUND)).toBeNull();
        expect((await quoteDraft(courierAW, req, { ...CTX, chainNow: DEADLINE - 600n }, SPECS, () => 700n, cappedQuote, processDesign, BOUND))?.sellerSig).toBeDefined();
        expect(await quoteDraft(courierAW, req, { chainId: CHAIN_ID, core: CORE }, SPECS, () => 700n, cappedQuote, processDesign, BOUND)).toBeNull();
    });

    it("the mounted handlers read the chain's clock through chainClient at each payload", async () => {
        const draft = await draftFor(COURIER_A.address, 1000n);
        const race = (t: bigint) => makeSellerRaceHandler(courierAW, CTX, { accept: () => true, policy: capped, ...GATE, readProfile: BOUND, chainClient: clockAt(t) });
        expect(await race(DEADLINE - 601n)(draft)).toBeNull();
        expect((await race(DEADLINE - 600n)(draft))?.sellerSig).toBeDefined();
        const req = requestFor(COURIER_A.address);
        const quote = (t: bigint) => makeSellerQuoteHandler(courierAW, CTX, { quote: () => 700n, policy: cappedQuote, ...GATE, readProfile: BOUND, chainClient: clockAt(t) });
        expect(await quote(DEADLINE - 601n)(req)).toBeNull();
        expect((await quote(DEADLINE - 600n)(req))?.sellerSig).toBeDefined();
    });
});

describe("a quote request and a quote that are not written as they must be", () => {
    it("quoteDraft THROWS on a request that leaves out a priced line's unit price, before any signature", async () => {
        const request = { ...requestFor(COURIER_A.address), quoteRequest: { pricedFields: [] } };
        await expect(quoteDraft(courierAW, request, CTX, SPECS, () => 700n, quotePolicy, processDesign, BOUND))
            .rejects.toThrow(/leaves out the unit price of 1 priced line\(s\).*lineItems\.0\.unitPrice/);
    });

    it.each([["undefined", undefined], ["a number", 700], ["text", "700"]])("quoteDraft declines when the pricing function returns %s", async (_what, figure) => {
        const quoted = quoteDraft(courierAW, requestFor(COURIER_A.address), CTX, SPECS, () => figure as unknown as bigint, quotePolicy, processDesign, BOUND);
        await expect(quoted).resolves.toBeNull();
    });

    it("the buyer refuses a signed quote whose figure arrives as text", async () => {
        const request = requestFor(COURIER_A.address);
        const reply = (await quoteDraft(courierAW, request, CTX, SPECS, () => 700n, quotePolicy, processDesign, BOUND))!;
        const asText = { ...reply, commitment: { ...reply.commitment, payment: "700" as unknown as bigint } };
        expect((await verifyQuoteReply(asText, request, CTX)).ok).toBe(false);
    });

    it.each(["", "0x1", "01", "1.0", " 1"])("a priced path whose list index is written %j is refused", (element) => {
        const clause = `0x${"9e".repeat(32)}` as Hex;
        const agreement = { ...requestFor(COURIER_A.address).agreement, clauses: [{ clause, data: { list: ["a", "b"] } }] };
        expect(() => substitutePricedValue(agreement, [{ clause, path: `list.${element}` }], 5n)).toThrow(/priced path/);
    });
});
