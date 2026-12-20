#!/usr/bin/env node
// The deploy wrappers' signer (select_signer and choose_signer,
// scripts/deploy-common.sh), with no device, no node and no transaction.
//
//   node --test scripts/test-deploy-signer.mjs
//
// Cases: the forge command built for a public chain carries the Ledger flags
// and the deployer, and no key; a PRIVATE_KEY on a public chain is refused, and
// so are a `.env` forge would load that defines it and a public chain with no
// DEPLOYER_ADDRESS; an empty PRIVATE_KEY is no key; a local node signs with
// its key, or as DEPLOYER_ADDRESS through the node (--unlocked); only a
// loopback RPC that is Anvil, or answers chain 31337, is a local node;
// confirm_signer, against a fake `cast` on PATH, refuses a Ledger that does not
// answer, a Ledger that holds another address, an expectations file that names
// no deployer or another one, and accepts the Ledger the file names, under
// `set -euo pipefail`; each wrapper chooses its signer after the chain-id
// read-back and before any transaction, and requires no PRIVATE_KEY; a resume
// (run_forge_script with RESUME=1) sends through the node RPC_URL names now,
// never the one forge saved with the run that stopped, and is refused when
// nothing is saved.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { ANVIL_ACCOUNTS, ANVIL_KEYS } from "../test/fixtures/anvilAccounts.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const common = path.join(root, "scripts/deploy-common.sh");

/** Anvil's account 0: a development key, never a deployer of a public chain. */
const DEV_KEY = ANVIL_KEYS[0];
const DEV_ADDRESS = ANVIL_ACCOUNTS[0];
const DEVICE_ADDRESS = "0x1111111111111111111111111111111111111111";
/** An endpoint no node answers on: choose_signer finds no Anvil there. */
const NO_NODE = "http://127.0.0.1:9";

/**
 * Sources deploy-common.sh and runs `body` in bash, with only `env` beside PATH,
 * HOME and COMMON_SH, the path of deploy-common.sh: bash reads the path as data,
 * so a checkout under a directory with a quote or a `$` in its name runs too.
 * `opts.strict` sources it under `set -euo pipefail`, as the wrappers do;
 * `opts.cwd` is the working directory; `opts.fakeCast` puts the fake `cast`
 * first on PATH.
 */
const bash = (body, env = {}, opts = {}) =>
    spawnSync("bash", ["-c", `${opts.strict ? "set -euo pipefail\n" : ""}source "$COMMON_SH"\n${body}`], {
        encoding: "utf8",
        cwd: opts.cwd ?? root,
        env: {
            PATH: opts.fakeCast ? `${fakeCastDir()}:${process.env.PATH}` : process.env.PATH,
            HOME: process.env.HOME,
            COMMON_SH: common,
            RPC_URL: NO_NODE,
            ...env,
        },
    });

/**
 * A fake `cast`: `wallet address --ledger` prints FAKE_LEDGER_ADDRESS, or fails
 * when it is unset (a device that does not answer); `rpc anvil_nodeInfo`
 * succeeds when FAKE_ANVIL=1; `rpc anvil_impersonateAccount <a>` writes <a> to
 * FAKE_CAST_LOG; anything else runs the real cast.
 */
let fakeDir;
const fakeCastDir = () => {
    if (fakeDir) return fakeDir;
    const realCast = spawnSync("bash", ["-c", "command -v cast"], { encoding: "utf8" }).stdout.trim();
    assert.ok(realCast, "cast is on PATH");
    fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-cast-"));
    fs.writeFileSync(
        path.join(fakeDir, "cast"),
        `#!/usr/bin/env bash
case " $* " in
  *" wallet address "*"--ledger"*)
    [ -n "\${FAKE_LEDGER_ADDRESS:-}" ] || { echo "device not found" >&2; exit 1; }
    echo "$FAKE_LEDGER_ADDRESS"; exit 0 ;;
  *" rpc anvil_nodeInfo "*) [ "\${FAKE_ANVIL:-}" = "1" ] && { echo "{}"; exit 0; }; exit 1 ;;
  *" rpc anvil_impersonateAccount "*) echo "$3" >> "\${FAKE_CAST_LOG:-/dev/null}"; echo null; exit 0 ;;
esac
exec "${realCast}" "$@"
`,
        { mode: 0o755 },
    );
    return fakeDir;
};

