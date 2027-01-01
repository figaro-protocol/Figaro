// @vitest-environment node
/**
 * The seeding scripts read one setting the same way: the environment, then
 * `frontend/.env.local`, then the default. Each script runs as it is run by
 * hand, as a child process, against an endpoint nothing answers, so no chain
 * is needed and nothing is sent.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SCRIPT_TEST_ADDRESS } from "@/tests/support/seedScripts";
import { readSeedSettings } from "../../../scripts/env-local.mjs";

const SCRIPTS = path.resolve(__dirname, "../../scripts");

describe("the seeding scripts' settings", () => {
    it("takes the test-data seed's registry and token addresses from the environment", () => {
        const run = spawnSync(process.execPath, [path.join(SCRIPTS, "populate-test-data.mjs")], {
            encoding: "utf8",
            env: {
                ...process.env,
                RPC_URL: "http://127.0.0.1:1",
                NEXT_PUBLIC_KEY_REGISTRY: SCRIPT_TEST_ADDRESS,
                NEXT_PUBLIC_MEMBERS_REGISTRY: SCRIPT_TEST_ADDRESS,
                NEXT_PUBLIC_TOKEN_ADDRESS: SCRIPT_TEST_ADDRESS,
            },
        });
        expect(run.stderr).toContain("Cannot reach the chain at http://127.0.0.1:1");
        expect(run.status).not.toBe(0);
    }, 60_000);

    it("prefers the environment to .env.local, and .env.local to the default", () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "seed-settings-"));
        const file = path.join(dir, ".env.local");
        fs.writeFileSync(file, "NEXT_PUBLIC_KEY_REGISTRY=0xfile\nNEXT_PUBLIC_IPFS_API_URL=http://file:1\n");
        try {
            const both = readSeedSettings({ NEXT_PUBLIC_IPFS_API_URL: "http://env:1" }, file);
            expect(both.NEXT_PUBLIC_IPFS_API_URL).toBe("http://env:1");
            expect(both.NEXT_PUBLIC_KEY_REGISTRY).toBe("0xfile");
            expect(readSeedSettings({}, path.join(dir, "absent")).NEXT_PUBLIC_IPFS_API_URL).toBe("http://127.0.0.1:5001");
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
