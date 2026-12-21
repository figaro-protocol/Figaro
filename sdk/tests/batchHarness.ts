/**
 * The batch-path harness shared by the relay's chain-touching suites
 * (`batch-e2e.test.ts`, `batch-revoke-e2e.test.ts`): the chain probe, the
 * stack deployment (MockERC20, MockSP1Verifier, FigaroCore,
 * FigaroBatchVerifier), and the relay's process management.
 *
 * Requires Anvil at http://127.0.0.1:8545 (or at `ANVIL_URL`) and the release
 * sequencer binary at prover/target/release/sequencer
 * (cargo build --release -p figaro-sequencer).
 */

import { expect } from "vitest";
import {
    parseAbi,
    type Address,
    type Hex,
    type PublicClient,
    type WalletClient,
    type Account,
    type Chain,
    type Transport,
} from "viem";
import { ChildProcess, spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { BATCH_VERIFIER_ABI } from "../src/index.js";
import { clauseKeyPreimage } from "../src/discovery.js";
import type { SequencerClient } from "../src/agent/sequencer.js";

/** The chain the suites run against; `ANVIL_URL` points them at another Anvil. */
export const ANVIL_URL = process.env.ANVIL_URL ?? "http://127.0.0.1:8545";

async function anvilReachable(): Promise<boolean> {
    try {
        const res = await fetch(ANVIL_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                jsonrpc: "2.0",
                method: "eth_chainId",
                params: [],
                id: 1,
            }),
            signal: AbortSignal.timeout(2000),
        });
        return res.ok;
    } catch {
        return false;
    }
}

/**
 * Fails the suite when no chain answers at `ANVIL_URL`. A chain suite never
 * skips: a run with no chain is a failure that names the chain it looked for.
 */
export async function requireAnvil(): Promise<void> {
    if (!(await anvilReachable())) {
        throw new Error(
            `Anvil is not reachable at ${ANVIL_URL}: start one (\`anvil --port 8545\`) or point ANVIL_URL at one`,
        );
    }
}

/**
 * Fails the suite when no `anvil` binary is on the PATH, for the suites that
 * start an Anvil of their own.
 */
export function requireAnvilBinary(): void {
    if (spawnSync("anvil", ["--version"], { encoding: "utf8" }).status !== 0) {
        throw new Error(
            "the `anvil` binary is not on the PATH: install Foundry (https://getfoundry.sh, then `foundryup`)",
        );
    }
}

/** Whether a JSON-RPC node answers `eth_chainId` at `url` within
 *  `timeoutMs`, for the suites that start an Anvil of their own. */
export async function waitForRpc(url: string, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const res = await fetch(url, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ jsonrpc: "2.0", method: "eth_chainId", params: [], id: 1 }),
                signal: AbortSignal.timeout(1000),
            });
            if (res.ok) return true;
        } catch {
            // not up yet
        }
        await new Promise((r) => setTimeout(r, 200));
    }
    return false;
}

// ── Contract bytecode loaders ───────────────────────────────────────────────

function loadArtifact(contractPath: string): { bytecode: { object: Hex }; deployedBytecode: { object: Hex } } {
    const repoRoot = path.resolve(import.meta.dirname, "../..");
    return JSON.parse(fs.readFileSync(path.join(repoRoot, "out", contractPath), "utf-8"));
}

/** A contract's creation bytecode, from the artifact Foundry wrote to out/. */
export function loadBytecode(contractPath: string): Hex {
    return loadArtifact(contractPath).bytecode.object;
}

/** A contract's runtime bytecode, the code an address carries after deployment. */
export function loadRuntimeBytecode(contractPath: string): Hex {
    return loadArtifact(contractPath).deployedBytecode.object;
}

// ── The suites' clause: figaro-modalities, the bytes its key hashes ─────────

/** The canonical serialization of `clauses/<name>.json` without its
 *  top-level `block` (`clauseKeyPreimage`): the bytes the clause key hashes. */
export function loadSpecJson(name: string): string {
    const repoRoot = path.resolve(import.meta.dirname, "../..");
    return clauseKeyPreimage(JSON.parse(fs.readFileSync(path.join(repoRoot, "clauses", `${name}.json`), "utf-8")));
}

// ── Genesis state root ───────────────────────────────────────────────────────
// The root of the empty state: zero, the state tree's root over no entries.

export function computeGenesisRoot(): Hex {
    // The guest's state tree over no entries (`prover/lib/src/state_tree.rs`).
    return `0x${"00".repeat(32)}`;
}

