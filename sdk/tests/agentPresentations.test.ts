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
import { createWalletClient, http, type Hex, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { buildBuyerOffer, makeSellerOfferHandler, originateProcess, type OfferPolicy } from "../src/agent/originate.js";
import { InProcessChannel } from "../src/agent/coordination.js";
import {
    checkAgreementPresentations,
    makePresentationAttachments,
    registerPresentationVerifier,
    type AgreementPresentationOutcome,
    type PresentationMaker,
} from "../src/index.js";
import { encodePresentationRequest, type PresentationRequestV1 } from "../src/clauses/index.js";
import type { Address } from "../src/types.js";
import { keyOf, specSourceFromFixtures } from "./specFixtures.js";
import { hydrateAuthored, profileBinding } from "./hydrate.js";

const STAND_IN = "test-stand-in-agent-presentation-v1";
registerPresentationVerifier(STAND_IN, async ({ presentation, challenge, audience }) => {
    const p = presentation.presentation as { challenge: string; audience: string };
    if (p.challenge !== challenge || p.audience !== audience) throw new Error("the presentation was made for another order");
    return { kind: "shown", issuer: "issuer-a", disclosed: { licensed: true } };
});

const SPECS = specSourceFromFixtures(["figaro-commerce", "figaro-credential-proof"]);
const BUYER = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
const SELLER = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const CURRENCY = "0xcccccccccccccccccccccccccccccccccccccccc" as Address;
const CORE = "0x000000000000000000000000000000000000c0de" as Address;
const CHAIN = 31337;
const CHAIN_NOW = 1_900_000_000n - 3600n;
const buyerW = createWalletClient({ account: BUYER, transport: http("http://localhost:0") });
const sellerW = createWalletClient({ account: SELLER, transport: http("http://localhost:0") });
// The handler and the buyer's loop read only the chain id and the chain's
// clock here; the bond approval is off and no test reaches a commit.
const pub = { getChainId: async () => CHAIN, getBlock: async () => ({ timestamp: CHAIN_NOW }) } as unknown as PublicClient;
const addresses = { core: CORE } as Parameters<typeof makeSellerOfferHandler>[2];
const policy: OfferPolicy = { requireRootShape: true, currencyAllowlist: [CURRENCY], maxValue: 10_000n };
const fetchJson = async () => null;

function designFor(holder: PresentationRequestV1["holder"]) {
    const request = encodePresentationRequest({ holder, standard: STAND_IN, query: { claim: "licensed" }, issuers: ["issuer-a"] });
    return hydrateAuthored({
        agreements: [{ id: "agreement-0", follows: [], clauses: { [keyOf("figaro-commerce")]: {}, [keyOf("figaro-credential-proof")]: { presentationRequest: request } } }],
    });
}
const overrides = { [keyOf("figaro-commerce")]: { lineItems: [{ itemId: "x", name: "Item", quantity: 1, unitPrice: "1000" }] } };
const offerParams = (assembly: ReturnType<typeof designFor>, salt: bigint) => ({
    assembly, seller: SELLER.address, currency: CURRENCY, payment: 1000n, chainId: CHAIN, core: CORE, deadline: 1_900_000_000n, overrides, specs: SPECS, salt,
});
const wallet: PresentationMaker = async ({ challenge, audience }) => ({ standard: STAND_IN, presentation: { challenge, audience } });

/** A seller handler whose rule signs only when every presentation the buyer
 *  holds verifies against the request; it records what it was shown. */
function sellerHandler(assembly: ReturnType<typeof designFor>, seen: (readonly AgreementPresentationOutcome[])[], present?: PresentationMaker) {
    return makeSellerOfferHandler(sellerW, pub, addresses, {
        policy, approveBond: false, specs: SPECS, readDesign: async () => assembly, readProfile: profileBinding(assembly),
        presentations: { fetchJson, ...(present && { present }) },
        accept: (_offer, presented) => {
            seen.push(presented);
            return presented.every((o) => o.outcome.kind === "verifies-against-request");
        },
    });
}

describe("a buyer that holds the credential: the seller's agent checks the presentation before it counter-signs", () => {
    const assembly = designFor("buyer");

    it("a presentation made for this order is shown as verifying, and the seller's rule signs", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams(assembly, 7n));
        const presentations = await makePresentationAttachments({
            commitment: offer.commitment, agreement: offer.agreement, specs: SPECS, chainId: CHAIN, contract: CORE, role: "buyer", present: wallet,
        });
        const channel = new InProcessChannel();
        const seen: (readonly AgreementPresentationOutcome[])[] = [];
        channel.register(SELLER.address, sellerHandler(assembly, seen));
        const reply = await channel.sendOffer(SELLER.address, { ...offer, presentations });
        expect(reply?.sellerSig).toBeDefined();
        expect(seen[0]!.map((o) => [o.holder, o.outcome.kind])).toEqual([["buyer", "verifies-against-request"]]);
    });

    it("a presentation replayed from another order is shown as not verifying, and the seller's rule declines", async () => {
        const earlier = await buildBuyerOffer(buyerW, offerParams(assembly, 7n));
        const replayed = await makePresentationAttachments({
            commitment: earlier.commitment, agreement: earlier.agreement, specs: SPECS, chainId: CHAIN, contract: CORE, role: "buyer", present: wallet,
        });
        const offer = await buildBuyerOffer(buyerW, offerParams(assembly, 8n));
        const channel = new InProcessChannel();
        const seen: (readonly AgreementPresentationOutcome[])[] = [];
        channel.register(SELLER.address, sellerHandler(assembly, seen));
        expect(await channel.sendOffer(SELLER.address, { ...offer, presentations: replayed })).toBeNull();
        expect(seen[0]!.map((o) => o.outcome.kind)).toEqual(["does-not-verify"]);
    });

    it("an offer that carries no presentation is shown as unchecked, never as verifying", async () => {
        const offer = await buildBuyerOffer(buyerW, offerParams(assembly, 9n));
        const channel = new InProcessChannel();
        const seen: (readonly AgreementPresentationOutcome[])[] = [];
        channel.register(SELLER.address, sellerHandler(assembly, seen));
        expect(await channel.sendOffer(SELLER.address, offer)).toBeNull();
        expect(seen[0]!.map((o) => o.outcome.kind)).toEqual(["unchecked"]);
    });
});

