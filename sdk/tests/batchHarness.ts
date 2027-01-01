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
    createWalletClient,
    http,
    keccak256,
    parseAbi,
    parseEther,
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

import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { foundry } from "viem/chains";

import {
    BATCH_VERIFIER_ABI, DELEGATION_FRAMEWORK, buildCommitment, buildDomain, calculateBonds, computeDeadline, readChainTimestamp, signOrderAllowance,
} from "../src/index.js";
import { RESOLVE_PROCESS_TYPES } from "../src/commitments.js";
import { SequencerClient } from "../src/agent/sequencer.js";
import { CHAIN_ID } from "./parties.js";
import { word } from "./hex.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");

/** The chain the suites run against; `ANVIL_URL` points them at another Anvil. */
export const ANVIL_URL = process.env.ANVIL_URL ?? "http://127.0.0.1:8545";

/** Whether a JSON-RPC node answers `eth_chainId` at `url`, asked once and given up on after `abortMs`. */
async function answersChainId(url: string, abortMs: number): Promise<boolean> {
    try {
        const res = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", method: "eth_chainId", params: [], id: 1 }),
            signal: AbortSignal.timeout(abortMs),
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
    if (!(await answersChainId(ANVIL_URL, 2000))) {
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
 *  `timeoutMs`. */
async function waitForRpc(url: string, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (await answersChainId(url, 1000)) return true;
        await new Promise((r) => setTimeout(r, 200));
    }
    return false;
}

/** Start an Anvil of a suite's own on `port` and wait until it answers. */
export async function startAnvil(port: number, args: readonly string[] = []): Promise<ChildProcess> {
    const anvil = spawn("anvil", ["--port", String(port), "--silent", ...args], { stdio: "ignore" });
    const url = `http://127.0.0.1:${port}`;
    if (!(await waitForRpc(url, 30_000))) {
        anvil.kill("SIGTERM");
        throw new Error(`anvil did not start on ${url}`);
    }
    return anvil;
}

// ── Contract bytecode loaders ───────────────────────────────────────────────

function loadArtifact(contractPath: string): { bytecode: { object: Hex }; deployedBytecode: { object: Hex } } {
    return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "out", contractPath), "utf-8"));
}

/** A contract's creation bytecode, from the artifact Foundry wrote to out/. */
export function loadBytecode(contractPath: string): Hex {
    return loadArtifact(contractPath).bytecode.object;
}

/** A contract's runtime bytecode, the code an address carries after deployment. */
export function loadRuntimeBytecode(contractPath: string): Hex {
    return loadArtifact(contractPath).deployedBytecode.object;
}

// ── Genesis state root ───────────────────────────────────────────────────────
// The root of the empty state: zero, the state tree's root over no entries.

export function computeGenesisRoot(): Hex {
    // The guest's state tree over no entries (`prover/lib/src/state_tree.rs`).
    return word(0);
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
    /** The list of keys the relay reads a design's designer from. */
    keyRegistryAddress: Address;
}

/** A wallet client that holds its chain and its account. */
export type Wallet = WalletClient<Transport, Chain, Account>;

/** `account`'s wallet on the chain at `url`. */
export const walletOn = <A extends Account>(account: A, url = ANVIL_URL) =>
    createWalletClient({ chain: foundry, transport: http(url), account });

/** Deploy a contract from `wallet` and return its address. `abi` holds the
 *  constructor the arguments are encoded by. */
export async function deployContract(
    publicClient: PublicClient, wallet: Wallet, abi: readonly unknown[], bytecode: Hex, args: readonly unknown[] = [],
): Promise<Address> {
    const hash = await wallet.deployContract({ abi: abi as never, bytecode, args: args as never });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    expect(receipt.status, "the deployment reverted").toBe("success");
    return receipt.contractAddress!;
}

/** Send a call from `wallet` and return its receipt, which must say the call
 *  succeeded. A transaction the chain leaves unmined is reported with its
 *  nonce and fee against the chain's. */
