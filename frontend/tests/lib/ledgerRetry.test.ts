// @vitest-environment node
/**
 * The Ledger wallet of the seeding scripts (`ledgerWalletClient`) retries one
 * way for the address read and for the send, and neither failure quotes
 * `cast`'s command line, which carries the RPC URL (a keyed endpoint). A
 * stand-in `cast` on PATH plays the device.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SCRIPT_TEST_ADDRESS } from "@/tests/support/seedScripts";
import { ledgerWalletClient } from "@/scripts/populate-clauses.mjs";

const RPC = "http://rpc.invalid/v3/a-secret-key";
const ABI = [{ type: "function", name: "ping", stateMutability: "nonpayable", inputs: [], outputs: [] }];

describe("ledgerWalletClient", () => {
    let dir: string;
    const standIn = (body: string) => fs.writeFileSync(path.join(dir, "cast"), `#!/bin/sh\n${body}\n`, { mode: 0o755 });

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "stand-in-cast-"));
        vi.stubEnv("PATH", `${dir}${path.delimiter}${process.env.PATH}`);
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it("does not quote the command line when a send fails and cast says nothing", async () => {
        standIn(`[ "$1" = wallet ] && { echo ${SCRIPT_TEST_ADDRESS}; exit 0; }\nexit 7`);
        const client = ledgerWalletClient({ hdPath: "m/44'/60'/0'/0/0", rpcUrl: RPC, log: () => {} });
        const failure = await client.writeContract({ address: SCRIPT_TEST_ADDRESS, abi: ABI, functionName: "ping" }).catch((e: Error) => e);
        expect(failure).toBeInstanceOf(Error);
        expect((failure as Error).message).toMatch(/Ledger signing failed after 1 attempt/);
        expect((failure as Error).message).not.toContain("a-secret-key");
    });

    it("cuts a URL that cast's own error quotes to its scheme and host", async () => {
        standIn(`[ "$1" = wallet ] && { echo ${SCRIPT_TEST_ADDRESS}; exit 0; }\necho "error sending request for url (${RPC})" >&2\nexit 1`);
        const client = ledgerWalletClient({ hdPath: "m/44'/60'/0'/0/0", rpcUrl: RPC, log: () => {} });
        const failure = await client.writeContract({ address: SCRIPT_TEST_ADDRESS, abi: ABI, functionName: "ping" }).catch((e: Error) => e);
        expect((failure as Error).message).toContain("http://rpc.invalid");
        expect((failure as Error).message).not.toContain("a-secret-key");
    });

    it("says what the device answered when the address cannot be read", () => {
        standIn(`echo "device is on another app" >&2\nexit 1`);
        expect(() => ledgerWalletClient({ hdPath: "m/44'/60'/0'/0/0", rpcUrl: RPC, log: () => {} }))
            .toThrow("Ledger address read failed after 1 attempt(s): device is on another app");
    });
});