/** A temporary expectations file whose `wallets` are `wallets`. */
const expectationsFile = (wallets, treasurySafe = null) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "expected-"));
    const file = path.join(dir, "1.expected.json");
    fs.writeFileSync(file, JSON.stringify({ chainId: 1, wallets, treasurySafe }));
    return file;
};

/** select_signer 0 for mainnet, then confirm_signer, under `set -euo pipefail`, with the fake cast. */
const confirmLedger = (env) =>
    bash(`select_signer 0 "Ethereum mainnet"; confirm_signer; echo "CONFIRMED"`, { DEPLOYER_ADDRESS: DEVICE_ADDRESS, ...env }, { strict: true, fakeCast: true });

/** The forge command a wrapper would run, one argument per line. */
const forgeCommand = (local, env) =>
    bash(
        `select_signer ${local} "Ethereum mainnet"
         forge_script_args script/DeployMainnet.s.sol:DeployMainnet
         echo "MODE=$SIGNER_MODE"; echo "DEPLOYER=$DEPLOYER_ADDR"; echo "HD=\${DEPLOYER_LEDGER_HD_PATH:-}"
         printf 'ARG=%s\\n' "\${FORGE_ARGS[@]}"`,
        env,
    );
const args = (out) => out.split("\n").filter((l) => l.startsWith("ARG=")).map((l) => l.slice(4));
const field = (out, name) => (out.split("\n").find((l) => l.startsWith(`${name}=`)) ?? "").slice(name.length + 1);

test("the forge command for a public chain carries the Ledger flags and no key", () => {
    const r = forgeCommand(0, { DEPLOYER_ADDRESS: DEVICE_ADDRESS });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const a = args(r.stdout);
    assert.equal(field(r.stdout, "MODE"), "ledger");
    assert.equal(field(r.stdout, "DEPLOYER"), DEVICE_ADDRESS);
    assert.deepEqual(a.slice(0, 3), ["forge", "script", "script/DeployMainnet.s.sol:DeployMainnet"]);
    assert.ok(a.includes("--broadcast"));
    assert.ok(a.includes("--ledger"));
    assert.equal(a[a.indexOf("--sender") + 1], DEVICE_ADDRESS);
    assert.equal(a[a.indexOf("--hd-paths") + 1], "m/44'/60'/0'/0/0", "the first Ledger Live account by default");
    assert.ok(!a.includes("--private-key"));
    assert.ok(!a.some((x) => /^0x[0-9a-fA-F]{64}$/.test(x)), "no key in the command");
});

test("DEPLOYER_LEDGER_HD_PATH names the device's account", () => {
    const r = forgeCommand(0, { DEPLOYER_ADDRESS: DEVICE_ADDRESS, DEPLOYER_LEDGER_HD_PATH: "m/44'/60'/3'/0/0" });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const a = args(r.stdout);
    assert.equal(a[a.indexOf("--hd-paths") + 1], "m/44'/60'/3'/0/0");
    assert.equal(field(r.stdout, "HD"), "m/44'/60'/3'/0/0", "exported for the Safe step");
});

test("a PRIVATE_KEY on mainnet is refused", () => {
    const r = forgeCommand(0, { DEPLOYER_ADDRESS: DEVICE_ADDRESS, PRIVATE_KEY: DEV_KEY });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /PRIVATE_KEY is set, and Ethereum mainnet is a public chain, whose deploy signs on a Ledger/);
    assert.doesNotMatch(r.stdout, /ARG=/, "no command is built");
});

