/**
 * Two agents in one process over `InProcessChannel`: the presentation the
 * agreement asks for is made by its holder for the signed struct, carried
 * beside the commitment, and checked by the counterparty's tool before it
 * acts. The counterparty's own rule decides; the tool only shows. The
 * verifier is a stand-in registered by this test alone, under a standard name
 * no other file uses: it reads a presentation that states the challenge and
 * audience it was made for, and refuses any other.
 */
import { describe, expect, it } from "vitest";
import type { PublicClient } from "viem";
import { buildBuyerOffer, makeSellerOfferHandler, originateProcess } from "../src/agent/originate.js";
import { InProcessChannel, type CommitmentPayload } from "../src/agent/coordination.js";
import {
    checkAgreementPresentations,
    makePresentationAttachments,
    type AgreementPresentationOutcome,
    type PresentationMaker,
} from "../src/index.js";
import { encodePresentationRequest, type PresentationRequestV1 } from "../src/clauses/index.js";
import { keyOf, specSourceFromFixtures } from "./specFixtures.js";
import { hydrateAuthored, profileBinding } from "./hydrate.js";
import { CHAIN_NOW, POLICY as policy, SELLER, buyerW, itemLine, offerOver, sellerW } from "./offerHandshake.js";
import { CORE, CHAIN_ID } from "./parties.js";
import { registerStandInVerifier, standInClaims } from "./presentationStandIn.js";
import { word } from "./hex.js";

const STAND_IN = "test-stand-in-agent-presentation-v1";
registerStandInVerifier(STAND_IN);

const SPECS = specSourceFromFixtures(["figaro-commerce", "figaro-credential-proof"]);
// The handler and the buyer's loop read only the chain id and the chain's
// clock here; the bond approval is off and no test reaches a commit.
const pub = { getChainId: async () => CHAIN_ID, getBlock: async () => ({ timestamp: CHAIN_NOW }) } as unknown as PublicClient;
const addresses = { core: CORE } as Parameters<typeof makeSellerOfferHandler>[2];
const fetchJson = async () => null;

function designFor(holder: PresentationRequestV1["holder"]) {
    const request = encodePresentationRequest({ holder, standard: STAND_IN, query: { claim: "licensed" }, issuers: ["issuer-a"] });
    return hydrateAuthored({
        agreements: [{ id: "agreement-0", follows: [], clauses: { [keyOf("figaro-commerce")]: {}, [keyOf("figaro-credential-proof")]: { presentationRequest: request } } }],
    });
}
const overrides = { [keyOf("figaro-commerce")]: itemLine(1000n) };
const offerParams = (processDesign: ReturnType<typeof designFor>, salt: bigint) => ({ ...offerOver(processDesign, overrides, SPECS), salt });
const wallet: PresentationMaker = async ({ challenge, audience }) => ({ standard: STAND_IN, presentation: standInClaims(challenge, audience) });
/** The presentations the buyer's wallet makes for `offer`. */
const presentedFor = (offer: CommitmentPayload) => makePresentationAttachments({
    commitment: offer.commitment, agreement: offer.agreement, specs: SPECS, chainId: CHAIN_ID, contract: CORE, role: "buyer", present: wallet,
});
type Presented = readonly AgreementPresentationOutcome[];
const allVerify = (presented: Presented) => presented.every((o) => o.outcome.kind === "verifies-against-request");

/** A channel to a seller whose rule signs only when every presentation the buyer
 *  holds verifies against the request, and what that rule was shown. */
function sellerOnChannel(processDesign: ReturnType<typeof designFor>, present?: PresentationMaker) {
    const seen: Presented[] = [];
    const channel = new InProcessChannel();
    channel.register(SELLER.address, makeSellerOfferHandler(sellerW, pub, addresses, {
        policy, approveBond: false, specs: SPECS, readDesign: async () => processDesign, readProfile: profileBinding(processDesign),
        presentations: { fetchJson, ...(present && { present }) },
        accept: (_offer, presented) => {
            seen.push(presented);
            return allVerify(presented);
        },
    }));
    return { channel, seen };
}

describe("a buyer that holds the credential: the seller's agent checks the presentation before it counter-signs", () => {
    const processDesign = designFor("buyer");

    it("a presentation made for this order is shown as verifying, and the seller's rule signs", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams(processDesign, 7n));
        const presentations = await presentedFor(offer);
        const { channel, seen } = sellerOnChannel(processDesign);
        const reply = await channel.sendOffer(SELLER.address, { ...offer, presentations });
        expect(reply?.sellerSig).toBeDefined();
        expect(seen[0]!.map((o) => [o.holder, o.outcome.kind])).toEqual([["buyer", "verifies-against-request"]]);
    });

    it("a presentation replayed from another order is shown as not verifying, and the seller's rule declines", async () => {
        const earlier = await buildBuyerOffer(buyerW, offerParams(processDesign, 7n));
        const replayed = await presentedFor(earlier);
        const offer = await buildBuyerOffer(buyerW, offerParams(processDesign, 8n));
        const { channel, seen } = sellerOnChannel(processDesign);
        expect(await channel.sendOffer(SELLER.address, { ...offer, presentations: replayed })).toBeNull();
        expect(seen[0]!.map((o) => o.outcome.kind)).toEqual(["does-not-verify"]);
    });

    it("an offer that carries no presentation is shown as unchecked, never as verifying", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams(processDesign, 9n));
        const { channel, seen } = sellerOnChannel(processDesign);
        expect(await channel.sendOffer(SELLER.address, offer)).toBeNull();
        expect(seen[0]!.map((o) => o.outcome.kind)).toEqual(["unchecked"]);
    });
});

describe("a seller that holds the credential: its agent attaches the presentation to its counter-signature", () => {
    const processDesign = designFor("seller");

    it("the reply carries a presentation that verifies for the signed struct, and for no other", async () => {
        const { channel } = sellerOnChannel(processDesign, wallet);
        const offer = await buildBuyerOffer(buyerW, offerParams(processDesign, 11n));
        const reply = await channel.sendOffer(SELLER.address, offer);
        expect(reply?.sellerSig).toBeDefined();
        const ctx = { agreement: offer.agreement, specs: SPECS, chainId: CHAIN_ID, contract: CORE, attachments: reply!.presentations, fetchJson, holder: "seller" as const };
        expect((await checkAgreementPresentations({ ...ctx, commitment: offer.commitment })).map((o) => o.outcome.kind)).toEqual(["verifies-against-request"]);
        const other = { ...offer.commitment, salt: offer.commitment.salt + 1n };
        expect((await checkAgreementPresentations({ ...ctx, commitment: other })).map((o) => o.outcome.kind)).toEqual(["does-not-verify"]);
    });

    it("the buyer's loop applies its own rule to the seller's presentation before it approves or commits", async () => {
        const forged: PresentationMaker = async ({ audience }) => ({ standard: STAND_IN, presentation: standInClaims(word(0), audience) });
        const { channel } = sellerOnChannel(processDesign, forged);
        const seen: Presented[] = [];
        const result = await originateProcess(buyerW, pub, { core: CORE } as Parameters<typeof originateProcess>[2], {
            ...offerParams(processDesign, 12n), channel,
            presentations: { fetchJson, accept: (presented) => { seen.push(presented); return allVerify(presented); } },
        });
        expect(result).toBeNull();
        expect(seen[0]!.map((o) => o.outcome.kind)).toEqual(["does-not-verify"]);
    });
});
