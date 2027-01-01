#!/usr/bin/env node
// reclaim-stakes.mjs — what one wallet staked in the registries of a
// deployment record, read from the chain, and the withdrawals that return it.
//
//   node scripts/reclaim-stakes.mjs <record.json> [--wallet <address>] [--send]
//
// Every address of the record whose key ends in "Registry" is read. Which
// registry it is, and so which getters and which withdrawal it has, is read
// from its code on the chain, never assumed from today's contracts: a getter,
// a withdrawal and an event are each recognised by its selector or its topic
// among the constants the runtime code pushes. The shapes known here:
//
//   the list of keys      bindings(bytes32 kind, bytes32 key) → (registeredBy,
//                         registeredAt, depositWithdrawn, contentURI); the
//                         entries from Registered(kind, key, registeredBy, …);
//                         requestWithdrawal(kind, key) and then, once the
//                         chain's clock passes releaseAt(kind, key),
//                         withdraw(kind, key, to): two calls, the wait
//                         between them, the stake paid to the wallet
//   an earlier list of    the same getter and event; withdrawDeposit(kind,
//   keys                  key), one call
//   a registry of one     bindings(bytes32 key) → (registeredBy, registeredAt,
//   family                depositWithdrawn, contentURI); the entries from its
//                         <Family>Registered(key, registeredBy, …) event;
//                         withdrawDeposit(key), one call
//   an earlier clause     depositOf(bytes32 key) → (registeredBy, withdrawn);
//   registry              the entries from ClauseRegistered(key, contentURI,
//                         registeredBy); withdrawDeposit(key), one call
//   the members registry  registered(address), pendingDeposit(address),
//                         releaseAt(address); requestWithdrawal() and then,
//                         once the chain's clock passes releaseAt,
//                         withdraw(to): two calls, the wait between them, the
//                         stake paid to the wallet
//   an earlier members    the same getters and request; withdraw(), which
//   registry              pays the caller
//
// A registry that matches none of these is reported as not read, with its
// address; nothing is sent to it.
//
// By default the plan is printed and nothing is sent. With --send, each step
// the contracts allow now is sent, one transaction at a time, each awaited:
// a withdrawal request, a withdrawal whose wait has passed, and an earlier
// registry's one-call withdrawal. A withdrawal still waiting is printed with
// the time it opens; run the script again after it.
//
// A withdrawal ends what the stake stood for: the list of keys stops
// surfacing an entry whose stake is withdrawn and counts no use of it, and a
// member's standing ends at the request. It is meant for a deployment this
// project no longer reads.
//
//   RPC_URL                   the node (default: http://127.0.0.1:8545; a deployment record names no endpoint)
//   RECLAIM_LEDGER_HD_PATH    the signer: a Ledger account, through `cast send --ledger`
//   RECLAIM_PRIVATE_KEY       or the signer: a key held in the caller's environment
//   RECLAIM_VAULT             or the wallet is this multisig: its owners approve each
//                             step and the first of them executes it, from
//                             VAULT_OWNER_KEYS and VAULT_LEDGER_HD_PATH
//                             (frontend/scripts/populate-clauses.mjs); the stakes
//                             return to the multisig
// A key is read from the environment only, never from a file, and never
// printed. With none set, --wallet names the wallet whose plan is printed;
// --send then refuses.

import fs from "node:fs";
import {
    createPublicClient, createWalletClient, decodeEventLog, getAbiItem, getAddress, http, isAddress, parseAbiItem, toEventSelector, toFunctionSelector,
} from "viem";
import { codePushes, fetchLogsChunked, KEY_REGISTRY_ABI, MEMBERS_REGISTRY_ABI } from "../sdk/dist/index.js";
import { privateKeyToAccount } from "viem/accounts";
import { same } from "./same-hex.mjs";
import { failed } from "./url-host.mjs";
import { isProgram } from "./run-as-program.mjs";
import { takeFlag } from "./cli-args.mjs";
import { DEVNET_RPC_URL } from "./devnet-rpc.mjs";
import { chainOf } from "./chain-of.mjs";
import { noCode } from "./no-code.mjs";

