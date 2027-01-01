#!/usr/bin/env node
// scripts/deploy-swap-coordinator.sh from start to finish, with stand-ins for
// `cast`, `forge` and the node programs that need a chain or a clean release
// checkout: no node, no transaction. The wrapper and every shared step run as
// they are, on a copy of the folders they read.
//
//   node --test scripts/test-deploy-swap-coordinator.mjs
//
// Cases: a checkout that is not the release revision sends nothing; a node that
// does not answer for the router's factory sends nothing; a record that already
// names a coordinator sends nothing; a coordinator whose wiring is wrong is not
// recorded; a right one is recorded before its verification, so a verification
// that fails leaves the record; a rehearsal leaves the record as it was.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CHAIN = "11155111";
const CORE = "0x00000000000000000000000000000000000000c1";
const ROUTER = "0x00000000000000000000000000000000000000a1";
const PERMIT2 = "0x00000000000000000000000000000000000000b2";
const FACTORY = "0x00000000000000000000000000000000000000fa";
const COORDINATOR = "0x00000000000000000000000000000000000000d1";
const DEPLOYER = "0x1111111111111111111111111111111111111111";
const KEY = "witnessSwapAndCommitCoordinator";

const CAST = `#!/usr/bin/env bash
case " $* " in
  *" chain-id "*) echo ${CHAIN} ;;
  *" rpc anvil_nodeInfo "*) exit 1 ;;
  *" wallet address "*) echo ${DEPLOYER} ;;
  *" code "*) [ "\${NO_CODE_ANSWER:-}" = 1 ] && exit 1; echo 0x6001 ;;
  *"factory()"*|*"WETH9()"*) echo ${FACTORY} ;;
  *"figaroCore()"*) echo "\${WIRED_CORE:-${CORE}}" ;;
  *"permit2()"*) echo ${PERMIT2} ;;
  *"router()"*) echo ${ROUTER} ;;
  *) echo "unexpected cast $*" >&2; exit 1 ;;
esac
`;
const FORGE = `#!/usr/bin/env bash
echo "$*" >> "$WORK/forge.log"
echo "  NEXT_PUBLIC_WITNESS_SWAP_AND_COMMIT_COORDINATOR= ${COORDINATOR}"
`;
const NODE = `#!/usr/bin/env bash
case "$1" in
  */check-release-revision.mjs) exit "\${NOT_THE_RELEASE:-0}" ;;
  */verify-etherscan.mjs) echo "$*" >> "$WORK/verify.log"; exit "\${VERIFY_STATUS:-0}" ;;
  */signer-policy-from-record.mjs) echo '{}' ;;
  *) exec "${process.execPath}" "$@" ;;
esac
`;

/** One run of the wrapper on its own copy; what it sent, verified and recorded. */
function run(t, env = {}, record = {}) {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "swap-deploy-"));
    t.after(() => fs.rmSync(work, { recursive: true, force: true }));
    const repo = path.join(work, "repo");
    for (const dir of ["bin", "repo/scripts", "repo/deployments"]) fs.mkdirSync(path.join(work, dir), { recursive: true });
    fs.mkdirSync(path.join(repo, "ecosystem-agents/runtime"), { recursive: true });
    for (const name of [
        "scripts/deploy-swap-coordinator.sh", "scripts/deploy-common.sh", "scripts/url-host.mjs", "scripts/run-as-program.mjs",
        "ecosystem-agents/runtime/errorText.mjs",
    ]) {
        fs.copyFileSync(path.join(root, name), path.join(repo, name));
    }
    for (const [name, text] of Object.entries({ cast: CAST, forge: FORGE, node: NODE })) {
        fs.writeFileSync(path.join(work, "bin", name), text, { mode: 0o755 });
    }
    const recordFile = path.join(repo, "deployments", `${CHAIN}.json`);
    fs.writeFileSync(recordFile, JSON.stringify({ chainId: Number(CHAIN), figaroCore: CORE, releaseCommit: "old", ...record }));
    fs.writeFileSync(path.join(repo, "deployments", `${CHAIN}.expected.json`), JSON.stringify({
        chainId: Number(CHAIN), wallets: { deployer: DEPLOYER }, [KEY]: { router: ROUTER, permit2: PERMIT2 },
    }));
    fs.writeFileSync(path.join(repo, "deployments", `signer-policy.${CHAIN}.json`), JSON.stringify({ rpcUrl: "https://public.example" }));
    const r = spawnSync("bash", [path.join(repo, "scripts/deploy-swap-coordinator.sh")], {
        encoding: "utf8", cwd: repo,
        env: {
            PATH: `${path.join(work, "bin")}:${process.env.PATH}`, HOME: work, TMPDIR: work, WORK: work,
            RPC_URL: "http://127.0.0.1:9", RELEASE_COMMIT: "new", ETHERSCAN_API_KEY: "k",
            DEPLOYER_ADDRESS: DEPLOYER, SWAP_ROUTER: ROUTER, PERMIT2, ...env,
        },
    });
    const lines = (name) => (fs.existsSync(path.join(work, name)) ? fs.readFileSync(path.join(work, name), "utf8").trim().split("\n") : []);
    return {
        status: r.status, out: r.stdout + r.stderr, work,
        sent: lines("forge.log"), verified: lines("verify.log"),
        record: JSON.parse(fs.readFileSync(recordFile, "utf8")),
    };
}