test("a public chain with no DEPLOYER_ADDRESS is refused", () => {
    for (const DEPLOYER_ADDRESS of [undefined, "0x123", "not-an-address"]) {
        const r = forgeCommand(0, DEPLOYER_ADDRESS ? { DEPLOYER_ADDRESS } : {});
        assert.equal(r.status, 1, String(DEPLOYER_ADDRESS));
        assert.match(r.stdout, /set DEPLOYER_ADDRESS to the deployer's address/);
    }
});

test("the local chain signs with its key, and the command carries no Ledger flag", () => {
    const r = forgeCommand(1, { PRIVATE_KEY: DEV_KEY, DEPLOYER_LEDGER_HD_PATH: "m/44'/60'/0'/0/0" });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(field(r.stdout, "MODE"), "key");
    assert.equal(field(r.stdout, "DEPLOYER").toLowerCase(), DEV_ADDRESS.toLowerCase());
    assert.equal(field(r.stdout, "HD"), "", "the Safe step signs with the key alone");
    const a = args(r.stdout);
    assert.ok(!a.includes("--ledger") && !a.includes("--sender") && !a.includes("--hd-paths"));
    assert.ok(!a.includes(DEV_KEY), "the script reads the key from the environment, never from argv");
});

test("a local node with no key and no DEPLOYER_ADDRESS, or a key that is not DEPLOYER_ADDRESS, is refused", () => {
    let r = forgeCommand(1, {});
    assert.equal(r.status, 1);
    assert.match(r.stdout, /is a local node: set PRIVATE_KEY, or DEPLOYER_ADDRESS for the node to sign as that address/);
    r = forgeCommand(1, { PRIVATE_KEY: DEV_KEY, DEPLOYER_ADDRESS: DEVICE_ADDRESS });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /is not the address of PRIVATE_KEY/);
});

test("choose_signer: chain 31337 is local; a chain whose node is not Anvil is public", () => {
    let r = bash(`ACTUAL_CHAIN_ID=31337; choose_signer devnet; echo "MODE=$SIGNER_MODE"`, { PRIVATE_KEY: DEV_KEY });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(field(r.stdout, "MODE"), "key");
    r = bash(`ACTUAL_CHAIN_ID=1; choose_signer "Ethereum mainnet"; echo "MODE=$SIGNER_MODE"`, { PRIVATE_KEY: DEV_KEY, DEPLOYER_ADDRESS: DEVICE_ADDRESS });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /PRIVATE_KEY is set, and Ethereum mainnet is a public chain/);
    r = bash(`ACTUAL_CHAIN_ID=1; choose_signer "Ethereum mainnet"; echo "MODE=$SIGNER_MODE"`, { DEPLOYER_ADDRESS: DEVICE_ADDRESS });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(field(r.stdout, "MODE"), "ledger");
});

test("confirm_signer asks no device in key mode", () => {
    const r = bash(`select_signer 1 devnet; confirm_signer; echo "done"`, { PRIVATE_KEY: DEV_KEY });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^done$/m);
});

test("each wrapper chooses its signer after the chain-id read-back and before any transaction", () => {
    for (const [file, firstSend] of [
        ["scripts/deploy-mainnet.sh", "ensure_treasury_safe"],
        ["scripts/deploy-sepolia.sh", "run_forge_script script/DeployBatchVerifier"],
        ["scripts/deploy-swap-coordinator.sh", "run_forge_script script/DeploySwapCoordinator"],
    ]) {
        const source = fs.readFileSync(path.join(root, file), "utf8");
        const code = source.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
        const at = (needle) => {
            const i = code.indexOf(needle);
            assert.ok(i >= 0, `${file}: ${needle}`);
            return i;
        };
        const readBack = file.endsWith("swap-coordinator.sh") ? at("\nread_chain_id\n") : at("guard_chain_id ");
        assert.ok(readBack < at("choose_signer "), `${file}: the chain is read before the signer is chosen`);
        assert.ok(at("choose_signer ") < at("confirm_signer"), `${file}: chosen, then confirmed`);
        assert.ok(at("confirm_signer") < at(firstSend), `${file}: confirmed before the first transaction`);
        assert.doesNotMatch(code, /require_env[^\n]*PRIVATE_KEY/, `${file}: PRIVATE_KEY is never required`);
        assert.doesNotMatch(code, /--private-key "\$PRIVATE_KEY"/, `${file}: no key is read off the environment for a broadcast`);
    }
});

