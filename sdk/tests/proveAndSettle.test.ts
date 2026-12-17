/**
 * `proveAndSettle` starts the caller's own relay, hands it the buyer's resolve,
 * waits for the verifier's `ProcessResolved`, and stops the relay. The relay is
 * a stand-in program that serves `/status` and `/submit` from the settings in
 * `FAKE_RELAY`, and writes what it was started with and what it was asked into
 * a record file. The chain is a stand-in JSON-RPC endpoint that answers
 * `eth_blockNumber` and serves the logs each test sets.
 */
import { createServer, type Server } from "node:http";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { encodeAbiParameters, encodeEventTopics, type Hex } from "viem";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { BATCH_VERIFIER_ABI } from "../src/abis.js";
import { proveAndSettle, type BuyerResolve, type ProveAndSettleConfig } from "../src/relay/index.js";
import type { Commitment } from "../src/types.js";

const VERIFIER = "0x00000000000000000000000000000000000000b1" as const;
const KEY = ("0x" + "11".repeat(32)) as Hex;
const PROCESS = ("0x" + "22".repeat(32)) as Hex;
const BUYER = "0x00000000000000000000000000000000000000b2" as const;
/** The block the stand-in chain names as its newest, where the relay's reads begin. */
const START_BLOCK = "0x1";
const RESOLVED_BLOCK = 5n;
const OWN_TX = ("0x" + "55".repeat(32)) as Hex;
const LOWER_TX = ("0x" + "11".repeat(32)) as Hex;
const HIGHER_TX = ("0x" + "99".repeat(32)) as Hex;

const RELAY_SOURCE = `#!/usr/bin/env node
const fs = require("node:fs");
const http = require("node:http");
const fake = JSON.parse(process.env.FAKE_RELAY);
const note = (entry) => fake.record && fs.appendFileSync(fake.record, JSON.stringify(entry) + "\\n");
const [host, port] = process.env.LISTEN_ADDR.split(":");
const env = {};
for (const name of ["RPC_URL", "BATCH_VERIFIER_ADDRESS", "FIGARO_CORE_ADDRESS", "SEQUENCER_PRIVATE_KEY", "STATE_PATH", "LISTEN_ADDR", "REBUILD_FROM_CHAIN", "REBUILD_FROM_BLOCK"]) env[name] = process.env[name];
note({ event: "start", pid: process.pid, env, stateDirExists: fs.existsSync(require("node:path").dirname(process.env.STATE_PATH)) });
const die = () => process.kill(process.pid, "SIGKILL");
if (fake.exitAtStart) {
    process.stdout.write("the relay's own line on stdout\\n", () =>
        process.stderr.write("the relay's own line on stderr\\n", die));
    return;
}
if (fake.slowStop) process.on("SIGTERM", () => setTimeout(() => process.exit(0), 500));
http.createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/submit") {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
            note({ event: "submit", body: JSON.parse(body) });
            res.end(JSON.stringify({ id: fake.submitId }), () => { if (fake.exitAfterSubmit) setTimeout(die, 100); });
        });
        return;
    }
    note({ event: "status", submitted: fs.readFileSync(fake.record, "utf8").includes('"submit"') });
    res.statusCode = fake.statusCode ?? 200;
    res.end(JSON.stringify({
        wire_format_version: 1, chain_id: 31337, batch_verifier: process.env.BATCH_VERIFIER_ADDRESS,
        program_vkey: "0x" + "00".repeat(32), browser_submit_origins: [], state_root: "0x00",
        pending_ops: 0, pending_usage_claims: 0, batches_settled: 0, ...fake.status,
    }));
}).listen(Number(port), host);
`;

interface RpcLog {
    address: string; topics: Hex[]; data: Hex; blockNumber: Hex; transactionHash: Hex;
    logIndex: Hex; transactionIndex: Hex; blockHash: Hex; removed: boolean;
}

