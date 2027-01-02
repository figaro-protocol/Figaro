import { describe, it, expect, vi } from "vitest";
import { createWalletClient, http } from "viem";
import {
    instantiateRootAgreement,
    blindedRootAgreement,
    buildBuyerOffer,
    buildChainOffers,
    readOfferDesign,
    validateOffer,
    checkPayloadTerms,
    signCommitmentAs,
    countersignUnderFloors,
    checkSellerSignature,
    gateSeller,
    counterSignOffer,
    offerToExecutionInputs,
    checkDeadlineCap,
    checkOfferPolicy,
    DEFAULT_MAX_DEADLINE_SECONDS,
    type OfferPolicy,
} from "../src/agent/originate.js";
import { InProcessChannel } from "../src/agent/coordination.js";
import { computeCheckoutHash } from "../src/agreement.js";
import { buildDomain, COMMITMENT_TYPES } from "../src/commitments.js";
import { processDesignHashOf } from "../src/process.js";
import type { Address } from "../src/types.js";
import { publicForm } from "../src/projection.js";
import { BLINDING_FIELD, DESIGNER_DOCUMENTS, DESIGNER_EVENTS, SECRET_FIELD, keyOf, rawSpecWith, specSourceFromFixtures, specSourceWithRegistrations, viewOf } from "./specFixtures.js";
import { hydrateAuthored, profileBinding } from "./hydrate.js";
import { BUYER, CHAIN_NOW, COMMERCE_DESIGN as processDesign, CTX, DEADLINE, POLICY as policy, SELLER, SPECS, SUB_ORDER_POLICY, buyerW, commerceDesignWith, itemLine, offerWithClause, reworded, sellerW, signCommitment } from "./offerHandshake.js";
import type { PublicClient } from "viem";
import { makeSellerOfferHandler } from "../src/agent/originate.js";
import { deriveProcessDesignSlug } from "../src/process.js";
import type { CommitmentPayload } from "../src/agent/coordination.js";
import { forgeBuyerOffer } from "./forgeOffer.js";
import { BAD_TOKEN, CORE, TOKEN, CHAIN_ID } from "./parties.js";
import { word } from "./hex.js";


/** The chain's now the seller legs bound the deadline from: the offers'
 *  deadline (1_900_000_000) is one hour past it. */

const overrides = { [keyOf("figaro-commerce")]: itemLine(1000n) };

function offerParams() {
    return { processDesign: processDesign, seller: SELLER.address, token: TOKEN, payment: 1000n, chainId: CHAIN_ID, core: CORE, deadline: DEADLINE, overrides, specs: SPECS };
}

/** The operator policy above, listing another token. */
const OTHER_ONLY: OfferPolicy = { ...policy, tokenAllowlist: [BAD_TOKEN] };
/** The operator policy above, under a cap of 1. */
const TIGHT: OfferPolicy = { ...policy, maxValue: 1n };
/** The operator policy above, taking a deadline at most 600 seconds ahead. */
const CAPPED: OfferPolicy = { ...policy, maxDeadlineSeconds: 600n };

// What a mounted seller handler reads of its public client here is the chain
// id and the chain's clock: the bond approval is switched off, so nothing else
// touches the chain.
const pubAt = (timestamp: bigint) => ({
    getChainId: async () => CHAIN_ID,
    getBlock: async () => ({ timestamp }),
}) as unknown as PublicClient;
const addresses = { core: CORE } as Parameters<typeof makeSellerOfferHandler>[2];

// The seller's own profile, read at acceptance time, binds the process design the
// offers instantiate.
const BOUND = profileBinding(processDesign);

// A conforming operator policy for the root offer above (payment 1000, TOKEN).

describe("instantiateRootAgreement", () => {
    it("merges overrides onto the process design's root clause bag", () => {
        const a = instantiateRootAgreement(processDesign, { buyer: BUYER.address, seller: SELLER.address, overrides }, SPECS);
        const commerce = a.clauses.find((s) => s.clause === keyOf("figaro-commerce"));
        expect(commerce?.data).toEqual({ lineItems: [{ itemId: "x", name: "Item", quantity: 1, unitPrice: "1000" }] });
        expect(a.buyer).toBe(BUYER.address);
        expect(a.seller).toBe(SELLER.address);
    });

    it("picks the root agreement (no non-empty follows) from a multi-agreement process design", () => {
        const multi = hydrateAuthored({
            agreements: [
                { id: "agreement-1", clauses: { [keyOf("figaro-modalities")]: {} }, follows: ["0xabc"] },
                { id: "agreement-0", clauses: { [keyOf("figaro-commerce")]: {} }, follows: [] },
            ],
        });
        const a = instantiateRootAgreement(multi, { buyer: BUYER.address, seller: SELLER.address }, SPECS);
        expect(a.clauses.some((s) => s.clause === keyOf("figaro-commerce"))).toBe(true);
    });

    it("refuses a design with no root entry, never signing an empty topology for an entry that follows another", () => {
        const rootless = hydrateAuthored({
            agreements: [
                { id: "agreement-0", clauses: { [keyOf("figaro-commerce")]: {} }, follows: ["agreement-1"] },
                { id: "agreement-1", clauses: { [keyOf("figaro-modalities")]: {} }, follows: ["agreement-0"] },
            ],
        });
        expect(() => instantiateRootAgreement(rootless, { buyer: BUYER.address, seller: SELLER.address }, SPECS))
            .toThrow(/no root agreement/);
    });

    it("refuses a design that lists no agreement, and says so", () => {
        expect(() => instantiateRootAgreement(hydrateAuthored({ agreements: [] }), { buyer: BUYER.address, seller: SELLER.address }, SPECS))
            .toThrow("process design has no agreements to instantiate");
    });

    it("refuses a clause key at two levels, in the root's agreement or another's, with its blinding drawn or not", () => {
        const multi = hydrateAuthored({
            agreements: [
                { id: "agreement-0", clauses: { [keyOf("figaro-commerce")]: {} }, follows: [] },
                { id: "agreement-1", clauses: { [keyOf("figaro-modalities")]: {} }, follows: ["agreement-0"] },
            ],
        });
        const params = { buyer: BUYER.address, seller: SELLER.address };
        for (const clause of ["figaro-commerce", "figaro-modalities"]) {
            const twice = { ...multi, processDesign: { ...multi.processDesign, processDesignClauses: { [keyOf(clause)]: {} } } };
            expect(() => instantiateRootAgreement(twice, params, SPECS)).toThrow(/a clause key stands at one level only/);
            expect(() => blindedRootAgreement(twice, params, SPECS)).toThrow(/a clause key stands at one level only/);
        }
    });
});

