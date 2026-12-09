/**
 * `proveAndSettle` reports a dropped resolve by the relay's entry for its own
 * operation id. The relay is a stand-in program that serves `/status` and `/submit`
 * from the settings in `FAKE_RELAY`; the chain is a stand-in JSON-RPC endpoint with no logs.
 */
import { createServer, type Server } from "node:http";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { proveAndSettle } from "../src/relay/index.js";
import type { Commitment } from "../src/types.js";

const VERIFIER = "0x00000000000000000000000000000000000000b1" as const;
const KEY = ("0x" + "11".repeat(32)) as `0x${string}`;
const PROCESS = ("0x" + "22".repeat(32)) as `0x${string}`;

const RELAY_SOURCE = `#!/usr/bin/env node
const http = require("node:http");
const fake = JSON.parse(process.env.FAKE_RELAY);
const [host, port] = process.env.LISTEN_ADDR.split(":");
http.createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/submit") {
        req.resume();
        req.on("end", () => res.end(JSON.stringify({ id: fake.submitId })));
        return;
    }
    res.end(JSON.stringify({
        wire_format_version: 1, chain_id: 31337, batch_verifier: process.env.BATCH_VERIFIER_ADDRESS,
        program_vkey: "0x" + "00".repeat(32), browser_submit_origins: [], state_root: "0x00",
        pending_ops: 0, pending_usage_claims: 0, batches_settled: 0, ...fake.status,
    }));
}).listen(Number(port), host);
`;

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
            const result = rpc.method === "eth_blockNumber" ? "0x1" : [];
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

async function refusal(fake: { submitId: number; status: Record<string, unknown> }): Promise<string> {
    const error = await proveAndSettle(
        { relayBinary, rpcUrl, batchVerifier: VERIFIER, submitterKey: KEY, timeoutMs: 15_000, env: { FAKE_RELAY: JSON.stringify(fake) } },
        { processId: PROCESS, runningTotal: 1n, commitments: [] as Commitment[], buyerSignature: ("0x" + "00".repeat(65)) as `0x${string}` },
    ).then(() => null, (e: Error) => e);
    expect(error).not.toBeNull();
    return (error as Error).message;
}

describe("proveAndSettle: a dropped resolve", () => {
    it("reports the reason the relay serves for its own operation id", async () => {
        const message = await refusal({
            submitId: 2,
            status: {
                dead_lettered_ops: 2,
                last_settle_error: "the reason of another party",
                dropped_ops: [{ id: 1, reason: "the reason of another party" }, { id: 2, reason: "resolve reverted: BondMissing" }],
            },
        });
        expect(message).toContain("operation 2");
        expect(message).toContain("resolve reverted: BondMissing");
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
});
