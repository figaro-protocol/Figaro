// @vitest-environment node
/**
 * The estate crawl (`scripts/estate-crawl.mjs`) refuses an empty list of keys
 * as a fault of the node it read, never as a clean estate: a seeded network
 * always holds registrations, and a public node at times answers a logs
 * request with nothing and no error. The crawl runs as it is run by hand, as
 * a child process, against one local server that is both the site (an empty
 * sitemap) and the chain's node (every logs request answered empty).
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = path.resolve(__dirname, "../../scripts/estate-crawl.mjs");

/** One server: GET serves the site, POST answers JSON-RPC. */
function standIn(): Promise<http.Server> {
    const server = http.createServer((req, res) => {
        if (req.method === "GET") {
            if (req.url === "/sitemap.xml") {
                res.writeHead(200, { "content-type": "application/xml" });
                res.end('<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>');
                return;
            }
            res.writeHead(404);
            res.end();
            return;
        }
        let body = "";
        req.on("data", (c) => { body += c; });
        req.on("end", () => {
            const answer = (call: { id: number; method: string }) => {
                const result =
                    call.method === "eth_blockNumber" ? "0x20"
                    : call.method === "eth_chainId" ? "0xaa36a7"
                    : call.method === "eth_getLogs" ? []
                    : null;
                return { jsonrpc: "2.0", id: call.id, result };
            };
            const parsed = JSON.parse(body);
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify(Array.isArray(parsed) ? parsed.map(answer) : answer(parsed)));
        });
    });
    return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

function run(env: Record<string, string>): Promise<{ code: number | null; stderr: string }> {
    return new Promise((resolve) => {
        const child = spawn(process.execPath, [SCRIPT], { env: { ...process.env, ...env } });
        let stderr = "";
        child.stderr.on("data", (c) => { stderr += c; });
        child.on("close", (code) => resolve({ code, stderr }));
    });
}

describe("estate crawl: an empty list of keys", () => {
    let server: http.Server | null = null;
    let dir: string | null = null;
    afterEach(() => {
        server?.close();
        if (dir) fs.rmSync(dir, { recursive: true, force: true });
        server = null;
        dir = null;
    });

    it("exits 2 and names the node as the suspect", async () => {
        server = await standIn();
        const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "estate-crawl-"));
        const record = path.join(dir, "record.json");
        fs.writeFileSync(record, JSON.stringify({
            deploymentBlock: 1,
            keyRegistry: "0x00000000000000000000000000000000000000a1",
        }));
        const { code, stderr } = await run({ ESTATE_SITE_URL: origin, RPC_URL: origin, ESTATE_RECORD: record });
        expect(stderr).toMatch(/zero Registered logs/);
        expect(code).toBe(2);
    });
});