export async function sendCall(
    publicClient: PublicClient, wallet: Wallet, address: Address, abi: readonly unknown[],
    functionName: string, args: readonly unknown[], value?: bigint,
) {
    const hash = await wallet.writeContract({
        address, abi: abi as never, functionName: functionName as never, args: args as never, ...(value === undefined ? {} : { value }),
    } as never);
    const receipt = await publicClient.waitForTransactionReceipt({ hash }).catch(async (e) => {
        const tx = await publicClient.getTransaction({ hash }).catch(() => null);
        const block = await publicClient.getBlock();
        const nonce = tx ? await publicClient.getTransactionCount({ address: tx.from }) : -1;
        throw new Error(
            `${functionName} was not mined: nonce ${tx?.nonce} of ${tx?.from} (chain at ${nonce}), ` +
                `max fee ${tx?.maxFeePerGas} against base fee ${block.baseFeePerGas}: ${(e as Error).message}`,
        );
    });
    expect(receipt.status, `${functionName} reverted`).toBe("success");
    return receipt;
}

/** Deploy a list of keys from `wallet`, its deposit `REGISTRATION_DEPOSIT`, with no wait before a requested stake is claimed. */
export const deployKeyRegistry = (publicClient: PublicClient, wallet: Wallet): Promise<Address> =>
    deployContract(publicClient, wallet, parseAbi(["constructor(uint256 _registrationDeposit, uint256 _withdrawalCooldown)"]), loadBytecode("KeyRegistry.sol/KeyRegistry.json"), [REGISTRATION_DEPOSIT, 0n]);

/** Deploy the batch-path stack from `deployerWallet`. */
export async function deployBatchStack(
    publicClient: PublicClient,
    deployerWallet: Wallet,
): Promise<BatchStack> {
    const deploy = (abi: readonly unknown[], bytecode: Hex, args: readonly unknown[] = []) =>
        deployContract(publicClient, deployerWallet, abi, bytecode, args);

    const tokenAddress = await deploy(MOCK_ERC20_ABI, loadBytecode("MockERC20.sol/MockERC20.json"), ["TestToken", "TT"]);
    const mockVerifierAddress = await deploy([], loadBytecode("MockSP1Verifier.sol/MockSP1Verifier.json"));
    const coreAddress = await deploy(parseAbi(["constructor()"]), loadBytecode("FigaroCore.sol/FigaroCore.json"));
    const batchVerifierAddress = await deploy(
        parseAbi(["constructor(address _verifier, bytes32 _programVKey)"]),
        loadBytecode("FigaroBatchVerifier.sol/FigaroBatchVerifier.json"),
        [mockVerifierAddress, embeddedVkey()],
    );

    const keyRegistryAddress = await deployKeyRegistry(publicClient, deployerWallet);
    // The accounts and the contracts the orders pay through.
    await installDelegationFramework(publicClient);
    await installDaoCode(publicClient);

    // ── Verify genesis root matches ─────────────────────────

    expect((await verifierState(publicClient, batchVerifierAddress)).stateRoot).toBe(computeGenesisRoot());

    return { tokenAddress, coreAddress, batchVerifierAddress, keyRegistryAddress };
}

/** What an order of the suites pays, and the bonds of a process of that one order. */
export const PAYMENT = 100n * 10n ** 18n;
export const bonds = calculateBonds(PAYMENT, PAYMENT);

// ── What the orders pay by ──────────────────────────────────────────────────

/** The deposit a key registers with on the suites' stack. */
export const REGISTRATION_DEPOSIT = parseEther("0.01");

/** The accounts the suites' relays pay the DAO's and the founder's shares to. */
export const ORDER_FEE_DAO: Address = "0x00000000000000000000000000000000000da000";
export const ORDER_FEE_FOUNDER: Address = "0x00000000000000000000000000000000000f0000";

interface DelegationFramework {
    contracts: Record<
        "DelegationManager" | "EIP7702StatelessDeleGator" | "NativeTokenTransferAmountEnforcer" | "NativeBalanceChangeEnforcer" | "TimestampEnforcer",
        { address: Address; codeHash: Hex; code: Hex }
    >;
}