describe("origination handshake (real signatures, no chain)", () => {
    it("buyer builds a valid, self-consistent signed offer", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams());
        expect(offer.buyerSig).toBeDefined();
        expect(offer.commitment.buyer.toLowerCase()).toBe(BUYER.address.toLowerCase());
        expect(offer.commitment.checkoutHash).toBe(computeCheckoutHash(offer.agreement));
        expect((await validateOffer(offer, SELLER.address, undefined, undefined, null, BOUND)).ok).toBe(true);
    });

    it("seller counter-signs a clean offer WHEN accept AND policy pass; yields both execution inputs", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams());
        const signed = await counterSignOffer(sellerW, offer, CTX, SPECS, () => true, policy, processDesign, BOUND);
        expect(signed).not.toBeNull();
        const inputs = offerToExecutionInputs(signed!);
        expect(inputs.buyerSig).toBeDefined();
        expect(inputs.sellerSig).toBeDefined();
        expect(inputs.commitment).toBe(offer.commitment);
    });

    it("offerToExecutionInputs refuses an offer that lacks either signature", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams());
        const signed = (await counterSignOffer(sellerW, offer, CTX, SPECS, () => true, policy, processDesign, BOUND))!;
        expect(() => offerToExecutionInputs(offer)).toThrow("offer is not fully signed (need both buyer and seller signatures)");
        expect(() => offerToExecutionInputs({ ...signed, buyerSig: undefined })).toThrow(/not fully signed/);
        expect(() => offerToExecutionInputs({ ...signed, sellerSig: undefined })).toThrow(/not fully signed/);
    });

    it("REFUSE-ALL FLOOR: a clean offer with NO accept rule is declined (null), not signed", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams());
        const signed = await counterSignOffer(sellerW, offer, CTX, SPECS, undefined, policy, processDesign, BOUND);
        expect(signed).toBeNull();
    });

    it("ECONOMIC FLOOR safe default: a clean offer with NO policy is declined (null), even when accept says yes", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams());
        const signed = await counterSignOffer(sellerW, offer, CTX, SPECS, () => true, undefined, processDesign, BOUND);
        expect(signed).toBeNull();
    });

    it("ECONOMIC FLOOR: an offer whose token is outside the policy declines (null), not a throw", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams());
        const signed = await counterSignOffer(sellerW, offer, CTX, SPECS, () => true, OTHER_ONLY, processDesign, BOUND);
        expect(signed).toBeNull();
    });

    it("accept decline returns null (not a throw) on a clean offer", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams());
        const signed = await counterSignOffer(sellerW, offer, CTX, SPECS, () => false, policy, processDesign, BOUND);
        expect(signed).toBeNull();
    });
});

describe("validateOffer — the economic floor (operator policy)", () => {
    it("a conforming offer passes under a full policy", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams());
        expect((await validateOffer(offer, SELLER.address, policy, undefined, null, BOUND)).ok).toBe(true);
    });

    it("rejects a root-shape violation when requireRootShape is set (runningTotal != payment)", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams());
        offer.commitment.runningTotal = 500n; // != payment (1000) — not a well-formed root
        expect((await validateOffer(offer, SELLER.address, policy, undefined, null, BOUND)).reason).toMatch(/root order/i);
    });

    it("accepts a non-root shape when requireRootShape is omitted (a sub-order seller)", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams());
        offer.commitment.runningTotal = 1800n; // running total on a sub-order
        expect((await validateOffer(offer, SELLER.address, SUB_ORDER_POLICY, undefined, null, BOUND)).ok).toBe(true);
    });

    it("rejects a token outside the operator allowlist", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams());
        expect((await validateOffer(offer, SELLER.address, OTHER_ONLY, undefined, null, BOUND)).reason).toMatch(/not in the policy allowlist/i);
    });

    it("rejects magnitude over the operator cap", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams());
        const tightCap: OfferPolicy = { ...policy, maxValue: 500n }; // payment is 1000
        expect((await validateOffer(offer, SELLER.address, tightCap, undefined, null, BOUND)).reason).toMatch(/exceeds the policy cap/i);
    });

    it("an opted-in policy with an empty allowlist vouches for nothing (rejects)", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams());
        const noList: OfferPolicy = { tokenAllowlist: [], maxValue: 10_000n };
        expect((await validateOffer(offer, SELLER.address, noList, undefined, null, BOUND)).reason).toMatch(/no token allowlist/i);
    });

    it("an opted-in policy with no cap leaves magnitude unbounded (rejects)", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams());
        const noCap: OfferPolicy = { tokenAllowlist: [TOKEN] };
        expect((await validateOffer(offer, SELLER.address, noCap, undefined, null, BOUND)).reason).toMatch(/no magnitude cap/i);
    });
});

