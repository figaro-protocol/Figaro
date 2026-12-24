/**
 * `proveAndSettle` starts the caller's own relay, hands it the buyer's resolve,
 * waits for the verifier's `ProcessResolved`, and stops the relay. The relay is
 * a stand-in program: `FAKE_RELAY` names what it serves and when it leaves,
 * and it writes what it was started with and what it was asked into a record
 * file. The chain is a stand-in JSON-RPC endpoint that answers
 * `eth_blockNumber` and serves the logs each test sets. The clock is frozen
 * where a time limit is read, so the test moves it to the unit.
 */
import { createServer, type Server } from "node:http";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { encodeAbiParameters, encodeEventTopics, type Hex } from "viem";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { BATCH_VERIFIER_ABI } from "../src/abis.js";
import { proveAndSettle, type BuyerResolve } from "../src/relay/index.js";
import type { Commitment } from "../src/types.js";
import { word } from "./hex.js";

const VERIFIER = "0x00000000000000000000000000000000000000b1" as const;
const BUYER = "0x00000000000000000000000000000000000000b2" as const;
const KEY = ("0x" + "11".repeat(32)) as Hex;
const PROCESS = ("0x" + "22".repeat(32)) as Hex;
const SIG = ("0x" + "00".repeat(65)) as Hex;
const AUTH = "0xabcdef" as Hex;
const OUT_OF_STEP = "the verifier's root is not a state this relay holds";
/** The block the stand-in chain names as its newest, where the relay's reads begin. */
const START_BLOCK = "0x1";

/**
 * The stand-in relay. `FAKE_RELAY` holds a `Fake` and the record file's path.
 * A status that is not ready carries the whole body under its HTTP status, so
 * a client that read the body and not the status would take the relay as ready.
 */
const RELAY_SOURCE = `#!/usr/bin/env node
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const fake = JSON.parse(process.env.FAKE_RELAY);
const note = (entry) => fs.appendFileSync(fake.record, JSON.stringify(entry) + "\\n");
note({ event: "start", pid: process.pid, env: process.env, stateDirExists: fs.existsSync(path.dirname(process.env.STATE_PATH)) });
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
    let submitted = false;
    http.createServer((req, res) => {
        res.setHeader("content-type", "application/json");
        if (req.url === "/submit") {
            let body = "";
            req.on("data", (c) => (body += c));
            req.on("end", () => {
                submitted = true;
                note({ event: "submit", body: JSON.parse(body) });
                res.end(JSON.stringify({ id: fake.submitId === undefined ? 1 : fake.submitId }));
                if (fake.exitAfterSubmit !== undefined) leave(fake.exitAfterSubmit);
            });
            return;
        }
        note({ event: "status", submitted });
        if (fake.statusHttp) res.statusCode = fake.statusHttp;
        res.end(JSON.stringify({
            wire_format_version: 1, chain_id: 31337, batch_verifier: process.env.BATCH_VERIFIER_ADDRESS,
            program_vkey: "0x" + "00".repeat(32), browser_submit_origins: [], state_root: "0x00",
            pending_ops: 0, batches_settled: 0, ...fake.status,
        }));
    }).listen(Number(port), host);
}
`;

interface Fake {
    /** The id `/submit` answers with; 1 when none is given. */
    submitId?: number;
    /** Fields of the `/status` answer, over the stand-in's own. */
    status?: Record<string, unknown>;
    /** The HTTP status `/status` answers with, for a relay that is not ready. */
    statusHttp?: number;
    /** `false` for a relay that stays up and never listens. */
    listen?: boolean;
    /** Leave at the start, with this exit code or by a signal. */
    exitNow?: number | "signal";
    /** Leave once a resolve was taken, with this exit code or by a signal. */
    exitAfterSubmit?: number | "signal";
    stdout?: string;
    stderr?: string;
    /** How long the relay takes to stop once it is told to. */
    termDelay?: number;
    /** The relay removes its own state directory when it is told to stop. */
    removeStateOnTerm?: boolean;
}

type Entry =
    | { event: "start"; pid: number; env: Record<string, string>; stateDirExists: boolean }
    | { event: "submit"; body: { operation: Record<string, Record<string, unknown>> } }
    | { event: "status"; submitted: boolean };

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
/** The log reads the chain was asked for one event, in order. */
const logReads = (eventName: "ProcessResolved" | "BatchSettled") =>
    requests.filter((q) => q.method === "eth_getLogs" && q.params[0].topics[0] === topicOf(eventName)).map((q) => q.params[0]);

