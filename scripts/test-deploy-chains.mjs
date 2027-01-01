#!/usr/bin/env node
// The chains scripts/deploy-sepolia.sh deploys to, read from its own table, with
// no node and no transaction.
//
//   node --test scripts/test-deploy-chains.mjs
//
// Cases: a chain id outside the table is refused before anything else runs; a
// chain of the table passes the table and reaches the release-revision guard,
// which refuses with no RELEASE_COMMIT; every chain of the table has its
// expectations file, naming that chain; the fork rehearsal maps every chain of
// the table to this wrapper; a chain whose table entry names no router has an
// expectations file that names the swap coordinator the record then lacks
// under fingerprintAbsent; no deploy script writes into a record a contract
// Figaro did not deploy, or an endpoint; before any transaction, a wrapper
// that can deploy a swap coordinator holds SWAP_ROUTER and PERMIT2 to the
// router and the Permit2 its expectations file states (guard_swap_venue).

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { DEPLOYMENT_LINKS } from "../sdk/src/releaseCode.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const wrapper = path.join(root, "scripts/deploy-sepolia.sh");
const source = fs.readFileSync(wrapper, "utf8");

/** The wrapper's table: each `<chain id>)` entry of its DEPLOY_CHAIN_ID case, with its assignments. */
function table() {
    const start = source.indexOf('case "$DEPLOY_CHAIN_ID" in');
    const end = source.indexOf("esac", start);
    assert.ok(start >= 0 && end > start, "the wrapper has its DEPLOY_CHAIN_ID table");
    const entries = {};
    for (const m of source.slice(start, end).matchAll(/^\s+(\d+)\)\s*\n([\s\S]*?);;/gm)) {
        const vars = Object.fromEntries([...m[2].matchAll(/([A-Z_]+)=([^;\s]*)/g)].map((v) => [v[1], v[2]]));
        entries[m[1]] = vars;
    }
    return entries;
}

const run = (env) => {
    const clean = { ...process.env };
    delete clean.RELEASE_COMMIT;
    return spawnSync("bash", [wrapper], { encoding: "utf8", env: { ...clean, ...env } });
};

test("the table names Sepolia and Hoodi", () => {
    assert.deepEqual(Object.keys(table()).sort(), ["11155111", "560048"]);
});

test("a chain outside the table is refused before anything else runs", () => {
    const r = run({ DEPLOY_CHAIN_ID: "5" });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /DEPLOY_CHAIN_ID=5 is not a chain this wrapper deploys to/);
    assert.doesNotMatch(r.stdout, /release revision/);
});

test("a chain of the table passes the table and meets the release-revision guard", () => {
    for (const id of Object.keys(table())) {
        const r = run({ DEPLOY_CHAIN_ID: id });
        assert.equal(r.status, 1, id);
        assert.doesNotMatch(r.stdout, /is not a chain this wrapper deploys to/, id);
        assert.match(r.stdout, /Refusing to run: this checkout is not the release revision/, id);
    }
});

test("every chain of the table has its expectations file", () => {
    for (const id of Object.keys(table())) {
        const file = path.join(root, `deployments/${id}.expected.json`);
        assert.ok(fs.existsSync(file), `${file} exists`);
        assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).chainId, Number(id));
    }
});

test("the fork rehearsal runs every chain of the table through this wrapper", () => {
    const rehearsal = fs.readFileSync(path.join(root, "scripts/fork-rehearsal.sh"), "utf8");
    for (const [id, vars] of Object.entries(table())) {
        const line = rehearsal.split("\n").find((l) => l.trim().startsWith(`${id})`));
        assert.ok(line, `fork-rehearsal.sh maps ${id}`);
        assert.match(line, /deploy-sepolia\.sh/, id);
        assert.match(line, new RegExp(`${vars.CONFIRM_VAR}=yes`), id);
        if (id !== "11155111") assert.match(line, new RegExp(`DEPLOY_CHAIN_ID=${id}`), id);
    }
});

test("a chain whose table entry names no router names the swap coordinator absent in its expectations", () => {
    for (const [id, vars] of Object.entries(table())) {
        const absent = JSON.parse(fs.readFileSync(path.join(root, `deployments/${id}.expected.json`), "utf8")).fingerprintAbsent ?? [];
        assert.equal(absent.includes("witnessSwapAndCommitCoordinator"), vars.ROUTER_REQUIRED !== "1", `${id}: witnessSwapAndCommitCoordinator`);
    }
});