describe("origination handshake — the anti-tamper gate (security)", () => {
    it("rejects an offer whose agreement was mutated after the buyer signed", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams());
        // Tamper: change the agreement so it no longer hashes to the committed checkoutHash.
        offer.agreement.clauses.find((s) => s.clause === keyOf("figaro-commerce"))!.data!.lineItems = [];
        expect((await validateOffer(offer, SELLER.address, undefined, undefined, null, BOUND)).ok).toBe(false);
        await expect(counterSignOffer(sellerW, offer, CTX, SPECS, undefined, undefined, processDesign, BOUND)).rejects.toThrow(/^counterSignOffer: refusing the offer — agreement does not hash/);
    });

    it("validateOffer refuses an offer the buyer never signed", async () => {
        const { buyerSig: _dropped, ...unsigned } = await buildBuyerOffer(buyerW, offerParams());
        expect(await validateOffer(unsigned, SELLER.address, policy, SPECS, processDesign, BOUND))
            .toEqual({ ok: false, reason: "offer is missing the buyer signature" });
    });

    it("the seller signs no offer whose private clause arrives withheld, though the buyer truly signed it", async () => {
        const secret = viewOf(rawSpecWith([SECRET_FIELD, BLINDING_FIELD]));
        const specs = specSourceWithRegistrations(SPECS, [secret]);
        const design = commerceDesignWith(secret.clauseKey);
        const offer = await buildBuyerOffer(buyerW, offerWithClause(secret.clauseKey, { secret: "s" }, 1000n, specs));
        const answer = (sent: CommitmentPayload) => counterSignOffer(sellerW, sent, CTX, specs, () => true, policy, design, profileBinding(design));
        expect((await answer(offer))?.sellerSig).toBeDefined();
        // Withholding the content moves neither the checkoutHash nor the buyer's signature.
        await expect(answer({ ...offer, agreement: publicForm(offer.agreement, specs) })).rejects.toThrow(/the clause's content is withheld/);
    });

    it("buildBuyerOffer refuses a params.buyer that is not the signing account", async () => {
        await expect(buildBuyerOffer(buyerW, { ...offerParams(), buyer: SELLER.address }))
            .rejects.toThrow(/is not the signing account/);
        const named = await buildBuyerOffer(buyerW, { ...offerParams(), buyer: BUYER.address });
        expect(named.commitment.buyer).toBe(BUYER.address);
    });

    it("rejects an offer that names a different seller", async () => {
        const offer = await buildBuyerOffer(buyerW, { ...offerParams(), seller: "0x1111111111111111111111111111111111111111" as Address });
        expect((await validateOffer(offer, SELLER.address, undefined, undefined, null, BOUND)).reason).toMatch(/different seller/i);
    });

    it("rejects an offer whose buyer signature does not recover to the named buyer", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams());
        // Forge: same commitment, a signature from the wrong key.
        const bogus = await buildBuyerOffer(sellerW, { ...offerParams(), seller: SELLER.address });
        offer.buyerSig = bogus.buyerSig; // signature over a DIFFERENT commitment
        await expect(counterSignOffer(sellerW, offer, CTX, SPECS, undefined, undefined, processDesign, BOUND)).rejects.toThrow(/does not recover/i);
        // One that is no signature at all is refused in the same words.
        offer.buyerSig = `0x${"00".repeat(65)}`;
        await expect(counterSignOffer(sellerW, offer, CTX, SPECS, undefined, undefined, processDesign, BOUND)).rejects.toThrow(/does not recover/i);
    });

    // THE MERKLE-LEAF SEAM (sdk/README.md § "Projection: from Composed
    // Clauses to the Hashed Agreement"): the commitment alone carries the token and the payment, and a
    // clause that restates either declares a field its spec does not —
    // refused with the same anti-tamper treatment as every other structural
    // check, but ONLY when the seller's SpecSource is supplied (`specs`).
    it("rejects an offer whose commerce clause restates a token", async () => {
        const restated = {
            ...offerParams(),
            overrides: {
                [keyOf("figaro-commerce")]: {
                    token: BAD_TOKEN,
                    ...itemLine("1000"),
                },
            },
        };
        const offer = await forgeBuyerOffer(buyerW, restated);
        // The signed STRUCT still names the allowlisted token.
        expect(offer.commitment.token).toBe(TOKEN);

        // validateOffer without specs is structural only — the restated
        // token is invisible to it; no signing path runs without specs.
        expect((await validateOffer(offer, SELLER.address, undefined, undefined, null, BOUND)).ok).toBe(true);
        await expect(
            counterSignOffer(sellerW, offer, CTX, undefined as never, () => true, policy, null, BOUND),
        ).rejects.toThrow(/refusing to sign without the clause specs/);

        // With specs, it's caught and refused — before any signature.
        expect((await validateOffer(offer, SELLER.address, undefined, SPECS, null, BOUND)).ok).toBe(false);
        await expect(
            counterSignOffer(sellerW, offer, CTX, SPECS, () => true, policy, processDesign, BOUND),
        ).rejects.toThrow(/unknown field "token"/);
    });

    it("buildBuyerOffer refuses to sign without specs", async () => {
        await expect(buildBuyerOffer(buyerW, { ...offerParams(), specs: undefined as never }))
            .rejects.toThrow(/buildBuyerOffer: refusing to sign without the clause specs/);
    });

    it("buildBuyerOffer refuses to sign a restated token BUYER-side", async () => {
        const restated = {
            ...offerParams(),
            specs: SPECS,
            overrides: {
                [keyOf("figaro-commerce")]: {
                    token: TOKEN,
                    ...itemLine("1000"),
                },
            },
        };
        await expect(buildBuyerOffer(buyerW, restated)).rejects.toThrow(/unknown field "token"/);
        // A clean offer still signs with the gate on.
        const offer = await buildBuyerOffer(buyerW, { ...offerParams(), specs: SPECS });
        expect(offer.buyerSig).toBeDefined();
    });

    it("rejects an offer whose commerce clause restates a payment", async () => {
        const restated = {
            ...offerParams(),
            overrides: {
                [keyOf("figaro-commerce")]: {
                    payment: "1000",
                    ...itemLine("1000"),
                },
            },
        };
        const offer = await forgeBuyerOffer(buyerW, restated);
        // Invisible to the structural check, refused by the spec gate.
        expect((await validateOffer(offer, SELLER.address, undefined, undefined, null, BOUND)).ok).toBe(true);
        expect((await validateOffer(offer, SELLER.address, undefined, SPECS, null, BOUND)).reason).toMatch(/unknown field "payment"/);
    });
});