beforeAll(async () => {
    chain = createServer((req, res) => {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
            const rpc = JSON.parse(body);
            requests.push({ method: rpc.method, params: rpc.params });
            const result = rpc.method === "eth_blockNumber" ? START_BLOCK
                : rpc.method === "eth_getLogs" ? logsFor(rpc.params[0].topics[0], rpc.params[0]) : null;
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }));
        });
    });
    await new Promise<void>((r) => chain.listen(0, "127.0.0.1", r));
    const address = chain.address();
    rpcUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-relay-"));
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

/** One run of `proveAndSettle` against the stand-in relay, not yet begun, and
 *  a reader of the record the relay writes. */
function start(fake: Fake, extra: { timeoutMs?: number; fromBlock?: bigint; env?: Record<string, string>; resolve?: BuyerResolve; binary?: string } = {}) {
    const record = path.join(dir, `record-${++seq}.jsonl`);
    fs.writeFileSync(record, "");
    const run = () => proveAndSettle(
        {
            relayBinary: extra.binary ?? relayBinary, rpcUrl, batchVerifier: VERIFIER, submitterKey: KEY,
            ...(extra.timeoutMs !== undefined && { timeoutMs: extra.timeoutMs }),
            ...(extra.fromBlock !== undefined && { fromBlock: extra.fromBlock }),
            env: { FAKE_RELAY: JSON.stringify({ ...fake, record }), ...extra.env },
        },
        extra.resolve ?? BY_SIGNATURE,
    );
    const entries = (): Entry[] => fs.readFileSync(record, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Entry);
    return {
        run,
        /** Whether the relay program ran at all. */
        started: () => entries().some((e) => e.event === "start"),
        /** The relay's process id and the environment it was started with. */
        relay: () => entries().find((e) => e.event === "start") as Extract<Entry, { event: "start" }>,
        /** The operations the relay was handed. */
        submits: () => entries().filter((e): e is Extract<Entry, { event: "submit" }> => e.event === "submit").map((e) => e.body.operation),
        /** The status reads the relay answered: all, or those before or after it took a resolve. */
        statusReads: (afterSubmit?: boolean) =>
            entries().filter((e) => e.event === "status" && (afterSubmit === undefined || e.submitted === afterSubmit)).length,
    };
}

/** A call's result or its error, and whether it has ended. */
function outcome<T>(p: Promise<T>) {
    const watched = p.then((value) => ({ value: value as T | null, error: null as Error | null }), (error: Error) => ({ value: null, error }));
    let ended = false;
    void watched.then(() => { ended = true; });
    return Object.assign(watched, { ended: () => ended });
}

/** The message `proveAndSettle` fails with against the stand-in relay. */
async function refusal(fake: Fake, extra: Parameters<typeof start>[1] = {}): Promise<string> {
    const { error } = await outcome(start(fake, { timeoutMs: 8_000, ...extra }).run());
    expect(error).not.toBeNull();
    return (error as Error).message;
}

async function until(condition: () => boolean): Promise<void> {
    while (!condition()) await delay(20);
}

/** Whether a process of this machine still runs under the id. */
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

// ── The logs of a landed batch ───────────────────────────────────────────────

const T_RESOLVED = word(0x50);
const T_HIGHER = word(0x90);
const T_LOWER = word(0x10);
/** The block a batch lands in, unless the test names another. */
const LANDED_BLOCK = 7;

function log(topics: string[], data: Hex, transactionHash: Hex, blockNumber: number, logIndex = 0) {
    return {
        address: VERIFIER, blockHash: word(0xb10c), blockNumber: "0x" + blockNumber.toString(16), data,
        logIndex: "0x" + logIndex.toString(16), removed: false, topics, transactionHash, transactionIndex: "0x0",
    };
}
const resolvedTopics = encodeEventTopics({ abi: BATCH_VERIFIER_ABI, eventName: "ProcessResolved", args: { processId: PROCESS, buyer: BUYER } } as any) as string[];
const resolvedLog = (blockNumber = LANDED_BLOCK) => log(resolvedTopics, encodeAbiParameters([{ type: "uint256" }], [1n]), T_RESOLVED, blockNumber);
const settledLog = (batchId: bigint, transactionHash: Hex, blockNumber = LANDED_BLOCK, logIndex = 0) => log(
    encodeEventTopics({ abi: BATCH_VERIFIER_ABI, eventName: "BatchSettled", args: { batchId, prevStateRoot: word(1), newStateRoot: word(2) } } as any) as string[],
    encodeAbiParameters([{ type: "uint256" }], [3n]), transactionHash, blockNumber, logIndex,
);

