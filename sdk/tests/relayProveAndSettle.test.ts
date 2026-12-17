/**
 * `proveAndSettle` starts the relay program, submits the buyer's resolve, waits for the
 * verifier's `ProcessResolved`, and stops the relay. The relay is a stand-in program
 * (`FAKE_RELAY` names what it serves and when it exits); the chain is a stand-in JSON-RPC
 * endpoint whose logs the test chooses. The clock is frozen where a time limit is read, so
 * the test moves it to the unit.
 */
import { createServer, type Server } from "node:http";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { encodeAbiParameters, encodeEventTopics, type Hex } from "viem";
import { BATCH_VERIFIER_ABI } from "../src/abis.js";
import { proveAndSettle, type BuyerResolve } from "../src/relay/index.js";
import type { Commitment } from "../src/types.js";

const VERIFIER = "0x00000000000000000000000000000000000000b1" as const;
const BUYER = "0x00000000000000000000000000000000000000c2" as const;
const KEY = ("0x" + "11".repeat(32)) as Hex;
const PROCESS = ("0x" + "22".repeat(32)) as Hex;
const SIG = ("0x" + "00".repeat(65)) as Hex;
const AUTH = "0xabcdef" as Hex;
const OUT_OF_STEP = "the verifier's root is not a state this relay holds";

const RELAY_SOURCE = `#!/usr/bin/env node
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const fake = JSON.parse(process.env.FAKE_RELAY);
const log = (line) => { if (fake.logFile) fs.appendFileSync(fake.logFile, line + "\\n"); };
if (fake.envOut) fs.writeFileSync(fake.envOut, JSON.stringify({ pid: process.pid, env: process.env }));
fs.writeFileSync(process.env.STATE_PATH, "{}");
process.on("SIGTERM", () => {
    if (fake.removeStateOnTerm) fs.rmSync(path.dirname(process.env.STATE_PATH), { recursive: true, force: true });
    setTimeout(() => process.exit(0), fake.termDelay || 0);
});
if (fake.stdout) process.stdout.write(fake.stdout);
if (fake.stderr) process.stderr.write(fake.stderr);
const leave = (how) => setTimeout(() => (how === "signal" ? process.kill(process.pid, "SIGKILL") : process.exit(how)), 300);
if (fake.exitNow !== undefined) leave(fake.exitNow);
if (fake.listen === false) {
    setInterval(() => {}, 1000);
} else {
    const [host, port] = process.env.LISTEN_ADDR.split(":");
    http.createServer((req, res) => {
        res.setHeader("content-type", "application/json");
        if (req.url === "/submit") {
            let body = "";
            req.on("data", (c) => (body += c));
            req.on("end", () => {
                log("submit " + body);
                res.end(JSON.stringify({ id: fake.submitId === undefined ? 1 : fake.submitId }));
                if (fake.exitAfterSubmit !== undefined) leave(fake.exitAfterSubmit);
            });
            return;
        }
        log("status");
        if (fake.statusHttp) { res.statusCode = fake.statusHttp; res.end("{}"); return; }
        res.end(JSON.stringify({
            wire_format_version: 1, chain_id: 31337, batch_verifier: process.env.BATCH_VERIFIER_ADDRESS,
            program_vkey: "0x" + "00".repeat(32), browser_submit_origins: [], state_root: "0x00",
            pending_ops: 0, pending_usage_claims: 0, batches_settled: 0, ...fake.status,
        }));
    }).listen(Number(port), host);
}
`;

interface Fake {
    submitId?: number;
    status?: Record<string, unknown>;
    statusHttp?: number;
    listen?: boolean;
    exitNow?: number | "signal";
    exitAfterSubmit?: number | "signal";
    stdout?: string;
    stderr?: string;
    termDelay?: number;
    removeStateOnTerm?: boolean;
}

let chain: Server;
let rpcUrl: string;
let dir: string;
let relayBinary: string;
let seq = 0;
/** Every JSON-RPC request the stand-in chain has answered. */
let requests: { method: string; params: any[] }[] = [];
/** The logs the stand-in chain answers an `eth_getLogs` with, by the event's first topic. */
let logsFor: (topic: string, filter: any) => unknown[] = () => [];

const topicOf = (eventName: "ProcessResolved" | "BatchSettled") =>
    encodeEventTopics({ abi: BATCH_VERIFIER_ABI, eventName } as any)[0] as string;

