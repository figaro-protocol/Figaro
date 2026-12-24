// test-safe-treasury-chain.mjs — the treasury Safe's on-chain paths, on a local Anvil node.
//
//   node --test scripts/test-safe-treasury-chain.mjs        (Anvil on the PATH; the SDK built)
//
// scripts/test-safe-treasury.mjs holds the derivation with no chain. This file
// runs what scripts/safe-treasury.mjs does against a chain (`address`,
// `ensure`, `check`, through its command line) and the vault path that moves
// the Safe's tokens (`vaultExecute`, frontend/scripts/populate-clauses.mjs),
// and asserts each result from what the chain answers.
//
// The node is a bare Anvil node this file starts on a free port and stops. Safe
// v1.4.1's factory, Safe code and fallback handler are placed at their
// published addresses from scripts/fixtures/safe-runtime-code-1.4.1.json
// (`anvil_setCode`), code read once from a public chain at the block that file
// names; the script itself holds that code to the published hashes. No network
// is reached. A node that does not start fails the file: nothing here skips.
//
// The owners are three of Anvil's own test accounts (its public mnemonic), the
// creation is sent by a fourth, and the expectations file is written for the
// run under a temporary directory.
//
// Cases, in order, each read back from the chain:
//   1. `address` prints the derived address and sends nothing.
//   2. `ensure` creates the Safe there; its code is the proxy runtime code the
//      published creation code yields; it points at the Safe code; its owners
//      and threshold are the file's; `check` passes.
//   3. a second `ensure` sends nothing and prints the same address; the
//      factory refuses a second creation with the same setup and salt.
//   4. a treasury transfer built by `vaultExecute` is refused before anything
//      is sent with one owner of two; `execTransaction` with one approval, or
//      with a non-owner's, reverts; with the threshold's two owners it runs.
//   5. a module the owners enable makes `check` and `ensure` refuse.
//   6. code at Safe's singleton address that is not the published code makes
//      `address` refuse.
//
// Mutations, one line each, and the case that fails; those marked (run) were
// made, failed this file as stated, and were restored:
//   - `predictSafeAddress`: hash `saltNonce + 1n` in place of `saltNonce`        → 2, the Safe lands elsewhere (run)
//   - `setupInitializer`: pass `BigInt(threshold) - 1n` as the threshold          → 2 (run)
//   - `setupInitializer`: pass `owners.slice(1)` as the owners                    → 2, getOwners
//   - `treasurySafe`: drop `if (command === "address") return …`                 → 1, nothing sent
//   - `treasurySafe`: read `!state.exists && command === "ensure"` as `command === "ensure"` → 3, no creation attempted (run)
//   - `checkSafe`: drop the `if (modules.length) errors.push(…)` line            → 5 (run)
//   - `checkPublished`: drop the code-hash comparison                             → 6 (run)
//   - frontend/scripts/populate-clauses.mjs `planVaultApprovals`: never throw when
//     `counted.length < need`                                                      → 4, refused before sending (run)

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
    concatHex, createPublicClient, createWalletClient, encodeFunctionData, http, keccak256, pad, parseAbi, parseEther, toHex, zeroAddress,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { SAFE_1_4_1, SAFE_ABI, predictSafeAddress, resolveSafeSpec, setupInitializer } from "./safe-treasury.mjs";
import { safeApprovalSignatures, vaultExecute } from "../frontend/scripts/populate-clauses.mjs";
import { ANVIL_MNEMONIC as MNEMONIC } from "../test/fixtures/anvilAccounts.ts";
import { mined } from "./mined.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(here, "safe-treasury.mjs");
const fixture = JSON.parse(fs.readFileSync(path.join(here, "fixtures/safe-runtime-code-1.4.1.json"), "utf8"));
const proxyCreationCode = fs.readFileSync(path.join(here, "fixtures/safe-proxy-creation-code-1.4.1.hex"), "utf8").trim();

// Anvil's own accounts, from its public test mnemonic: never a real key.
const account = (addressIndex) => mnemonicToAccount(MNEMONIC, { addressIndex });
const creator = account(0);
const owners = [account(1), account(2), account(3)];
const stranger = account(4);
const recipient = account(9).address;
const CREATOR_KEY = toHex(creator.getHdKey().privateKey);
const CHAIN_ID = 31337;

