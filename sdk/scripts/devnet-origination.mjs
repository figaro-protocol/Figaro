/**
 * devnet-origination.mjs — what the four `verify-origination*.devnet.mjs`
 * proofs share: the local chain's record and clients, the buyer's discovery of
 * the network (clause specs, process designs), the seller's binding of the
 * design it accepts, and the run over a real socket that the HTTP and A2A
 * proofs differ from each other in by one channel.
 *
 * It reads `frontend/.env.local`, which `scripts/deploy-local.sh` writes. RPC_URL
 * names the local chain when it is not at its usual address.
 */
import { createServer } from "node:http";
import { createPublicClient, createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { existsSync } from "node:fs";
import { FigaroContext, originateProcess, makeSellerOfferHandler } from "@figaro-protocol/sdk/agent";
import {
    anchorProcessDesign, clauseSpecView, computeDeadline, errorMessage, hexEqual, hydrateProcessDesign, readChainTimestamp, agreementClauses,
} from "@figaro-protocol/sdk";
import { generateOrderKeypair } from "@figaro-protocol/sdk/handoff";
import { ANVIL_KEYS } from "../../test/fixtures/anvilAccounts.ts";
import { bindProcessDesignAsSeller, designReader, memberProfileReader } from "./devnet-seller.mjs";
import { ENV_LOCAL_PATH, readEnvLocal } from "../../scripts/env-local.mjs";
import { requireChain } from "../../scripts/chain-of.mjs";
import { DEVNET_CHAIN_ID, rpcUrlFromEnv } from "../../scripts/devnet-rpc.mjs";
import { mined } from "../../scripts/mined.mjs";

if (!existsSync(ENV_LOCAL_PATH)) throw new Error(`${ENV_LOCAL_PATH} is missing: deploy the local chain first (scripts/devup.sh).`);
export const env = readEnvLocal();
const RPC = rpcUrlFromEnv();
const GATEWAY = "http://127.0.0.1:8080/ipfs/";
const IPFS_API = env.NEXT_PUBLIC_IPFS_API_URL || "http://127.0.0.1:5001";
export const addresses = {
    core: env.NEXT_PUBLIC_FIGARO_CORE, keyRegistry: env.NEXT_PUBLIC_KEY_REGISTRY,
    membersRegistry: env.NEXT_PUBLIC_MEMBERS_REGISTRY,
    // The order fee's DAO share goes here: every commit the SDK sends pays the fee.
    daoTreasury: env.NEXT_PUBLIC_DAO_TREASURY,
};
export const TOKEN = env.NEXT_PUBLIC_TOKEN_ADDRESS;
export const PAYMENT = 1000n;

export const pub = createPublicClient({ transport: http(RPC), cacheTime: 0 });
/** The wallet of anvil's account `i`. */
export const walletOf = (i) => createWalletClient({ account: privateKeyToAccount(ANVIL_KEYS[i]), transport: http(RPC) });
export const buyerW = walletOf(0);
export const BUYER = buyerW.account;
export const chainId = await pub.getChainId();
// The proofs' wallets are Anvil's, whose keys everyone knows: on any other
// chain the proof stops before it signs.
requireChain(chainId, DEVNET_CHAIN_ID, "the proof's chain, the devnet,");
// CHAIN time, never the machine clock — FigaroCore's DeadlineExpired guard
// compares against block.timestamp.
export const deadline = computeDeadline(await readChainTimestamp(pub));

let failed = 0;
export const check = (name, held) => { console.log(`${held ? "✓" : "✗ FAIL"} ${name}`); if (!held) failed++; };
/** One check that the transaction `hash` was mined and did not revert. A
 *  failure is recorded and said, and the proof goes on to its other checks. */
export async function checkMined(name, hash) {
    const fault = await mined(pub, hash, name).then(() => null, errorMessage);
    if (fault) console.log(fault);
    check(name, !fault);
}
/** Print the verdict and end the program. */
export function finish(proven) {
    console.log(`\n${failed === 0 ? proven : failed + " CHECK(S) FAILED"}`);
    process.exit(failed === 0 ? 0 : 1);
}

const readDocument = async (uri) => { try { return await (await fetch(GATEWAY + uri.replace("ipfs://", ""))).json(); } catch { return null; } };

/**
 * The network as an agent discovers it.
 *
 * `specs` is built from the SAME registry→IPFS specs the frontend uses
 * (clauseSpecView — the construction any consumer performs). Passing it on
 * BOTH sides of the handshake engages the merkle-leaf sign gate
 * (assertAgreementSignable): neither agent signs an agreement whose terms
 * contradict the commitment struct (sdk/README.md § "Projection: from Composed
 * Clauses to the Hashed Agreement").
 *
 * `readProfile` and `readDesign` give a seller's gate the seller's own profile
 * and the design an order names, both read at acceptance time.
 */
export async function discover() {
    const ctx = new FigaroContext(pub, addresses);
    await ctx.sync();
    const specViews = [];
    for (const c of ctx.getClauses()) {
        const raw = await readDocument(c.contentURI);
        if (!raw) continue;
        const view = clauseSpecView(raw, c.clauseKey);
        if (view) specViews.push(view);
    }
    const specs = { get: (clauseKey) => specViews.find((v) => hexEqual(v.clauseKey, clauseKey)), list: () => specViews };
    // A process design is offered only when its document hashes to its composition
    // hash and every one of its registered agreements hydrates and verifies
    // against its key — read from the binding whatever its stake.
    const hydrate = async (registered) => {
        const design = anchorProcessDesign(await readDocument(registered.contentURI), registered.processDesignHash);
        if (!design) return null;
        return hydrateProcessDesign(design, async (key) => {
            const binding = ctx.getAgreementBinding(key);
            return binding ? readDocument(binding.contentURI) : null;
        });
    };
    return { ctx, specs, hydrate, readProfile: memberProfileReader(ctx, readDocument), readDesign: designReader(ctx, hydrate) };
}

/**
 * The design of `orders` orders with the fewest clauses — the one the harness
 * seeds, whatever else the genesis holds; no hardcoded id, no order of
 * anchoring; one that does not hydrate is skipped. With it, the commerce
 * clause, found by its declared field (lineItems): open-world, no clause name.
 * Ends the program when there is none.
 */
export async function pickDesign({ ctx, specs, hydrate }, orders) {
    let chosen = null, processDesign = null, fewest = Infinity;
    const clauseKeysOf = (h) => h.processDesign.agreements.flatMap((a) => Object.keys(agreementClauses(h, a)));
    for (const registered of ctx.getProcessDesigns()) {
        const h = await hydrate(registered);
        if (!h || h.processDesign.agreements.length !== orders) continue;
        const n = clauseKeysOf(h).length;
        if (n < fewest) { chosen = registered; processDesign = h; fewest = n; }
    }
    check(`discovered a process design of ${orders} order(s)`, !!chosen);
    if (!chosen) finish("");
    const commerceClauseId = clauseKeysOf(processDesign).find((key) => (specs.get(key)?.fields ?? []).some((f) => f.name === "lineItems")) ?? null;
    check("located the commerce clause by its declared field", !!commerceClauseId);
    return { processDesign, processDesignHash: chosen.processDesignHash, commerceClauseId };
}

/** The seller binds the design in its own member profile: a seller accepts
 *  only orders under a process design it has bound. */
export async function bindDesign({ readProfile }, wallet, processDesignHash, { name = "Origination proof seller", sealingPublicKeyHex } = {}) {
    await bindProcessDesignAsSeller({
        pub, wallet, membersRegistry: addresses.membersRegistry, processDesignHash, ipfsApiUrl: IPFS_API, readProfile, name, sealingPublicKeyHex,
    });
    check(`${name}: its own profile binds the process design`, (await readProfile(wallet.account.address))?.processDesignBindings
        ?.some((b) => hexEqual(b.processDesignHash, processDesignHash)) === true);
}

/** Refuse-all floor: the proof script IS the operator — explicit accept +
 *  policy. A seller of a root order requires root shape; a seller of a chain's
 *  later order does not. */
export const sellerHandler = ({ specs, readDesign, readProfile }, wallet, { root = true } = {}) =>
    makeSellerOfferHandler(wallet, pub, addresses, {
        accept: () => true, policy: { ...(root ? { requireRootShape: true } : {}), tokenAllowlist: [TOKEN], maxValue: 10_000n },
        specs, readDesign, readProfile,
    });

/** The buyer's root order of one line item, signed against `specs`. */
export const originateOne = ({ specs }, { processDesign, commerceClauseId }, channel, seller, itemName) =>
    originateProcess(buyerW, pub, addresses, {
        channel, processDesign, seller, token: TOKEN, payment: PAYMENT, chainId, core: addresses.core, deadline, specs,
        overrides: { [commerceClauseId]: { lineItems: [{ itemId: "sku-1", name: itemName, quantity: 1, unitPrice: PAYMENT.toString() }] } },
    });

/** The buyer's processes that hold the order `originateOne` placed with `seller`. */
export const originatedWith = (ctx, seller) => ctx.getProcessesAsBuyer(BUYER.address)
    .filter((p) => [...p.orders.values()].some((o) => hexEqual(o.seller, seller) && o.payment === PAYMENT));

/** The commit landed, and a reader of the chain alone finds the process. */
export async function checkOriginated(ctx, result, seller) {
    check("origination returned a tx (seller counter-signed, commit submitted)", !!result?.hash);
    if (result?.hash) {
        await checkMined("initiate-process commit landed on chain (status success)", result.hash);
    }
    await ctx.sync();
    check("the originated process is discoverable on chain with the right seller + payment", originatedWith(ctx, seller).length > 0);
}

/**
 * The whole origination with a REAL socket between the two agents: the seller
 * runs its handler behind a node:http endpoint through `makeResponder`, the
 * buyer sends through `Channel`. The offer goes sealed to the key the seller's
 * profile publishes; the buyer's wallet signs the reply key its answer is
 * sealed to. A seller with no key would be sent nothing.
 */
export async function proveOverSocket({ Channel, makeResponder, wire }) {
    const network = await discover();
    const { readProfile } = network;
    const sellerW = walletOf(1);
    const seller = sellerW.account.address;
    const deployment = { chainId, contract: addresses.core };
    const sealingKey = generateOrderKeypair();

    const responder = makeResponder(sellerHandler(network, sellerW), {
        sealing: { address: seller, sealingPrivateKeyHex: sealingKey.privateKeyHex, deployment },
        readProfile,
    });
    const server = createServer((req, res) => {
        let body = ""; req.on("data", (c) => (body += c));
        req.on("end", async () => {
            const out = await responder(body);
            res.writeHead(out.status, { "content-type": "application/json" });
            res.end(out.body);
        });
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const sellerUrl = `http://127.0.0.1:${server.address().port}/offer`;
    check(`the seller's ${wire} endpoint is listening`, !!server.address().port);

    const design = await pickDesign(network, 1);
    await bindDesign(network, sellerW, design.processDesignHash, { sealingPublicKeyHex: sealingKey.publicKeyHex });
    const channel = new Channel({
        resolveEndpoint: async () => sellerUrl,
        sealing: { readProfile, deployment, signReplyKey: (typedData) => BUYER.signTypedData(typedData) },
    });
    await checkOriginated(network.ctx, await originateOne(network, design, channel, seller, `Autonomous order (${wire})`), seller);
    server.close();
    finish(`AUTONOMOUS ORIGINATION OVER ${wire} PROVEN — the wire is real, not asserted`);
}