beforeAll(async () => {
    chain = createServer((req, res) => {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
            const rpc = JSON.parse(body);
            requests.push({ method: rpc.method, params: rpc.params });
            const result = rpc.method === "eth_blockNumber" ? "0x1"
                : rpc.method === "eth_getLogs" ? logsFor(rpc.params[0].topics[0], rpc.params[0]) : null;
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }));
        });
    });
    await new Promise<void>((r) => chain.listen(0, "127.0.0.1", r));
    const address = chain.address();
    rpcUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-relay-run-"));
    relayBinary = path.join(dir, "relay.js");
    fs.writeFileSync(relayBinary, RELAY_SOURCE, { mode: 0o755 });
});

afterAll(async () => {
    await new Promise((r) => chain.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
});

afterEach(() => {
    vi.useRealTimers();
    requests = [];
    logsFor = () => [];
});

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

const BY_SIGNATURE: BuyerResolve = { processId: PROCESS, runningTotal: 1n, commitments: [] as Commitment[], buyerSignature: SIG };
const BY_WALLET_CODE: BuyerResolve = { processId: PROCESS, runningTotal: 12345n, commitments: [] as Commitment[], walletAuthorization: AUTH };

/** One run: the stand-in relay's files are named in `FAKE_RELAY`. */
function start(fake: Fake, extra: { timeoutMs?: number; fromBlock?: bigint; env?: Record<string, string>; resolve?: BuyerResolve; binary?: string } = {}) {
    const id = ++seq;
    const files = { envOut: path.join(dir, `env-${id}.json`), logFile: path.join(dir, `log-${id}.txt`) };
    const run = () => proveAndSettle(
        {
            relayBinary: extra.binary ?? relayBinary, rpcUrl, batchVerifier: VERIFIER, submitterKey: KEY,
            ...(extra.timeoutMs !== undefined && { timeoutMs: extra.timeoutMs }),
            ...(extra.fromBlock !== undefined && { fromBlock: extra.fromBlock }),
            env: { FAKE_RELAY: JSON.stringify({ ...fake, ...files }), ...extra.env },
        },
        extra.resolve ?? BY_SIGNATURE,
    );
    const lines = () => (fs.existsSync(files.logFile) ? fs.readFileSync(files.logFile, "utf8").split("\n").filter(Boolean) : []);
    const env = () => JSON.parse(fs.readFileSync(files.envOut, "utf8")) as { pid: number; env: Record<string, string> };
    return { run, lines, env, files };
}

const outcome = (p: Promise<unknown>) => p.then((v) => ({ value: v, error: null as Error | null }), (e: Error) => ({ value: null, error: e }));

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

// ── The logs of a landed batch ───────────────────────────────────────────────

const hash = (n: number) => ("0x" + n.toString(16).padStart(64, "0")) as Hex;
const T_RESOLVED = hash(0x50);
const T_HIGHER = hash(0x90);
const T_LOWER = hash(0x10);

function log(topics: string[], data: Hex, transactionHash: Hex, blockNumber: number) {
    return {
        address: VERIFIER, blockHash: hash(0xb10c), blockNumber: "0x" + blockNumber.toString(16), data,
        logIndex: "0x0", removed: false, topics, transactionHash, transactionIndex: "0x0",
    };
}
const resolvedLog = () => log(
    encodeEventTopics({ abi: BATCH_VERIFIER_ABI, eventName: "ProcessResolved", args: { processId: PROCESS, buyer: BUYER } } as any) as string[],
    encodeAbiParameters([{ type: "uint256" }], [1n]), T_RESOLVED, 7,
);
const settledLog = (batchId: bigint, transactionHash: Hex) => log(
    encodeEventTopics({ abi: BATCH_VERIFIER_ABI, eventName: "BatchSettled", args: { batchId, prevStateRoot: hash(1), newStateRoot: hash(2) } } as any) as string[],
    encodeAbiParameters([{ type: "uint256" }], [3n]), transactionHash, 7,
);

function landed(settled: unknown[]) {
    logsFor = (topic) => (topic === topicOf("ProcessResolved") ? [resolvedLog()] : topic === topicOf("BatchSettled") ? settled : []);
}

// ── The landing ──────────────────────────────────────────────────────────────

describe("proveAndSettle: the landing", () => {
    it("returns the transaction that resolved the process and the batch id of that transaction alone", async () => {
        // The logs of other transactions in the block come first, one with a hash above and one below.
        landed([settledLog(5n, T_HIGHER), settledLog(6n, T_LOWER), settledLog(9n, T_RESOLVED)]);
        const r = start({}, { fromBlock: 7n });
        const result = await r.run();
        expect(result).toEqual({ transactionHash: T_RESOLVED, blockNumber: 7n, batchId: 9n });
    }, 30_000);

    it("reads the verifier's logs from the block the chain was at when it began", async () => {
        landed([settledLog(9n, T_RESOLVED)]);
        await start({}).run();
        const resolvedQuery = requests.find((q) => q.method === "eth_getLogs" && q.params[0].topics[0] === topicOf("ProcessResolved"));
        expect(resolvedQuery?.params[0].fromBlock).toBe("0x1");
        expect(resolvedQuery?.params[0].topics[1]).toBe(PROCESS);
    }, 30_000);

    it("refuses a resolution whose transaction has no BatchSettled, in its own words", async () => {
        landed([settledLog(5n, T_HIGHER), settledLog(6n, T_LOWER)]);
        const { error } = await outcome(start({}).run());
        expect(error?.message).toContain("the verifier resolved the process without a BatchSettled in the same transaction");
    }, 30_000);

    it("starts the relay with the settings it names, over those the caller's environment gives", async () => {
        landed([settledLog(9n, T_RESOLVED)]);
        const r = start({}, { fromBlock: 7n, env: { RPC_URL: "http://wrong", SEQUENCER_PRIVATE_KEY: "0xwrong", FIGARO_CUSTOM: "kept" } });
        await r.run();
        const { env } = r.env();
        expect(env.RPC_URL).toBe(rpcUrl);
        expect(env.BATCH_VERIFIER_ADDRESS).toBe(VERIFIER);
        expect(env.FIGARO_CORE_ADDRESS).toBe(VERIFIER);
        expect(env.SEQUENCER_PRIVATE_KEY).toBe(KEY);
        expect(env.REBUILD_FROM_CHAIN).toBe("1");
        expect(env.REBUILD_FROM_BLOCK).toBe("7");
        expect(env.FIGARO_CUSTOM).toBe("kept");
        expect(env.LISTEN_ADDR).toMatch(/^127\.0\.0\.1:\d+$/);
        expect(env.STATE_PATH).toMatch(/figaro-relay-[^/]+\/state\.json$/);
        expect(path.dirname(env.STATE_PATH).startsWith(os.tmpdir())).toBe(true);
    }, 30_000);

    it("reads from genesis when no block is named", async () => {
        landed([settledLog(9n, T_RESOLVED)]);
        const r = start({});
        await r.run();
        expect(r.env().env.REBUILD_FROM_BLOCK).toBe("0");
    }, 30_000);

    it("submits a resolve by signature as a Resolve, with the process and the running total", async () => {
        landed([settledLog(9n, T_RESOLVED)]);
        const r = start({});
        await r.run();
        const body = JSON.parse(r.lines().find((l) => l.startsWith("submit "))!.slice(7));
        expect(body.operation.Resolve.process_id).toBe(PROCESS);
        expect(body.operation.Resolve.running_total).toBe("1");
    }, 30_000);

    it("submits a resolve by wallet code with each value in its own field, and names the operation the relay numbered", async () => {
        const r = start({ submitId: 4, status: { dead_lettered_ops: 1, dropped_ops: [{ id: 4, reason: "wallet code said no" }] } }, { resolve: BY_WALLET_CODE });
        const { error } = await outcome(r.run());
        const body = JSON.parse(r.lines().find((l) => l.startsWith("submit "))!.slice(7));
        expect(body.operation.ResolveByWalletCode).toMatchObject({
            process_id: PROCESS, running_total: "12345", commitments: [], authorization: AUTH,
        });
        expect(error?.message).toContain("the relay refused the resolve (operation 4): wallet code said no");
    }, 30_000);

    it("stops the relay, and deletes its state directory with the file in it, once the batch has landed", async () => {
        landed([settledLog(9n, T_RESOLVED)]);
        const r = start({ termDelay: 400 });
        await r.run();
        const { pid, env } = r.env();
        expect(alive(pid), "the relay is dead when the call returns").toBe(false);
        expect(fs.existsSync(path.dirname(env.STATE_PATH))).toBe(false);
    }, 30_000);

    it("stops the relay and clears its state directory when the call fails, too", async () => {
        const r = start({ termDelay: 400, status: { dead_lettered_ops: 1 } });
        const { error } = await outcome(r.run());
        expect(error?.message).toContain("the relay dropped an operation");
        const { pid, env } = r.env();
        expect(alive(pid)).toBe(false);
        expect(fs.existsSync(path.dirname(env.STATE_PATH))).toBe(false);
    }, 30_000);

    it("keeps the call's own result when the relay has already removed its state directory", async () => {
        const r = start({ termDelay: 100, removeStateOnTerm: true, status: { dead_lettered_ops: 1 } });
        const { error } = await outcome(r.run());
        expect(error?.message).toContain("the relay dropped an operation");
    }, 30_000);
});

// ── A relay that does not start, or leaves ───────────────────────────────────

describe("proveAndSettle: a relay that does not stay", () => {
    it("reports a program that cannot be started, with the error that says so", async () => {
        const { error } = await outcome(start({}, { binary: path.join(dir, "no-such-relay"), timeoutMs: 4_000 }).run());
        expect(error).not.toBeNull();
        expect(error!.message).toContain("--- the relay's output ---");
        expect(error!.message).toContain("ENOENT");
        expect(error!.message).not.toContain("NaN");
    }, 30_000);

    it("reports the relay's code and both of its streams when it exits before it is ready", async () => {
        const { error } = await outcome(start({ listen: false, exitNow: 3, stdout: "said on stdout\n", stderr: "said on stderr\n" }, { timeoutMs: 20_000 }).run());
        expect(error?.message).toContain("the relay exited with 3 before it was ready");
        expect(error?.message).toContain("said on stdout\n");
        expect(error?.message).toContain("said on stderr\n");
        expect(error?.message).not.toContain("NaN");
    }, 30_000);

    it("reports a relay ended by a signal, whose code is null, before it is ready", async () => {
        const { error } = await outcome(start({ listen: false, exitNow: "signal" }, { timeoutMs: 20_000 }).run());
        expect(error?.message).toContain("the relay exited with null before it was ready");
    }, 30_000);

    it("reports the relay's code when it exits after it took the resolve, before the batch landed", async () => {
        const { error } = await outcome(start({ exitAfterSubmit: 4 }, { timeoutMs: 20_000 }).run());
        expect(error?.message).toContain("the relay exited with 4 before the batch landed");
    }, 30_000);

    it("reports a relay ended by a signal after it took the resolve", async () => {
        const { error } = await outcome(start({ exitAfterSubmit: "signal" }, { timeoutMs: 20_000 }).run());
        expect(error?.message).toContain("the relay exited with null before the batch landed");
    }, 30_000);
});

// ── What the relay says while the batch has not landed ───────────────────────

describe("proveAndSettle: what the relay says of its queue", () => {
    it("reads a count of dropped operations that is not above zero as no drop", async () => {
        // `-1` is no count a relay serves; a client that reads "not zero" as a drop would stop here.
        const r = start({ status: { dead_lettered_ops: -1 } }, { timeoutMs: 3_000 });
        vi.useFakeTimers({ toFake: ["Date"] });
        const start0 = Date.now();
        vi.setSystemTime(start0);
        const p = outcome(r.run());
        await delay(1_500);
        vi.setSystemTime(start0 + 3_001);
        const { error } = await p;
        expect(error?.message).toContain("no batch resolved the process within the timeout");
    }, 30_000);

    it("reports the relay's own words when the verifier's root moved past its state", async () => {
        const { error } = await outcome(start({ status: { dead_lettered_ops: 0, last_settle_error: OUT_OF_STEP } }, { timeoutMs: 20_000 }).run());
        expect(error?.message).toContain("another batch landed on the verifier after this relay rebuilt its state");
        expect(error?.message).toContain(OUT_OF_STEP);
    }, 30_000);

    it("names an operation's own entry only for the id the relay answered, never an entry with a larger id", async () => {
        const { error } = await outcome(start({
            submitId: 5,
            status: { dead_lettered_ops: 1, last_settle_error: "the last reason", dropped_ops: [{ id: 9, reason: "the reason of operation nine" }] },
        }).run());
        expect(error?.message).toContain("does not hold operation 5");
        expect(error?.message).not.toContain("the relay refused the resolve");
        expect(error?.message).not.toContain("the reason of operation nine");
    }, 30_000);

    it("says the relay's last reason is empty when it serves an empty string", async () => {
        const { error } = await outcome(start({ submitId: 1, status: { dead_lettered_ops: 1, last_settle_error: "" } }).run());
        expect(error?.message).toContain("the relay's last reason, which can be another party's: ");
        expect(error?.message).not.toContain("none served");
    }, 30_000);

    it("says none was served when the relay serves no last reason", async () => {
        const { error } = await outcome(start({ submitId: 1, status: { dead_lettered_ops: 1, last_settle_error: null } }).run());
        expect(error?.message).toContain("which can be another party's: none served");
    }, 30_000);
});

// ── The time limit, moved to the unit ────────────────────────────────────────

/**
 * Freeze the clock, start a run, and move the clock to one unit short of the limit, to the
 * limit, and past it: the run is still going at the first two and has failed after the third.
 * `poll` counts the requests that one wait of a second and a half holds.
 */
async function limit(
    fake: Fake,
    timeoutMs: number | undefined,
    limitMs: number,
    poll: (r: ReturnType<typeof start>) => number,
) {
    const r = start(fake, timeoutMs === undefined ? {} : { timeoutMs });
    vi.useFakeTimers({ toFake: ["Date"] });
    const t0 = Date.now();
    vi.setSystemTime(t0);
    const p = outcome(r.run());
    let settled = false;
    void p.then(() => { settled = true; });
    let polls = -1;
    try {
        await delay(500);
        const before = poll(r);
        await delay(1_500);
        polls = poll(r) - before;
        vi.setSystemTime(t0 + limitMs - 1);
        await delay(1_500);
        expect(settled, "still running one unit short of the limit").toBe(false);
        vi.setSystemTime(t0 + limitMs);
        await delay(1_500);
        expect(settled, "still running at the limit").toBe(false);
        vi.setSystemTime(t0 + limitMs + 1);
        for (let i = 0; i < 40 && !settled; i++) await delay(250);
        expect(settled, "ended one unit past the limit").toBe(true);
        return { error: (await p).error, polls };
    } finally {
        // A run that did not end is ended by its relay's death.
        if (!settled && fs.existsSync(r.files.envOut)) { try { process.kill(r.env().pid, "SIGKILL"); } catch { /* gone */ } }
    }
}

describe("proveAndSettle: its time limit", () => {
    it("waits for a relay that is not ready to the limit, polling once a second", async () => {
        const { error, polls } = await limit({ statusHttp: 500 }, 5_000, 5_000, (r) => r.lines().filter((l) => l === "status").length);
        expect(error?.message).toContain("the relay was not ready within the timeout");
        expect(polls).toBeLessThanOrEqual(3);
    }, 60_000);

    it("waits for a relay that is ready but has no batch to the limit, polling once a second", async () => {
        const { error, polls } = await limit({ status: { dead_lettered_ops: 0, last_settle_error: "" } }, 5_000, 5_000,
            () => requests.filter((q) => q.method === "eth_getLogs" && q.params[0].topics[0] === topicOf("ProcessResolved")).length);
        expect(error?.message).toContain("no batch resolved the process within the timeout; the relay's last error: ");
        expect(error?.message).not.toContain("last error: none");
        expect(polls).toBeLessThanOrEqual(3);
    }, 60_000);

    it("says none when the relay served no last error", async () => {
        const { error } = await limit({ status: { last_settle_error: null } }, 2_000, 2_000, () => 0);
        expect(error?.message).toContain("the relay's last error: none");
    }, 60_000);

    it("holds a limit of zero as zero, not as the default", async () => {
        const { error } = await limit({ status: {} }, 0, 0, () => 0);
        expect(error?.message).toContain("no batch resolved the process within the timeout");
    }, 60_000);

    it("gives ten minutes when no limit is named", async () => {
        const { error } = await limit({ status: {} }, undefined, 600_000, () => 0);
        expect(error?.message).toContain("no batch resolved the process within the timeout");
    }, 60_000);
});