const work = fs.mkdtempSync(path.join(os.tmpdir(), "figaro-safe-treasury-test-"));
const EXPECTED = path.join(work, `${CHAIN_ID}.expected.json`);
const expected = {
    chainId: CHAIN_ID,
    wallets: { founder: owners[0].address, supporters: owners[1].address, deployer: owners[2].address },
    treasurySafe: { owners: ["founder", "supporters", "deployer"], threshold: 2, saltNonce: "424242" },
};
fs.writeFileSync(EXPECTED, JSON.stringify(expected, null, 2));
const spec = resolveSafeSpec(expected);
const derived = predictSafeAddress({ proxyCreationCode, initializer: setupInitializer(spec), saltNonce: spec.saltNonce });

let anvil;
let rpcUrl;
let chain;
let pub;
const wallet = (acct) => createWalletClient({ account: acct, chain, transport: http(rpcUrl) });

const freePort = () => new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
        const { port } = server.address();
        server.close(() => resolve(port));
    });
});

/** Run the script's command line; `{ code, stdout, stderr }`. The signer is the creator's test key alone. */
function run(command, { key = CREATOR_KEY } = {}) {
    const env = { ...process.env };
    for (const name of ["PRIVATE_KEY", "DEPLOYER_LEDGER_HD_PATH", "DEPLOYER_IMPERSONATE", "DEPLOYER_ADDRESS"]) delete env[name];
    if (key) env.PRIVATE_KEY = key;
    return new Promise((resolve) => {
        execFile(process.execPath, [SCRIPT, command, EXPECTED, "--rpc-url", rpcUrl], { env }, (error, stdout, stderr) => {
            resolve({ code: error ? error.code : 0, stdout: stdout.trim(), stderr });
        });
    });
}

before(async () => {
    const port = await freePort();
    rpcUrl = `http://127.0.0.1:${port}`;
    anvil = spawn("anvil", ["--port", String(port), "--chain-id", String(CHAIN_ID)], { stdio: ["ignore", "pipe", "pipe"] });
    const started = new Promise((_, reject) => {
        anvil.once("error", (error) => reject(new Error(`anvil did not start: ${error.message}`)));
        anvil.once("exit", (code) => reject(new Error(`anvil exited with ${code} before it answered`)));
    });
    chain = { id: CHAIN_ID, name: "anvil", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [rpcUrl] } } };
    pub = createPublicClient({ chain, transport: http(rpcUrl) });
    const answered = (async () => {
        for (let i = 0; i < 100; i++) {
            if (await pub.getChainId().then(() => true, () => false)) return;
            await new Promise((r) => setTimeout(r, 100));
        }
        throw new Error("anvil did not answer within 10 seconds");
    })();
    await Promise.race([answered, started]);
    for (const { address, code } of Object.values(fixture.contracts)) {
        await pub.request({ method: "anvil_setCode", params: [address, code] });
    }
});

after(() => {
    if (anvil && anvil.exitCode === null) anvil.kill();
    fs.rmSync(work, { recursive: true, force: true });
});

test("the fixture is Safe's published code, at its published addresses", () => {
    for (const [name, { address, code }] of Object.entries(fixture.contracts)) {
        assert.equal(address, SAFE_1_4_1[name]);
        assert.equal(keccak256(code), SAFE_1_4_1.codeHash[name]);
    }
});

test("1. `address` prints the derived address and sends nothing", async () => {
    const block = await pub.getBlockNumber({ cacheTime: 0 });
    const result = await run("address");
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, derived);
    assert.equal(await pub.getCode({ address: derived }), undefined, "no code stands at the derived address before `ensure`");
    assert.equal(await pub.getBlockNumber({ cacheTime: 0 }), block, "`address` sent no transaction");
});

test("2. `ensure` creates the Safe at the derived address with the file's owners and threshold", async () => {
    const result = await run("ensure");
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, derived);
    assert.match(result.stderr, /created; it holds the stated owners and threshold/);

    // The proxy's runtime code is what the published creation code yields for the Safe's code address.
    const { data: proxyRuntime } = await pub.call({ data: concatHex([proxyCreationCode, pad(SAFE_1_4_1.singleton, { size: 32 })]) });
    assert.equal(await pub.getCode({ address: derived }), proxyRuntime);
    const codeAddress = await pub.request({ method: "eth_getStorageAt", params: [derived, "0x0", "latest"] });
    assert.equal(BigInt(codeAddress), BigInt(SAFE_1_4_1.singleton));

    const read = (functionName) => pub.readContract({ address: derived, abi: SAFE_ABI, functionName });
    assert.deepEqual(await read("getOwners"), spec.owners);
    assert.equal(await read("getThreshold"), BigInt(spec.threshold));

    const check = await run("check");
    assert.equal(check.code, 0, check.stderr);
    assert.equal(check.stdout, derived);
});

