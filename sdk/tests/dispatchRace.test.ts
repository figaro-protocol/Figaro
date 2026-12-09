import { describe, it, expect } from "vitest";
import { createWalletClient, http, recoverTypedDataAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { buildBuyerOffer, type OfferPolicy } from "../src/agent/originate.js";
import {
    validateDraft, counterSignDraft, verifyRaceReply, selectRaceWinner,
    substitutePricedValue, buildQuoteRequest, quoteDraft, verifyQuoteReply,
    requestQuotes, requestCounterSignatures, makeSellerRaceHandler, makeSellerQuoteHandler,
    type RaceReply,
} from "../src/agent/dispatchRace.js";
import { InProcessChannel, type CommitmentPayload, type PricedField } from "../src/agent/coordination.js";
import { keyOf, rawSpecOf, specSourceFromFixtures, specSourceOf, viewOf } from "./specFixtures.js";
import { buildDomain, hashCommitmentStruct, COMMITMENT_TYPES } from "../src/commitments.js";
import { computeCheckoutHash } from "../src/agreement.js";
import { derivePricedFields } from "../src/checkoutPlan.js";
import type { Address, Hex } from "../src/types.js";
import { hydrateAuthored, profileBinding } from "./hydrate.js";
import { forgeBuyerOffer } from "./forgeOffer.js";
import { processDesignHashOf, deriveProcessDesignSlug } from "../src/assembly.js";

const BUYER = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"); // anvil[0]
const COURIER_A = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"); // anvil[1]
const COURIER_B = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a"); // anvil[2]
const CURRENCY = "0xcccccccccccccccccccccccccccccccccccccccc" as Address;
const CORE = "0x000000000000000000000000000000000000c0de" as Address;
const CHAIN = 31337;
/** The chain's now the seller legs bound the deadline from: the offers'
 *  deadline (1_900_000_000) is one hour past it. */
const CHAIN_NOW = 1_900_000_000n - 3600n;
const CTX = { chainId: CHAIN, core: CORE, chainNow: CHAIN_NOW };
/** The chain clock a mounted handler reads at each payload, standing at CHAIN_NOW. */
const CLOCK = { getBlock: async () => ({ timestamp: CHAIN_NOW }) };

// signTypedData on a local account is offline — no RPC call — so a dummy transport is fine.
const buyerW = createWalletClient({ account: BUYER, transport: http("http://localhost:0") });
const courierAW = createWalletClient({ account: COURIER_A, transport: http("http://localhost:0") });
const courierBW = createWalletClient({ account: COURIER_B, transport: http("http://localhost:0") });

const assembly = hydrateAuthored({
    agreements: [{ id: "agreement-0", clauses: { [keyOf("figaro-commerce")]: {} }, follows: [] }],
});

const policy: OfferPolicy = { requireRootShape: true, currencyAllowlist: [CURRENCY], maxValue: 10_000n };

// Every candidate's own profile, read at acceptance time, binds the assembly
// the drafts instantiate.
const BOUND = profileBinding(assembly);

// Every signing leg runs the sign gate: the specs, and the design the drafts name.
const SPECS = specSourceFromFixtures(["figaro-commerce"]);
const GATE = { specs: SPECS, readDesign: async () => assembly };
/** The race's context: the domain, and the specs that say which clauses a
 *  candidate receives withheld (here none: every draft travels whole). */
const RACE_CTX = { chainId: CHAIN, core: CORE, specs: SPECS };

/** A race draft for `candidate` at `payment` — the same payload the buyer's
 *  walk produces, with NO signatures (a draft binds nobody). Built through the
 *  origination builder and stripped: the struct/agreement construction is
 *  identical between the two legs by design. */
async function draftFor(candidate: Address, payment: bigint): Promise<CommitmentPayload> {
    const offer = await buildBuyerOffer(buyerW, {
        assembly: assembly, seller: candidate, currency: CURRENCY, payment, chainId: CHAIN, core: CORE, deadline: 1_900_000_000n,
        overrides: { [keyOf("figaro-commerce")]: { lineItems: [{ itemId: "x", name: "Item", quantity: 1, unitPrice: payment.toString() }] } },
        specs: SPECS,
    });
    const { buyerSig: _stripped, ...draft } = offer;
    return draft;
}

describe("validateDraft", () => {
    it("accepts a clean unsigned draft naming me", async () => {
        const draft = await draftFor(COURIER_A.address, 1000n);
        expect((await validateDraft(draft, COURIER_A.address, undefined, undefined, null, BOUND)).ok).toBe(true);
    });

    it("rejects a payload carrying a buyer signature — that is an offer, not a draft", async () => {
        const offer = await forgeBuyerOffer(buyerW, {
            assembly: assembly, seller: COURIER_A.address, currency: CURRENCY, payment: 1000n, chainId: CHAIN, core: CORE, deadline: 1_900_000_000n,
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
        const reply = await counterSignDraft(courierAW, draft, CTX, SPECS, () => true, policy, assembly, BOUND);
        expect(reply?.sellerSig).toBeDefined();
        expect(reply?.buyerSig).toBeUndefined();
        expect((await verifyRaceReply(reply!, draft, CTX)).ok).toBe(true);
    });

    it("declines with no policy — the economic floor is opt-in", async () => {
        const draft = await draftFor(COURIER_A.address, 1000n);
        expect(await counterSignDraft(courierAW, draft, CTX, SPECS, () => true, undefined, assembly, BOUND)).toBeNull();
    });

    it("declines when accept is absent or refuses — the refuse-all floor", async () => {
        const draft = await draftFor(COURIER_A.address, 1000n);
        expect(await counterSignDraft(courierAW, draft, CTX, SPECS, undefined, policy, assembly, BOUND)).toBeNull();
        expect(await counterSignDraft(courierAW, draft, CTX, SPECS, () => false, policy, assembly, BOUND)).toBeNull();
    });

    it("THROWS on a tampered draft — never countersign a bogus commitment", async () => {
        const draft = await draftFor(COURIER_A.address, 1000n);
        const tampered = { ...draft, agreement: { ...draft.agreement, seller: COURIER_B.address } };
        await expect(counterSignDraft(courierAW, tampered, CTX, SPECS, () => true, policy, assembly, BOUND)).rejects.toThrow(/refusing the draft — agreement parties do not match/);
    });
});

describe("verifyRaceReply", () => {
    it("rejects a doctored reply — struct equality is checked before recovery", async () => {
        const draft = await draftFor(COURIER_A.address, 1000n);
        // The candidate returns a DIFFERENT struct (higher payment) signed by
        // themselves — the signature recovers fine, so only exact struct
        // equality against the sent draft catches it.
        const doctored = await draftFor(COURIER_A.address, 9000n);
        const reply = await counterSignDraft(courierAW, doctored, CTX, SPECS, () => true, policy, assembly, BOUND);
        const check = await verifyRaceReply(reply!, draft, CTX);
        expect(check.ok).toBe(false);
        expect(check.reason).toMatch(/does not match the drafted struct/);
    });

    it("rejects a countersignature from a wallet other than the drafted candidate", async () => {
        const draft = await draftFor(COURIER_A.address, 1000n);
        // COURIER_B signs A's draft struct — recovery must pin to the DRAFTED candidate.
        const forged = await courierBW.signTypedData({
            account: COURIER_B,
            domain: { name: "FigaroCore", version: "3", chainId: CHAIN, verifyingContract: CORE },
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
        const rA = (await counterSignDraft(courierAW, dA, CTX, SPECS, () => true, policy, assembly, BOUND))!;
        const rB = (await counterSignDraft(courierBW, dB, CTX, SPECS, () => true, policy, assembly, BOUND))!;
        const replies: RaceReply[] = [{ draft: dA, reply: rA }, { draft: dB, reply: rB }];
        expect(selectRaceWinner(replies)?.reply.commitment.seller.toLowerCase()).toBe(COURIER_B.address.toLowerCase());

        // Tie at the same price: the first arrival wins.
        const dB2 = await draftFor(COURIER_B.address, 3000n);
        const rB2 = (await counterSignDraft(courierBW, dB2, CTX, SPECS, () => true, policy, assembly, BOUND))!;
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
        assembly: assembly, buyer: BUYER.address, seller: candidate, currency: CURRENCY,
        ceiling: CEILING, chainId: CHAIN, core: CORE, pricedFields: PRICED, deadline: 1_900_000_000n, specs: SPECS,
        overrides: {
            [keyOf("figaro-commerce")]: {
                lineItems: [{ itemId: "job", name: "Bespoke job", quantity: 1, unitPrice: "0" }],
            },
        },
    });
}

const quotePolicy: OfferPolicy = { requireRootShape: true, currencyAllowlist: [CURRENCY], maxValue: 10_000n };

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
        const strangerAssembly = hydrateAuthored({ agreements: [{ id: "agreement-0", clauses: { [stranger.clauseKey]: {} }, follows: [] }] });
        const request = (pricedFields: readonly PricedField[]) => buildQuoteRequest({
            assembly: strangerAssembly, buyer: BUYER.address, seller: COURIER_A.address, currency: CURRENCY,
            ceiling: CEILING, chainId: CHAIN, core: CORE, pricedFields, deadline: 1_900_000_000n, specs: specSourceOf([stranger]),
            overrides: { [stranger.clauseKey]: { rows: [{ count: 1, each: "0" }, { count: 2, each: "0" }] } },
        });
        expect(() => request([])).toThrow(/leaves out the unit price of 2 priced line\(s\).*rows\.0\.each.*rows\.1\.each/);
        expect(() => request([{ clause: stranger.clauseKey, path: "rows.0.each" }])).toThrow(/rows\.1\.each/);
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
            assembly, buyer: BUYER.address, seller: COURIER_A.address, currency: CURRENCY,
            ceiling: CEILING, chainId: CHAIN, core: CORE, pricedFields: [], deadline: 1_900_000_000n, specs: unmarked,
            overrides: { [keyOf("figaro-commerce")]: { lineItems: [{ itemId: "job", name: "Bespoke job", quantity: 1, unitPrice: "0" }] } },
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
});

describe("quoteDraft (real signatures, no chain)", () => {
    it("quotes under the ceiling and the reply verifies by reconstruction", async () => {
        const req = requestFor(COURIER_A.address);
        const reply = await quoteDraft(courierAW, req, CTX, SPECS, () => 700n, quotePolicy, assembly, BOUND);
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
        expect(await quoteDraft(courierAW, req, CTX, SPECS, () => 700n, undefined, assembly, BOUND)).toBeNull();
        expect(await quoteDraft(courierAW, req, CTX, SPECS, undefined, quotePolicy, assembly, BOUND)).toBeNull();
        expect(await quoteDraft(courierAW, req, CTX, SPECS, () => null, quotePolicy, assembly, BOUND)).toBeNull();
        expect(await quoteDraft(courierAW, req, CTX, SPECS, () => CEILING + 1n, quotePolicy, assembly, BOUND)).toBeNull();
        expect(await quoteDraft(courierAW, req, CTX, SPECS, () => 0n, quotePolicy, assembly, BOUND)).toBeNull();
    });

    it("the legs never cross: quoteDraft refuses a race draft, counterSignDraft refuses a quote request", async () => {
        const raceDraft = await draftFor(COURIER_A.address, 1000n);
        await expect(quoteDraft(courierAW, raceDraft, CTX, SPECS, () => 700n, quotePolicy, assembly, BOUND))
            .rejects.toThrow(/no quote request/);
        const req = requestFor(COURIER_A.address);
        await expect(counterSignDraft(courierAW, req, CTX, SPECS, () => true, policy, assembly, BOUND))
            .rejects.toThrow(/quote request/);
    });
});

describe("verifyQuoteReply — the reconstruction gate", () => {
    /** A DISHONEST candidate: builds their own artifacts and signs them —
     *  recovery succeeds, so only reconstruction can catch the smuggle. */
    async function signedBy(candidate: typeof courierAW, commitment: CommitmentPayload["commitment"]): Promise<Hex> {
        return await candidate.signTypedData({
            account: candidate.account!,
            domain: buildDomain(CHAIN, CORE),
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
        const honest = await quoteDraft(courierAW, req, CTX, SPECS, () => 700n, quotePolicy, assembly, BOUND);
        const forged: CommitmentPayload = { ...honest!, sellerSig: await signedBy(courierBW, honest!.commitment) };
        const check = await verifyQuoteReply(forged, req, CTX);
        expect(check.ok).toBe(false);
        expect(check.reason).toMatch(/does not recover to the drafted candidate/);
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
            assembly: bare, buyer: BUYER.address, seller: COURIER_A.address, currency: CURRENCY,
            ceiling: CEILING, chainId: CHAIN, core: CORE, pricedFields: [], deadline: 1_900_000_000n, specs: NO_CLAUSES,
        });
        const priced = derivePricedFields(unpriced.agreement.clauses, NO_CLAUSES);
        expect(priced).toEqual([]);
        const req = buildQuoteRequest({
            assembly: bare, buyer: BUYER.address, seller: COURIER_A.address, currency: CURRENCY,
            ceiling: CEILING, chainId: CHAIN, core: CORE, pricedFields: priced, deadline: 1_900_000_000n, specs: NO_CLAUSES,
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
            account: BUYER, domain: buildDomain(CHAIN, CORE),
            types: COMMITMENT_TYPES, primaryType: "Commitment", message: reply!.commitment,
        });
        const typed = { domain: buildDomain(CHAIN, CORE), types: COMMITMENT_TYPES, primaryType: "Commitment" as const, message: reply!.commitment };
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
            .toBe(hashCommitmentStruct((await quoteDraft(courierBW, drafts[1], CTX, SPECS, () => 500n, quotePolicy, assembly, BOUND))!.commitment));
    });
});

describe("the merkle-leaf seam on the race + quote legs (docs/CLAUSES.md § 'Every clause is a merkle leaf')", () => {
    const BAD_CURRENCY = "0xdddddddddddddddddddddddddddddddddddddddd" as Address;
    const fullCommerce = (payment: string) => ({
        [keyOf("figaro-commerce")]: {
            lineItems: [{ itemId: "x", name: "Item", quantity: 1, unitPrice: payment }],
        },
    });
    /** Commerce restating a token — a field its spec does not declare. */
    const restatedCommerce = (currency: Address, payment: string) => ({
        [keyOf("figaro-commerce")]: { ...fullCommerce(payment)[keyOf("figaro-commerce")], currency },
    });
    /** A draft whose commerce clause restates another token than the
     *  struct's — the tamper shape only a SpecSource can see (the struct
     *  alone is allowlist-clean). */
    async function mismatchedDraft(candidate: Address): Promise<CommitmentPayload> {
        const offer = await forgeBuyerOffer(buyerW, {
            assembly: assembly, seller: candidate, currency: CURRENCY, payment: 1000n,
            chainId: CHAIN, core: CORE, deadline: 1_900_000_000n,
            overrides: restatedCommerce(BAD_CURRENCY, "1000"),
        });
        const { buyerSig: _stripped, ...draft } = offer;
        return draft;
    }

    it("without specs the contradiction is invisible; with specs validateDraft refuses it", async () => {
        const draft = await mismatchedDraft(COURIER_A.address);
        expect((await validateDraft(draft, COURIER_A.address, undefined, undefined, null, BOUND)).ok).toBe(true);
        expect((await validateDraft(draft, COURIER_A.address, undefined, SPECS, null, BOUND)).reason).toMatch(/unknown field "currency"/);
    });

    it("counterSignDraft and quoteDraft refuse to sign without specs", async () => {
        const draft = await draftFor(COURIER_A.address, 1000n);
        await expect(counterSignDraft(courierAW, draft, CTX, undefined as never, () => true, policy, assembly, BOUND))
            .rejects.toThrow(/counterSignDraft: refusing to sign without the clause specs/);
        await expect(quoteDraft(courierAW, requestFor(COURIER_A.address), CTX, undefined as never, () => 700n, quotePolicy, assembly, BOUND))
            .rejects.toThrow(/quoteDraft: refusing to sign without the clause specs/);
    });

    it("counterSignDraft THROWS on the contradiction when specs are supplied — the candidate never countersigns it", async () => {
        const draft = await mismatchedDraft(COURIER_A.address);
        await expect(counterSignDraft(courierAW, draft, CTX, SPECS, () => true, policy, null, BOUND))
            .rejects.toThrow(/unknown field "currency"/);
    });

    it("a clean draft still countersigns with the gate on (specs via the mountable handler too)", async () => {
        const offer = await buildBuyerOffer(buyerW, {
            assembly: assembly, seller: COURIER_A.address, currency: CURRENCY, payment: 1000n,
            chainId: CHAIN, core: CORE, deadline: 1_900_000_000n,
            overrides: fullCommerce("1000"), specs: SPECS,
        });
        const { buyerSig: _stripped, ...draft } = offer;
        // The gate reads the design the draft names: without it the
        // candidate refuses, with it the clean draft countersigns.
        await expect(counterSignDraft(courierAW, draft, CTX, SPECS, () => true, policy, null, BOUND))
            .rejects.toThrow(/was not read/);
        const reply = await counterSignDraft(courierAW, draft, CTX, SPECS, () => true, policy, assembly, BOUND);
        expect(reply?.sellerSig).toBeDefined();
        const viaHandler = makeSellerRaceHandler(courierAW, CTX, { chainClient: CLOCK, accept: () => true, policy, specs: SPECS, readDesign: async () => assembly, readProfile: BOUND });
        expect((await viaHandler(draft))?.sellerSig).toBeDefined();
        const unread = makeSellerRaceHandler(courierAW, CTX, { chainClient: CLOCK, accept: () => true, policy, specs: SPECS, readDesign: async () => null, readProfile: BOUND });
        await expect(unread(draft)).rejects.toThrow(/was not read/);
    });

    it("quoteDraft with specs: a clean request quotes (outbound gate passes), a leaf-tampered request THROWS", async () => {
        const clean = requestFor(COURIER_A.address);
        const reply = await quoteDraft(courierAW, clean, CTX, SPECS, () => 700n, quotePolicy, assembly, BOUND);
        expect(reply?.sellerSig).toBeDefined();
        const tampered = buildQuoteRequest({
            assembly: assembly, buyer: BUYER.address, seller: COURIER_A.address, currency: CURRENCY,
            ceiling: CEILING, chainId: CHAIN, core: CORE, pricedFields: PRICED, deadline: 1_900_000_000n, specs: SPECS,
            overrides: restatedCommerce(BAD_CURRENCY, "0"),
        });
        await expect(quoteDraft(courierAW, tampered, CTX, SPECS, () => 700n, quotePolicy, assembly, BOUND))
            .rejects.toThrow(/unknown field "currency"/);
    });

    /** `payload` with the commerce clause the registered agreement composes
     *  dropped, rehashed so only the missing clause is wrong. */
    function withoutCommerce(payload: CommitmentPayload): CommitmentPayload {
        const agreement = { ...payload.agreement, clauses: payload.agreement.clauses.filter((s) => s.clause !== keyOf("figaro-commerce")) };
        return { ...payload, agreement, commitment: { ...payload.commitment, checkoutHash: computeCheckoutHash(agreement) } };
    }
    const draftHash = processDesignHashOf(assembly.assembly);
    const missing = new RegExp(`figaro-commerce clause: the order does not carry this clause, which assembly ${deriveProcessDesignSlug(draftHash)} \\(${draftHash}\\) composes`);

    it("validateDraft, counterSignDraft and quoteDraft refuse a draft missing a clause of the registered agreement it names", async () => {
        const offer = await buildBuyerOffer(buyerW, {
            assembly: assembly, seller: COURIER_A.address, currency: CURRENCY, payment: 1000n,
            chainId: CHAIN, core: CORE, deadline: 1_900_000_000n,
            overrides: fullCommerce("1000"), specs: SPECS,
        });
        const { buyerSig: _stripped, ...draft } = offer;
        const short = withoutCommerce(draft);
        expect((await validateDraft(short, COURIER_A.address, undefined, SPECS, assembly, BOUND)).reason).toMatch(missing);
        await expect(counterSignDraft(courierAW, short, CTX, SPECS, () => true, policy, assembly, BOUND)).rejects.toThrow(missing);
        await expect(quoteDraft(courierAW, withoutCommerce(requestFor(COURIER_A.address)), CTX, SPECS, () => 700n, quotePolicy, assembly, BOUND))
            .rejects.toThrow(missing);
    });
});

describe("the seller's bound assemblies — the race and quote legs refuse a draft under an assembly the candidate has not bound", () => {
    // A structurally different assembly (its own clause selection), so its
    // assembly hash differs from the one the orders instantiate.
    const elsewhere = hydrateAuthored({
        agreements: [{ id: "agreement-0", clauses: { [keyOf("figaro-modalities")]: {} }, follows: [] }],
    });
    const draftHash = processDesignHashOf(assembly.assembly);
    const NOT_BINDING = profileBinding(elsewhere);
    const named = new RegExp(`has not bound assembly ${deriveProcessDesignSlug(draftHash)} \\(${draftHash}\\)`);

    it("validateDraft refuses a draft under an assembly the candidate has not bound, and one whose profile is unreadable", async () => {
        const draft = await draftFor(COURIER_A.address, 1000n);
        expect((await validateDraft(draft, COURIER_A.address, undefined, undefined, null, NOT_BINDING)).reason).toMatch(named);
        expect((await validateDraft(draft, COURIER_A.address, undefined, undefined, null, async () => { throw new Error("gateway down"); })).reason).toMatch(/could not be read/);
        expect((await validateDraft(draft, COURIER_A.address)).reason).toMatch(/no member-profile reader/);
    });

    it("validateDraft refuses a draft whose agreement carries no provenance leaf", async () => {
        const draft = await draftFor(COURIER_A.address, 1000n);
        const { provenance: _dropped, ...bare } = draft.agreement;
        const unprovenanced: CommitmentPayload = { agreement: bare, commitment: { ...draft.commitment, checkoutHash: computeCheckoutHash(bare) } };
        expect((await validateDraft(unprovenanced, COURIER_A.address, undefined, undefined, null, BOUND)).reason).toMatch(/names no assembly/);
    });

    it("counterSignDraft and quoteDraft THROW on an assembly the candidate has not bound, before any signature", async () => {
        const draft = await draftFor(COURIER_A.address, 1000n);
        await expect(counterSignDraft(courierAW, draft, CTX, SPECS, () => true, policy, assembly, NOT_BINDING)).rejects.toThrow(named);
        const req = requestFor(COURIER_A.address);
        await expect(quoteDraft(courierAW, req, CTX, SPECS, () => 700n, quotePolicy, assembly, NOT_BINDING)).rejects.toThrow(named);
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

    it("a race over the channel drops a candidate that has not bound the assembly — the refusal is a rejection, never a countersignature", async () => {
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
    // The drafts above carry deadline 1_900_000_000n.
    const DEADLINE = 1_900_000_000n;
    const capped: OfferPolicy = { ...policy, maxDeadlineSeconds: 600n };
    const cappedQuote: OfferPolicy = { ...quotePolicy, maxDeadlineSeconds: 600n };
    const clockAt = (timestamp: bigint) => ({ getBlock: async () => ({ timestamp }) });

    it("counterSignDraft declines a deadline past the cap and signs one within it", async () => {
        const draft = await draftFor(COURIER_A.address, 1000n);
        expect(await counterSignDraft(courierAW, draft, { ...CTX, chainNow: DEADLINE - 601n }, SPECS, () => true, capped, assembly, BOUND)).toBeNull();
        expect((await counterSignDraft(courierAW, draft, { ...CTX, chainNow: DEADLINE - 600n }, SPECS, () => true, capped, assembly, BOUND))?.sellerSig).toBeDefined();
        expect(await counterSignDraft(courierAW, draft, { chainId: CHAIN, core: CORE }, SPECS, () => true, capped, assembly, BOUND)).toBeNull();
    });

    it("quoteDraft declines a deadline past the cap and quotes one within it", async () => {
        const req = requestFor(COURIER_A.address);
        expect(await quoteDraft(courierAW, req, { ...CTX, chainNow: DEADLINE - 601n }, SPECS, () => 700n, cappedQuote, assembly, BOUND)).toBeNull();
        expect((await quoteDraft(courierAW, req, { ...CTX, chainNow: DEADLINE - 600n }, SPECS, () => 700n, cappedQuote, assembly, BOUND))?.sellerSig).toBeDefined();
        expect(await quoteDraft(courierAW, req, { chainId: CHAIN, core: CORE }, SPECS, () => 700n, cappedQuote, assembly, BOUND)).toBeNull();
    });

    it("the mounted handlers read the chain's clock through chainClient at each payload", async () => {
        const draft = await draftFor(COURIER_A.address, 1000n);
        const ctx = { chainId: CHAIN, core: CORE, chainNow: CHAIN_NOW };
        const race = (t: bigint) => makeSellerRaceHandler(courierAW, ctx, { accept: () => true, policy: capped, ...GATE, readProfile: BOUND, chainClient: clockAt(t) });
        expect(await race(DEADLINE - 601n)(draft)).toBeNull();
        expect((await race(DEADLINE - 600n)(draft))?.sellerSig).toBeDefined();
        const req = requestFor(COURIER_A.address);
        const quote = (t: bigint) => makeSellerQuoteHandler(courierAW, ctx, { quote: () => 700n, policy: cappedQuote, ...GATE, readProfile: BOUND, chainClient: clockAt(t) });
        expect(await quote(DEADLINE - 601n)(req)).toBeNull();
        expect((await quote(DEADLINE - 600n)(req))?.sellerSig).toBeDefined();
    });
});