/** The chain holds the process's resolution in `T_RESOLVED` and these batches. */
function landed(settled: unknown[], blockNumber = LANDED_BLOCK) {
    logsFor = (topic) => (topic === topicOf("ProcessResolved") ? [resolvedLog(blockNumber)] : topic === topicOf("BatchSettled") ? settled : []);
}

// ── A dropped resolve ────────────────────────────────────────────────────────

describe("proveAndSettle: a dropped resolve", () => {
    it("reports the reason the relay serves for its own operation id", async () => {
        const message = await refusal({
            submitId: 2,
            status: {
                dead_lettered_ops: 2,
                last_settle_error: "the reason of another party",
                dropped_ops: [{ id: 3, reason: "the reason of a later operation" }, { id: 2, reason: "resolve reverted: BondMissing" }],
            },
        });
        expect(message).toContain("operation 2");
        expect(message).toContain("resolve reverted: BondMissing");
        expect(message).not.toContain("the reason of a later operation");
    });

    it("never reports another party's entry as its own", async () => {
        const message = await refusal({
            submitId: 5,
            status: {
                dead_lettered_ops: 1,
                last_settle_error: "the reason of another party",
                dropped_ops: [{ id: 1, reason: "the reason of another party" }],
            },
        });
        expect(message).toContain("does not hold operation 5");
        expect(message).toContain("the relay's last reason, which can be another party's: the reason of another party");
        expect(message).not.toContain("refused the resolve");
    });

    it("says the relay serves no list, and labels the last reason as the relay's", async () => {
        const message = await refusal({
            submitId: 1,
            status: { dead_lettered_ops: 1, last_settle_error: "the last reason" },
        });
        expect(message).toContain("serves no list of its dropped operations");
        expect(message).toContain("the relay's last reason, which can be another party's: the last reason");
    });

    it("prints an empty last reason as the relay served it, and says when it served none", async () => {
        const empty = await refusal({ status: { dead_lettered_ops: 1, last_settle_error: "" } });
        expect(empty).toContain("which can be another party's: \n--- the relay's output ---");
        const none = await refusal({ status: { dead_lettered_ops: 1 } });
        expect(none).toContain("which can be another party's: none served\n");
    });

    it("hands the relay a resolve by wallet code whole, and reads the answer's operation id", async () => {
        const r = start(
            { submitId: 4, status: { dead_lettered_ops: 1, dropped_ops: [{ id: 4, reason: "the wallet code refused" }] } },
            { timeoutMs: 8_000, resolve: { processId: PROCESS, runningTotal: 5n, commitments: [] as Commitment[], walletAuthorization: AUTH } },
        );
        const { error } = await outcome(r.run());
        expect(error?.message).toContain("the relay refused the resolve (operation 4): the wallet code refused");
        expect(r.submits()).toEqual([
            { ResolveByWalletCode: { process_id: PROCESS, running_total: "5", commitments: [], authorization: AUTH } },
        ]);
    });
}, 10_000);

// ── A batch that lands ───────────────────────────────────────────────────────

describe("proveAndSettle: a batch that lands", () => {
    it("starts the relay on the caller's chain and its own state file, and answers with the batch of its own transaction", async () => {
        // Three batches landed in the block; only the last is the resolve's transaction.
        landed([settledLog(7n, T_LOWER, 5, 1), settledLog(8n, T_HIGHER, 5, 2), settledLog(9n, T_RESOLVED, 5, 3)], 5);
        const r = start({ termDelay: 500 }, { timeoutMs: 8_000, fromBlock: 7n });
        const { value, error } = await outcome(r.run());
        expect(error).toBeNull();
        expect(value).toEqual({ transactionHash: T_RESOLVED, blockNumber: 5n, batchId: 9n });

        const relay = r.relay();
        expect(relay.env).toMatchObject({
            RPC_URL: rpcUrl,
            BATCH_VERIFIER_ADDRESS: VERIFIER,
            FIGARO_CORE_ADDRESS: VERIFIER,
            SEQUENCER_PRIVATE_KEY: KEY,
            REBUILD_FROM_CHAIN: "1",
            REBUILD_FROM_BLOCK: "7",
        });
        expect(relay.env.LISTEN_ADDR).toMatch(/^127\.0\.0\.1:\d+$/);
        const stateDir = path.dirname(relay.env.STATE_PATH!);
        expect(path.basename(relay.env.STATE_PATH!)).toBe("state.json");
        expect(path.dirname(stateDir)).toBe(os.tmpdir());
        expect(path.basename(stateDir)).toMatch(/^figaro-relay-/);
        expect(relay.stateDirExists).toBe(true);
        expect(r.submits().map((operation) => Object.keys(operation))).toEqual([["Resolve"]]);

        // The resolve is looked for from the block the call began at, under its process id;
        // the batch in the resolve's own block.
        expect(requests.find((q) => q.method === "eth_getLogs")!.params[0]).toMatchObject({ fromBlock: START_BLOCK, topics: [resolvedTopics[0], PROCESS, null] });
        expect(logReads("BatchSettled")[0]).toMatchObject({ fromBlock: "0x5", toBlock: "0x5" });

        // The relay has stopped, after its slow stop, and its state is gone.
        expect(alive(relay.pid)).toBe(false);
        expect(fs.existsSync(stateDir)).toBe(false);
    });

    it("refuses a resolve the verifier logged without a BatchSettled in the same transaction", async () => {
        landed([settledLog(7n, T_LOWER, 5, 1)], 5);
        const message = await refusal({});
        expect(message).toContain("the verifier resolved the process without a BatchSettled in the same transaction");
    });
}, 10_000);