// A node that answers 429 (or a JSON-RPC rate-limit error) is asked again, at
// most five attempts in all: four waits of 1, 2, 4 and 8 seconds, 15 s at most.
// viem's http transport decides which answers it asks again (HTTP 429 and other
// transient HTTP statuses, and the JSON-RPC codes 429, -32005, -32603 and -1);
// after the last attempt it throws, and the
// script stops with that error as before. Every request of the script, the
// signer's included, goes through this transport.
const RATE_LIMIT_WAITS_MS = [1000, 2000, 4000, 8000];
const rpcTransport = (url) => http(url, {
    retryCount: RATE_LIMIT_WAITS_MS.length,
    retryDelay: ({ count }) => RATE_LIMIT_WAITS_MS[Math.min(count, RATE_LIMIT_WAITS_MS.length - 1)],
});

const fn = (sig) => parseAbiItem(`function ${sig}`);
const ev = (sig) => parseAbiItem(`event ${sig}`);
/** A member of one of the SDK's ABIs (sdk/src/registries/abis.ts), for the two registries a current release deploys. */
const keys = (name) => getAbiItem({ abi: KEY_REGISTRY_ABI, name });
const members = (name) => getAbiItem({ abi: MEMBERS_REGISTRY_ABI, name });

/** The registry shapes, each by the members of its code that identify it. The
 *  two current ones are read from the SDK's ABIs; the earlier ones stand only
 *  here, since no current code holds them. */
export const SHAPES = [
    {
        name: "the list of keys",
        kind: "keys",
        read: keys("bindings"),
        request: keys("requestWithdrawal"),
        pending: keys("releaseAt"),
        withdraw: keys("withdraw"),
        event: keys("Registered"),
    },
    {
        name: "an earlier list of keys (withdrawDeposit, one call)",
        kind: "keys",
        read: keys("bindings"),
        withdraw: fn("withdrawDeposit(bytes32 kind, bytes32 key)"),
        event: keys("Registered"),
    },
    ...["Process", "Assembly", "Agreement"].map((family) => ({
        name: `a registry of one family (${family}Registered)`,
        kind: "family",
        read: fn("bindings(bytes32 key) view returns (address registeredBy, uint64 registeredAt, bool depositWithdrawn, string contentURI)"),
        withdraw: fn("withdrawDeposit(bytes32 key)"),
        event: ev(`${family}Registered(bytes32 indexed key, address indexed registeredBy, string contentURI)`),
    })),
    {
        name: "an earlier clause registry (ClauseRegistered, depositOf)",
        kind: "clause",
        read: fn("depositOf(bytes32 key) view returns (address registeredBy, bool withdrawn)"),
        withdraw: fn("withdrawDeposit(bytes32 key)"),
        event: ev("ClauseRegistered(bytes32 indexed key, string contentURI, address indexed registeredBy)"),
    },
    {
        name: "the members registry",
        kind: "members",
        reads: [members("registered"), members("pendingDeposit"), members("releaseAt")],
        request: members("requestWithdrawal"),
        withdraw: members("withdraw"),
    },
    {
        name: "an earlier members registry (withdraw pays the caller)",
        kind: "members",
        reads: [members("registered"), members("pendingDeposit"), members("releaseAt")],
        request: members("requestWithdrawal"),
        withdraw: fn("withdraw()"),
    },
];

/** Every function whose selector identifies a shape. */
export const identifying = (shape) => [...(shape.reads ?? [shape.read]), ...(shape.request ? [shape.request] : []), shape.withdraw];

/** Whether a wait that ends at `releaseAt` is over at chain time `now`, and why not when it is not. */
const waitOf = (releaseAt, now) => (releaseAt <= now
    ? { now: true }
    : { now: false, why: `the wait ends at ${new Date(Number(releaseAt) * 1000).toISOString()} (chain time ${releaseAt})` });

/** The shape whose every identifying member the code holds, or null. */
export function shapeOf(code) {
    if (noCode(code)) return null;
    for (const shape of SHAPES) {
        const fns = identifying(shape);
        if (!fns.every((f) => codePushes(code, toFunctionSelector(f)))) continue;
        if (shape.event && !codePushes(code, toEventSelector(shape.event))) continue;
        return shape;
    }
    return null;
}

/**
 * The plan for `wallet` over the record's registries.
 * `getCode(address)`, `getLogs(address, event)` (the decoded-able raw logs of
 * one event since the deployment block), `readContract({ address, abi,
 * functionName, args })` and `now` (the chain's latest timestamp, seconds as
 * a bigint) are the chain.
 * Returns `[{ registry, address, shape, steps: [{ label, abi, functionName, args, value?, now: bool, why? }], unread? }]`.
 */