/** What Figaro's deploy did not deploy, and an endpoint: no deployment record
 *  names them (deployments/README.md). */
const NEVER_RECORDED = ["permit2", "swapRouter", "swapQuoter", "multisender", "rpcUrl"];

test("no deploy script writes into a record a contract Figaro did not deploy, or an endpoint", () => {
    const scripts = ["deploy-sepolia.sh", "deploy-mainnet.sh", "deploy-local.sh", "deploy-swap-coordinator.sh"];
    for (const name of scripts) {
        const text = fs.readFileSync(path.join(root, "scripts", name), "utf8");
        for (const key of NEVER_RECORDED) {
            // A heredoc line `"key": …`, or a jq object `{key: …}` / `, key: …`.
            assert.doesNotMatch(text, new RegExp(`"${key}"\\s*:`), `${name} writes "${key}"`);
            assert.doesNotMatch(text, new RegExp(`[{,]\\s*${key}\\s*:`), `${name} adds ${key} with jq`);
        }
    }
    for (const [id, vars] of Object.entries(table())) {
        assert.ok(!("CHAIN_MULTISENDER" in vars) && !("QUOTER_REQUIRED" in vars), `${id}: the table names no multisender and no quoter`);
    }
});

/** relay_vkey (scripts/deploy-common.sh) on a stand-in relay whose `--vkey`
 *  prints `lines` and ends with `status`. */
const relayVkey = (lines, status = 0, mode = 0o755) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-vkey-"));
    const bin = path.join(dir, "sequencer");
    if (lines !== null) fs.writeFileSync(bin, `#!/bin/sh\n[ "$1" = --vkey ] || exit 9\ncat <<'OUT'\n${lines.join("\n")}\nOUT\nexit ${status}\n`, { mode });
    const r = spawnSync("bash", ["-c", `set -euo pipefail; source scripts/deploy-common.sh; relay_vkey "$BIN"`], {
        cwd: root, encoding: "utf8", env: { PATH: process.env.PATH, HOME: process.env.HOME, BIN: bin },
    });
    fs.rmSync(dir, { recursive: true, force: true });
    return { status: r.status, out: r.stdout };
};

test("a relay's verification key is read only as 0x and 64 hex digits, from a run that ended well", () => {
    const key = "0x00569b319e52c0a8c173cd333a88177ea189879df483b9003b8b31f1429447d9";
    const upper = "0x" + key.slice(2).toUpperCase();
    assert.deepEqual(relayVkey(["a log line", `SP1_PROGRAM_VKEY=${key}`]), { status: 0, out: `${key}\n` });
    assert.deepEqual(relayVkey([`SP1_PROGRAM_VKEY=${upper}`]), { status: 0, out: `${upper}\n` }, "upper-case digits are a key");
    assert.deepEqual(relayVkey(["SP1_PROGRAM_VKEY=0x01", `SP1_PROGRAM_VKEY=${key}`]), { status: 0, out: `${key}\n` }, "the last line is the key");
    const refused = { status: 1, out: "" };
    assert.deepEqual(relayVkey(["no key here"]), refused, "no line");
    assert.deepEqual(relayVkey(["SP1_PROGRAM_VKEY="]), refused, "an empty value");
    assert.deepEqual(relayVkey([`SP1_PROGRAM_VKEY=${key.slice(0, -2)}`]), refused, "a short value");
    assert.deepEqual(relayVkey([`SP1_PROGRAM_VKEY=${key.slice(2)}`]), refused, "no 0x");
    assert.deepEqual(relayVkey([`SP1_PROGRAM_VKEY=${key}zz`]), refused, "digits after the key");
    assert.deepEqual(relayVkey([`  SP1_PROGRAM_VKEY=${key}`]), refused, "a line that only contains the name");
    assert.deepEqual(relayVkey([`SP1_PROGRAM_VKEY=${key}`], 3), refused, "a key from a run that failed");
    assert.deepEqual(relayVkey([`SP1_PROGRAM_VKEY=${key}`], 0, 0o644), refused, "a file that cannot be run");
    assert.deepEqual(relayVkey(null), refused, "no binary");
});

