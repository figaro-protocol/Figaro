// @vitest-environment node
/**
 * The devnet preflight (`scripts/verify-devnet-deployment.mjs`) asks the node
 * the seeding scripts seed: the one `RPC_URL` names. The preflight reads
 * `.env.local` beside its own folder, so the test runs a copy of it over a
 * settings file of its own, against a stand-in node.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SCRIPT_TEST_ADDRESS } from "@/tests/support/seedScripts";

const REPO = path.resolve(__dirname, "../../..");

describe("the devnet preflight", () => {
    it("asks the node RPC_URL names", async () => {
        const server = http.createServer((req, res) => {
            let body = "";
            req.on("data", (chunk) => { body += chunk; });
            req.on("end", () => {
                const result = JSON.parse(body).method === "eth_chainId" ? "0x7a69" : "0x60";
                res.writeHead(200, { "content-type": "application/json" });
                res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
            });
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        const tree = fs.mkdtempSync(path.join(os.tmpdir(), "devnet-preflight-"));
        try {
            // The scripts read two files of the SDK's source, as the modules its package file says they are.
            for (const part of ["scripts", "frontend/scripts", "sdk/src", "sdk/package.json"]) {
                fs.cpSync(path.join(REPO, part), path.join(tree, part), { recursive: true });
            }
            fs.writeFileSync(
                path.join(tree, "frontend/.env.local"),
                ["FIGARO_CORE", "TOKEN_ADDRESS", "PERMIT_TOKEN_ADDRESS", "ATTESTATION_COORDINATOR"]
                    .map((name) => `NEXT_PUBLIC_${name}=${SCRIPT_TEST_ADDRESS}`)
                    .join("\n"),
            );
            const child = spawn(process.execPath, [path.join(tree, "frontend/scripts/verify-devnet-deployment.mjs")], {
                env: { ...process.env, RPC_URL: url },
            });
            let output = "";
            child.stdout.on("data", (chunk) => { output += chunk; });
            child.stderr.on("data", (chunk) => { output += chunk; });
            const code = await new Promise((resolve) => child.on("close", resolve));
            expect(output).toContain(`addresses against ${url}.`);
            expect(code).toBe(0);
        } finally {
            server.close();
            fs.rmSync(tree, { recursive: true, force: true });
        }
    }, 60_000);
});
