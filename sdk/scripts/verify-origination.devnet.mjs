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
import { createPublicClient, createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import {
    FigaroContext, originateProcess, makeSellerOfferHandler, InProcessChannel,
    proposeActions, executeAction, recordProcessUsage,
} from "@figaro-protocol/sdk/agent";
import {
    anchorProcessDesign, computeDeadline, hydrateProcessDesign, parseProjectionHints, readChainTimestamp, agreementClauses,
} from "@figaro-protocol/sdk";
import { parseClauseSpec } from "@figaro-protocol/sdk/clauses";
import { bindAssemblyAsSeller, designReader, memberProfileReader } from "./devnet-seller.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const env = Object.fromEntries(
    readFileSync(resolve(here, "../../frontend/.env.local"), "utf8").split("\n")
        .filter((l) => l.includes("=")).map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; }),
);
const RPC = process.env.FIGARO_DEVNET_RPC_URL || "http://127.0.0.1:8545";
const GATEWAY = "http://127.0.0.1:8080/ipfs/";
const IPFS_API = env.NEXT_PUBLIC_IPFS_API_URL || "http://127.0.0.1:5001";
const addresses = {
    core: env.NEXT_PUBLIC_FIGARO_CORE, keyRegistry: env.NEXT_PUBLIC_KEY_REGISTRY,
    membersRegistry: env.NEXT_PUBLIC_MEMBERS_REGISTRY,
};
const TOKEN = env.NEXT_PUBLIC_TOKEN_ADDRESS;
const BUYER = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"); // anvil[0]
const SELLER = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"); // anvil[1]
const PAYMENT = 1000n;

const pub = createPublicClient({ transport: http(RPC), cacheTime: 0 });
const buyerW = createWalletClient({ account: BUYER, transport: http(RPC) });
const sellerW = createWalletClient({ account: SELLER, transport: http(RPC) });
const chainId = await pub.getChainId();
// CHAIN time, never the machine clock — FigaroCore's DeadlineExpired guard
// compares against block.timestamp.
const deadline = computeDeadline(await readChainTimestamp(pub));
const tryHydrate = async (uri) => { try { return await (await fetch(GATEWAY + uri.replace("ipfs://", ""))).json(); } catch { return null; } };

let fail = 0; const check = (n, c) => { console.log(`${c ? "✓" : "✗ FAIL"} ${n}`); if (!c) fail++; };

// ── Buyer discovers the network ───────────────────────────────────────────────
const ctx = new FigaroContext(pub, addresses);
await ctx.sync();

// The SpecSource, built from the SAME registry→IPFS specs the frontend uses
// (parseClauseSpec + parseProjectionHints — the construction any consumer
// performs). Passing it on BOTH sides of the handshake engages the merkle-leaf
// sign gate (assertAgreementSignable): neither agent signs an agreement whose
// terms contradict the commitment struct (sdk/README.md § "Projection: from Composed
// Clauses to the Hashed Agreement").
const specViews = [];
for (const c of ctx.getClauses()) {
    const raw = await tryHydrate(c.contentURI);
    if (!raw) continue;
    const parsed = parseClauseSpec(raw);
    if (parsed.ok) specViews.push({ ...parsed.spec, clauseKey: c.clauseKey, hints: parseProjectionHints(raw) });
}
const specs = {
    get: (clauseKey) => specViews.find((v) => v.clauseKey.toLowerCase() === clauseKey.toLowerCase()),
    list: () => specViews,
};

// A process design is offered only when its document hashes to its composition
// hash and every one of its registered agreements hydrates and verifies
// against its key — read from the binding whatever its stake.
const hydrate = async (a) => {
    const t = anchorProcessDesign(await tryHydrate(a.contentURI), a.processDesignHash);
    if (!t) return null;
    return hydrateProcessDesign(t, async (key) => {
        const binding = ctx.getAgreementBinding(key);
        return binding ? tryHydrate(binding.contentURI) : null;
    });
};

// Pick the single-order process design with the fewest clauses by hydrating each design — the
// commerce-only blank the harness seeds, whatever else the genesis holds; no hardcoded
// id, no order of anchoring; skip un-hydratable ones.
let chosen = null, assembly = null, fewest = Infinity;
for (const a of ctx.getAssemblies()) {
    const h = await hydrate(a);
    if (!h || h.assembly.agreements.length !== 1) continue;
    const n = Object.keys(agreementClauses(h, h.assembly.agreements[0])).length;
    if (n < fewest) { chosen = a; assembly = h; fewest = n; }
}
check("discovered a single-order process design", !!chosen);
if (!chosen) process.exit(1);

// Commerce clause by declared field (lineItems) — open-world, no clause name.
const commerceClauseId = Object.keys(agreementClauses(assembly, assembly.assembly.agreements[0]))
    .find((cid) => (specs.get(cid)?.fields ?? []).some((f) => f.name === "lineItems")) ?? null;