// ── A relay that stops or falls behind ───────────────────────────────────────

describe("proveAndSettle: a relay that stops or falls behind", () => {
    it("reports a relay that ends before it is ready, with what it wrote on both its outputs", async () => {
        const r = start(
            { listen: false, exitNow: "signal", stdout: "the relay's own line on stdout\n", stderr: "the relay's own line on stderr\n" },
            { timeoutMs: 8_000 },
        );
        const { error } = await outcome(r.run());
        // The stand-in ends by a signal, so it has no exit code.
        expect(error?.message).toContain("the relay exited with null before it was ready");
        expect(error?.message).toContain("the relay's own line on stdout");
        expect(error?.message).toContain("the relay's own line on stderr");
        expect(fs.existsSync(path.dirname(r.relay().env.STATE_PATH!))).toBe(false);
    });

    it("reports a program that cannot be started, with the system's reason", async () => {
        const { error } = await outcome(start({}, { timeoutMs: 8_000, binary: path.join(dir, "no-such-relay") }).run());
        expect(error?.message).toContain("before it was ready");
        expect(error?.message).toContain("ENOENT");
    });

    it("reports a relay that ends after it took the resolve, before the batch landed", async () => {
        const message = await refusal({ exitAfterSubmit: "signal" });
        expect(message).toContain("the relay exited with null before the batch landed");
    });

    it("tells the caller to start again when another batch moved the verifier's root", async () => {
        const message = await refusal({
            status: { dead_lettered_ops: 0, last_settle_error: "the verifier's root 0xab is not a state this relay holds" },
        });
        expect(message).toContain("another batch landed on the verifier after this relay rebuilt its state");
        expect(message).toContain("is not a state this relay holds");
    });
}, 10_000);

// ── The time it waits ────────────────────────────────────────────────────────