test("every script and workflow reads a relay's key through relay_vkey", () => {
    const files = [
        ...fs.readdirSync(path.join(root, "scripts"), { recursive: true }).map((f) => path.join("scripts", f)),
        ...fs.readdirSync(path.join(root, ".github"), { recursive: true }).map((f) => path.join(".github", f)),
    ].filter((f) => /\.(sh|yml)$/.test(f) && f !== path.join("scripts", "deploy-common.sh"));
    for (const f of files) {
        const text = fs.readFileSync(path.join(root, f), "utf8");
        assert.doesNotMatch(text, /s\/\^SP1_PROGRAM_VKEY=\/\/p'? *\| *tail|--vkey *\|/, `${f} reads the relay's key by its own pipeline`);
    }
});

/** guard_swap_venue (scripts/deploy-common.sh) on an expectations file built
 *  from `coordinator`, with SWAP_ROUTER and PERMIT2 as given; no node is asked. */
const guard = (coordinator, env) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "swap-venue-"));
    const file = path.join(dir, "expected.json");
    const expected = coordinator === undefined ? { chainId: 11155111 } : { chainId: 11155111, witnessSwapAndCommitCoordinator: coordinator };
    fs.writeFileSync(file, JSON.stringify(expected));
    const r = spawnSync("bash", ["-c", `set -euo pipefail; source scripts/deploy-common.sh; cast() { echo "cast reached"; }; guard_swap_venue; echo "passed"`], {
        cwd: root, encoding: "utf8",
        env: { PATH: process.env.PATH, HOME: process.env.HOME, EXPECTED_FILE: file, SWAP_ROUTER: "", PERMIT2: "", ...env },
    });
    fs.rmSync(dir, { recursive: true, force: true });
    return { status: r.status, out: r.stdout + r.stderr };
};
const { permit2: PERMIT2, sepoliaSwapRouter: ROUTER } = JSON.parse(fs.readFileSync(path.join(root, "test/fixtures/trade-addresses.json"), "utf8"));
const OTHER = "0x1111111111111111111111111111111111111111";

test("before any broadcast, SWAP_ROUTER and PERMIT2 are the router and the Permit2 the expectations file states", () => {
    const stated = { router: ROUTER, permit2: PERMIT2 };
    const same = guard(stated, { SWAP_ROUTER: ROUTER.toLowerCase(), PERMIT2 });
    assert.equal(same.status, 0, same.out);
    assert.match(same.out, /passed/);
    assert.doesNotMatch(same.out, /cast reached/);

    const otherRouter = guard(stated, { SWAP_ROUTER: OTHER, PERMIT2 });
    assert.notEqual(otherRouter.status, 0, otherRouter.out);
    assert.match(otherRouter.out, /SWAP_ROUTER=0x1{40} is not the router .* states/);
    const otherPermit2 = guard(stated, { SWAP_ROUTER: ROUTER, PERMIT2: OTHER });
    assert.notEqual(otherPermit2.status, 0, otherPermit2.out);
    assert.match(otherPermit2.out, /PERMIT2=0x1{40} is not the permit2 .* states/);

    // A coordinator is to be deployed, and the file leaves its router or its Permit2 undecided.
    const undecided = guard({ router: null, permit2: PERMIT2 }, { SWAP_ROUTER: ROUTER, PERMIT2 });
    assert.notEqual(undecided.status, 0, undecided.out);
    assert.match(undecided.out, /states no router for the swap coordinator/);
    const undecidedPermit2 = guard({ router: ROUTER, permit2: null }, { SWAP_ROUTER: ROUTER, PERMIT2 });
    assert.notEqual(undecidedPermit2.status, 0, undecidedPermit2.out);
    assert.match(undecidedPermit2.out, /states no permit2 for the swap coordinator/);
    const unstated = guard(undefined, { SWAP_ROUTER: ROUTER, PERMIT2 });
    assert.notEqual(unstated.status, 0, unstated.out);
    assert.match(unstated.out, /states no router for the swap coordinator/);

    // No coordinator is to be deployed: a file that states a router is a difference.
    const none = guard(undefined, { SWAP_ROUTER: "", PERMIT2 });
    assert.equal(none.status, 0, none.out);
    const unasked = guard(stated, { SWAP_ROUTER: "", PERMIT2 });
    assert.notEqual(unasked.status, 0, unasked.out);
    assert.match(unasked.out, /states the router .* and SWAP_ROUTER is unset/);
});

test("each wrapper that can deploy a swap coordinator runs guard_swap_venue before its first transaction", () => {
    const firstTransaction = {
        "scripts/deploy-mainnet.sh": "\nensure_treasury_safe\n",
        "scripts/deploy-sepolia.sh": "\nensure_treasury_safe\n",
        "scripts/deploy-swap-coordinator.sh": "\nrun_forge_script ",
    };
    for (const [file, first] of Object.entries(firstTransaction)) {
        const text = fs.readFileSync(path.join(root, file), "utf8");
        const call = text.search(/^[^#\n]*\bguard_swap_venue\b/m);
        assert.ok(call >= 0, `${file} runs guard_swap_venue`);
        const tx = text.indexOf(first);
        assert.ok(tx > call, `${file} runs guard_swap_venue before ${first.trim()}`);
    }
});

/** The variable parse_stack_addresses (scripts/deploy-common.sh) sets for each record key. */
const ADDRESS_VARIABLE = {
    figaroCore: "CORE_ADDR",
    attestationCoordinator: "ATTESTATION_ADDR",
    keyRegistry: "KEY_ADDR",
    membersRegistry: "MEMBERS_ADDR",
    batchVerifier: "BATCH_VERIFIER_ADDR",
    witnessSwapAndCommitCoordinator: "SWAP_COORD_ADDR",
};

test("the wiring read-back after a deploy reads every link between the release's contracts", () => {
    const common = fs.readFileSync(path.join(root, "scripts/deploy-common.sh"), "utf8");
    assert.ok(DEPLOYMENT_LINKS.length > 0);
    for (const [from, getter, to] of DEPLOYMENT_LINKS) {
        const holder = ADDRESS_VARIABLE[from];
        const held = ADDRESS_VARIABLE[to];
        assert.ok(holder && held, `${from}.${getter}() → ${to}: a variable for each end`);
        const read = common.split("\n").find((l) => l.includes("expect_eq") && l.includes(`"$${holder}" '${getter}()(address)'`));
        assert.ok(read, `${from}.${getter}() is read back`);
        assert.ok(read.trimEnd().endsWith(`"$${held}"`), `${from}.${getter}() is compared with ${to}`);
    }
});

test("deploy-local.sh refuses a chain that is not the devnet before it sends anything", () => {
    // Stand-ins on PATH: a node that answers chain 1, and a forge that only says it ran.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deploy-local-"));
    fs.writeFileSync(path.join(dir, "cast"), '#!/bin/sh\n[ "$1" = chain-id ] && echo 1\nexit 0\n', { mode: 0o755 });
    fs.writeFileSync(path.join(dir, "forge"), "#!/bin/sh\necho forge ran\nexit 1\n", { mode: 0o755 });
    const r = spawnSync("bash", [path.join(root, "scripts/deploy-local.sh")], {
        encoding: "utf8",
        env: {
            PATH: `${dir}${path.delimiter}${process.env.PATH}`,
            HOME: process.env.HOME,
            RPC_URL: "http://127.0.0.1:1",
            PRIVATE_KEY: `0x${"1".repeat(64)}`,
            SP1_PROGRAM_VKEY: `0x${"2".repeat(64)}`,
        },
    });
    fs.rmSync(dir, { recursive: true, force: true });
    assert.notEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /deploy-local\.sh deploys to the devnet \(chain 31337\) alone/);
    assert.doesNotMatch(r.stdout, /forge ran/);
});

test("each full-stack wrapper refuses a swap venue that holds no code before its first transaction", () => {
    for (const file of ["scripts/deploy-mainnet.sh", "scripts/deploy-sepolia.sh"]) {
        const text = fs.readFileSync(path.join(root, file), "utf8");
        const call = text.search(/^[^#\n]*\bguard_swap_venue_code\b/m);
        assert.ok(call >= 0, `${file} runs guard_swap_venue_code`);
        assert.ok(text.indexOf("\nensure_treasury_safe\n") > call, `${file} runs it before the treasury's Safe is created`);
    }
    // A stand-in node that holds code at the router and none at Permit2.
    const r = spawnSync("bash", ["-c", `set -euo pipefail; source scripts/deploy-common.sh; cast() { [ "\${!#}" = "$SWAP_ROUTER" ] && echo 0x60 || echo 0x; }; guard_swap_venue_code; echo passed`], {
        cwd: root, encoding: "utf8",
        env: { PATH: process.env.PATH, HOME: process.env.HOME, SWAP_ROUTER: ROUTER, PERMIT2, RPC_URL: "http://127.0.0.1:1", ACTUAL_CHAIN_ID: "1", CHAIN_NAME: "Ethereum mainnet" },
    });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /PERMIT2=0x[0-9a-fA-F]{40} holds no code on chain 1/);
});