describe("InProcessChannel", () => {
    it("routes an offer to the registered seller handler; unregistered → null", async () => {
        const channel = new InProcessChannel();
        channel.register(SELLER.address, (o) => counterSignOffer(sellerW, o, CTX, SPECS, () => true, policy, processDesign, BOUND));
        const offer = await buildBuyerOffer(buyerW, offerParams());
        const signed = await channel.sendOffer(SELLER.address, offer);
        expect(signed?.sellerSig).toBeDefined();
        expect(await channel.sendOffer("0x2222222222222222222222222222222222222222" as Address, offer)).toBeNull();
    });
});

describe("the process-design-scope fold at root instantiation (audit hole (a), closed)", () => {
    const FOLD_SPECS = specSourceFromFixtures([
        "figaro-commerce", "figaro-utility-token",
    ]);
    const PIN = TOKEN;
    const pinnedTo = (token: Address) => ({
        ...processDesign,
        processDesign: { ...processDesign.processDesign, processDesignClauses: { [keyOf("figaro-utility-token")]: { token } } },
    });
    const pinned = pinnedTo(PIN);

    it("instantiateRootAgreement folds processDesignClauses into the root agreement", () => {
        const a = instantiateRootAgreement(pinned, { buyer: BUYER.address, seller: SELLER.address, overrides }, SPECS);
        const ids = a.clauses.map((s) => s.clause);
        expect(ids).toEqual(expect.arrayContaining([
            keyOf("figaro-utility-token"), keyOf("figaro-commerce"),
        ]));
        // The root's topology is the format's own leaf, an empty list.
        expect(a.follows).toEqual([]);
        expect(a.clauses.find((s) => s.clause === keyOf("figaro-utility-token"))?.data?.token).toBe(PIN);
    });

    it("the instantiated agreement carries the process design's own hash as agreement.provenance", () => {
        const a = instantiateRootAgreement(pinned, { buyer: BUYER.address, seller: SELLER.address, overrides }, SPECS);
        expect(a.provenance).toEqual({
            agreementHash: pinned.processDesign.agreements[0].agreementHash,
            processDesignHash: processDesignHashOf(pinned.processDesign),
        });
        // The provenance leaf is the format's, not a clause: no clause carries it.
        expect(a.clauses.some((s) => "processDesignHash" in (s.data ?? {}))).toBe(false);
    });

    it("the folded pin now REACHES the sign gate: a pin contradicting the struct refuses to sign", async () => {
        await expect(buildBuyerOffer(buyerW, { ...offerParams(), processDesign: pinnedTo(BAD_TOKEN), specs: FOLD_SPECS }))
            .rejects.toThrow(/denominated by design/);
        // And the MATCHING pin signs clean — the fold + fill + gate agree, and
        // the signed root commits the provenance leaf.
        const offer = await buildBuyerOffer(buyerW, { ...offerParams(), processDesign: pinned, specs: FOLD_SPECS });
        expect(offer.buyerSig).toBeDefined();
        expect(offer.agreement.provenance?.processDesignHash).toBe(processDesignHashOf(pinned.processDesign));
        expect(offer.commitment.checkoutHash).toBe(computeCheckoutHash(offer.agreement));
    });
});