/** The Delegation Framework v1.3.0's runtime code, as a public chain holds it. */
const FRAMEWORK = (
    JSON.parse(
        fs.readFileSync(path.join(REPO_ROOT, "scripts/fixtures/delegation-framework-runtime-code.json"), "utf-8"),
    ) as DelegationFramework
).contracts;

/** Set a fixture's runtime code at its own address on a local Anvil, where a
 *  public chain already holds it. */
async function installCode(publicClient: PublicClient, { address, code, codeHash }: { address: Address; codeHash: Hex; code: Hex }): Promise<void> {
    expect(keccak256(code)).toBe(codeHash);
    await publicClient.request({ method: "anvil_setCode" as never, params: [address, code] as never });
}

/** Give a test's DAO address code, as the order fee requires of it
 *  (`docs/DESIGN_DECISIONS.md` § 62): one STOP, which takes ETH and does
 *  nothing else. */
export async function installDaoCode(publicClient: PublicClient, dao: Address = ORDER_FEE_DAO): Promise<void> {
    await publicClient.request({ method: "anvil_setCode" as never, params: [dao, "0x00"] as never });
}

async function installDelegationFramework(publicClient: PublicClient): Promise<void> {
    for (const contract of Object.values(FRAMEWORK)) await installCode(publicClient, contract);
}

/** Multicall3, which carries the order fee beside a direct-path commit. */
export async function installMulticall3(publicClient: PublicClient): Promise<void> {
    const fixture = fs.readFileSync(path.join(REPO_ROOT, "scripts/fixtures/multicall3-runtime-code.json"), "utf-8");
    await installCode(publicClient, JSON.parse(fixture));
}

/** Give each wallet's account the framework's EIP-7702 code, by an
 *  authorization its own key signs, unless it holds code already. */
export async function installAccountCode(publicClient: PublicClient, ...wallets: Wallet[]): Promise<void> {
    for (const wallet of wallets) {
        const address = wallet.account.address;
        if ((await publicClient.getCode({ address })) !== undefined) continue;
        const authorization = await wallet.signAuthorization({
            contractAddress: DELEGATION_FRAMEWORK.accountCode,
            executor: "self",
        });
        const receipt = await publicClient.waitForTransactionReceipt({
            hash: await wallet.sendTransaction({ to: address, authorizationList: [authorization] }),
        });
        expect(receipt.status, `installing the account code on ${address} reverted`).toBe("success");
    }
}

/** The allowance a party grants a relay's operator for its orders, signed by
 *  the party's own key (`signOrderAllowance`), for a day of the chain's time. */
export async function grantAllowance(publicClient: PublicClient, party: Wallet, operator: Address, amount: bigint, salt = 0n): Promise<Hex> {
    if (party.account.type !== "local") throw new Error("the party's key is the test's own");
    const { timestamp } = await publicClient.getBlock();
    return signOrderAllowance(party.account, { operator, amount, chainId: party.chain.id, expiry: Number(timestamp) + 86_400, salt });
}

// ── Sequencer process management ────────────────────────────────────────────

export function sequencerBinaryPath(): string {
    // The RELEASE binary: SP1's key setup runs inside the sequencer (the
    // startup fingerprint check, `--vkey`), seconds optimized and the better
    // part of an hour unoptimized.
    return path.join(REPO_ROOT, "prover", "target", "release", "sequencer");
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
    keyRegistryAddress: Address;
    /** The relay's signing key (it sends settleBatch). */
    privateKey: Hex;
    port: number;
    /** The relay's state file: the preimage of the verifier's root. */
    statePath: string;
}

/** The account a relay sends from and is granted allowances as. */
export const operatorOf = (relay: RelayConfig): Address => privateKeyToAccount(relay.privateKey).address;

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
            DAO_ADDRESS: ORDER_FEE_DAO,
            FOUNDER_ADDRESS: ORDER_FEE_FOUNDER,
            KEY_REGISTRY_ADDRESS: relay.keyRegistryAddress,
            // A fresh state file per run: one left in the sdk/ cwd would name
            // the PREVIOUS run's (dead) contract addresses' root, and the relay
            // would refuse to start against this run's verifier.
            STATE_PATH: relay.statePath,
            LISTEN_ADDR: `127.0.0.1:${relay.port}`,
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

