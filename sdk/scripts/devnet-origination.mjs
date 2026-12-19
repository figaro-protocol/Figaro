/**
 * devnet-origination.mjs — what the four `verify-origination*.devnet.mjs`
 * proofs share: the local chain's record and clients, the buyer's discovery of
 * the network (clause specs, process designs), the seller's binding of the
 * design it accepts, and the run over a real socket that the HTTP and A2A
 * proofs differ from each other in by one channel.
 *
 * It reads `frontend/.env.local`, which `scripts/deploy-local.sh` writes.
 */
import { createServer } from "node:http";
import { createPublicClient, createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { FigaroContext, originateProcess, makeSellerOfferHandler } from "@figaro-protocol/sdk/agent";
import {
    anchorProcessDesign, computeDeadline, hydrateProcessDesign, parseProjectionHints, readChainTimestamp, agreementClauses,
} from "@figaro-protocol/sdk";
import { parseClauseSpec } from "@figaro-protocol/sdk/clauses";
import { generateOrderKeypair } from "@figaro-protocol/sdk/handoff";
import { bindAssemblyAsSeller, designReader, memberProfileReader } from "./devnet-seller.mjs";

const here = dirname(fileURLToPath(import.meta.url));
export const env = Object.fromEntries(
    readFileSync(resolve(here, "../../frontend/.env.local"), "utf8").split("\n")
        .filter((l) => l.includes("=")).map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; }),
);
const RPC = process.env.FIGARO_DEVNET_RPC_URL || "http://127.0.0.1:8545";
const GATEWAY = "http://127.0.0.1:8080/ipfs/";
const IPFS_API = env.NEXT_PUBLIC_IPFS_API_URL || "http://127.0.0.1:5001";
export const addresses = {
    core: env.NEXT_PUBLIC_FIGARO_CORE, keyRegistry: env.NEXT_PUBLIC_KEY_REGISTRY,
    membersRegistry: env.NEXT_PUBLIC_MEMBERS_REGISTRY,
};
export const TOKEN = env.NEXT_PUBLIC_TOKEN_ADDRESS;
export const PAYMENT = 1000n;

/** Anvil's published development accounts, by index. */
const ANVIL_KEYS = [
    "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
    "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
    "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
];
export const pub = createPublicClient({ transport: http(RPC), cacheTime: 0 });
/** The wallet of anvil's account `i`. */
export const walletOf = (i) => createWalletClient({ account: privateKeyToAccount(ANVIL_KEYS[i]), transport: http(RPC) });
export const buyerW = walletOf(0);
export const BUYER = buyerW.account;
export const chainId = await pub.getChainId();
// CHAIN time, never the machine clock — FigaroCore's DeadlineExpired guard
// compares against block.timestamp.
export const deadline = computeDeadline(await readChainTimestamp(pub));

export const sameHex = (a, b) => a?.toLowerCase() === b?.toLowerCase();

let failed = 0;
export const check = (name, held) => { console.log(`${held ? "✓" : "✗ FAIL"} ${name}`); if (!held) failed++; };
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
 * (parseClauseSpec + parseProjectionHints — the construction any consumer
 * performs). Passing it on BOTH sides of the handshake engages the merkle-leaf
 * sign gate (assertAgreementSignable): neither agent signs an agreement whose
 * terms contradict the commitment struct (sdk/README.md § "Projection: from
 * Composed Clauses to the Hashed Agreement").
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
        const parsed = parseClauseSpec(raw);
        if (parsed.ok) specViews.push({ ...parsed.spec, clauseKey: c.clauseKey, hints: parseProjectionHints(raw) });
    }
    const specs = { get: (clauseKey) => specViews.find((v) => sameHex(v.clauseKey, clauseKey)), list: () => specViews };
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
    let chosen = null, assembly = null, fewest = Infinity;
    const clauseKeysOf = (h) => h.assembly.agreements.flatMap((a) => Object.keys(agreementClauses(h, a)));
    for (const registered of ctx.getAssemblies()) {
        const h = await hydrate(registered);
        if (!h || h.assembly.agreements.length !== orders) continue;
        const n = clauseKeysOf(h).length;
        if (n < fewest) { chosen = registered; assembly = h; fewest = n; }
    }
    check(`discovered a process design of ${orders} order(s)`, !!chosen);
    if (!chosen) finish("");
    const commerceClauseId = clauseKeysOf(assembly).find((key) => (specs.get(key)?.fields ?? []).some((f) => f.name === "lineItems")) ?? null;
    check("located the commerce clause by its declared field", !!commerceClauseId);
    return { assembly, processDesignHash: chosen.processDesignHash, commerceClauseId };
}

/** The seller binds the design in its own member profile: a seller accepts
 *  only orders under a process design it has bound. */
export async function bindDesign({ readProfile }, wallet, processDesignHash, { name = "Origination proof seller", sealingPublicKeyHex } = {}) {
    await bindAssemblyAsSeller({
        pub, wallet, membersRegistry: addresses.membersRegistry, processDesignHash, ipfsApiUrl: IPFS_API, readProfile, name, sealingPublicKeyHex,
    });
    check(`${name}: its own profile binds the process design`, (await readProfile(wallet.account.address))?.processBindings
        ?.some((b) => sameHex(b.processDesignHash, processDesignHash)) === true);
}

/** Refuse-all floor: the proof script IS the operator — explicit accept +
 *  policy. A seller of a root order requires root shape; a seller of a chain's
 *  later order does not. */
export const sellerHandler = ({ specs, readDesign, readProfile }, wallet, { root = true } = {}) =>
    makeSellerOfferHandler(wallet, pub, addresses, {
        accept: () => true, policy: { ...(root ? { requireRootShape: true } : {}), currencyAllowlist: [TOKEN], maxValue: 10_000n },
        specs, readDesign, readProfile,
    });

/** The buyer's root order of one line item, signed against `specs`. */
export const originateOne = ({ specs }, { assembly, commerceClauseId }, channel, seller, itemName) =>
    originateProcess(buyerW, pub, addresses, {
        channel, assembly, seller, currency: TOKEN, payment: PAYMENT, chainId, core: addresses.core, deadline, specs,
        overrides: { [commerceClauseId]: { lineItems: [{ itemId: "sku-1", name: itemName, quantity: 1, unitPrice: PAYMENT.toString() }] } },
    });

/** The buyer's processes that hold the order `originateOne` placed with `seller`. */
export const originatedWith = (ctx, seller) => ctx.getProcessesAsBuyer(BUYER.address)
    .filter((p) => [...p.orders.values()].some((o) => sameHex(o.seller, seller) && o.payment === PAYMENT));

/** The commit landed, and a reader of the chain alone finds the process. */
export async function checkOriginated(ctx, result, seller) {
    check("origination returned a tx (seller counter-signed, commit submitted)", !!result?.hash);
    if (result?.hash) {
        const receipt = await pub.waitForTransactionReceipt({ hash: result.hash });
        check("initiate-process commit landed on chain (status success)", receipt.status === "success");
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