describe("the designer's values — never changed by a buyer or a seller", () => {
    // The ruling: a design fill (`block.design.fills`) the designer set is the
    // designer's value; the sign gate refuses an agreement whose clause
    // carries another, wherever the override came from.
    const DESIGN_SPECS = specSourceFromFixtures(["figaro-commerce", "figaro-consent", "figaro-applicable-law", "figaro-property-transfer"]);
    const FORGED = [{ documentHash: `0x${"ee".repeat(32)}`, documentVersion: "1.0.0", documentTitle: "Terms of Service" }];
    // DESIGNER_EVENTS is the designer's value of a PROCESS-DESIGN-SCOPED clause
    // with a design fill; FORUM is the buyer's fill, at checkout, of the forum
    // clause the designer composed with no values — once for the whole process.
    const FORUM = { applicableLaw: "England-Wales", forum: "LCIA-arbitration" };
    const designed = hydrateAuthored({
        processDesignClauses: {
            [keyOf("figaro-property-transfer")]: { anticipatedEvents: DESIGNER_EVENTS },
            [keyOf("figaro-applicable-law")]: {},
        },
        agreements: [{
            id: "agreement-0",
            clauses: {
                [keyOf("figaro-commerce")]: {},
                [keyOf("figaro-consent")]: { documents: DESIGNER_DOCUMENTS },
            },
            follows: [],
        }],
    });
    const params = (extra: Record<string, Record<string, unknown>>) => ({
        ...offerParams(), processDesign: designed, specs: DESIGN_SPECS,
        overrides: { ...overrides, [keyOf("figaro-applicable-law")]: FORUM, ...extra },
    });

    it("signs an offer that keeps every designer value", async () => {
        const offer = await buildBuyerOffer(buyerW, params({}));
        expect(offer.buyerSig).toBeDefined();
    });

    it("refuses an override that replaces an agreement-scoped designer value", async () => {
        await expect(buildBuyerOffer(buyerW, params({ [keyOf("figaro-consent")]: { documents: FORGED } })))
            .rejects.toThrow(/figaro-consent documents: .*designer/);
    });

    it("refuses an override that replaces a process-design-scoped designer value", async () => {
        await expect(buildBuyerOffer(buyerW, params({ [keyOf("figaro-property-transfer")]: { anticipatedEvents: ["Another event"] } })))
            .rejects.toThrow(/figaro-property-transfer anticipatedEvents: .*designer/);
    });

    it("refuses such an override in a chain of orders too, never signing the designer's value in silence", async () => {
        const chain = (extra: Record<string, Record<string, unknown>>) => {
            const { overrides: filled, seller, payment, ...rest } = params(extra);
            return buildChainOffers(buyerW, { ...rest, nodes: [{ nodeId: "agreement-0", seller, payment, overrides: filled }] });
        };
        expect(await chain({})).toHaveLength(1);
        await expect(chain({ [keyOf("figaro-consent")]: { documents: FORGED } })).rejects.toThrow(/figaro-consent documents: .*designer/);
    });

    it("the seller refuses an offer whose designer value a buyer changed, and one whose design it cannot read", async () => {
        // A buyer that skips its own gate still reaches the seller's.
        const forged = await forgeBuyerOffer(buyerW, params({ [keyOf("figaro-consent")]: { documents: FORGED } }));
        expect((await validateOffer(forged, SELLER.address, undefined, DESIGN_SPECS, designed, profileBinding(designed))).reason).toMatch(/figaro-consent documents: .*designer/);
        const clean = await buildBuyerOffer(buyerW, params({}));
        expect((await validateOffer(clean, SELLER.address, undefined, DESIGN_SPECS, designed, profileBinding(designed))).ok).toBe(true);
        expect((await validateOffer(clean, SELLER.address, undefined, DESIGN_SPECS, null, profileBinding(designed))).reason).toMatch(/was not read/);
        await expect(counterSignOffer(sellerW, forged, CTX, DESIGN_SPECS, () => true, policy, designed, profileBinding(designed)))
            .rejects.toThrow(/designer/);
    });

    it("the seller refuses an offer missing a clause of the registered agreement it names, before any signature", async () => {
        const clean = await buildBuyerOffer(buyerW, params({}));
        const agreement = { ...clean.agreement, clauses: clean.agreement.clauses.filter((s) => s.clause !== keyOf("figaro-consent")) };
        const commitment = { ...clean.commitment, checkoutHash: computeCheckoutHash(agreement) };
        const short: CommitmentPayload = { commitment, agreement, buyerSig: await signCommitment(buyerW, commitment) };
        const processDesignHash = processDesignHashOf(designed.processDesign);
        const named = new RegExp(`figaro-consent clause: the order does not carry this clause, which process design ${deriveProcessDesignSlug(processDesignHash)} \\(${processDesignHash}\\) composes`);
        expect((await validateOffer(short, SELLER.address, undefined, DESIGN_SPECS, designed, profileBinding(designed))).reason).toMatch(named);
        await expect(counterSignOffer(sellerW, short, CTX, DESIGN_SPECS, () => true, policy, designed, profileBinding(designed)))
            .rejects.toThrow(named);
    });

    it("the buyer fills the forum clause the designer composed with no values, and the offer carries the buyer's choice", async () => {
        const offer = await buildBuyerOffer(buyerW, params({}));
        expect(offer.agreement.clauses.find((s) => s.clause === keyOf("figaro-applicable-law"))?.data).toEqual(FORUM);
        const other = { applicableLaw: "US-NY", forum: "JAMS-arbitration" };
        const chosen = await buildBuyerOffer(buyerW, params({ [keyOf("figaro-applicable-law")]: other }));
        expect(chosen.agreement.clauses.find((s) => s.clause === keyOf("figaro-applicable-law"))?.data).toEqual(other);
        // A forum clause left empty is not an offer: the field is required once composed.
        await expect(buildBuyerOffer(buyerW, params({ [keyOf("figaro-applicable-law")]: {} })))
            .rejects.toThrow(/figaro-applicable-law \$\.forum/);
    });
});