check("located the commerce clause by its declared field", !!commerceClauseId);

// ── The seller binds the process design in its own member profile ───────────
// A seller accepts only orders under a process design it has bound; the readers
// give its gate the seller's own profile and the design an order names, both
// read at acceptance time.
const readProfile = memberProfileReader(ctx, tryHydrate);
const readDesign = designReader(ctx, hydrate);
await bindAssemblyAsSeller({
    pub, wallet: sellerW, membersRegistry: addresses.membersRegistry, processDesignHash: chosen.processDesignHash,
    ipfsApiUrl: IPFS_API, readProfile, name: "Origination proof seller",
});
check("the seller's own profile binds the process design", (await readProfile(SELLER.address))?.processBindings
    ?.some((b) => b.processDesignHash.toLowerCase() === chosen.processDesignHash.toLowerCase()) === true);

// ── Seller LOOP: register the offer handler on the channel ────────────────────
const channel = new InProcessChannel();
// Refuse-all floor: the proof script IS the operator — explicit accept + policy.
channel.register(SELLER.address, makeSellerOfferHandler(sellerW, pub, addresses, {
    accept: () => true, policy: { requireRootShape: true, currencyAllowlist: [TOKEN], maxValue: 10_000n },
    specs, // the merkle-leaf seam on the counter-sign side
    readDesign, // the design the offer's provenance leaf names
    readProfile, // the seller's own profile: the offer's process design must be bound
}));

// ── Buyer LOOP: originate against the discovered process design + seller ─────
// The buyer keeps the agreement it signed: the count of a use opens the first
// order's provenance leaf against it, and `originateProcess` returns the
// transaction alone. The offer the buyer sends carries the agreement.
const sent = [];
const keeping = { sendOffer: async (to, offer) => { sent.push(offer); return channel.sendOffer(to, offer); } };
const result = await originateProcess(buyerW, pub, addresses, {
    channel: keeping, assembly, seller: SELLER.address, currency: TOKEN, payment: PAYMENT, chainId, core: addresses.core, deadline,
    specs, // the merkle-leaf seam before the buyer signs
    overrides: { [commerceClauseId]: { lineItems: [{ itemId: "sku-1", name: "Autonomous order", quantity: 1, unitPrice: PAYMENT.toString() }] } },
});
check("origination returned a tx (seller counter-signed, commit submitted)", !!result?.hash);
if (result?.hash) {
    const rcpt = await pub.waitForTransactionReceipt({ hash: result.hash });
    check("initiate-process commit landed on chain (status success)", rcpt.status === "success");
}

// ── Out-of-band: the process is discoverable on chain ─────────────────────────
await ctx.sync();
const originated = ctx.getProcessesAsBuyer(BUYER.address)
    .some((p) => [...p.orders.values()].some((o) => o.seller.toLowerCase() === SELLER.address.toLowerCase() && o.payment === PAYMENT));
check("the originated process is discoverable on chain with the right seller + payment", originated);

// ── The buyer resolves, then sends the count of the use ──────────────────────
// The calls of sdk/README.md § "Your first commit": only the buyer resolves,
// and the count is a separate call. The seller's stake is younger than the
// seasoning time, so the counter attributes the process and counts no seller.
const resolveAction = ctx.getProcessesAsBuyer(BUYER.address)
    .filter((p) => [...p.orders.values()].some((o) => o.seller.toLowerCase() === SELLER.address.toLowerCase() && o.payment === PAYMENT))
    .flatMap((p) => proposeActions(p, BUYER.address))
    .find((a) => a.type === "resolve-process");   // a resolved process proposes none
check("the buyer's context proposes the resolve", !!resolveAction);
if (resolveAction) {
    const resolved = await executeAction(buyerW, pub, addresses, resolveAction);
    const rcpt = await pub.waitForTransactionReceipt({ hash: resolved.hash });
    check("the resolve landed on chain (status success)", rcpt.status === "success");
    const report = await recordProcessUsage(buyerW, pub, env.NEXT_PUBLIC_USAGE_COUNTER, [
        { commitment: resolveAction.commitments[0], agreement: sent[0].agreement },
    ]);
    console.log("  usage report:", JSON.stringify(report, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
    check("the count call returned its report with no failure", Array.isArray(report.failures) && report.failures.length === 0);
    check("the first order's call attributed the process to its process design", report.attributed?.toLowerCase() === chosen.processDesignHash.toLowerCase());
}

console.log(`\n${fail === 0 ? "AUTONOMOUS ORIGINATION PROVEN — no human in the loop" : fail + " CHECK(S) FAILED"}`);
process.exit(fail === 0 ? 0 : 1);