function attachLogs(child: ChildProcess): void {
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

async function waitForSequencer(url: string, timeoutMs: number): Promise<void> {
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

/** Start a relay whose lines go to the run's log: its process, a client of it,
 *  and the wait until it answers. The caller holds the process before it
 *  waits, so a relay that never answers is still stopped. */
export function startRelay(relay: RelayConfig, overrides: Record<string, string> = {}): { child: ChildProcess; client: SequencerClient; ready: () => Promise<void> } {
    const child = startSequencer(relay, overrides);
    attachLogs(child);
    const url = `http://127.0.0.1:${relay.port}`;
    // The sequencer derives its guest fingerprint at startup (minutes on
    // a first run, cached per guest after).
    return { child, client: new SequencerClient({ url }), ready: () => waitForSequencer(url, 10 * 60_000) };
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

/** The verifier's state root and how many batches it has settled. */
export async function verifierState(publicClient: PublicClient, verifier: Address): Promise<{ stateRoot: Hex; batchCount: bigint }> {
    const read = (functionName: "stateRoot" | "batchCount") =>
        publicClient.readContract({ address: verifier, abi: BATCH_VERIFIER_ABI, functionName });
    const [stateRoot, batchCount] = await Promise.all([read("stateRoot"), read("batchCount")]);
    return { stateRoot: stateRoot as Hex, batchCount: batchCount as bigint };
}

/** The first order of a process under `salt`: built under the verifier's
 *  domain, its deadline from the chain's time, and signed by the buyer and the
 *  seller. */
export async function signRootOrder(
    publicClient: PublicClient, buyer: Wallet, seller: Wallet,
    order: { verifier: Address; token: Address; payment: bigint; checkoutHash: Hex; salt: bigint },
) {
    const { verifier, token, payment, checkoutHash, salt } = order;
    const { commitment, typedData } = buildCommitment(
        {
            processId: word(0),
            buyer: buyer.account.address,
            seller: seller.account.address,
            token,
            payment,
            runningTotal: payment,
            checkoutHash,
            salt,
            commitDeadline: computeDeadline(await readChainTimestamp(publicClient)),
        },
        buildDomain(CHAIN_ID, verifier),
    );
    const buyerSig = await buyer.signTypedData(typedData);
    const sellerSig = await seller.signTypedData(typedData);
    return { commitment, typedData, buyerSig, sellerSig };
}

/** The buyer's signature over a batched process's resolution. */
export const signResolve = (buyer: PrivateKeyAccount, verifier: Address, processId: Hex, runningTotal: bigint): Promise<Hex> =>
    buyer.signTypedData({
        domain: buildDomain(CHAIN_ID, verifier),
        types: RESOLVE_PROCESS_TYPES,
        primaryType: "ResolveProcess",
        message: { processId, runningTotal },
    });

/** Remove a relay's state file and the files it writes beside it: the journal of
 *  next states, and the file of a write cut short (`<file>.<unique>.tmp`). */
export function removeRelayState(...statePaths: string[]): void {
    for (const statePath of statePaths) {
        const [dir, name] = [path.dirname(statePath), path.basename(statePath)];
        const unfinished = fs.readdirSync(dir).filter((f) => f.startsWith(`${name}.`) && f.endsWith(".tmp"));
        for (const file of [name, `${name}.next.jsonl`, ...unfinished]) {
            fs.rmSync(path.join(dir, file), { force: true });
        }
    }
}

/** Mint each wallet its bond from `minter`, and have it approve `spender` for that amount. */
export async function fundBonds(
    publicClient: PublicClient,
    minter: Wallet,
    token: Address,
    spender: Address,
    bonds: ReadonlyArray<readonly [Wallet, bigint]>,
): Promise<void> {
    for (const [wallet, amount] of bonds) {
        await sendCall(publicClient, minter, token, MOCK_ERC20_ABI, "mint", [wallet.account.address, amount]);
        await sendCall(publicClient, wallet, token, MOCK_ERC20_ABI, "approve", [spender, amount]);
    }
}