describe("the seller's bound process designs — the offer leg refuses an order under a process design the seller has not bound", () => {
    // A structurally different process design (its own clause selection), so its
    // process design hash differs from the one the orders instantiate.
    const elsewhere = hydrateAuthored({
        agreements: [{ id: "agreement-0", clauses: { [keyOf("figaro-modalities")]: {} }, follows: [] }],
    });
    const offeredHash = processDesignHashOf(processDesign.processDesign);
    const pub = pubAt(CHAIN_NOW);

    it("validateOffer passes an offer under a bound process design and refuses one under a process design the seller has not bound, by slug and full hash", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams());
        expect((await validateOffer(offer, SELLER.address, undefined, undefined, null, BOUND)).ok).toBe(true);
        const refused = await validateOffer(offer, SELLER.address, undefined, undefined, null, profileBinding(elsewhere));
        expect(refused.ok).toBe(false);
        expect(refused.reason).toContain(deriveProcessDesignSlug(offeredHash));
        expect(refused.reason).toContain(offeredHash);
    });

    it("counterSignOffer signs under a bound process design and THROWS under one it has not bound, before any signature", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams());
        expect((await counterSignOffer(sellerW, offer, CTX, SPECS, () => true, policy, processDesign, BOUND))?.sellerSig).toBeDefined();
        await expect(counterSignOffer(sellerW, offer, CTX, SPECS, () => true, policy, processDesign, profileBinding(elsewhere)))
            .rejects.toThrow(new RegExp(`has not bound process design ${deriveProcessDesignSlug(offeredHash)} \\(${offeredHash}\\)`));
    });

    it("counterSignOffer refuses an offer whose agreement carries no provenance leaf", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams());
        const { provenance: _dropped, ...bare } = offer.agreement;
        const unprovenanced: CommitmentPayload = {
            ...offer, agreement: bare, commitment: { ...offer.commitment, checkoutHash: computeCheckoutHash(bare) },
        };
        await expect(counterSignOffer(sellerW, unprovenanced, CTX, SPECS, () => true, policy, processDesign, BOUND))
            .rejects.toThrow(/names no process design/);
    });

    it("validateOffer refuses, and does not throw, an agreement whose provenance is null", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams());
        const nulled = { ...offer, agreement: { ...offer.agreement, provenance: null } } as unknown as CommitmentPayload;
        const check = await validateOffer(nulled, SELLER.address, undefined, undefined, null, BOUND);
        expect(check.ok).toBe(false);
        expect(check.reason).toMatch(/^agreement cannot be hashed/);
    });

    it("counterSignOffer refuses when the seller's profile cannot be read, or no reader is given", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams());
        await expect(counterSignOffer(sellerW, offer, CTX, SPECS, () => true, policy, processDesign, async () => { throw new Error("gateway down"); }))
            .rejects.toThrow(/could not be read/);
        await expect(counterSignOffer(sellerW, offer, CTX, SPECS, () => true, policy, processDesign))
            .rejects.toThrow(/no member-profile reader/);
    });

    it("makeSellerOfferHandler reads the seller's own profile through readProfile — without it every offer is refused", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams());
        const reads: string[] = [];
        const handler = makeSellerOfferHandler(sellerW, pub, addresses, {
            accept: () => true, policy, approveBond: false, specs: SPECS, readDesign: async () => processDesign,
            readProfile: async (member) => { reads.push(member); return BOUND(member); },
        });
        expect((await handler(offer))?.sellerSig).toBeDefined();
        expect(reads).toEqual([SELLER.address]);
        const bare = makeSellerOfferHandler(sellerW, pub, addresses, { accept: () => true, policy, approveBond: false, specs: SPECS, readDesign: async () => processDesign });
        await expect(bare(offer)).rejects.toThrow(/no member-profile reader/);
        // @ts-expect-error -- a JavaScript caller can omit the required specs; the handler refuses at runtime.
        const specless = makeSellerOfferHandler(sellerW, pub, addresses, { accept: () => true, policy, approveBond: false, readProfile: BOUND });
        await expect(specless(offer)).rejects.toThrow(/refusing to sign without the clause specs/);
        const notBinding = makeSellerOfferHandler(sellerW, pub, addresses, {
            accept: () => true, policy, approveBond: false, specs: SPECS, readDesign: async () => processDesign, readProfile: profileBinding(elsewhere),
        });
        await expect(notBinding(offer)).rejects.toThrow(/has not bound process design/);
    });
});

describe("checkPayloadTerms — the one term check the offer leg and the race draft leg share", () => {
    it("passes a clean payload and names the payload's noun in the refusal of a different seller", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams());
        expect((await checkPayloadTerms("offer", "whole", offer, SELLER.address, undefined, undefined, null, BOUND)).ok).toBe(true);
        const other = await checkPayloadTerms("offer", "whole", offer, BUYER.address, undefined, undefined, null, BOUND);
        expect(other).toEqual({ ok: false, reason: "offer names a different seller" });
        const draftSide = await checkPayloadTerms("draft", "whole", offer, BUYER.address, undefined, undefined, null, BOUND);
        expect(draftSide).toEqual({ ok: false, reason: "draft names a different seller" });
    });

    it("refuses an agreement that does not hash to the committed checkoutHash, and an offer whose binding no reader can check", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams());
        const hashCheck = await checkPayloadTerms("offer", "whole", reworded(offer), SELLER.address, undefined, undefined, null, BOUND);
        expect(hashCheck.ok).toBe(false);
        expect(hashCheck.reason).toMatch(/agreement does not hash to the committed checkoutHash/);
        // No profile reader: whether the seller bound the design cannot be
        // read, so the offer is refused. A profile that binds another design
        // is refused in the suite on the seller's bound process designs above.
        const unread = await checkPayloadTerms("offer", "whole", offer, SELLER.address, undefined, undefined, null, undefined);
        expect(unread.ok).toBe(false);
        expect(unread.reason).toMatch(/no member-profile reader is given/);
    });

    it("applies the operator's economic floor when a policy is given", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams());
        expect((await checkPayloadTerms("offer", "whole", offer, SELLER.address, TIGHT, undefined, null, BOUND)).ok).toBe(false);
        expect((await checkPayloadTerms("offer", "whole", offer, SELLER.address, policy, undefined, null, BOUND)).ok).toBe(true);
    });
});