test("a local node with no key signs as DEPLOYER_ADDRESS through the node", () => {
    const r = forgeCommand(1, { DEPLOYER_ADDRESS: DEVICE_ADDRESS, DEPLOYER_LEDGER_HD_PATH: "m/44'/60'/0'/0/0" });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(field(r.stdout, "MODE"), "impersonated");
    assert.equal(field(r.stdout, "HD"), "", "no Ledger is asked on a local node");
    const a = args(r.stdout);
    assert.ok(a.includes("--unlocked"));
    assert.equal(a[a.indexOf("--sender") + 1], DEVICE_ADDRESS);
    assert.ok(!a.includes("--ledger"));
    const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cast-log-")), "log");
    const c = bash(`select_signer 1 devnet; confirm_signer; echo "IMP=$DEPLOYER_IMPERSONATE"`, { DEPLOYER_ADDRESS: DEVICE_ADDRESS, FAKE_CAST_LOG: log }, { strict: true, fakeCast: true });
    assert.equal(c.status, 0, c.stdout + c.stderr);
    assert.equal(field(c.stdout, "IMP"), DEVICE_ADDRESS, "exported for the Safe step");
    assert.equal(fs.readFileSync(log, "utf8").trim(), DEVICE_ADDRESS, "the node is told to sign for the deployer");
});

test("an empty PRIVATE_KEY is no key", () => {
    let r = forgeCommand(0, { DEPLOYER_ADDRESS: DEVICE_ADDRESS, PRIVATE_KEY: "" });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(field(r.stdout, "MODE"), "ledger");
    r = bash(`select_signer 0 "Ethereum mainnet"; echo "SET=\${PRIVATE_KEY+set}"`, { DEPLOYER_ADDRESS: DEVICE_ADDRESS, PRIVATE_KEY: "" }, { strict: true });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(field(r.stdout, "SET"), "", "unset, so forge reads no key");
    r = forgeCommand(1, { PRIVATE_KEY: "" });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /is a local node: set PRIVATE_KEY, or DEPLOYER_ADDRESS/);
});

test("a .env forge would load with PRIVATE_KEY is refused on a public chain", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dotenv-"));
    fs.writeFileSync(path.join(dir, ".env"), `RPC=x\nexport PRIVATE_KEY=${DEV_KEY}\n`);
    let r = bash(`select_signer 0 "Ethereum mainnet"; echo "MODE=$SIGNER_MODE"`, { DEPLOYER_ADDRESS: DEVICE_ADDRESS }, { cwd: dir });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /forge would load PRIVATE_KEY from \S*dotenv-\S*\/\.env/);
    assert.doesNotMatch(r.stdout, /MODE=/);
    fs.writeFileSync(path.join(dir, ".env"), "RPC=x\n# PRIVATE_KEY=none\n");
    r = bash(`select_signer 0 "Ethereum mainnet"; echo "MODE=$SIGNER_MODE"`, { DEPLOYER_ADDRESS: DEVICE_ADDRESS }, { cwd: dir });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(field(r.stdout, "MODE"), "ledger");
});

test("choose_signer: only a loopback RPC is a local node", () => {
    for (const RPC_URL of ["http://10.0.0.1:8545", "https://eth.example.org/v3/k", "http://127.0.0.1.example.org:8545"]) {
        const r = bash(`ACTUAL_CHAIN_ID=31337; choose_signer devnet; echo "MODE=$SIGNER_MODE"`, { RPC_URL, DEPLOYER_ADDRESS: DEVICE_ADDRESS });
        assert.equal(r.status, 0, r.stdout + r.stderr);
        assert.equal(field(r.stdout, "MODE"), "ledger", `${RPC_URL} with chain 31337 is a public chain`);
    }
    for (const RPC_URL of ["http://127.0.0.1:8545", "http://localhost:8545", "http://[::1]:8545", "http://LOCALHOST:8545/"]) {
        const r = bash(`ACTUAL_CHAIN_ID=31337; choose_signer devnet; echo "MODE=$SIGNER_MODE"`, { RPC_URL, PRIVATE_KEY: DEV_KEY });
        assert.equal(r.status, 0, r.stdout + r.stderr);
        assert.equal(field(r.stdout, "MODE"), "key", RPC_URL);
    }
    // A loopback fork of mainnet is local only when the node answers as Anvil.
    let r = bash(`ACTUAL_CHAIN_ID=1; choose_signer fork; echo "MODE=$SIGNER_MODE"`, { RPC_URL: "http://127.0.0.1:8546", PRIVATE_KEY: DEV_KEY, FAKE_ANVIL: "1" }, { fakeCast: true });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(field(r.stdout, "MODE"), "key");
    r = bash(`ACTUAL_CHAIN_ID=1; choose_signer fork; echo "MODE=$SIGNER_MODE"`, { RPC_URL: "http://127.0.0.1:8546", PRIVATE_KEY: DEV_KEY }, { fakeCast: true });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /PRIVATE_KEY is set, and fork is a public chain/);
});

