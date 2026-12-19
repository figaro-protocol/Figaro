/**
 * The signer's daemon, `src/signer/daemon.ts`, over its socket: what it hands
 * the custody to sign, what it writes to the audit log, what it replies, and
 * how it bounds and separates request lines. The custody here is a stand-in
 * that records each request it is handed, so a test reads the exact values
 * the daemon revived from the wire.
 */

import { describe, it, expect, afterEach } from "vitest";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import type { Address, Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
    validatePolicy, createSignerDaemon, reviveTypedMessage, signerHealth, APPROVE_SELECTOR,
    type SignerPolicy,
} from "../src/signer/index.js";
import type { SignerCustody } from "../src/signer/custody.js";
import { MAX_REQUEST_LINE_CHARS, wireStringify } from "../src/signer/wire.js";
import { buildCommitment, buildDomain } from "../src/index.js";
import { ANVIL_ACCOUNTS, ANVIL_KEYS } from "../../test/fixtures/anvilAccounts.js";

const KEY = ANVIL_KEYS[1] as Hex;
const WALLET = privateKeyToAccount(KEY).address;
const OTHER = ANVIL_ACCOUNTS[2] as Address;
const CORE = "0x1111111111111111111111111111111111111111" as Address;
const VERIFIER = "0x2222222222222222222222222222222222222222" as Address;
const TOKEN = "0x3333333333333333333333333333333333333333" as Address;
const COMMIT_SELECTOR = "0xaaaaaaaa" as Hex;
const COMMIT_DATA = `${COMMIT_SELECTOR}00` as Hex;

function policy(): SignerPolicy {
    const r = validatePolicy({
        chainId: 11155111,
        verifyingContracts: [CORE, VERIFIER],
        contracts: { [CORE]: [COMMIT_SELECTOR], [TOKEN]: [APPROVE_SELECTOR] },
        token: TOKEN,
        ceilings: { perAction: "2000000", perPeriod: "5000000", periodSecs: 86400, perActionNative: "2000000", perPeriodNative: "5000000" },
        egress: ["https://rpc.example"],
        rpcUrl: "https://rpc.example",
    });
    if (!r.ok) throw new Error(r.errors.join("; "));
    return r.policy;
}

interface Stand {
    dir: string;
    socketPath: string;
    auditPath: string;
    journalPath: string;
    /** Every request the custody was handed, in order. */
    typed: unknown[];
    transactions: unknown[];
    /** Every transaction the simulation was handed. */
    simulated: unknown[];
    custody: SignerCustody;
    daemon: ReturnType<typeof createSignerDaemon>;
    audit: () => Array<Record<string, unknown>>;
}

const open: Array<ReturnType<typeof createSignerDaemon>> = [];
afterEach(async () => {
    for (const d of open.splice(0)) await d.close();
});

const freshDir = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "signer-d-")));

/** A listening daemon over a stand-in custody. `sign` replaces what the
 *  custody answers; `simulation` what the simulation answers. */
async function stand(opts: {
    sign?: () => Promise<Hex>;
    simulation?: () => Promise<{ reverted: boolean; revertReason?: string }>;
    nowSecs?: () => number;
} = {}): Promise<Stand> {
    const dir = freshDir();
    const typed: unknown[] = [];
    const transactions: unknown[] = [];
    const simulated: unknown[] = [];
    const sign = opts.sign ?? (async () => "0x5167" as Hex);
    const custody: SignerCustody = {
        address: WALLET,
        signTypedData: async (t) => { typed.push(t); return sign(); },
        signTransaction: async (t) => { transactions.push(t); return sign(); },
    };
    const paths = {
        socketPath: path.join(dir, "signer.sock"),
        auditPath: path.join(dir, "audit.jsonl"),
        journalPath: path.join(dir, "window.jsonl"),
    };
    const daemon = createSignerDaemon({
        policy: policy(), custody, ...paths,
        simulate: async (tx) => { simulated.push(tx); return (opts.simulation ?? (async () => ({ reverted: false })))(); },
        ...(opts.nowSecs && { nowSecs: opts.nowSecs }),
    });
    await daemon.listen();
    open.push(daemon);
    const audit = () => (fs.existsSync(paths.auditPath) ? fs.readFileSync(paths.auditPath, "utf-8").trim().split("\n").filter(Boolean) : [])
        .map((l) => JSON.parse(l) as Record<string, unknown>);
    return { dir, ...paths, typed, transactions, simulated, custody, daemon, audit };
}

type Reply = { id: number; ok: boolean; result?: Record<string, unknown>; error?: string };