function rpcLog(topics: Hex[], data: Hex, transactionHash: Hex, logIndex: number): RpcLog {
    return {
        address: VERIFIER, topics, data, transactionHash,
        blockNumber: `0x${RESOLVED_BLOCK.toString(16)}`, blockHash: ("0x" + "ab".repeat(32)) as Hex,
        logIndex: `0x${logIndex.toString(16)}`, transactionIndex: "0x0", removed: false,
    };
}

const resolvedTopics = encodeEventTopics({ abi: BATCH_VERIFIER_ABI, eventName: "ProcessResolved", args: { processId: PROCESS, buyer: BUYER } }) as Hex[];
const settledTopic = (encodeEventTopics({ abi: BATCH_VERIFIER_ABI, eventName: "BatchSettled" }) as Hex[])[0]!;

const processResolved = (transactionHash: Hex) =>
    rpcLog(resolvedTopics, encodeAbiParameters([{ type: "uint256" }], [1n]), transactionHash, 0);

function batchSettled(batchId: bigint, transactionHash: Hex, logIndex: number): RpcLog {
    const id = encodeAbiParameters([{ type: "uint64" }], [batchId]);
    const root = ("0x" + "00".repeat(32)) as Hex;
    return rpcLog([settledTopic, id, root, root], encodeAbiParameters([{ type: "uint256" }], [1n]), transactionHash, logIndex);
}

/** What the stand-in chain serves, set by each test, and the log reads it was asked. */
let chainLogs: { resolved: RpcLog[]; settled: RpcLog[] } = { resolved: [], settled: [] };
let logReads: Array<{ fromBlock?: unknown; toBlock?: unknown; topics?: unknown[] }> = [];

let chain: Server;
let rpcUrl: string;
let dir: string;
let relayBinary: string;

beforeAll(async () => {
    chain = createServer((req, res) => {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
            const rpc = JSON.parse(body);
            let result: unknown = [];
            if (rpc.method === "eth_blockNumber") result = START_BLOCK;
            if (rpc.method === "eth_getLogs") {
                const filter = rpc.params[0];
                logReads.push(filter);
                result = filter.topics?.[0] === settledTopic ? chainLogs.settled : chainLogs.resolved;
            }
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

afterEach(() => {
    vi.useRealTimers();
    chainLogs = { resolved: [], settled: [] };
    logReads = [];
});

afterAll(async () => {
    await new Promise((r) => chain.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
});

interface Fake {
    submitId?: number;
    status?: Record<string, unknown>;
    statusCode?: number;
    exitAtStart?: boolean;
    exitAfterSubmit?: boolean;
    slowStop?: boolean;
}

type Entry =
    | { event: "start"; pid: number; env: Record<string, string>; stateDirExists: boolean }
    | { event: "submit"; body: { operation: Record<string, Record<string, unknown>> } }
    | { event: "status"; submitted: boolean };

/** A record file for one run of the stand-in relay, and a reader of what it holds. */
function recorder() {
    const file = path.join(dir, `record-${Math.random().toString(16).slice(2)}.jsonl`);
    fs.writeFileSync(file, "");
    const entries = (): Entry[] => fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Entry);
    return {
        file,
        entries,
        start: () => entries().find((e) => e.event === "start") as Extract<Entry, { event: "start" }> | undefined,
        submits: () => entries().filter((e): e is Extract<Entry, { event: "submit" }> => e.event === "submit"),
        statusReads: (afterSubmit: boolean) => entries().filter((e) => e.event === "status" && e.submitted === afterSubmit).length,
    };
}

const signedResolve: BuyerResolve = {
    processId: PROCESS, runningTotal: 5n, commitments: [] as Commitment[], buyerSignature: ("0x" + "00".repeat(65)) as Hex,
};

/** Runs `proveAndSettle` against the stand-in relay; `settled` tells whether it has ended. */
function run(fake: Fake, options: { resolve?: BuyerResolve; config?: Partial<ProveAndSettleConfig> } = {}) {
    const record = recorder();
    let ended = false;
    const result = proveAndSettle(
        {
            relayBinary, rpcUrl, batchVerifier: VERIFIER, submitterKey: KEY, timeoutMs: 8_000,
            env: { FAKE_RELAY: JSON.stringify({ submitId: 1, ...fake, record: record.file }) },
            ...options.config,
        },
        options.resolve ?? signedResolve,
    ).then((value) => ({ value, error: null }), (error: Error) => ({ value: null, error }));
    void result.then(() => (ended = true));
    return { record, result, ended: () => ended };
}

async function refusal(fake: Fake, options: { resolve?: BuyerResolve; config?: Partial<ProveAndSettleConfig> } = {}): Promise<string> {
    const { error } = await run(fake, options).result;
    expect(error).not.toBeNull();
    return (error as Error).message;
}

async function until(condition: () => boolean): Promise<void> {
    while (!condition()) await new Promise((r) => setTimeout(r, 20));
}

/** Whether a process of this machine still runs under the id. */
function alive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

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
        const { record, result } = run(
            { submitId: 4, status: { dead_lettered_ops: 1, dropped_ops: [{ id: 4, reason: "the wallet code refused" }] } },
            { resolve: { processId: PROCESS, runningTotal: 5n, commitments: [] as Commitment[], walletAuthorization: "0xabcdef" } },
        );
        const { error } = await result;
        expect(error?.message).toContain("the relay refused the resolve (operation 4): the wallet code refused");
        expect(record.submits().map((s) => s.body.operation)).toEqual([
            { ResolveByWalletCode: { process_id: PROCESS, running_total: "5", commitments: [], authorization: "0xabcdef" } },
        ]);
    });
}, 10_000);