test("confirm_signer in Ledger mode: the device holds the deployer, and the expectations file states it where it names one or the deployer owns the Safe", () => {
    const good = expectationsFile({ deployer: DEVICE_ADDRESS, founder: DEV_ADDRESS });
    let r = confirmLedger({ FAKE_LEDGER_ADDRESS: DEVICE_ADDRESS, EXPECTED_FILE: good });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^CONFIRMED$/m);

    r = confirmLedger({ EXPECTED_FILE: good });
    assert.equal(r.status, 1, "a device that does not answer");
    assert.match(r.stdout, /the Ledger did not answer/);
    assert.doesNotMatch(r.stdout, /CONFIRMED/);

    r = confirmLedger({ FAKE_LEDGER_ADDRESS: DEV_ADDRESS, EXPECTED_FILE: good });
    assert.equal(r.status, 1, "a device that holds another address");
    assert.match(r.stdout, new RegExp(`is ${DEV_ADDRESS}, not DEPLOYER_ADDRESS=${DEVICE_ADDRESS}`));

    r = confirmLedger({ FAKE_LEDGER_ADDRESS: DEVICE_ADDRESS, EXPECTED_FILE: expectationsFile({ deployer: DEV_ADDRESS }) });
    assert.equal(r.status, 1, "an expectations file that names another deployer");
    assert.match(r.stdout, new RegExp(`names the deployer ${DEV_ADDRESS}, and the Ledger signs as ${DEVICE_ADDRESS}`));

    // The deployer owns the treasury's Safe: the file must state its address.
    const ownedByDeployer = { owners: ["founder", "supporters", "deployer"], threshold: 2 };
    for (const wallets of [{ founder: DEV_ADDRESS }, { deployer: null }, { deployer: "" }]) {
        r = confirmLedger({ FAKE_LEDGER_ADDRESS: DEVICE_ADDRESS, EXPECTED_FILE: expectationsFile(wallets, ownedByDeployer) });
        assert.equal(r.status, 1, JSON.stringify(wallets));
        assert.match(r.stdout, /lists the deployer among the owners of the treasury's Safe and states no deployer address \(wallets\.deployer\)/);
        assert.doesNotMatch(r.stdout, /CONFIRMED/);
    }

    // The deployer owns nothing: a file that names no deployer asks nothing more.
    for (const treasurySafe of [null, { owners: ["founder", "supporters"], threshold: 2 }]) {
        for (const wallets of [{ founder: DEV_ADDRESS }, { deployer: null }, { deployer: "" }]) {
            r = confirmLedger({ FAKE_LEDGER_ADDRESS: DEVICE_ADDRESS, EXPECTED_FILE: expectationsFile(wallets, treasurySafe) });
            assert.equal(r.status, 0, JSON.stringify({ wallets, treasurySafe }) + r.stdout + r.stderr);
            assert.match(r.stdout, /names no deployer, and the treasury's Safe is not its to own/);
            assert.match(r.stdout, /^CONFIRMED$/m);
        }
    }
    // The device is still checked where the file names no deployer.
    r = confirmLedger({ FAKE_LEDGER_ADDRESS: DEV_ADDRESS, EXPECTED_FILE: expectationsFile({ founder: DEV_ADDRESS }) });
    assert.equal(r.status, 1, "another address on the device, with no deployer named");
    assert.match(r.stdout, new RegExp(`is ${DEV_ADDRESS}, not DEPLOYER_ADDRESS=${DEVICE_ADDRESS}`));

    // A stated deployer that is no address is refused, never passed over.
    r = confirmLedger({ FAKE_LEDGER_ADDRESS: DEVICE_ADDRESS, EXPECTED_FILE: expectationsFile({ deployer: "0x1234" }) });
    assert.equal(r.status, 1, "a deployer that is no address");
    assert.match(r.stdout, /states a deployer that is no address/);

    for (const EXPECTED_FILE of [undefined, "/nonexistent/1.expected.json"]) {
        r = confirmLedger(EXPECTED_FILE ? { FAKE_LEDGER_ADDRESS: DEVICE_ADDRESS, EXPECTED_FILE } : { FAKE_LEDGER_ADDRESS: DEVICE_ADDRESS });
        assert.equal(r.status, 1, String(EXPECTED_FILE));
        assert.match(r.stdout, /no expectations file/);
    }
});

test("the swap wrapper hands confirm_signer the chain's expectations file", () => {
    const code = fs
        .readFileSync(path.join(root, "scripts/deploy-swap-coordinator.sh"), "utf8")
        .split("\n")
        .filter((l) => !l.trim().startsWith("#"))
        .join("\n");
    const set = code.indexOf('EXPECTED_FILE="${EXPECTED_FILE:-$REPO_ROOT/deployments/${ACTUAL_CHAIN_ID}.expected.json}"');
    assert.ok(set >= 0, "EXPECTED_FILE is set from the chain id");
    assert.ok(set < code.indexOf("confirm_signer"), "before confirm_signer reads it");
});

/** A checkout's folder with the file forge keeps beside a broadcast: the node's
 *  address of the run that stopped, once for each transaction. */
const savedRun = (rpcs) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "resume-"));
    const file = path.join(dir, "cache/DeploySepolia.s.sol/11155111/run-latest.json");
    if (rpcs) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify({ transactions: rpcs.map((rpc) => ({ rpc })) }));
    }
    return { dir, rpcsNow: () => JSON.parse(fs.readFileSync(file, "utf8")).transactions.map((t) => t.rpc) };
};
/** run_forge_script with a forge that writes the saved address it would send
 *  through, then fails. */