/** Write each piece to the socket in turn and collect the reply lines. Ends
 *  when `want` replies have come, when the daemon closes the connection, or
 *  after `waitMs` with no further reply. With `pastEnd`, the client goes on
 *  writing after the daemon has closed its side, and ends on the time alone. */
function converse(socketPath: string, pieces: string[], want: number, waitMs = 4000, pastEnd = false): Promise<{ replies: Reply[]; closed: boolean }> {
    return new Promise((resolve, reject) => {
        const conn = net.connect({ path: socketPath, allowHalfOpen: pastEnd });
        let closed = false;
        const replies: Reply[] = [];
        let buf = "";
        let done = false;
        const finish = (byEnd: boolean) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            conn.destroy();
            resolve({ replies, closed: closed || byEnd });
        };
        const timer = setTimeout(() => finish(false), waitMs);
        conn.on("connect", () => {
            void (async () => {
                for (const piece of pieces) {
                    if (done || conn.destroyed || conn.writableEnded) return;
                    await new Promise<void>((written) => conn.write(piece, () => written()));
                    await new Promise((r) => setTimeout(r, 30));
                }
            })();
        });
        conn.on("data", (chunk) => {
            buf += chunk.toString("utf-8");
            let nl: number;
            while ((nl = buf.indexOf("\n")) >= 0) {
                replies.push(JSON.parse(buf.slice(0, nl)) as Reply);
                buf = buf.slice(nl + 1);
            }
            if (replies.length >= want) finish(false);
        });
        conn.on("end", () => { closed = true; if (!pastEnd) finish(true); });
        conn.on("error", (e: NodeJS.ErrnoException) => (e.code === "EPIPE" || e.code === "ECONNRESET" ? finish(true) : reject(e)));
    });
}

const one = async (s: Stand, line: string) => (await converse(s.socketPath, [`${line}\n`], 1)).replies[0];

/** A commitment the wallet signs as buyer: its bond is 2 × 500,000. */
function commitment(salt = 7n) {
    return buildCommitment({
        processId: ("0x" + "00".repeat(32)) as Hex,
        buyer: WALLET, seller: OTHER, token: TOKEN,
        payment: 500_000n, runningTotal: 500_000n,
        checkoutHash: ("0x" + "11".repeat(32)) as Hex,
        salt, commitDeadline: 9_999_999_999n,
    }, buildDomain(11155111, CORE)).typedData;
}
const typedLine = (id: number, params: unknown = commitment()) => wireStringify({ id, op: "signTypedData", params });

/** A commit transaction as the wire carries it, every quantity a string. */
const WIRE_TX = {
    to: CORE, data: COMMIT_DATA, value: "0", gas: "0x186a0", maxFeePerGas: "10", maxPriorityFeePerGas: "1",
    nonce: "5", chainId: "0xaa36a7", type: "eip1559",
};
const txLine = (id: number, params: unknown = WIRE_TX) => wireStringify({ id, op: "signTransaction", params });

describe("reviveTypedMessage — what it leaves as it is", () => {
    const types = {
        Outer: [
            { name: "n", type: "uint256" }, { name: "i", type: "int8" }, { name: "u", type: "uint" }, { name: "j", type: "int" },
            { name: "list", type: "uint256[]" }, { name: "inner", type: "Inner" }, { name: "who", type: "address" },
        ],
        Inner: [{ name: "m", type: "uint64" }],
    };

    it("returns the message itself for a type the table does not name", () => {
        const message = { n: "42" };
        expect(reviveTypedMessage(types, "Missing", message)).toBe(message);
    });

    it("revives every integer type, signed or not, sized or not, and no array of them", () => {
        const out = reviveTypedMessage(types, "Outer", { n: "1", i: "-2", u: "3", j: "4", list: "5" });
        expect(out).toEqual({ n: 1n, i: -2n, u: 3n, j: 4n, list: "5" });
    });

    it("leaves an integer field that is not a string, or is absent, as it is", () => {
        for (const n of [5, true, null, undefined, { a: 1 }, () => 1]) {
            const out = reviveTypedMessage(types, "Outer", { n });
            expect(out.n).toBe(n);
        }
        expect(reviveTypedMessage(types, "Outer", {})).toEqual({});
    });

    it("leaves a struct field that is not an object as it is", () => {
        const fn = () => 1;
        for (const inner of ["abc", 7, true, null, undefined, fn]) {
            const out = reviveTypedMessage(types, "Outer", { inner });
            expect(out.inner).toBe(inner);
        }
    });

    it("copies a struct it revives, and leaves the message it was handed unchanged", () => {
        const inner = { m: "7" };
        const message = { n: "1", inner };
        const out = reviveTypedMessage(types, "Outer", message);
        expect(out).toEqual({ n: 1n, inner: { m: 7n } });
        expect(message).toEqual({ n: "1", inner: { m: "7" } });
    });
});