describe("proveAndSettle: the time it waits", () => {
    const T0 = 1_900_000_000_000;

    it("waits ten minutes by default for the relay to be ready, polling once a second, and gives up after", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(T0);
        const began = performance.now();
        const r = start({ statusHttp: 503 });
        const result = outcome(r.run());
        await until(() => r.statusReads(false) >= 1);
        vi.setSystemTime(T0 + 10 * 60_000);
        const reads = r.statusReads(false);
        await until(() => result.ended() || r.statusReads(false) >= reads + 2);
        expect(result.ended()).toBe(false);
        vi.setSystemTime(T0 + 10 * 60_000 + 1);
        const { error } = await result;
        expect(error?.message).toContain("the relay was not ready within the timeout");
        const seconds = (performance.now() - began) / 1000;
        expect(r.statusReads(false)).toBeLessThanOrEqual(seconds + 2);
    }, 12_000);

    it("takes a timeout of zero as zero, not as the default", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(T0);
        const r = start({ statusHttp: 503 }, { timeoutMs: 0 });
        const result = outcome(r.run());
        await until(() => r.statusReads(false) >= 1);
        vi.setSystemTime(T0 + 1);
        const { error } = await result;
        expect(error?.message).toContain("the relay was not ready within the timeout");
    }, 12_000);

    it("waits for the batch until the timeout, polling once a second, and names the relay's last error", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(T0);
        const r = start({ status: { dead_lettered_ops: 0, last_settle_error: "" } }, { timeoutMs: 5_000 });
        const result = outcome(r.run());
        await until(() => r.statusReads(true) >= 1);
        const began = performance.now();
        vi.setSystemTime(T0 + 5_000);
        const reads = r.statusReads(true);
        await until(() => result.ended() || r.statusReads(true) >= reads + 2);
        expect(result.ended()).toBe(false);
        vi.setSystemTime(T0 + 5_001);
        const { error } = await result;
        expect(error?.message).toContain("no batch resolved the process within the timeout; the relay's last error: \n--- the relay's output ---");
        const seconds = (performance.now() - began) / 1000;
        expect(r.statusReads(true) - reads).toBeLessThanOrEqual(seconds + 2);
    }, 12_000);
});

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
        const [resolvedQuery] = logReads("ProcessResolved");
        expect(resolvedQuery?.fromBlock).toBe(START_BLOCK);
        expect(resolvedQuery?.topics[1]).toBe(PROCESS);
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
        const { env } = r.relay();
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
        expect(r.relay().env.REBUILD_FROM_BLOCK).toBe("0");
    }, 30_000);

    it("submits a resolve by signature as a Resolve, with the process and the running total", async () => {
        landed([settledLog(9n, T_RESOLVED)]);
        const r = start({});
        await r.run();
        const [operation] = r.submits();
        expect(operation!.Resolve!.process_id).toBe(PROCESS);
        expect(operation!.Resolve!.running_total).toBe("1");
    }, 30_000);

    it("submits a resolve by wallet code with each value in its own field, and names the operation the relay numbered", async () => {
        const r = start({ submitId: 4, status: { dead_lettered_ops: 1, dropped_ops: [{ id: 4, reason: "wallet code said no" }] } }, { resolve: BY_WALLET_CODE });
        const { error } = await outcome(r.run());
        const [operation] = r.submits();
        expect(operation!.ResolveByWalletCode).toMatchObject({
            process_id: PROCESS, running_total: "12345", commitments: [], authorization: AUTH,
        });
        expect(error?.message).toContain("the relay refused the resolve (operation 4): wallet code said no");
    }, 30_000);

    it("stops the relay, and deletes its state directory with the file in it, once the batch has landed", async () => {
        landed([settledLog(9n, T_RESOLVED)]);
        const r = start({ termDelay: 400 });
        await r.run();
        const { pid, env } = r.relay();
        expect(alive(pid), "the relay is dead when the call returns").toBe(false);
        expect(fs.existsSync(path.dirname(env.STATE_PATH))).toBe(false);
    }, 30_000);

    it("stops the relay and clears its state directory when the call fails, too", async () => {
        const r = start({ termDelay: 400, status: { dead_lettered_ops: 1 } });
        const { error } = await outcome(r.run());
        expect(error?.message).toContain("the relay dropped an operation");
        const { pid, env } = r.relay();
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
    const settled = () => p.ended();
    let polls = -1;
    try {
        await delay(500);
        const before = poll(r);
        await delay(1_500);
        polls = poll(r) - before;
        vi.setSystemTime(t0 + limitMs - 1);
        await delay(1_500);
        expect(settled(), "still running one unit short of the limit").toBe(false);
        vi.setSystemTime(t0 + limitMs);
        await delay(1_500);
        expect(settled(), "still running at the limit").toBe(false);
        vi.setSystemTime(t0 + limitMs + 1);
        for (let i = 0; i < 40 && !settled(); i++) await delay(250);
        expect(settled(), "ended one unit past the limit").toBe(true);
        return { error: (await p).error, polls };
    } finally {
        // A run that did not end is ended by its relay's death.
        if (!settled() && r.started()) { try { process.kill(r.relay().pid, "SIGKILL"); } catch { /* gone */ } }
    }
}

describe("proveAndSettle: its time limit", () => {
    it("waits for a relay that is not ready to the limit, polling once a second", async () => {
        const { error, polls } = await limit({ statusHttp: 500 }, 5_000, 5_000, (r) => r.statusReads());
        expect(error?.message).toContain("the relay was not ready within the timeout");
        expect(polls).toBeLessThanOrEqual(3);
    }, 60_000);

    it("waits for a relay that is ready but has no batch to the limit, polling once a second", async () => {
        const { error, polls } = await limit({ status: { dead_lettered_ops: 0, last_settle_error: "" } }, 5_000, 5_000,
            () => logReads("ProcessResolved").length);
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