// ── The stack ───────────────────────────────────────────────────────────────

export const MOCK_ERC20_ABI = parseAbi([
    "constructor(string name, string symbol)",
    "function mint(address to, uint256 amount) external",
    "function approve(address spender, uint256 amount) external returns (bool)",
    "function allowance(address owner, address spender) external view returns (uint256)",
    "function balanceOf(address account) external view returns (uint256)",
]);

export interface BatchStack {
    tokenAddress: Address;
    /** A FigaroCore beside the verifier, for the readers that take both
     *  paths' addresses; the batch path lands nothing on it. */
    coreAddress: Address;
    batchVerifierAddress: Address;
}

type Wallet = WalletClient<Transport, Chain, Account>;

/** Deploy the batch-path stack from `deployerWallet`. */
export async function deployBatchStack(
    publicClient: PublicClient,
    deployerWallet: Wallet,
): Promise<BatchStack> {
    const deploy = async (abi: readonly unknown[], bytecode: Hex, args: readonly unknown[] = []): Promise<Address> => {
        const hash = await deployerWallet.deployContract({ abi: abi as never, bytecode, args: args as never });
        return (await publicClient.waitForTransactionReceipt({ hash })).contractAddress!;
    };

    const tokenAddress = await deploy(MOCK_ERC20_ABI, loadBytecode("MockERC20.sol/MockERC20.json"), ["TestToken", "TT"]);
    const mockVerifierAddress = await deploy([], loadBytecode("MockSP1Verifier.sol/MockSP1Verifier.json"));
    const coreAddress = await deploy(parseAbi(["constructor()"]), loadBytecode("FigaroCore.sol/FigaroCore.json"));
    const batchVerifierAddress = await deploy(
        parseAbi(["constructor(address _verifier, bytes32 _programVKey)"]),
        loadBytecode("FigaroBatchVerifier.sol/FigaroBatchVerifier.json"),
        [mockVerifierAddress, embeddedVkey()],
    );

    // ── Verify genesis root matches ─────────────────────────

    const onChainRoot = await publicClient.readContract({
        address: batchVerifierAddress,
        abi: BATCH_VERIFIER_ABI,
        functionName: "stateRoot",
    });
    expect(onChainRoot).toBe(computeGenesisRoot());

    return { tokenAddress, coreAddress, batchVerifierAddress };
}

// ── Sequencer process management ────────────────────────────────────────────

export function sequencerBinaryPath(): string {
    const repoRoot = path.resolve(import.meta.dirname, "../..");
    // The RELEASE binary: SP1's key setup runs inside the sequencer (the
    // startup fingerprint check, `--vkey`), seconds optimized and the better
    // part of an hour unoptimized.
    return path.join(repoRoot, "prover", "target", "release", "sequencer");
}

/**
 * Fails the suite when the release relay binary is not built. A chain suite
 * never skips: a run with no binary is a failure that names the binary and
 * the command that builds it.
 */
export function requireSequencerBinary(): void {
    if (!fs.existsSync(sequencerBinaryPath())) {
        throw new Error(
            `the relay binary is not at ${sequencerBinaryPath()}: build it with ` +
                "`cargo build --release --locked -p figaro-sequencer --bin sequencer` in prover/",
        );
    }
}

/// The fingerprint of the guest the binary embeds (`sequencer --vkey`). The
/// verifier is deployed with THIS value, so the run proves the wiring the
/// way a real deploy does: the relay's startup check compares its own
/// fingerprint with the verifier's and refuses to run on a mismatch.
function embeddedVkey(): Hex {
    const out = spawnSync(sequencerBinaryPath(), ["--vkey"], { encoding: "utf8" });
    const line = (out.stdout ?? "").split("\n").find((l) => l.startsWith("SP1_PROGRAM_VKEY="));
    if (out.status !== 0 || !line) {
        throw new Error(`sequencer --vkey failed (status ${out.status}): ${out.stderr}`);
    }
    return line.slice("SP1_PROGRAM_VKEY=".length).trim() as Hex;
}

/** One relay's wiring: the stack it resolves against and its own process facts. */
export interface RelayConfig {
    batchVerifierAddress: Address;
    /** The relay's signing key (it sends settleBatch). */
    privateKey: Hex;
    port: number;
    /** The relay's state file: the preimage of the verifier's root. */
    statePath: string;
}

