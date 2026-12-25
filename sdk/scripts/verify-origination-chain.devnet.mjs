#!/usr/bin/env node
/**
 * verify-origination-chain.devnet.mjs — AUTONOMOUS MULTI-ORDER ORIGINATION.
 *
 * A buyer and its seller-agents (keys only — no human, no browser) originate the
 * seed value-added CHAIN end-to-end over the coordination channel: root + two
 * sub-orders, each bond-secured, each seller counter-signing its own order, all
 * committed root-first in cumulative order. One seller takes BOTH subs — so it
 * bonds for two nodes in one chain, exercising the additive bond approval.
 * Dogfoods `originateChain` + `makeSellerOfferHandler`. Run against a live devnet:
 *
 *   ./scripts/devup.sh && (cd frontend && node scripts/populate-test-data.mjs)
 *   cd sdk && npm run build && node scripts/verify-origination-chain.devnet.mjs
 */
import { originateChain, InProcessChannel } from "@figaro-protocol/sdk/agent";
import { agreementClauses, processDesignFollows } from "@figaro-protocol/sdk";
import {
    BUYER, TOKEN, addresses, bindDesign, buyerW, chainId, check, deadline, discover, finish, pickDesign, pub, sameHex, sellerHandler, walletOf,
} from "./devnet-origination.mjs";

const PAYMENTS = [1000n, 500n, 300n]; // root + two subs → cumulative 1800

// ── Discover the three-order seed chain ───────────────────────────────────────
const network = await discover();
const { ctx, specs } = network;
const { processDesign, processDesignHash, commerceClauseId } = await pickDesign(network, 3);
const agreementClausesById = new Map(processDesign.processDesign.agreements.map((s) => [s.id, agreementClauses(processDesign, s)]));

// Node→seller: root to the first; BOTH subs to the second. One seller bonding
// for two nodes in one chain exercises the ADDITIVE bond approval — the second
// approval must stack on the first, not overwrite it.
const sellers = [walletOf(1), walletOf(2)];
const NODE_SELLERS = [sellers[0], sellers[1], sellers[1]].map((w) => w.account.address);

// ── Every seller binds the design, and runs one LOOP on the channel ───────────
// The root seller requires root shape; the other serves chain nodes, so it does not.
const channel = new InProcessChannel();
for (const [i, wallet] of sellers.entries()) {
    await bindDesign(network, wallet, processDesignHash, { name: `Origination proof seller ${i}` });
    channel.register(wallet.account.address, sellerHandler(network, wallet, { root: i === 0 }));
}

// ── Buyer LOOP: originate the whole chain ─────────────────────────────────────
// Each entry's own `follows`: the entries it follows, empty on the root.
const parentsOf = (id) => processDesignFollows(processDesign.processDesign.agreements.find((a) => a.id === id) ?? {});
const orderedIds = [
    ...processDesign.processDesign.agreements.filter((a) => parentsOf(a.id).length === 0),
    ...processDesign.processDesign.agreements.filter((a) => parentsOf(a.id).length > 0),
].map((a) => a.id);
// The headless buyer authors its transaction particulars exactly as checkout
// does: the modality is the buyer's request. The provenance leaf is the
// agreement format's own, written by the walk — no clause carries it. The
// gate (engaged via `specs`) refuses to sign while any required term is
// missing.
const rootParticulars = (agreementId) => {
    const clauses = agreementClausesById.get(agreementId) ?? {};
    const fill = {};
    for (const cid of Object.keys(clauses)) {
        const fields = specs.get(cid)?.fields ?? [];
        if (fields.some((f) => f.name === "modality")) fill[cid] = { modality: "virtual" };
    }
    return fill;
};
const nodes = orderedIds.map((id, i) => ({
    nodeId: id, seller: NODE_SELLERS[i], payment: PAYMENTS[i],
    overrides: {
        ...rootParticulars(id),
        // Only where this order's agreement composes the clause: the sign gate
        // refuses an order carrying a clause its design does not compose.
        ...(commerceClauseId && commerceClauseId in (agreementClausesById.get(id) ?? {})
            ? { [commerceClauseId]: { lineItems: [{ itemId: `n${i}`, name: `Node ${i}`, quantity: 1, unitPrice: PAYMENTS[i].toString() }] } }
            : {}),
    },
}));

const result = await originateChain(buyerW, pub, addresses, {
    processDesign, currency: TOKEN, chainId, core: addresses.core, channel, nodes, deadline, specs,
});
check("originateChain committed all three orders (3 tx hashes)", result?.hashes?.length === 3);

// ── Out-of-band: one process, three orders, cumulative 1800, the repeated
//    seller on BOTH subs (the additive-bond shape — also distinguishes THIS run
//    from any earlier distinct-seller run lingering on the devnet). ────────────
await ctx.sync();
const proc = ctx.getProcessesAsBuyer(BUYER.address).find((p) => {
    if (p.runningTotal !== 1800n || p.orders.size < 3) return false;
    const held = (seller) => [...p.orders.values()].filter((o) => sameHex(o.seller, seller)).length;
    return held(NODE_SELLERS[0]) > 0 && held(NODE_SELLERS[1]) === 2;
});
check("a process holds all three orders: root seller + one seller on BOTH subs (additive bond)", !!proc);
check("the process cumulative value is the chain total (1800)", proc?.runningTotal === 1800n);

finish("AUTONOMOUS MULTI-ORDER ORIGINATION PROVEN — no human in the loop");
