#!/usr/bin/env node
/**
 * verify-origination.devnet.mjs — the two-agent AUTONOMOUS ORIGINATION proof.
 *
 * Two agents holding only private keys (no human, no browser) originate a bonded
 * process end-to-end against a DISCOVERED seed process design, over the SDK
 * coordination channel — dogfooding the two loops (`originateProcess`,
 * `makeSellerOfferHandler`). Run against a live devnet:
 *
 *   ./scripts/devup.sh && (cd frontend && node scripts/populate-test-data.mjs)
 *   cd sdk && npm run build && node scripts/verify-origination.devnet.mjs
 *
 * The in-process channel elides only the WIRE; both agents run their real
 * sign/validate/bond logic. A real transport (XMTP, or an A2A/MCP endpoint a
 * seller publishes via did:web) implements the same CoordinationChannel.
 */
import { InProcessChannel, proposeActions, executeAction, recordProcessUsage } from "@figaro-protocol/sdk/agent";
import {
    BUYER, addresses, bindDesign, buyerW, check, checkOriginated, discover, env, finish, originateOne, originatedWith, pickDesign, pub, sameHex,
    sellerHandler, walletOf,
} from "./devnet-origination.mjs";

const sellerW = walletOf(1);
const SELLER = sellerW.account.address;

// ── Buyer discovers the network; the seller binds the design it will accept ──
const network = await discover();
const { ctx } = network;
const design = await pickDesign(network, 1);
await bindDesign(network, sellerW, design.processDesignHash);

// ── Seller LOOP: register the offer handler on the channel ────────────────────
const channel = new InProcessChannel();
channel.register(SELLER, sellerHandler(network, sellerW));

// ── Buyer LOOP: originate against the discovered process design + seller ─────
// The buyer keeps the agreement it signed: the count of a use opens the first
// order's provenance leaf against it, and `originateProcess` returns the
// transaction alone. The offer the buyer sends carries the agreement.
const sent = [];
const keeping = { sendOffer: async (to, offer) => { sent.push(offer); return channel.sendOffer(to, offer); } };
await checkOriginated(ctx, await originateOne(network, design, keeping, SELLER, "Autonomous order"), SELLER);

// ── The buyer resolves, then sends the count of the use ──────────────────────
// The calls of sdk/README.md § "Your first commit": only the buyer resolves,
// and the count is a separate call. The seller's stake is younger than the
// seasoning time, so the counter attributes the process and counts no seller.
const resolveAction = originatedWith(ctx, SELLER)
    .flatMap((p) => proposeActions(p, BUYER.address))
    .find((a) => a.type === "resolve-process");   // a resolved process proposes none
check("the buyer's context proposes the resolve", !!resolveAction);
if (resolveAction) {
    const resolved = await executeAction(buyerW, pub, addresses, resolveAction);
    const receipt = await pub.waitForTransactionReceipt({ hash: resolved.hash });
    check("the resolve landed on chain (status success)", receipt.status === "success");
    const report = await recordProcessUsage(buyerW, pub, env.NEXT_PUBLIC_USAGE_COUNTER, [
        { commitment: resolveAction.commitments[0], agreement: sent[0].agreement },
    ]);
    console.log("  usage report:", JSON.stringify(report, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
    check("the count call returned its report with no failure", Array.isArray(report.failures) && report.failures.length === 0);
    check("the first order's call attributed the process to its process design", sameHex(report.attributed, design.processDesignHash));
}

finish("AUTONOMOUS ORIGINATION PROVEN — no human in the loop");