describe("signer daemon — what it starts on", () => {
    const paths = (dir: string) => ({
        socketPath: path.join(dir, "signer.sock"), auditPath: path.join(dir, "audit.jsonl"), journalPath: path.join(dir, "window.jsonl"),
    });
    const custody: SignerCustody = { address: WALLET, signTypedData: async () => "0x", signTransaction: async () => "0x" };

    it("takes one custody: refuses both, and refuses neither", () => {
        const refusal = "the signer takes one custody: a keystore key or a Ledger, never both or neither";
        expect(() => createSignerDaemon({ policy: policy(), ...paths(freshDir()), privateKey: KEY, custody })).toThrow(refusal);
        expect(() => createSignerDaemon({ policy: policy(), ...paths(freshDir()) })).toThrow(refusal);
    });

    it("refuses a directory that other users can write", () => {
        const dir = freshDir();
        fs.chmodSync(dir, 0o777);
        expect(() => createSignerDaemon({ policy: policy(), ...paths(dir), custody })).toThrow("is writable by other users");
    });

    it("listens over a file left at its socket's path", async () => {
        const dir = freshDir();
        fs.writeFileSync(path.join(dir, "signer.sock"), "left behind");
        const daemon = createSignerDaemon({ policy: policy(), ...paths(dir), custody });
        await daemon.listen();
        open.push(daemon);
        expect((await signerHealth({ socketPath: path.join(dir, "signer.sock") })).address).toBe(WALLET);
    });

    it("closes before it ever listened, and after closing it answers no one and its socket is gone", async () => {
        const dir = freshDir();
        const daemon = createSignerDaemon({ policy: policy(), ...paths(dir), custody });
        await expect(daemon.close()).resolves.toBeUndefined();
        await daemon.listen();
        expect(fs.existsSync(path.join(dir, "signer.sock"))).toBe(true);
        await daemon.close();
        expect(fs.existsSync(path.join(dir, "signer.sock"))).toBe(false);
        await expect(signerHealth({ socketPath: path.join(dir, "signer.sock") })).rejects.toThrow();
    });

    it("dates the spend journal in seconds of the wall clock when no clock is given", async () => {
        const s = await stand();
        const before = Math.floor(Date.now() / 1000);
        expect((await one(s, typedLine(1))).ok).toBe(true);
        const after = Math.floor(Date.now() / 1000);
        const times = fs.readFileSync(s.journalPath, "utf-8").match(/\d{9,}/g)!.map(Number).filter((n) => n >= before && n <= after);
        expect(times.length).toBeGreaterThan(0);
        expect(fs.readFileSync(s.journalPath, "utf-8")).not.toMatch(/\d{12,}/);
    });
});

describe("signer daemon — typed data", () => {
    it("hands the custody the message with its quantities revived, and replies with its signature", async () => {
        const s = await stand();
        const typedData = commitment();
        expect(await one(s, typedLine(3, typedData))).toEqual({ id: 3, ok: true, result: { signature: "0x5167" } });
        expect(s.typed).toEqual([{
            domain: typedData.domain, types: typedData.types, primaryType: "Commitment", message: typedData.message,
        }]);
        const message = (s.typed[0] as { message: Record<string, unknown> }).message;
        expect(typeof message.payment).toBe("bigint");
        expect(typeof message.commitDeadline).toBe("bigint");
        expect(s.audit()).toEqual([expect.objectContaining({
            op: "signTypedData", allow: true, subject: "Commitment", riskToken: "1000000", riskNative: "0",
        })]);
    });

    it("refuses params that lack a domain, a type table, a primary type or a message, each alone", async () => {
        const s = await stand();
        const whole = commitment() as unknown as Record<string, unknown>;
        const without = (k: string) => Object.fromEntries(Object.entries(whole).filter(([key]) => key !== k));
        const cases = [without("domain"), without("types"), without("primaryType"), without("message"), { ...whole, primaryType: 5 }, { ...whole, primaryType: true }];
        for (const [i, params] of cases.entries()) {
            expect(await one(s, typedLine(i, params))).toEqual({ id: i, ok: false, error: "malformed signTypedData params" });
        }
        expect(await one(s, wireStringify({ id: 9, op: "signTypedData" }))).toEqual({ id: 9, ok: false, error: "malformed signTypedData params" });
        expect(s.typed).toEqual([]);
        expect(s.audit()).toEqual([]);
    });

    it("refuses personal_sign with its reason, and audits it as refused", async () => {
        const s = await stand();
        const reason = "personal_sign is not a protocol operation — refused always";
        expect(await one(s, wireStringify({ id: 4, op: "signMessage", params: { message: "hello" } }))).toEqual({ id: 4, ok: false, error: reason });
        expect(s.audit()).toEqual([expect.objectContaining({
            op: "signMessage", allow: false, reason, subject: "signMessage", riskToken: "0", riskNative: "0",
        })]);
    });

    it("replies with the custody's failure as a refusal, an Error or any other value", async () => {
        const unplugged = await stand({ sign: async () => { throw new Error("device unplugged"); } });
        expect(await one(unplugged, typedLine(1))).toEqual({ id: 1, ok: false, error: "device unplugged" });
        const bare = await stand({ sign: () => Promise.reject("no device") });
        expect(await one(bare, typedLine(2))).toEqual({ id: 2, ok: false, error: "no device" });
    });
});