export async function planReclaim({ record, wallet, getCode, getLogs, readContract, now }) {
    const out = [];
    for (const [registry, address] of Object.entries(record)) {
        if (!/Registry$/.test(registry) || !isAddress(String(address))) continue;
        const shape = shapeOf(await getCode(address));
        if (!shape) {
            out.push({ registry, address, shape: null, steps: [], unread: "its code matches no registry shape this script knows: nothing is read or sent" });
            continue;
        }
        const steps = [];
        if (shape.kind === "members") {
            const [registered, pending, releaseAt] = await Promise.all(shape.reads.map((f) =>
                readContract({ address, abi: [f], functionName: f.name, args: [wallet] })));
            if (pending > 0n) {
                // The current registry's claim names the address it pays: the wallet's own.
                const to = shape.withdraw.inputs.length ? [wallet] : [];
                steps.push({
                    label: `withdraw(${to.join("")}) — ${pending} wei pending`,
                    abi: [shape.withdraw], functionName: "withdraw", args: to, ...waitOf(releaseAt, now),
                });
            }
            if (registered) {
                steps.push({
                    label: "requestWithdrawal() — the member's stake, then withdraw() after the wait",
                    abi: [shape.request], functionName: "requestWithdrawal", args: [],
                    now: pending === 0n,
                    ...(pending === 0n ? {} : { why: "a pending withdrawal is claimed first; a request now would restart its wait" }),
                });
            }
            out.push({ registry, address, shape: shape.name, steps });
            continue;
        }
        const logs = await getLogs(address, shape.event);
        const seen = new Set();
        for (const log of logs) {
            const { args } = decodeEventLog({ abi: [shape.event], data: log.data, topics: log.topics });
            if (!same(args.registeredBy, wallet)) continue;
            const keyArgs = shape.kind === "keys" ? [args.kind, args.key] : [args.key];
            const id = keyArgs.join("/");
            if (seen.has(id)) continue;
            seen.add(id);
            const state = await readContract({ address, abi: [shape.read], functionName: shape.read.name, args: keyArgs });
            const registeredBy = state[0];
            const withdrawn = shape.kind === "clause" ? state[1] : state[2];
            if (!same(registeredBy, wallet)) continue;
            if (shape.request) {
                // Two calls: the request now, and the claim once its wait has passed.
                if (!withdrawn) {
                    steps.push({
                        label: `requestWithdrawal(${keyArgs.join(", ")}) — the entry's stake, then withdraw after the wait`,
                        abi: [shape.request], functionName: "requestWithdrawal", args: keyArgs, now: true,
                    });
                    continue;
                }
                const releaseAt = await readContract({ address, abi: [shape.pending], functionName: shape.pending.name, args: keyArgs });
                if (releaseAt === 0n) continue;
                steps.push({
                    label: `withdraw(${[...keyArgs, wallet].join(", ")})`,
                    abi: [shape.withdraw], functionName: "withdraw", args: [...keyArgs, wallet], ...waitOf(releaseAt, now),
                    // The entry's key, apart from its request's.
                    nonce: BigInt(keyArgs.at(-1)) + 1n,
                });
                continue;
            }
            if (withdrawn) continue;
            steps.push({
                label: `withdrawDeposit(${keyArgs.join(", ")})`,
                abi: [shape.withdraw], functionName: "withdrawDeposit", args: keyArgs, now: true,
            });
        }
        out.push({ registry, address, shape: shape.name, steps });
    }
    return out;
}

/** The plan as lines of text. */
export function describePlan(plan, wallet) {
    const lines = [`What ${wallet} staked, by registry:`];
    for (const r of plan) {
        lines.push(`\n${r.registry} ${r.address}${r.shape ? ` — ${r.shape}` : ""}`);
        if (r.unread) { lines.push(`  ✗ not read: ${r.unread}`); continue; }
        if (r.steps.length === 0) lines.push("  · nothing staked by this wallet is left to withdraw");
        for (const s of r.steps) lines.push(`  ${s.now ? "→" : "…"} ${s.label}${s.why ? ` (not now: ${s.why})` : ""}`);
    }
    return lines.join("\n");
}

// ── The command ────────────────────────────────────────────────────────────

/** Who acts, from the caller's environment: `{ address, … }` with what
 *  `sendCall` (frontend/scripts/populate-clauses.mjs) sends through, or null.
 *  Never prints a key. */