const sendsNothing = (r) => {
    assert.notEqual(r.status, 0, r.out);
    assert.deepEqual(r.sent, [], "no broadcast");
};

test("a checkout that is not the release revision sends nothing", (t) => {
    const r = run(t, { NOT_THE_RELEASE: "1" });
    sendsNothing(r);
    assert.match(r.out, /this checkout is not the release revision/);
});

test("a node that does not answer for the router sends nothing", (t) => {
    const r = run(t, { NO_CODE_ANSWER: "1" });
    sendsNothing(r);
    assert.match(r.out, /SWAP_ROUTER does not behave like SwapRouter02: factory\(\)/);
});

test("a record that names a coordinator already sends nothing", (t) => {
    const r = run(t, {}, { [KEY]: COORDINATOR });
    sendsNothing(r);
    assert.match(r.out, /refusing to deploy a second/);
});

test("a coordinator bound to another core is not recorded", (t) => {
    const r = run(t, { WIRED_CORE: FACTORY });
    assert.equal(r.status, 1, r.out);
    assert.equal(r.sent.length, 1);
    assert.match(r.out, /wiring: swapCoordinator\.figaroCore\(\) reads/);
    assert.equal(r.record[KEY], undefined);
    assert.deepEqual(r.verified, []);
});

test("a right coordinator is recorded, beside the stack's own release, and verified alone", (t) => {
    const r = run(t);
    assert.equal(r.status, 0, r.out);
    assert.equal(r.record[KEY], COORDINATOR);
    assert.equal(r.record.releaseCommit, "old");
    assert.equal(r.sent.length, 1);
    assert.doesNotMatch(r.sent[0], /--verify/, "the verification is never forge's");
    assert.match(r.sent[0], new RegExp(`--ledger .*--sender ${DEPLOYER}`));
    assert.equal(r.verified.length, 1);
    assert.match(r.verified[0], new RegExp(`--only ${KEY}$`));
});

test("a verification that fails leaves the record", (t) => {
    const r = run(t, { VERIFY_STATUS: "1" });
    assert.equal(r.status, 1, r.out);
    assert.equal(r.record[KEY], COORDINATOR);
    assert.match(r.out, /VERIFY_ONLY=1/);
});

test("VERIFY_ONLY sends nothing and verifies the recorded coordinator", (t) => {
    const r = run(t, { VERIFY_ONLY: "1" }, { [KEY]: COORDINATOR });
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(r.sent, ["build --via-ir"]);
    assert.match(r.verified[0], new RegExp(`--only ${KEY}$`));
});

test("a rehearsal leaves the record as it was and writes its own", (t) => {
    const r = run(t, { SKIP_VERIFY: "1", ETHERSCAN_API_KEY: "" });
    assert.equal(r.status, 0, r.out);
    assert.equal(r.record[KEY], undefined);
    assert.deepEqual(r.verified, []);
    const diverted = JSON.parse(fs.readFileSync(path.join(r.work, "figaro-rehearsal-deployments", `${CHAIN}.json`), "utf8"));
    assert.equal(diverted[KEY], COORDINATOR);
});