export function startSequencer(
    relay: RelayConfig,
    overrides: Record<string, string> = {},
): ChildProcess {
    const binPath = sequencerBinaryPath();
    const child = spawn(binPath, [], {
        env: {
            ...process.env,
            RPC_URL: ANVIL_URL,
            BATCH_VERIFIER_ADDRESS: relay.batchVerifierAddress,
            // FigaroCore uses this as the EIP-712 verifyingContract.
            // For the batch path, it must be the batch verifier address.
            FIGARO_CORE_ADDRESS: relay.batchVerifierAddress,
            SEQUENCER_PRIVATE_KEY: relay.privateKey,
            // A fresh state file per run: one left in the sdk/ cwd would name
            // the PREVIOUS run's (dead) contract addresses' root, and the relay
            // would refuse to start against this run's verifier.
            STATE_PATH: relay.statePath,
            LISTEN_ADDR: `0.0.0.0:${relay.port}`,
            BATCH_INTERVAL_SECS: "2",
            MAX_BATCH_OPS: "50",
            // Both targets: the library's modules and the binary's own lines
            // (startup, refusals, the batch loop).
            RUST_LOG: "figaro_sequencer=debug,sequencer=info",
            ...overrides,
        },
        stdio: ["ignore", "pipe", "pipe"],
    });

    return child;
}

export function attachLogs(child: ChildProcess): void {
    child.stderr?.on("data", (chunk: Buffer) => {
        const line = chunk.toString().trim();
        if (line) console.error("[sequencer:err]", line);
    });
    child.stdout?.on("data", (chunk: Buffer) => {
        const line = chunk.toString().trim();
        if (line) console.log("[sequencer:out]", line);
    });
}

/** Stop a relay and wait until its process has exited (and its port is free). */
export async function stopSequencer(child: ChildProcess): Promise<void> {
    if (child.exitCode !== null) return;
    const gone = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
    await gone;
    clearTimeout(timer);
}

export async function waitForSequencer(url: string, timeoutMs = 15000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const res = await fetch(`${url}/status`, {
                signal: AbortSignal.timeout(1000),
            });
            if (res.ok) return;
        } catch {
            // Not ready yet
        }
        await new Promise((r) => setTimeout(r, 300));
    }
    throw new Error(`Sequencer at ${url} did not become ready within ${timeoutMs}ms`);
}

export async function waitForBatchCount(
    client: SequencerClient,
    minBatches: number,
    timeoutMs = 30000,
): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    let lastStatus: string = "";
    while (Date.now() < deadline) {
        try {
            const status = await client.status();
            const statusStr = JSON.stringify(status);
            if (statusStr !== lastStatus) {
                console.log(`[batch-wait] status: ${statusStr}`);
                lastStatus = statusStr;
            }
            if (status.batches_settled >= minBatches) return;
        } catch (e) {
            console.log(`[batch-wait] error: ${e}`);
        }
        await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(
        `Sequencer did not reach ${minBatches} batches within ${timeoutMs}ms`,
    );
}

/** The token balance of each holder, read from the chain in one go. */
export const tokenBalances = (publicClient: PublicClient, token: Address, ...holders: Address[]): Promise<bigint[]> =>
    Promise.all(holders.map((holder) => publicClient.readContract({
        address: token, abi: MOCK_ERC20_ABI, functionName: "balanceOf", args: [holder],
    }) as Promise<bigint>));

/** Remove a relay's state file and the files it writes beside it. */
export function removeRelayState(...statePaths: string[]): void {
    for (const statePath of statePaths) {
        for (const suffix of ["", ".tmp", ".next.jsonl", ".next.jsonl.tmp"]) {
            fs.rmSync(statePath + suffix, { force: true });
        }
    }
}

/** Mint each wallet its bond from `minter`, and have it approve `spender` for that amount. */
export async function fundBonds(
    publicClient: PublicClient,
    minter: WalletClient<Transport, Chain, Account>,
    token: Address,
    spender: Address,
    bonds: ReadonlyArray<readonly [WalletClient<Transport, Chain, Account>, bigint]>,
): Promise<void> {
    for (const [wallet, amount] of bonds) {
        await publicClient.waitForTransactionReceipt({ hash: await minter.writeContract({
            address: token, abi: MOCK_ERC20_ABI, functionName: "mint", args: [wallet.account.address, amount],
        }) });
        await publicClient.waitForTransactionReceipt({ hash: await wallet.writeContract({
            address: token, abi: MOCK_ERC20_ABI, functionName: "approve", args: [spender, amount],
        }) });
    }
}