describe("a seller that holds the credential: its agent attaches the presentation to its counter-signature", () => {
    const assembly = designFor("seller");

    it("the reply carries a presentation that verifies for the signed struct, and for no other", async () => {
        const channel = new InProcessChannel();
        channel.register(SELLER.address, sellerHandler(assembly, [], wallet));
        const offer = await buildBuyerOffer(buyerW, offerParams(assembly, 11n));
        const reply = await channel.sendOffer(SELLER.address, offer);
        expect(reply?.sellerSig).toBeDefined();
        const ctx = { agreement: offer.agreement, specs: SPECS, chainId: CHAIN, contract: CORE, attachments: reply!.presentations, fetchJson, holder: "seller" as const };
        expect((await checkAgreementPresentations({ ...ctx, commitment: offer.commitment })).map((o) => o.outcome.kind)).toEqual(["verifies-against-request"]);
        const other = { ...offer.commitment, salt: offer.commitment.salt + 1n };
        expect((await checkAgreementPresentations({ ...ctx, commitment: other })).map((o) => o.outcome.kind)).toEqual(["does-not-verify"]);
    });

    it("the buyer's loop applies its own rule to the seller's presentation before it approves or commits", async () => {
        const forged: PresentationMaker = async ({ audience }) => ({ standard: STAND_IN, presentation: { challenge: `0x${"00".repeat(32)}` as Hex, audience } });
        const channel = new InProcessChannel();
        channel.register(SELLER.address, sellerHandler(assembly, [], forged));
        const seen: (readonly AgreementPresentationOutcome[])[] = [];
        const result = await originateProcess(buyerW, pub, { core: CORE } as Parameters<typeof originateProcess>[2], {
            ...offerParams(assembly, 12n), channel,
            presentations: { fetchJson, accept: (presented) => { seen.push(presented); return presented.every((o) => o.outcome.kind === "verifies-against-request"); } },
        });
        expect(result).toBeNull();
        expect(seen[0]!.map((o) => o.outcome.kind)).toEqual(["does-not-verify"]);
    });
});