/** A wallet client that holds no account. */
const noAccount = createWalletClient({ transport: http("http://localhost:0") });

describe("a buyer's wallet with no account", () => {
    it("is refused by the builder it was handed to, which names itself", async () => {
        await expect(buildBuyerOffer(noAccount, offerParams())).rejects.toThrow("buildBuyerOffer: wallet has no account");
        await expect(buildChainOffers(noAccount, { ...offerParams(), nodes: [] })).rejects.toThrow("buildChainOffers: wallet has no account");
    });
});

describe("readOfferDesign — the design an offer names, or null", () => {
    it("asks the operator's reader for the design the offer names, and never for an offer that names none", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams());
        const readDesign = vi.fn(async () => processDesign);
        expect(await readOfferDesign(offer, readDesign)).toBe(processDesign);
        expect(readDesign.mock.calls).toEqual([[offer.agreement.provenance]]);
        const { provenance: _dropped, ...bare } = offer.agreement;
        expect(await readOfferDesign({ ...offer, agreement: bare }, readDesign)).toBeNull();
        expect(readDesign).toHaveBeenCalledTimes(1);
    });

    it("answers null when the operator's reader fails", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams());
        expect(await readOfferDesign(offer, async () => { throw new Error("gateway down"); })).toBeNull();
    });
});

describe("signCommitmentAs — the one signature over a commitment the seller legs share", () => {
    it("signs the commitment under the wallet's account, and refuses a wallet with no account", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams());
        const sig = await signCommitmentAs(sellerW, CTX, offer.commitment, "test");
        const direct = await sellerW.signTypedData({
            account: SELLER, domain: buildDomain(CHAIN_ID, CORE), types: COMMITMENT_TYPES, primaryType: "Commitment", message: offer.commitment,
        });
        expect(sig).toBe(direct);
        await expect(signCommitmentAs(noAccount, CTX, offer.commitment, "test")).rejects.toThrow(/test: wallet has no account/);
    });

    it("hands the wallet the typed fields alone, never an extra key a counterparty's payload carried", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams());
        const signTypedData = vi.fn(sellerW.signTypedData);
        const wallet = { account: SELLER, signTypedData } as unknown as typeof sellerW;
        const sig = await signCommitmentAs(wallet, CTX, { ...offer.commitment, note: "click yes" } as typeof offer.commitment, "test");
        expect(Object.keys(signTypedData.mock.calls[0][0].message).sort()).toEqual(COMMITMENT_TYPES.Commitment.map((f) => f.name).sort());
        expect(sig).toBe(await signCommitmentAs(sellerW, CTX, offer.commitment, "test"));
    });
});

describe("countersignUnderFloors — the two opt-in floors, then the seller's signature, shared by the seller legs", () => {
    it("declines with no policy, outside the policy, with no accept, or when accept says no; signs only when all three agree", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams());
        const yes = () => true;
        const go = (pol: OfferPolicy | undefined, accept: ((p: CommitmentPayload) => boolean) | undefined) =>
            countersignUnderFloors(sellerW, offer, CTX, pol, accept, "test");
        expect(await go(undefined, yes)).toBeNull();
        expect(await go(TIGHT, yes)).toBeNull();
        expect(await go(policy, undefined)).toBeNull();
        expect(await go(policy, () => false)).toBeNull();
        const signed = await go(policy, yes);
        expect(signed?.sellerSig).toBe(await signCommitmentAs(sellerW, CTX, offer.commitment, "test"));
        expect(signed?.commitment).toEqual(offer.commitment);
    });
});

describe("checkSellerSignature — recovery of a seller signature to the named seller", () => {
    it("passes the seller's own signature and refuses another wallet's", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams());
        const sig = await signCommitmentAs(sellerW, CTX, offer.commitment, "test");
        expect(await checkSellerSignature(offer.commitment, sig, SELLER.address, CTX)).toEqual({ ok: true });
        const wrong = await checkSellerSignature(offer.commitment, sig, BUYER.address, CTX);
        expect(wrong).toEqual({ ok: false, reason: "seller signature does not recover to the drafted candidate" });
    });
});

describe("gateSeller — the head the seller legs share: the wallet's account, then the term check, or a throw", () => {
    it("returns the wallet's address when the check passes, names the caller and the thing refused when it fails, and refuses a wallet with no account", async () => {
        expect(await gateSeller(sellerW, "who", "the thing", async () => ({ ok: true }))).toBe(SELLER.address);
        await expect(gateSeller(sellerW, "who", "the thing", async () => ({ ok: false, reason: "why" })))
            .rejects.toThrow("who: refusing the thing — why");
        await expect(gateSeller(noAccount, "who", "the thing", async () => ({ ok: true }))).rejects.toThrow("who: wallet has no account");
    });
});