describe("proveAndSettle: a batch that lands", () => {
    it("starts the relay on the caller's chain and its own state file, and answers with the batch of its own transaction", async () => {
        chainLogs = {
            resolved: [processResolved(OWN_TX)],
            // Three batches landed in the block; only the last is the resolve's transaction.
            settled: [batchSettled(7n, LOWER_TX, 1), batchSettled(8n, HIGHER_TX, 2), batchSettled(9n, OWN_TX, 3)],
        };
        const { record, result } = run({ slowStop: true }, { config: { fromBlock: 7n } });
        const { value, error } = await result;
        expect(error).toBeNull();
        expect(value).toEqual({ transactionHash: OWN_TX, blockNumber: RESOLVED_BLOCK, batchId: 9n });

        const start = record.start()!;
        expect(start.env).toMatchObject({
            RPC_URL: rpcUrl,
            BATCH_VERIFIER_ADDRESS: VERIFIER,
            FIGARO_CORE_ADDRESS: VERIFIER,
            SEQUENCER_PRIVATE_KEY: KEY,
            REBUILD_FROM_CHAIN: "1",
            REBUILD_FROM_BLOCK: "7",
        });
        expect(start.env.LISTEN_ADDR).toMatch(/^127\.0\.0\.1:\d+$/);
        const stateDir = path.dirname(start.env.STATE_PATH!);
        expect(path.basename(start.env.STATE_PATH!)).toBe("state.json");
        expect(path.dirname(stateDir)).toBe(os.tmpdir());
        expect(path.basename(stateDir)).toMatch(/^figaro-relay-/);
        expect(start.stateDirExists).toBe(true);
        expect(record.submits().map((s) => Object.keys(s.body.operation))).toEqual([["Resolve"]]);

        // The resolve is looked for from the block the call began at, under its process id;
        // the batch in the resolve's own block.
        expect(logReads[0]).toMatchObject({ fromBlock: START_BLOCK, topics: [resolvedTopics[0], PROCESS, null] });
        const settledRead = logReads.find((r) => r.topics?.[0] === settledTopic)!;
        expect(settledRead).toMatchObject({ fromBlock: "0x5", toBlock: "0x5" });

        // The relay has stopped, after its slow stop, and its state is gone.
        expect(alive(start.pid)).toBe(false);
        expect(fs.existsSync(stateDir)).toBe(false);
    });

    it("refuses a resolve the verifier logged without a BatchSettled in the same transaction", async () => {
        chainLogs = { resolved: [processResolved(OWN_TX)], settled: [batchSettled(7n, LOWER_TX, 1)] };
        const message = await refusal({});
        expect(message).toContain("the verifier resolved the process without a BatchSettled in the same transaction");
    });
}, 10_000);

