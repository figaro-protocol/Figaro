import { describe, it, expect } from "vitest";
import type { PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
    buildChainOffers, originateChain, counterSignOffer, buildBuyerOffer, originateProcess,
    type ChainNodeSpec, } from "../src/agent/originate.js";
import { InProcessChannel, type CommitmentPayload } from "../src/agent/coordination.js";
import { keyOf, specSourceFromFixtures } from "./specFixtures.js";
import { computeCommitmentProcessId, computeOrderHash, ZERO_PROCESS_ID } from "../src/commitments.js";
import { hydrateAuthored, profileBinding } from "./hydrate.js";
import { ANVIL_KEYS } from "../../test/fixtures/anvilAccounts.js";
import { BUYER, CTX, DEADLINE, SUB_ORDER_POLICY as policy, buyerW, signCommitment, walletOf as w } from "./offerHandshake.js";
import { CORE, TOKEN, CHAIN_ID, BAD_TOKEN } from "./parties.js";

const S0 = privateKeyToAccount(ANVIL_KEYS[1]);
const S1 = privateKeyToAccount(ANVIL_KEYS[2]);
const S2 = privateKeyToAccount(ANVIL_KEYS[3]);
// A 3-order value-added chain: root (agreement-0) + two subs under it (like the seed chain).
const processDesign = hydrateAuthored({
    agreements: [
        { id: "agreement-0", clauses: { [keyOf("figaro-commerce")]: {} }, follows: [] },
        { id: "agreement-1", clauses: { [keyOf("figaro-courier-process")]: {} }, follows: ["agreement-0"] },
        { id: "agreement-2", clauses: { [keyOf("figaro-merchant-process")]: {} }, follows: ["agreement-0"] },
    ],
});
/** The commerce clause's values for one meal at `unitPrice`. */
const meal = (unitPrice: string) => ({ lineItems: [{ itemId: "m", name: "Meal", quantity: 1, unitPrice }] });
const nodes: ChainNodeSpec[] = [
    { nodeId: "agreement-0", seller: S0.address, payment: 1000n, overrides: { [keyOf("figaro-commerce")]: meal("1000") } },
    { nodeId: "agreement-1", seller: S1.address, payment: 500n },
    { nodeId: "agreement-2", seller: S2.address, payment: 300n },
];
const SPECS = specSourceFromFixtures([
    "figaro-commerce", "figaro-courier-process", "figaro-merchant-process",
]);
const params = { processDesign: processDesign, token: TOKEN, chainId: CHAIN_ID, core: CORE, nodes, salt: () => 42n, deadline: DEADLINE, specs: SPECS };

// Every seller's own profile binds the chain's process design.
const BOUND = profileBinding(processDesign);

/** `seller`'s handler: it counter-signs a node's offer under the operator policy. */
const sells = (seller: typeof S0) => (o: CommitmentPayload) =>
    counterSignOffer(w(seller), o, CTX, SPECS, () => true, policy, processDesign, BOUND);

// A PublicClient that throws if used: the buyer's checks run before any chain
// call, so a decline or a bad reply approves nothing and commits nothing.
const explodingPub = {
    getChainId: () => { throw new Error("chain must not be touched"); },
    readContract: () => { throw new Error("chain must not be touched"); },
} as unknown as PublicClient;

/** The edges the offer's agreement signs: its topology leaf's `follows`. */
function topologyParents(offer: { agreement: { follows?: readonly string[] } }): unknown {
    return offer.agreement.follows;
}