describe("the seller's deadline cap — the latest deadline it will counter-sign, one field of its offer policy", () => {
    // The offers above carry `DEADLINE`.

    // The cap bounds the bond a counter-signature locks: twice the running
    // total. Each amount is held to it alone, at the cap and one past it.
    it.each([
        ["a payment and a running total at the cap", 10_000n, 10_000n, true],
        ["a payment of 1 with a running total one past the cap", 1n, 10_001n, false],
        ["a running total at the cap, joined by a payment of 1", 1n, 10_000n, true],
        ["a payment one past the cap with a running total of 1", 10_001n, 1n, false],
        ["a payment at the cap with a running total of 1", 10_000n, 1n, true],
    ])("checkOfferPolicy on %s", (_name, payment, runningTotal, ok) => {
        const c = { token: TOKEN, processId: `0x${"9a".repeat(32)}`, payment, runningTotal } as Parameters<typeof checkOfferPolicy>[0];
        const check = checkOfferPolicy(c, SUB_ORDER_POLICY);
        expect(check).toEqual(ok ? { ok: true } : { ok: false, reason: `offer magnitude (payment ${payment}, runningTotal ${runningTotal}) exceeds the policy cap 10000` });
    });

    it("checkOfferPolicy refuses, under requireRootShape, a new process whose running total is not its payment, and an order joining a process", () => {
        const zero = word(0);
        const of = (processId: string, payment: bigint, runningTotal: bigint) =>
            checkOfferPolicy({ token: TOKEN, processId, payment, runningTotal } as Parameters<typeof checkOfferPolicy>[0], policy);
        expect(of(zero, 1000n, 1000n)).toEqual({ ok: true });
        expect(of(zero, 1000n, 1001n).reason).toMatch(/not a well-formed root order/);
        expect(of(`0x${"9a".repeat(32)}`, 1000n, 1000n).reason).toMatch(/not a well-formed root order/);
    });

    it("checkDeadlineCap under a cap of 0 passes a deadline at the chain's now and refuses any later one", () => {
        const c = { commitDeadline: DEADLINE } as Parameters<typeof checkDeadlineCap>[0];
        const none: OfferPolicy = { ...policy, maxDeadlineSeconds: 0n };
        expect(checkDeadlineCap(c, none, DEADLINE)).toEqual({ ok: true });
        expect(checkDeadlineCap(c, none, DEADLINE - 1n).ok).toBe(false);
    });

    it("checkDeadlineCap passes a deadline at most maxDeadlineSeconds past the chain's now, and refuses one past it", () => {
        const c = { commitDeadline: DEADLINE } as Parameters<typeof checkDeadlineCap>[0];
        expect(checkDeadlineCap(c, CAPPED, DEADLINE - 600n)).toEqual({ ok: true });
        const over = checkDeadlineCap(c, CAPPED, DEADLINE - 601n);
        expect(over.ok).toBe(false);
        expect(over.reason).toMatch(/deadline .* exceeds the policy's 600-second cap/);
    });

    it("an omitted cap applies DEFAULT_MAX_DEADLINE_SECONDS, which clears the buyer's default one-hour deadline", () => {
        const c = { commitDeadline: DEADLINE } as Parameters<typeof checkDeadlineCap>[0];
        expect(DEFAULT_MAX_DEADLINE_SECONDS).toBeGreaterThanOrEqual(3600n);
        expect(checkDeadlineCap(c, policy, DEADLINE - DEFAULT_MAX_DEADLINE_SECONDS).ok).toBe(true);
        expect(checkDeadlineCap(c, policy, DEADLINE - DEFAULT_MAX_DEADLINE_SECONDS - 1n).ok).toBe(false);
    });

    it("refuses when no chain time is given: the deadline has nothing to be bounded against", () => {
        const c = { commitDeadline: DEADLINE } as Parameters<typeof checkDeadlineCap>[0];
        expect(checkDeadlineCap(c, policy, undefined).reason).toMatch(/no chain time/);
    });

    it("counterSignOffer declines (null) a deadline past the cap, signs one within it, and declines with no chainNow", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams());
        const at = (chainNow?: bigint) => counterSignOffer(sellerW, offer, { chainId: CHAIN_ID, core: CORE, chainNow }, SPECS, () => true, CAPPED, processDesign, BOUND);
        expect(await at(DEADLINE - 601n)).toBeNull();
        expect((await at(DEADLINE - 600n))?.sellerSig).toBeDefined();
        expect(await at(undefined)).toBeNull();
    });

    /** The design, hand-built with a clause key at both levels, as no
     *  hydration would return it. */
    const twice = { ...processDesign, processDesign: { ...processDesign.processDesign, processDesignClauses: { [keyOf("figaro-commerce")]: {} } } };

    it("buildBuyerOffer refuses a hand-built design with a clause key at two levels", async () => {
        await expect(buildBuyerOffer(buyerW, { ...offerParams(), processDesign: twice }))
            .rejects.toThrow(/a clause key stands at one level only/);
    });

    it("makeSellerOfferHandler refuses a design its readDesign built with a clause key at two levels", async () => {
        // No SDK builder instantiates `twice`: the offer is over the design as it
        // was, and the reader hands back the two-level one.
        const offer = await forgeBuyerOffer(buyerW, offerParams());
        const handler = makeSellerOfferHandler(sellerW, pubAt(DEADLINE - 600n), addresses, { accept: () => true, policy, approveBond: false, specs: SPECS, readDesign: async () => twice, readProfile: profileBinding(processDesign, twice) });
        await expect(handler(offer)).rejects.toThrow(/a clause key stands at one level only/);
    });

    it("makeSellerOfferHandler bounds the deadline by the chain's own clock, read at each offer", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams());
        const opts = { accept: () => true, policy: CAPPED, approveBond: false, specs: SPECS, readDesign: async () => processDesign, readProfile: BOUND };
        expect(await makeSellerOfferHandler(sellerW, pubAt(DEADLINE - 601n), addresses, opts)(offer)).toBeNull();
        expect((await makeSellerOfferHandler(sellerW, pubAt(DEADLINE - 600n), addresses, opts)(offer))?.sellerSig).toBeDefined();
    });
});