describe("proveAndSettle: a relay that stops or falls behind", () => {
    it("reports a relay that ends before it is ready, with what it wrote on both its outputs", async () => {
        const { record, result } = run({ exitAtStart: true });
        const { error } = await result;
        // The stand-in ends by a signal, so it has no exit code.
        expect(error?.message).toContain("the relay exited with null before it was ready");
        expect(error?.message).toContain("the relay's own line on stdout");
        expect(error?.message).toContain("the relay's own line on stderr");
        expect(fs.existsSync(path.dirname(record.start()!.env.STATE_PATH!))).toBe(false);
    });

    it("reports a program that cannot be started, with the system's reason", async () => {
        const { error } = await run({}, { config: { relayBinary: path.join(dir, "no-such-relay") } }).result;
        expect(error?.message).toContain("before it was ready");
        expect(error?.message).toContain("ENOENT");
    });

    it("reports a relay that ends after it took the resolve, before the batch landed", async () => {
        const message = await refusal({ exitAfterSubmit: true });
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

describe("proveAndSettle: the time it waits", () => {
    const T0 = 1_900_000_000_000;

    it("waits ten minutes by default for the relay to be ready, polling once a second, and gives up after", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(T0);
        const began = performance.now();
        const { record, result, ended } = run({ statusCode: 503 }, { config: { timeoutMs: undefined } });
        await until(() => record.statusReads(false) >= 1);
        vi.setSystemTime(T0 + 10 * 60_000);
        const reads = record.statusReads(false);
        await until(() => ended() || record.statusReads(false) >= reads + 2);
        expect(ended()).toBe(false);
        vi.setSystemTime(T0 + 10 * 60_000 + 1);
        const { error } = await result;
        expect(error?.message).toContain("the relay was not ready within the timeout");
        const seconds = (performance.now() - began) / 1000;
        expect(record.statusReads(false)).toBeLessThanOrEqual(seconds + 2);
    }, 12_000);

    it("takes a timeout of zero as zero, not as the default", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(T0);
        const { record, result } = run({ statusCode: 503 }, { config: { timeoutMs: 0 } });
        await until(() => record.statusReads(false) >= 1);
        vi.setSystemTime(T0 + 1);
        const { error } = await result;
        expect(error?.message).toContain("the relay was not ready within the timeout");
    }, 12_000);

    it("waits for the batch until the timeout, polling once a second, and names the relay's last error", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(T0);
        const { record, result, ended } = run({ status: { dead_lettered_ops: 0, last_settle_error: "" } }, { config: { timeoutMs: 5_000 } });
        await until(() => record.statusReads(true) >= 1);
        const began = performance.now();
        vi.setSystemTime(T0 + 5_000);
        const reads = record.statusReads(true);
        await until(() => ended() || record.statusReads(true) >= reads + 2);
        expect(ended()).toBe(false);
        vi.setSystemTime(T0 + 5_001);
        const { error } = await result;
        expect(error?.message).toContain("no batch resolved the process within the timeout; the relay's last error: \n--- the relay's output ---");
        const seconds = (performance.now() - began) / 1000;
        expect(record.statusReads(true) - reads).toBeLessThanOrEqual(seconds + 2);
    }, 12_000);
});