describe("buildChainOffers — the value-added chain walk", () => {
    it("signs for a root offered alone the agreement the chain signs for it: a default the buyer left is filled in both", async () => {
        const [commerce, geo] = [keyOf("figaro-commerce"), keyOf("figaro-geolocation")];
        const specs = specSourceFromFixtures(["figaro-commerce", "figaro-geolocation"]);
        const located = hydrateAuthored({ agreements: [{ id: "agreement-0", clauses: { [commerce]: {}, [geo]: {} }, follows: [] }] });
        const sold = { seller: S0.address, payment: 1000n, overrides: { [commerce]: meal("1000"), [geo]: { origin: "dr5reg", destination: "dr5ru7" } } };
        const common = { ...params, processDesign: located, specs };
        const alone = await buildBuyerOffer(buyerW, { ...common, ...sold, salt: 42n });
        const [chained] = await buildChainOffers(buyerW, { ...common, nodes: [{ nodeId: "agreement-0", ...sold }] });
        expect(alone.agreement.clauses.find((c) => c.clause === geo)?.data).toEqual({ geocodeStandard: "geohash", origin: "dr5reg", destination: "dr5ru7" });
        expect(alone.commitment.checkoutHash).toBe(chained.offer.commitment.checkoutHash);
    });

    it("orders root first and accumulates cumulative value across the chain", async () => {
        const offers = await buildChainOffers(buyerW, params);
        expect(offers.map((o) => o.nodeId)).toEqual(["agreement-0", "agreement-1", "agreement-2"]);
        expect(offers[0].offer.commitment.runningTotal).toBe(1000n);
        expect(offers[1].offer.commitment.runningTotal).toBe(1500n);
        expect(offers[2].offer.commitment.runningTotal).toBe(1800n);
    });

    it("root signs processId=0; sub-orders name the root's derived processId", async () => {
        const offers = await buildChainOffers(buyerW, params);
        expect(offers[0].offer.commitment.processId).toBe(ZERO_PROCESS_ID);
        const derived = computeCommitmentProcessId(offers[0].offer.commitment, CHAIN_ID, CORE);
        expect(offers[1].offer.commitment.processId).toBe(derived);
        expect(offers[2].offer.commitment.processId).toBe(derived);
    });

    it("wires each sub-order's topology to its parent's REAL order hash (not the process design id)", async () => {
        const offers = await buildChainOffers(buyerW, params);
        const rootHash = computeOrderHash(offers[0].offer.commitment, CHAIN_ID, CORE);
        expect(topologyParents(offers[0].offer)).toEqual([]);
        expect(topologyParents(offers[1].offer)).toEqual([rootHash]);
        expect(topologyParents(offers[2].offer)).toEqual([rootHash]);
    });

    it("carries each node to its own seller, all buyer-signed", async () => {
        const offers = await buildChainOffers(buyerW, params);
        expect(offers.map((o) => o.seller)).toEqual([S0.address, S1.address, S2.address]);
        expect(offers.every((o) => !!o.offer.buyerSig)).toBe(true);
    });

    it("refuses a hand-built design with a clause key at two levels", async () => {
        const twice = { ...processDesign, processDesign: { ...processDesign.processDesign, processDesignClauses: { [keyOf("figaro-commerce")]: {} } } };
        await expect(buildChainOffers(buyerW, { ...params, processDesign: twice }))
            .rejects.toThrow(/a clause key stands at one level only/);
    });

    it("throws when a process design node has no seller/payment spec", async () => {
        await expect(buildChainOffers(buyerW, { ...params, nodes: nodes.slice(0, 2) })).rejects.toThrow(/no seller\/payment spec/i);
    });

    it("refuses to sign without specs", async () => {
        await expect(buildChainOffers(buyerW, { ...params, specs: undefined as never }))
            .rejects.toThrow(/buildChainOffers: refusing to sign without the clause specs/);
    });

    it("the sign gate runs on every order, and no clause carries the token (merkle-leaf seam)", async () => {
        const offers = await buildChainOffers(buyerW, params);
        const commerce = offers[0].offer.agreement.clauses.find((s) => s.clause === keyOf("figaro-commerce"));
        expect(commerce?.data).not.toHaveProperty("token");
        expect(commerce?.data).not.toHaveProperty("payment");
        expect(offers.every((o) => !!o.offer.buyerSig)).toBe(true);
        // A root override restating a token refuses to sign — the gate
        // throws before any signature (the spec declares no such field).
        const badNodes: ChainNodeSpec[] = [
            {
                ...nodes[0],
                overrides: {
                    [keyOf("figaro-commerce")]: {
                        token: BAD_TOKEN,
                        ...meal("1000"),
                    },
                },
            },
            nodes[1], nodes[2],
        ];
        await expect(buildChainOffers(buyerW, { ...params, nodes: badNodes, specs: SPECS }))
            .rejects.toThrow(/unknown field "token"/);
    });
});

describe("originateChain — abort on any decline (nothing commits)", () => {
    it("returns null and touches no chain when a mid-chain seller declines", async () => {
        const channel = new InProcessChannel();
        channel.register(S0.address, sells(S0));
        channel.register(S1.address, async () => null); // courier declines
        channel.register(S2.address, sells(S2));
        // The exploding client proves the abort happens before any chain call.
        const result = await originateChain(buyerW, explodingPub, { core: CORE }, { ...params, channel });
        expect(result).toBeNull();
    });
});

// ── The reply must be the offer sent ───────────────────────────────────────────

describe("the buyer commits only the offer it sent", () => {
    const rootParams = {
        processDesign: { ...processDesign, processDesign: { agreements: [processDesign.processDesign.agreements[0]] } },
        token: TOKEN, payment: 1000n, chainId: CHAIN_ID, core: CORE,
        buyer: BUYER.address, seller: S0.address,
        overrides: nodes[0].overrides, salt: 7n, deadline: DEADLINE, specs: SPECS,
    };

    it("originateProcess refuses a reply that returns another buyer-signed commitment", async () => {
        // An earlier offer the buyer signed — a larger payment — counter-signed
        // and returned in place of the one just sent.
        const earlier = await buildBuyerOffer(buyerW, {
            ...rootParams, payment: 5000n, salt: 1n,
            overrides: { [keyOf("figaro-commerce")]: meal("5000") },
        });
        const replay = await counterSignOffer(w(S0), earlier, CTX, SPECS, () => true, policy, rootParams.processDesign, profileBinding(rootParams.processDesign));
        const channel = new InProcessChannel();
        channel.register(S0.address, async () => replay);
        await expect(originateProcess(buyerW, explodingPub, { core: CORE } as never, { ...rootParams, channel }))
            .rejects.toThrow(/not the offer sent.*does not match the drafted struct/);
    });

    it("originateProcess refuses a counter-signature from another key", async () => {
        // The struct is the one sent; the signature is S1's, not the seller's.
        const channel = new InProcessChannel();
        channel.register(S0.address, async (o) => ({
            ...o,
            sellerSig: await signCommitment(w(S1), o.commitment),
        }));
        await expect(originateProcess(buyerW, explodingPub, { core: CORE } as never, { ...rootParams, channel }))
            .rejects.toThrow(/not the offer sent.*does not recover/);
    });

    it("originateChain refuses a node's reply that is not the offer sent to that node", async () => {
        // The courier (agreement-1) answers with the ROOT's counter-signed offer.
        let rootReply: Awaited<ReturnType<typeof counterSignOffer>> = null;
        const channel = new InProcessChannel();
        channel.register(S0.address, async (o) => {
            rootReply = await sells(S0)(o);
            return rootReply;
        });
        channel.register(S1.address, async () => rootReply);
        channel.register(S2.address, sells(S2));
        await expect(originateChain(buyerW, explodingPub, { core: CORE } as never, { ...params, channel }))
            .rejects.toThrow(/reply for agreement-1 is not the offer sent/);
    });
});