describe("signer daemon — transactions", () => {
    const REVIVED = {
        to: CORE, data: COMMIT_DATA, value: 0n, gas: 100_000n, maxFeePerGas: 10n, maxPriorityFeePerGas: 1n,
        nonce: 5, chainId: 11155111, type: "eip1559",
    };

    it("hands the custody each quantity as a bigint and the nonce and chain id as numbers, decimal or hex on the wire", async () => {
        const s = await stand();
        expect(await one(s, txLine(1))).toEqual({ id: 1, ok: true, result: { serializedTransaction: "0x5167" } });
        expect(s.transactions).toEqual([REVIVED]);
        const tx = s.transactions[0] as Record<string, unknown>;
        for (const k of ["value", "gas", "maxFeePerGas", "maxPriorityFeePerGas"]) expect(typeof tx[k], k).toBe("bigint");
        for (const k of ["nonce", "chainId"]) expect(typeof tx[k], k).toBe("number");
        expect(s.simulated).toEqual([{ to: CORE, data: COMMIT_DATA, value: 0n }]);
        expect(s.audit()).toEqual([expect.objectContaining({
            op: "signTransaction", allow: true, subject: `${CORE}:${COMMIT_SELECTOR}`, riskToken: "0", riskNative: "1000000",
        })]);
    });

    it("revives a legacy transaction's gas price", async () => {
        const s = await stand();
        const legacy = { to: CORE, data: COMMIT_DATA, value: "0x0", gas: "100000", gasPrice: "0x7", nonce: "0", chainId: "11155111", type: "legacy" };
        expect((await one(s, txLine(1, legacy))).ok).toBe(true);
        expect(s.transactions).toEqual([{ to: CORE, data: COMMIT_DATA, value: 0n, gas: 100_000n, gasPrice: 7n, nonce: 0, chainId: 11155111, type: "legacy" }]);
        expect(typeof (s.transactions[0] as { gasPrice: unknown }).gasPrice).toBe("bigint");
    });

    it("leaves a quantity that is no number string as it is, and the gate refuses it", async () => {
        const s = await stand();
        for (const [i, gas] of ["abc", "0x", "12 ", "-5", null].entries()) {
            const reply = await one(s, txLine(i, { ...WIRE_TX, gas }));
            expect(reply.ok, String(gas)).toBe(false);
        }
        expect(s.transactions).toEqual([]);
        expect(s.simulated).toEqual([]);
    });

    it("hands the custody a quantity the wire carries as a number as that number", async () => {
        const s = await stand();
        expect((await one(s, txLine(1, { ...WIRE_TX, gas: 100000, nonce: 5, chainId: 11155111 }))).ok).toBe(true);
        expect(s.transactions).toEqual([{ ...REVIVED, gas: 100000 }]);
        expect(typeof (s.transactions[0] as { gas: unknown }).gas).toBe("number");
    });

    it("refuses at the gate without simulating, and audits the refusal once under the target and the selector", async () => {
        const s = await stand();
        const reply = await one(s, txLine(2, { ...WIRE_TX, to: OTHER }));
        expect(reply.id).toBe(2);
        expect(reply.ok).toBe(false);
        expect(reply.error).toMatch(/allowlist/);
        expect(s.simulated).toEqual([]);
        expect(s.transactions).toEqual([]);
        expect(s.audit()).toEqual([expect.objectContaining({ op: "signTransaction", allow: false, reason: reply.error, subject: `${OTHER}:${COMMIT_SELECTOR}` })]);
    });

    it("names an empty call data as empty in the audit, and an absent one as 0x", async () => {
        const s = await stand();
        expect((await one(s, txLine(1, { ...WIRE_TX, data: "" }))).ok).toBe(false);
        const { data: _absent, ...noData } = WIRE_TX;
        expect((await one(s, txLine(2, noData))).ok).toBe(false);
        expect(s.audit().map((l) => l.subject)).toEqual([`${CORE}:`, `${CORE}:0x`]);
    });

    it("refuses on the simulation's veto, audits the veto and signs nothing", async () => {
        const s = await stand({ simulation: async () => ({ reverted: true, revertReason: "SellerNotStaked" }) });
        const reply = await one(s, txLine(6));
        expect(reply).toEqual({ id: 6, ok: false, error: expect.stringMatching(/simulation reverted: SellerNotStaked/) });
        expect(s.transactions).toEqual([]);
        expect(s.audit()).toEqual([expect.objectContaining({ op: "signTransaction", allow: false, reason: reply.error, subject: `${CORE}:${COMMIT_SELECTOR}` })]);
        expect(fs.existsSync(s.journalPath)).toBe(false);
    });
});