const runForge = (dir, env = {}) =>
    bash(
        `REPO_ROOT="$CHECKOUT"; ACTUAL_CHAIN_ID=11155111; FORGE_SIGNER_ARGS=()
         forge() { echo "FORGE_RAN"; jq -r '.transactions[0].rpc' "$REPO_ROOT/cache/DeploySepolia.s.sol/11155111/run-latest.json" > "$CHECKOUT/seen"; return 1; }
         run_forge_script script/DeploySepolia.s.sol:DeploySepolia`,
        { CHECKOUT: dir, RPC_URL: "http://127.0.0.1:9/second-node", ...env },
        { strict: true },
    );

test("a resume sends through the node RPC_URL names now, and prints no address", () => {
    const { dir, rpcsNow } = savedRun(["http://127.0.0.1:9/first-node", "http://127.0.0.1:9/first-node"]);
    const r = runForge(dir, { RESUME: "1" });
    assert.match(r.stdout, /FORGE_RAN/);
    assert.equal(fs.readFileSync(path.join(dir, "seen"), "utf8").trim(), "http://127.0.0.1:9/second-node", "before forge runs");
    assert.deepEqual(rpcsNow(), ["http://127.0.0.1:9/second-node", "http://127.0.0.1:9/second-node"]);
    assert.doesNotMatch(r.stdout + r.stderr, /second-node|first-node/);
});

test("a resume with nothing saved is refused before forge runs", () => {
    const r = runForge(savedRun(null).dir, { RESUME: "1" });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /nothing to resume/);
    assert.doesNotMatch(r.stdout, /FORGE_RAN/);
});

test("a first run leaves what forge saved before as it is", () => {
    const { dir, rpcsNow } = savedRun(["http://127.0.0.1:9/first-node"]);
    assert.match(runForge(dir).stdout, /FORGE_RAN/);
    assert.deepEqual(rpcsNow(), ["http://127.0.0.1:9/first-node"]);
});
