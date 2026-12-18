/**
 * @figaro-protocol/sdk/signer — the policy signer daemon.
 *
 * A separate PROCESS that holds the key (F1) and exposes signing as an
 * operation over a local UNIX socket. Every request passes the out-of-model
 * policy gate (F2, F3) before anything is signed; every decision is audited.
 * The key exists only in this process, or only on the Ledger it signs
 * through (./custody.ts) — the socket carries signatures out, never key
 * bytes, and `signMessage` (personal_sign) is refused always: it
 * is not a protocol operation and a free-form signature is a blank check.
 */

import { errorMessage } from "../types.js";
import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";
import {
    createPublicClient, http,
    type Address, type Hex, type PublicClient, type TransactionSerializable,
} from "viem";
import { keyCustody, type SignerCustody } from "./custody.js";
import { traceBalanceDelta } from "../balanceTrace.js";
import {
    evaluateSimulation, evaluateTransaction, evaluateTypedData,
    type GateDecision, type SimulationOutcome, type TypedDataRequest,
} from "./gate.js";
import { QUANTITY_TX_FIELDS, readQuantity, type SignerPolicy } from "./policy.js";
import { appendAudit } from "./audit.js";
import { SpendJournal } from "./window.js";
import { assertOneDir, assertPrivateDir } from "./paths.js";
import { MAX_REQUEST_LINE_CHARS, parseRequest, wireStringify, type WireResponse } from "./wire.js";

export interface SignerDaemonOptions {
    /** A policy that already passed `validatePolicy`. */
    policy: SignerPolicy;
    /** The decrypted key — never leaves this process. Exactly one of
     *  `privateKey` and `custody`. */
    privateKey?: Hex;
    /** A custody that signs for the daemon — a Ledger's (`ledgerCustody`),
     *  whose key never leaves the device. Exactly one of `privateKey` and
     *  `custody`. */
    custody?: SignerCustody;
    socketPath: string;
    auditPath: string;
    journalPath: string;
    /** Injectable simulation (tests); defaults to `eth_call`, then the
     *  asset trace (`traceTokenDelta`), against the policy's RPC. */
    simulate?: (tx: { to: Address; data: Hex; value: bigint }) => Promise<SimulationOutcome>;
    /** Injectable clock (tests); defaults to wall time. */
    nowSecs?: () => number;
}

export interface SignerDaemon {
    address: Address;
    listen(): Promise<void>;
    close(): Promise<void>;
}

/** Convert a wire message's string quantities back to bigint per the typed
 *  data's own type table — nested structs included. The wire carries no
 *  BigInt; viem's signTypedData wants real ones. */
export function reviveTypedMessage(
    types: Record<string, { name: string; type: string }[]>,
    typeName: string,
    message: Record<string, unknown>,
): Record<string, unknown> {
    const fields = types[typeName];
    if (!fields) return message;
    const out: Record<string, unknown> = { ...message };
    for (const f of fields) {
        const v = out[f.name];
        if (/^u?int\d*$/.test(f.type) && typeof v === "string") {
            const quantity = readQuantity(v.replace(/^-(?=[0-9]+$)/, ""));
            if (quantity === null) throw new Error(`typed data ${f.name} is not a quantity`);
            out[f.name] = v.startsWith("-") ? -quantity : quantity;
        } else if (types[f.type] && typeof v === "object" && v !== null) {
            out[f.name] = reviveTypedMessage(types, f.type, v as Record<string, unknown>);
        }
    }
    return out;
}

/** Revive a serialized transaction's quantity fields. */
function reviveTx(params: Record<string, unknown>): TransactionSerializable {
    const out: Record<string, unknown> = { ...params };
    for (const k of QUANTITY_TX_FIELDS) {
        const v = typeof out[k] === "string" ? readQuantity(out[k]) : null;
        if (v !== null) out[k] = k === "nonce" || k === "chainId" ? Number(v) : v;
    }
    return out as unknown as TransactionSerializable;
}