describe("signer daemon — request lines", () => {
    const HEALTH_OK = { ok: true, result: { status: "ok", address: WALLET } };
    const MALFORMED = { id: -1, ok: false, error: "malformed request" };
    const OVERSIZE = { id: -1, ok: false, error: `request line exceeds ${MAX_REQUEST_LINE_CHARS} characters — connection closed` };
    const health = (id: number) => wireStringify({ id, op: "health" });

    it("answers an empty line as malformed and goes on to the next line", async () => {
        const s = await stand();
        const { replies } = await converse(s.socketPath, [`\n${health(1)}\n`], 2);
        expect(replies).toEqual([MALFORMED, { id: 1, ...HEALTH_OK }]);
    });

    it("answers a line that is no request as malformed and goes on to the lines after it in the same write", async () => {
        const s = await stand();
        const { replies } = await converse(s.socketPath, [`not json\n${health(1)}\n{"id":"x","op":"health"}\n${health(2)}\n`], 4);
        // A malformed line is answered as it is read; a request is answered once it has run.
        expect(replies).toEqual([MALFORMED, MALFORMED, { id: 1, ...HEALTH_OK }, { id: 2, ...HEALTH_OK }]);
    });

    it("serves a line of exactly the bound, and refuses one character more", async () => {
        const s = await stand();
        const padded = (length: number) => health(1) + " ".repeat(length - health(1).length);
        const atBound = await converse(s.socketPath, [`${padded(MAX_REQUEST_LINE_CHARS)}\n`], 1);
        expect(atBound.replies).toEqual([{ id: 1, ...HEALTH_OK }]);
        const past = await converse(s.socketPath, [`${padded(MAX_REQUEST_LINE_CHARS + 1)}\n`], 1);
        expect(past.replies).toEqual([OVERSIZE]);
    });

    it("holds an unfinished line of exactly the bound, and refuses one of one character more before its end comes", async () => {
        const s = await stand();
        const padded = (length: number) => health(1) + " ".repeat(length - health(1).length);
        const held = await converse(s.socketPath, [padded(MAX_REQUEST_LINE_CHARS)], 1, 700);
        expect(held.replies).toEqual([]);
        const finished = await converse(s.socketPath, [padded(MAX_REQUEST_LINE_CHARS), "\n"], 1);
        expect(finished.replies).toEqual([{ id: 1, ...HEALTH_OK }]);
        const past = await converse(s.socketPath, [padded(MAX_REQUEST_LINE_CHARS + 1)], 1);
        expect(past.replies).toEqual([OVERSIZE]);
    });

    it("reads nothing more on a connection it refused: a request sent after the oversize line is never signed", async () => {
        const s = await stand();
        const junk = "x".repeat(MAX_REQUEST_LINE_CHARS + 1);
        const { replies, closed } = await converse(s.socketPath, [junk, `\n${typedLine(1)}\n`, `${typedLine(2)}\n`], 3, 1200, true);
        expect(replies).toEqual([OVERSIZE]);
        expect(closed).toBe(true);
        expect(s.typed).toEqual([]);
        expect(s.audit()).toEqual([]);
        expect((await signerHealth({ socketPath: s.socketPath })).address).toBe(WALLET);
    });
});