async function actorFromEnv({ chain, rpcUrl, publicClient }) {
    const set = ["RECLAIM_LEDGER_HD_PATH", "RECLAIM_PRIVATE_KEY", "RECLAIM_VAULT"].filter((name) => process.env[name]);
    if (set.length > 1) throw new Error(`${set.join(" and ")} name different wallets — set one`);
    const seeding = () => import("../frontend/scripts/populate-clauses.mjs");
    const log = (l) => console.error(l);
    if (process.env.RECLAIM_VAULT) {
        const vault = process.env.RECLAIM_VAULT;
        const ownerClients = await (await seeding()).vaultOwnerClients({ chain, rpcUrl, publicClient, vault, log });
        if (ownerClients.length === 0) throw new Error("RECLAIM_VAULT needs its owners: VAULT_OWNER_KEYS, VAULT_LEDGER_HD_PATH or both");
        return { address: vault, vault, ownerClients };
    }
    if (process.env.RECLAIM_LEDGER_HD_PATH) {
        const walletClient = (await seeding()).ledgerWalletClient({ hdPath: process.env.RECLAIM_LEDGER_HD_PATH, rpcUrl, log });
        return { address: walletClient.account.address, walletClient };
    }
    if (process.env.RECLAIM_PRIVATE_KEY) {
        const walletClient = createWalletClient({ account: privateKeyToAccount(process.env.RECLAIM_PRIVATE_KEY), chain, transport: rpcTransport(rpcUrl) });
        return { address: walletClient.account.address, walletClient };
    }
    return null;
}

async function main() {
    const args = process.argv.slice(2);
    const send = args.includes("--send");
    const walletArg = takeFlag(args, "wallet");
    const recordPath = args.find((a) => !a.startsWith("--"));
    if (!recordPath) {
        console.error("usage: reclaim-stakes.mjs <record.json> [--wallet <address>] [--send]");
        process.exit(2);
    }
    const record = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    const rpcUrl = process.env.RPC_URL ?? DEVNET_RPC_URL;
    const publicClient = createPublicClient({ transport: rpcTransport(rpcUrl) });
    const chainId = await publicClient.getChainId();
    if (chainId !== record.chainId) throw new Error(`the node is on chain ${chainId}; the record is chain ${record.chainId}`);
    const chain = chainOf(chainId, rpcUrl, `chain ${chainId}`);

    const actor = await actorFromEnv({ chain, rpcUrl, publicClient });
    if (actor && walletArg && !same(actor.address, walletArg)) {
        throw new Error(`--wallet ${walletArg} is not the acting wallet ${actor.address}`);
    }
    const wallet = actor?.address ?? walletArg;
    if (!wallet || !isAddress(wallet)) throw new Error("no wallet: set RECLAIM_LEDGER_HD_PATH, RECLAIM_PRIVATE_KEY or RECLAIM_VAULT, or pass --wallet <address> for the plan alone");
    if (send && !actor) throw new Error("--send needs a signer: RECLAIM_LEDGER_HD_PATH, RECLAIM_PRIVATE_KEY or RECLAIM_VAULT");

    const fromBlock = BigInt(record.deploymentBlock ?? 0);
    const latest = await publicClient.getBlock({ blockTag: "latest" });
    const plan = await planReclaim({
        record,
        wallet: getAddress(wallet),
        getCode: (address) => publicClient.getCode({ address }),
        getLogs: (address, event) => fetchLogsChunked(publicClient, { address, fromBlock, toBlock: latest.number, events: [event] }),
        readContract: (a) => publicClient.readContract(a),
        now: latest.timestamp,
    });
    console.log(describePlan(plan, getAddress(wallet)));

    const due = plan.flatMap((r) => r.steps.filter((s) => s.now).map((s) => ({ ...s, address: r.address, registry: r.registry })));
    if (!send) {
        console.log(`\nDry run: ${due.length} transaction(s) the contracts allow now; nothing sent. Pass --send to send them.`);
        return;
    }
    const { sendCall } = await import("../frontend/scripts/populate-clauses.mjs");
    for (const step of due) {
        console.log(`\nsending ${step.registry}.${step.label}`);
        // A step that reverts throws, and the steps after it are not sent.
        await sendCall({
            ...actor, publicClient, address: step.address, abi: step.abi, functionName: step.functionName, args: step.args,
            // The mock multisig's nonce: the entry's key, or the registry for a step that names none.
            nonce: step.nonce ?? BigInt(step.args.at(-1) ?? step.address), what: step.label,
        });
        console.log("  ✓ done");
    }
    console.log(`\n${due.length} sent. Run again for a withdrawal whose wait has not ended.`);
}

if (isProgram(import.meta.url)) {
    main().catch(failed("reclaim-stakes"));
}