test("3. a second `ensure` sends nothing, and the factory refuses a second creation", async () => {
    const nonce = await pub.getTransactionCount({ address: creator.address });
    const block = await pub.getBlockNumber({ cacheTime: 0 });
    const result = await run("ensure");
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, derived);
    assert.doesNotMatch(result.stderr, /created/);
    assert.doesNotMatch(result.stderr, /creating the Safe/, "no creation was attempted");
    assert.equal(await pub.getTransactionCount({ address: creator.address }), nonce, "the creator sent nothing");
    assert.equal(await pub.getBlockNumber({ cacheTime: 0 }), block, "no transaction was mined");

    await assert.rejects(pub.simulateContract({
        account: creator.address,
        address: SAFE_1_4_1.proxyFactory,
        abi: parseAbi(["function createProxyWithNonce(address _singleton, bytes initializer, uint256 saltNonce) returns (address proxy)"]),
        functionName: "createProxyWithNonce",
        args: [SAFE_1_4_1.singleton, setupInitializer(spec), spec.saltNonce],
    }), /Create2 call failed/, "a second creation with the same setup and salt reverts");
});

test("4. a treasury transfer runs only with the threshold's owners", async () => {
    const amount = parseEther("1");
    const fund = await wallet(creator).sendTransaction({ to: derived, value: parseEther("2") });
    await mined(pub, fund, "funding the Safe");
    const safeNonce = () => pub.readContract({ address: derived, abi: SAFE_ABI, functionName: "nonce" });
    const before = await pub.getBalance({ address: recipient });
    const quiet = () => {};

    // One owner of two: refused before anything is sent.
    const block = await pub.getBlockNumber({ cacheTime: 0 });
    await assert.rejects(
        vaultExecute({ publicClient: pub, vault: derived, ownerClients: [wallet(owners[0])], to: recipient, value: amount, data: "0x", log: quiet }),
        /needs 2 approvals and 1 are available/,
    );
    assert.equal(await pub.getBlockNumber({ cacheTime: 0 }), block, "nothing was sent");

    // execTransaction itself, with one owner's approval, or with a non-owner counted: the Safe reverts.
    const call = [recipient, amount, "0x", 0, 0n, 0n, 0n, zeroAddress, zeroAddress];
    const exec = (sender, counted) => pub.simulateContract({
        account: sender.address, address: derived, abi: SAFE_ABI, functionName: "execTransaction", args: [...call, safeApprovalSignatures(counted)],
    });
    await assert.rejects(exec(owners[0], [owners[0].address]), /GS020/, "one approval of two: the signatures are too short");
    await assert.rejects(exec(stranger, [stranger.address, owners[0].address]), /GS026/, "a non-owner's approval: not an owner");
    assert.equal(await safeNonce(), 0n);
    assert.equal(await pub.getBalance({ address: recipient }), before);

    // The threshold's two owners: the second approves on chain, the first executes.
    await vaultExecute({ publicClient: pub, vault: derived, ownerClients: [wallet(owners[0]), wallet(owners[1])], to: recipient, value: amount, data: "0x", log: quiet });
    assert.equal(await pub.getBalance({ address: recipient }), before + amount);
    assert.equal(await pub.getBalance({ address: derived }), parseEther("1"));
    assert.equal(await safeNonce(), 1n);
});

test("5. a module the owners enable makes `check` and `ensure` refuse the Safe", async () => {
    const module = stranger.address;
    const data = encodeFunctionData({ abi: parseAbi(["function enableModule(address module)"]), functionName: "enableModule", args: [module] });
    await vaultExecute({ publicClient: pub, vault: derived, ownerClients: [wallet(owners[1]), wallet(owners[2])], to: derived, value: 0n, data, log: () => {} });
    const [modules] = await pub.readContract({
        address: derived, abi: parseAbi(["function getModulesPaginated(address start, uint256 pageSize) view returns (address[] array, address next)"]),
        functionName: "getModulesPaginated", args: ["0x0000000000000000000000000000000000000001", 10n],
    });
    assert.deepEqual(modules, [module]);

    for (const command of ["check", "ensure"]) {
        const result = await run(command);
        assert.equal(result.code, 1, `${command} refuses`);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, new RegExp(`the Safe has a module enabled, ${module}`));
    }
});

test("6. code at Safe's singleton address that is not the published code is refused", async () => {
    await pub.request({ method: "anvil_setCode", params: [SAFE_1_4_1.singleton, fixture.contracts.fallbackHandler.code] });
    try {
        const result = await run("address");
        assert.equal(result.code, 1);
        assert.match(result.stderr, /the code at Safe's singleton .* is not the published one/);
    } finally {
        await pub.request({ method: "anvil_setCode", params: [SAFE_1_4_1.singleton, fixture.contracts.singleton.code] });
    }
});