/**
 * The asset trace: the wallet's balance of the policy's token, read before
 * and after the transaction inside one `eth_simulateV1` block
 * (`traceBalanceDelta`). The daemon names the token it measures, so the
 * trace depends on no discovery of which assets the transaction touches.
 *
 * A node that does not serve `eth_simulateV1` yields no delta, and the
 * `eth_call` before the trace is the bound that runs. Every other failure (an
 * error from the node, the transaction reverting inside the simulation, a
 * result of any other shape) yields `traceError`, which refuses the signature.
 */
async function traceTokenDelta(
    client: PublicClient,
    wallet: Address,
    token: Address,
    tx: { to: Address; data: Hex; value: bigint },
): Promise<{ tokenDelta?: bigint; traceError?: string }> {
    const trace = await traceBalanceDelta(client, token, wallet, [
        { from: wallet, to: tx.to, data: tx.data, value: tx.value, label: "the transaction" },
    ]);
    if (trace.kind === "unserved") return {};
    if (trace.kind === "failed") return { traceError: trace.reason };
    return { tokenDelta: trace.delta };
}

export function createSignerDaemon(opts: SignerDaemonOptions): SignerDaemon {
    const { policy, socketPath, auditPath, journalPath } = opts;
    // The journal bounds the period and the audit log is the owner's record:
    // neither sits where other users can write.
    assertOneDir({ socketPath, auditPath, journalPath });
    assertPrivateDir(path.dirname(socketPath));
    if ((opts.privateKey === undefined) === (opts.custody === undefined)) {
        throw new Error("the signer takes one custody: a keystore key or a Ledger, never both or neither");
    }
    const account: SignerCustody = opts.custody ?? keyCustody(opts.privateKey as Hex);
    const journal = new SpendJournal(journalPath, policy.ceilings.periodSecs);
    const nowSecs = opts.nowSecs ?? (() => Math.floor(Date.now() / 1000));

    const publicClient = createPublicClient({ transport: http(policy.rpcUrl) });
    const simulate = opts.simulate ?? (async (tx): Promise<SimulationOutcome> => {
        try {
            await publicClient.call({ account: account.address, to: tx.to, data: tx.data, value: tx.value });
        } catch (e) {
            return { reverted: true, revertReason: e instanceof Error ? e.message.split("\n")[0] : String(e) };
        }
        return { reverted: false, ...(await traceTokenDelta(publicClient, account.address, policy.token, tx)) };
    });

    const audit = (op: string, d: GateDecision, subject: string) => appendAudit(auditPath, {
        ts: new Date().toISOString(),
        op,
        allow: d.allow,
        reason: d.reason,
        subject,
        riskToken: d.risk.token.toString(),
        riskNative: d.risk.native.toString(),
    });

    // Serialize the gate's check-sign-record so pipelined requests cannot read
    // the same spend window before either records — a TOCTOU that let two
    // requests in one socket write each pass the per-period ceiling (the check
    // reads `journal.spent()`, then `await`s the signature, and records only
    // after). The daemon holds one key over one window, so one-at-a-time is the
    // correct and complete fix.
    let signingChain: Promise<unknown> = Promise.resolve();
    function runExclusive<T>(fn: () => Promise<T>): Promise<T> {
        const result = signingChain.then(fn, fn);
        signingChain = result.then(() => undefined, () => undefined);
        return result;
    }

    async function handle(req: NonNullable<ReturnType<typeof parseRequest>>): Promise<WireResponse> {
        if (req.op === "health") {
            return { id: req.id, ok: true, result: { status: "ok", address: account.address } };
        }
        if (req.op === "signMessage") {
            const d: GateDecision = {
                allow: false, risk: { token: 0n, native: 0n },
                reason: "personal_sign is not a protocol operation — refused always",
            };
            audit(req.op, d, "signMessage");
            return { id: req.id, ok: false, error: d.reason };
        }
        const params = req.params ?? {};

        if (req.op === "signTypedData") {
            const typed = params as unknown as {
                domain: Record<string, unknown>;
                types: Record<string, { name: string; type: string }[]>;
                primaryType: string;
                message: Record<string, unknown>;
            };
            if (!typed.domain || !typed.types || typeof typed.primaryType !== "string" || !typed.message) {
                return { id: req.id, ok: false, error: "malformed signTypedData params" };
            }
            const decision = evaluateTypedData(
                policy, account.address,
                typed as unknown as TypedDataRequest,
                journal.spent(nowSecs()),
            );
            audit(req.op, decision, typed.primaryType);
            if (!decision.allow) return { id: req.id, ok: false, error: decision.reason };

            const signature = await account.signTypedData({
                domain: typed.domain,
                types: typed.types,
                primaryType: typed.primaryType,
                message: reviveTypedMessage(typed.types, typed.primaryType, typed.message),
            } as unknown as Parameters<SignerCustody["signTypedData"]>[0]);
            journal.record(nowSecs(), decision.risk.token, decision.risk.native);
            return { id: req.id, ok: true, result: { signature } };
        }

        // signTransaction
        const tx = reviveTx(params);
        // The gate reads the transaction that is signed, whole: every field
        // it carries, the fee and the chain among them.
        const decision = evaluateTransaction(
            policy, tx as unknown as Record<string, unknown>, journal.spent(nowSecs()),
        );
        const subject = `${String((tx as { to?: string }).to)}:${String((tx as { data?: string }).data ?? "0x").slice(0, 10)}`;
        if (!decision.allow) {
            audit(req.op, decision, subject);
            return { id: req.id, ok: false, error: decision.reason };
        }
        const sim = await simulate({
            to: (tx as { to?: Address }).to as Address,
            data: ((tx as { data?: Hex }).data ?? "0x") as Hex,
            value: (tx as { value?: bigint }).value ?? 0n,
        });
        const veto = evaluateSimulation(policy, sim);
        const finalDecision = veto.allow ? decision : veto;
        audit(req.op, finalDecision, subject);
        if (!finalDecision.allow) return { id: req.id, ok: false, error: finalDecision.reason };

        const serializedTransaction = await account.signTransaction(tx);
        journal.record(nowSecs(), decision.risk.token, decision.risk.native);
        return { id: req.id, ok: true, result: { serializedTransaction } };
    }

    let server: net.Server | null = null;

    return {
        address: account.address,
        listen(): Promise<void> {
            return new Promise((resolve, reject) => {
                if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath);
                server = net.createServer((conn) => {
                    let buffer = "";
                    let refused = false;
                    /** A line past the bound: refuse it, drop what is held,
                     *  and close the connection — nothing more is read on it. */
                    const refuseOversize = () => {
                        refused = true;
                        buffer = "";
                        conn.end(`${wireStringify({
                            id: -1, ok: false,
                            error: `request line exceeds ${MAX_REQUEST_LINE_CHARS} characters — connection closed`,
                        })}\n`);
                    };
                    // A reply still in flight when the connection closed (the
                    // refusal above, or a client gone) fails on this socket
                    // alone; it never reaches the process that holds the key.
                    conn.on("error", () => {
                        refused = true;
                        buffer = "";
                    });
                    conn.on("data", (chunk) => {
                        if (refused) return;
                        buffer += chunk.toString("utf-8");
                        let nl: number;
                        while ((nl = buffer.indexOf("\n")) >= 0) {
                            if (nl > MAX_REQUEST_LINE_CHARS) return refuseOversize();
                            const line = buffer.slice(0, nl);
                            buffer = buffer.slice(nl + 1);
                            const req = parseRequest(line);
                            if (!req) {
                                conn.write(`${wireStringify({ id: -1, ok: false, error: "malformed request" })}\n`);
                                continue;
                            }
                            runExclusive(() => handle(req))
                                .then((res) => conn.write(`${wireStringify(res)}\n`))
                                .catch((e) => conn.write(`${wireStringify({
                                    id: req.id, ok: false,
                                    error: errorMessage(e),
                                })}\n`));
                        }
                        if (buffer.length > MAX_REQUEST_LINE_CHARS) refuseOversize();
                    });
                });
                server.on("error", reject);
                server.listen(socketPath, () => {
                    // Owner-only: the socket is the signing capability.
                    fs.chmodSync(socketPath, 0o600);
                    resolve();
                });
            });
        },
        close(): Promise<void> {
            return new Promise((resolve) => {
                if (!server) return resolve();
                server.close(() => {
                    if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath);
                    resolve();
                });
            });
        },
    };
}
