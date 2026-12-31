import fs from 'fs';
import path from 'path';
import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import {
    createPublicClient,
    createWalletClient,
    decodeFunctionData,
    defineChain,
    hexToBytes,
    http,
    parseAbi,
    type Abi,
    type ContractEventName,
    type GetContractEventsParameters,
    type GetContractEventsReturnType,
    type PublicClient,
    maxUint256,
    parseEther,
} from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { ANVIL_KEYS } from '../anvilAccounts';
import * as appPublishers from '@/lib/shared/contentPublishers';
import { MULTICALL3_ABI, MULTICALL3_ADDRESS, checkContentAddress, deriveProcessDesignSlug } from '@figaro-protocol/sdk';
import { publishBytesWith, publishTargetFromEnv } from '../../scripts/contentPublishTarget';
import { readEnvLines } from '../../scripts/env-lines.mjs';
import {
    KEY_REGISTRY_ABI, CLAUSE_KIND, AGREEMENT_KIND, PROCESS_DESIGN_KIND, anchorAgreement, anchorProcessDesign, canonicalize, computeClauseKey, hydrateProcessDesign, parseProjectionHints,
    agreementClauses, processDesignFollows, composeAuthoredProcessDesign, fillDeployTimeToken, deployTimeTokenOf, composeAuthoredAgreements, processDesignHashOf,
    readSwapCoordinatorContracts, readUtilityTokenPin, parseMemberProfileDocument, verifyCommitmentSignature, type ProcessDesign, type BuiltProcessDesign, type MemberProfileReader,
    type RegisteredAgreement, type Hex, type HydratedProcessDesign, type ProjectionSpecView, type SpecSource,
} from '@figaro-protocol/sdk';
import { MEMBERS_REGISTRY_ABI, parseOrderCommittedLogs, parseOrderResolvedLogs, parseProcessResolvedLogs } from '@figaro-protocol/sdk';
import { CORE_ABI } from '@/lib/core/contracts';
import { type CommitmentPayload } from '@figaro-protocol/sdk/agent';
import { openSealedOrder, verifyPublishedSealingKey, type SealedCommitmentPayloadMessage } from '@figaro-protocol/sdk/handoff';
import type { MemberSealingKey } from '@figaro-protocol/sdk';
import { parseClauseSpec, presentationFieldsOf, type ClauseSpec } from '@figaro-protocol/sdk/clauses';
import { encodeGeohash } from '@figaro-protocol/sdk/derive';
import { DRAFT_INDEX_KEY, NEW_DESIGN_AUTOSAVE_KEY } from '@/lib/designer/syntheticDesignStore';
import { clauseLadderField, labelEnumValue, loadClauseSpec, setClauseSpecFetcher, specSource } from '@/lib/shared/clauseSpecSource';
import { keyOf } from '../lib/primeClauseSpecs';
import { decodeGetInboxIdsResponse, encodeGetInboxIdsRequest, grpcWebFrame, grpcWebUnaryMessage } from './xmtpGrpcWeb';
import { gotoAsWallet } from './devnet-multi-test';

/** The ONE way a spec locates a clause by the name a human reads — over the
 *  specs `primeRegisteredClauseSpecs` loaded from the chain. */
export { keyOf };

/** Which network the e2e run reads and drives: Anvil (the default; mainnet
 *  on a laptop) or Sepolia (`E2E_CHAIN=sepolia` — the public rehearsal, the
 *  Sepolia smoke). ONE switch: every helper below takes its RPC, chain, and
 *  deployment record from here, so a spec written against devnet runs
 *  against Sepolia unchanged. */
export const E2E_CHAIN: 'devnet' | 'sepolia' = process.env.E2E_CHAIN === 'sepolia' ? 'sepolia' : 'devnet';
export const RPC_URL = E2E_CHAIN === 'sepolia'
    // The public keyless endpoint the site itself reads through — never the
    // deploy key's SEPOLIA_RPC_URL (keyed; rate-limited under a long run).
    ? (process.env.E2E_SEPOLIA_RPC_URL ?? 'https://ethereum-sepolia-rpc.publicnode.com')
    : 'http://127.0.0.1:8545';
/** Where out-of-band event scans start: the deployment block on a public
 *  network (public gateways cap eth_getLogs ranges — a from-genesis scan is
 *  refused), block 0 on the devnet. */
const SCAN_FROM_BLOCK: bigint = E2E_CHAIN === 'sepolia'
    ? BigInt((JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../deployments/11155111.json'), 'utf8')) as { deploymentBlock?: number }).deploymentBlock ?? 0)
    : 0n;
/** Public gateways cap one `eth_getLogs` at ~50k blocks (publicnode); a
 *  from-deployment scan outgrows a single call within days of a public
 *  deploy (Sepolia: ~7,200 blocks/day). Every out-of-band scan walks the
 *  range in chunks under the cap; on the devnet (block 0, short chain) the
 *  first chunk is the whole chain. */
const SCAN_CHUNK_BLOCKS = 40_000n;
export async function scanContractEvents<const TAbi extends Abi | readonly unknown[], TEventName extends ContractEventName<TAbi> | undefined = undefined>(
    publicClient: PublicClient,
    params: Omit<GetContractEventsParameters<TAbi, TEventName>, 'fromBlock' | 'toBlock'>,
): Promise<GetContractEventsReturnType<TAbi, TEventName>> {
    const latest = await publicClient.getBlockNumber();
    const out: GetContractEventsReturnType<TAbi, TEventName>[number][] = [];
    for (let from = SCAN_FROM_BLOCK; from <= latest; from += SCAN_CHUNK_BLOCKS) {
        const to = from + SCAN_CHUNK_BLOCKS - 1n < latest ? from + SCAN_CHUNK_BLOCKS - 1n : latest;
        const page = await publicClient.getContractEvents<TAbi, TEventName>({ ...params, fromBlock: from, toBlock: to } as GetContractEventsParameters<TAbi, TEventName>);
        out.push(...page);
    }
    return out as GetContractEventsReturnType<TAbi, TEventName>;
}
/** The active e2e chain — Anvil unless `E2E_CHAIN=sepolia`. (The identifier
 *  predates the switch; it names the devnet default every spec assumes.) */
export const LOCAL_ANVIL = defineChain({
    id: E2E_CHAIN === 'sepolia' ? 11155111 : 31337,
    name: E2E_CHAIN === 'sepolia' ? 'Sepolia' : 'Localhost',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: {
        default: { http: [RPC_URL] },
    },
});

/** The local IPFS node's API, and the gateway content is read back through. */
export const IPFS_API_URL = process.env.NEXT_PUBLIC_IPFS_API_URL ?? 'http://127.0.0.1:5001';
export const IPFS_GATEWAY_URL = (process.env.NEXT_PUBLIC_IPFS_GATEWAY_URL ?? 'http://127.0.0.1:8080').replace(/\/$/, '');

/** The local node's `cat` of `cid`: the pinned bytes, as the node's API answers. */
export const ipfsCat = (cid: string): Promise<Response> => fetch(`${IPFS_API_URL}/api/v0/cat?arg=${cid}`, { method: 'POST' });

/** The key under which a party's browser keeps the address of an agreement
 *  it witnessed (`lib/core/agreementFetch.ts`): the store, the chain, the
 *  wallet in lowercase, then the checkoutHash in lowercase. */
export function agreementUriKey(wallet: string, checkoutHash: string, chainId: number = LOCAL_ANVIL.id): string {
    return `figaro:agreement-uri:${chainId}:${wallet.toLowerCase()}:${checkoutHash.toLowerCase()}`;
}

/** The agreement address the page's browser keeps for `checkoutHash`, under
 *  the first of `wallets` that witnessed it; null when none did. */
export async function witnessedAgreementLocator(page: Page, checkoutHash: string, wallets: readonly string[]): Promise<string | null> {
    return page.evaluate(
        (keys) => keys.map((k) => window.localStorage.getItem(k)).find((v) => v !== null) ?? null,
        wallets.map((w) => agreementUriKey(w, checkoutHash)),
    );
}

/** Each of `wallets` witnessed the agreement committed under `checkoutHash`:
 *  every page `page` loads from here on finds its address `uri` kept for
 *  each, as the wallet's browser keeps it when it signs or receives the order. */
export async function seedAgreementLocator(page: Page, wallets: readonly string[], checkoutHash: string, uri: string): Promise<void> {
    await page.addInitScript(([keys, value]) => {
        try { for (const key of keys) window.localStorage.setItem(key, value); } catch { /* noop */ }
    }, [wallets.map((w) => agreementUriKey(w, checkoutHash)), uri] as const);
}

/** The prefix of the keys under which a browser keeps witness content, the
 *  attester's own and what it received (`KEPT_WITNESS_STORAGE_KEY`,
 *  `lib/core/witnessContent.ts`): the chain, the holder and the place follow. */
export const KEPT_WITNESS_PREFIX = 'figaro-kept-witness-content';

/** Every kept witness in the page's browser whose storage key starts with
 *  `prefix` (all of them by default), by storage key. */
export async function keptWitnessEntries(page: Page, prefix: string = KEPT_WITNESS_PREFIX): Promise<Record<string, string>> {
    return page.evaluate((keyPrefix) => {
        const out: Record<string, string> = {};
        for (let i = 0; i < window.localStorage.length; i++) {
            const key = window.localStorage.key(i)!;
            if (key.startsWith(keyPrefix)) out[key] = window.localStorage.getItem(key)!;
        }
        return out;
    }, prefix);
}

/** Move every kept witness out of the page's browser, as onto another
 *  device's storage. Returns what was there, by storage key. */
export async function moveKeptWitnessesAside(page: Page): Promise<Record<string, string>> {
    const kept = await keptWitnessEntries(page);
    await page.evaluate((keys) => { for (const k of keys) window.localStorage.removeItem(k); }, Object.keys(kept));
    return kept;
}

/** The rows of the "sell through" step: one per published process design. */
export const sellerProcessDesignRows = (page: Page) => page.locator('[data-testid^="seller-process-design-row-"]');

/** The process design hash the open canvas or review screen states: the composition it holds, and a publish would anchor. */
export async function reviewedProcessDesignHash(page: Page, message = 'the review screen states the composition it would anchor'): Promise<`0x${string}`> {
    const readout = page.getByTestId('designer-process-design-hash');
    await expect(readout, message).toHaveAttribute('title', /^0x[0-9a-f]{64}$/i, { timeout: 30000 });
    return await readout.getAttribute('title') as `0x${string}`;
}

/**
 * The agreement committed under `checkoutHash`, as the network holds it: its
 * address is the one the page's browser keeps for the first of `wallets` that
 * witnessed it, an IPFS address that is pinned, and its text, read from there,
 * hashes back to `checkoutHash`. Returns the text, the agreement it states,
 * and `leaf`, which finds the committed clause of a key. `whose` names the
 * agreement in the messages.
 */
export async function pinnedAgreement(page: Page, checkoutHash: string, wallets: readonly string[], whose = 'the committed agreement') {
    const uri = await witnessedAgreementLocator(page, checkoutHash, wallets);
    expect(uri, `${whose} has a network (IPFS) locator`).toMatch(/^ipfs:\/\//);
    await assertPinnedInIpfs(uri!.slice('ipfs://'.length));
    const text = new TextDecoder().decode(await fetchPinnedBytes(uri!));
    const agreement = anchorAgreement(JSON.parse(text), checkoutHash);
    expect(agreement, `${whose}, as pinned, rehashes to the checkoutHash its commit event carries`).not.toBeNull();
    const leaf = (clauseKey: string): { clause: string; data: Record<string, unknown> } | undefined => {
        const found = agreement!.clauses.find((c) => c.clause.toLowerCase() === clauseKey.toLowerCase());
        return found && { clause: found.clause, data: found.data ?? {} };
    };
    return { text, agreement: agreement!, leaf };
}

// ── Shared devnet preamble ───────────────────────────────────────────────────
// The chain, a read client, the common ABI fragments, and the per-test snapshot
// wiring that every spec was re-declaring (the bulk of the e2e clone %). Import
// these instead of restamping a LOCAL_ANVIL / createPublicClient / parseAbi block
// at the top of each spec.

/** The local chain's test token: the ERC-20 calls the tests make, and its open mint. */
export const TEST_TOKEN_ABI = parseAbi([
    'function balanceOf(address account) view returns (uint256)',
    'function allowance(address owner, address spender) view returns (uint256)',
    'function approve(address spender, uint256 amount) returns (bool)',
    'function transfer(address to, uint256 amount) returns (bool)',
    'function decimals() view returns (uint8)',
    'function symbol() view returns (string)',
    'function mint(address to, uint256 amount)',
    'event Approval(address indexed owner, address indexed spender, uint256 value)',
]);

export const VENUE_ABI = parseAbi([
    'function rateNumerator() view returns (uint256)',
    'function rateDenominator() view returns (uint256)',
    'function setRate(uint256 numerator, uint256 denominator)',
]);

/** Scenario pre-population (never the action under test): set the devnet
 *  venue's rate. ONE writer for every spec, a gas-only wallet no browser flow
 *  drives (anvil[4], the audit-relay spec's settle signer too), its nonce read
 *  from the chain at `pending` for each write and the write repeated once on
 *  "nonce too low": the buyer's key sends from the browser while a spec
 *  restores the rate, and two senders on
 *  one key met at the same nonce in full-suite runs. `venue` defaults to the
 *  router the deployment's swap coordinator states. */
export async function setVenueRate(num: bigint, den: bigint, venue?: `0x${string}`): Promise<void> {
    const address = venue ?? (await swapCoordinatorStated()).router;
    await sendFromGasWallet((wallet, nonce) => wallet.writeContract({ address, abi: VENUE_ABI, functionName: 'setRate', args: [num, den], nonce }));
}

/** The rate the devnet venue holds, read from it: numerator, denominator.
 *  `venue` defaults to the router the deployment's swap coordinator states. */
export async function venueRate(venue?: `0x${string}`): Promise<[bigint, bigint]> {
    const address = venue ?? (await swapCoordinatorStated()).router;
    return Promise.all([
        localPublicClient().readContract({ address, abi: VENUE_ABI, functionName: 'rateNumerator' }),
        localPublicClient().readContract({ address, abi: VENUE_ABI, functionName: 'rateDenominator' }),
    ]);
}

/** Send one transaction from the gas-only wallet (anvil[4]) and wait its
 *  receipt: the nonce read from the chain at `pending`, the send repeated
 *  once on "nonce too low" (see `setVenueRate`). */
async function sendFromGasWallet(send: (wallet: ReturnType<typeof gasWallet>, nonce: number) => Promise<Hex>) {
    const wallet = gasWallet();
    const publicClient = localPublicClient();
    for (let attempt = 0; ; attempt++) {
        const nonce = await publicClient.getTransactionCount({ address: wallet.account.address, blockTag: 'pending' });
        try {
            const receipt = await publicClient.waitForTransactionReceipt({ hash: await send(wallet, nonce) });
            if (receipt.status !== 'success') throw new Error(`the gas wallet's transaction ${receipt.transactionHash} reverted`);
            return receipt;
        } catch (e) {
            if (attempt === 0 && /nonce too low/i.test(e instanceof Error ? e.message : String(e))) continue;
            throw e;
        }
    }
}

/** `account`'s wallet client on the local chain. */
export const walletOf = (account: PrivateKeyAccount) => createWalletClient({ account, chain: LOCAL_ANVIL, transport: http(RPC_URL) });

/** `who` sends one contract call, with `value` of the chain's own token when the call takes a payment, and it succeeds on the chain. */
export async function sendAs(who: PrivateKeyAccount, call: Parameters<ReturnType<typeof walletOf>['writeContract']>[0], value?: bigint) {
    const sent = value === undefined ? call : { ...call, value } as unknown as typeof call;
    const receipt = await localPublicClient().waitForTransactionReceipt({ hash: await walletOf(who).writeContract(sent) });
    expect(receipt.status, `${String(call.functionName)} succeeded`).toBe('success');
    return receipt;
}

function gasWallet() {
    return walletOf(privateKeyToAccount(ANVIL_KEYS[4] as `0x${string}`));
}

/** Scenario pre-population (never the action under test): deploy a fresh
 *  payout-routing stand-in, `MockDisperse` (Disperse's interface), from
 *  Foundry's build output, and return its address. The app names no
 *  payout-routing contract: a spec that splits a payout deploys its own and
 *  the seller names it in the panel's setting, as a person would. */
export async function deployPayoutRoutingStandIn(): Promise<Hex> {
    const artifactPath = path.resolve(process.env.FOUNDRY_OUT ?? path.resolve(__dirname, '../../../out'), 'MockDisperse.sol/MockDisperse.json');
    const artifact = JSON.parse(fs.readFileSync(artifactPath, 'utf8')) as { abi: Abi; bytecode: { object: Hex } };
    const receipt = await sendFromGasWallet((wallet, nonce) => wallet.deployContract({ abi: artifact.abi, bytecode: artifact.bytecode.object, nonce }));
    if (!receipt.contractAddress) throw new Error('the payout-routing stand-in deployed at no address');
    return receipt.contractAddress;
}

/** Name `contract` as the payout-routing contract in the panel's own setting,
 *  through the panel (the seller's act), and wait until the panel shows it. */
export async function namePayoutRoutingContract(page: Page, contract: Hex): Promise<void> {
    await page.getByTestId('payout-routing-contract-input').fill(contract);
    await page.getByTestId('payout-routing-contract-save').click();
    await expect(page.getByTestId('payout-routing-contract-address'), 'the panel shows the named contract in full').toHaveText(contract);
}

/** On the open payout-routing panel, two legs routed onward: 0.3 to the first
 *  recipient and 0.25 to the second, executed until the panel confirms it.
 *  `message` is that confirmation's, `timeout` how long it is waited for. */
export async function routeTwoLegs(page: Page, recipients: readonly [Hex, Hex], message: string, timeout = 60000): Promise<void> {
    await page.getByTestId('payout-routing-recipient-0').fill(recipients[0]);
    await page.getByTestId('payout-routing-amount-0').fill('0.3');
    await page.getByTestId('payout-routing-add-leg').click();
    await page.getByTestId('payout-routing-recipient-1').fill(recipients[1]);
    await page.getByTestId('payout-routing-amount-1').fill('0.25');
    await page.getByTestId('payout-routing-execute').click();
    await expect(page.getByTestId('payout-routing-success'), message).toBeVisible({ timeout });
}

/** The allowance left once `total` is spent from the allowance `before`: an
 *  unlimited one stays, one that covered the total loses it, a short one was
 *  topped up to exactly the total and is consumed. */
export const spentAllowance = (before: bigint, total: bigint): bigint =>
    before === maxUint256 ? maxUint256 : before >= total ? before - total : 0n;

/** A read-only viem client on the local Anvil chain. */
export function localPublicClient() {
    return createPublicClient({ chain: LOCAL_ANVIL, transport: http(RPC_URL) });
}

/** The key registry the site reads: the one its environment names, else the deployment record's. */
export const keyRegistryAddress = (): Hex => (process.env.NEXT_PUBLIC_KEY_REGISTRY || deployed('keyRegistry').keyRegistry) as Hex;

/** The members registry the site reads: the one its environment names, else the deployment record's. */
export const membersRegistryAddress = (): Hex => (process.env.NEXT_PUBLIC_MEMBERS_REGISTRY || deployed('membersRegistry').membersRegistry) as Hex;

/** Whether `member` holds a live registration deposit on the members registry (`registered`), read from the chain. */
export const isRegisteredMember = (member: Hex): Promise<boolean> =>
    localPublicClient().readContract({ address: membersRegistryAddress(), abi: MEMBERS_REGISTRY_ABI, functionName: 'registered', args: [member] });

/** The key registry's binding of `key` under `kind`, read from the chain. `registeredAt` is zero for a key nobody registered. */
export async function readKeyBinding(kind: Hex, key: Hex): Promise<{ registeredBy: Hex; registeredAt: bigint; stakeWithdrawn: boolean; contentURI: string }> {
    const [registeredBy, registeredAt, stakeWithdrawn, contentURI] = await localPublicClient().readContract({
        address: keyRegistryAddress(), abi: KEY_REGISTRY_ABI, functionName: 'bindings', args: [kind, key],
    }) as readonly [Hex, bigint, boolean, string];
    return { registeredBy, registeredAt, stakeWithdrawn, contentURI };
}

/** Every registration the key registry recorded under `kind`, oldest first, read from the chain: by `registeredBy` and from the block `fromBlock`, where named. */
export const registeredKeys = (kind: Hex, { registeredBy, fromBlock = 0n }: { registeredBy?: Hex; fromBlock?: bigint } = {}) =>
    localPublicClient().getContractEvents({
        address: keyRegistryAddress(), abi: KEY_REGISTRY_ABI, eventName: 'Registered', args: { kind, registeredBy }, fromBlock,
    });

/** The router and the Permit2 the deployment's swap coordinator states
 *  (`router()`, `permit2()`, read on the chain through the SDK): no deployment
 *  record names an outside contract. Throws when the deployment names no
 *  coordinator, or a read fails. */
export async function swapCoordinatorStated(
    client: Parameters<typeof readSwapCoordinatorContracts>[0] = localPublicClient(),
): Promise<{ coordinator: Hex; router: Hex; permit2: Hex }> {
    const coordinator = readLocalDeploymentConfig().witnessSwapAndCommitCoordinator;
    if (!coordinator) throw new Error('the deployment names no swap coordinator (run ./scripts/deploy-local.sh)');
    return { coordinator, ...(await readSwapCoordinatorContracts(client, coordinator)) };
}

/** Move the devnet chain's clock forward by `seconds` and mine one block
 *  (`evm_increaseTime`, `evm_mine`). Every deadline a spec signs is derived
 *  from chain time at signing and the specs run one at a time, so a jump
 *  expires nothing another spec holds. */
export async function advanceChainClock(seconds: bigint): Promise<void> {
    await devnetNodeCall('evm_increaseTime', [Number(seconds)]);
    await devnetNodeCall('evm_mine', []);
}

/** Set `who`'s balance of the devnet chain's own token to `wei` (`anvil_setBalance`). */
export async function setChainBalance(who: Hex, wei: bigint): Promise<void> {
    await devnetNodeCall('anvil_setBalance', [who, `0x${wei.toString(16)}`]);
}

/** One call of a method only the devnet's node answers (`evm_*`, `anvil_*`); a refusal throws. */
async function devnetNodeCall(method: string, params: readonly unknown[]): Promise<void> {
    const res = await fetch(RPC_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const body = await res.json() as { error?: { message?: string } };
    if (body.error) throw new Error(`${method}: ${body.error.message ?? 'refused'}`);
}

/** The contracts that log the Core's order events: the Core and, where the deployment names one, the batch verifier. */
export function orderEmitters(): Hex[] {
    const config = readLocalDeploymentConfig();
    const emitters = [config.figaroCore, config.batchVerifier].filter((a): a is Hex => !!a);
    expect(emitters.length, 'the deployment names FigaroCore (run ./scripts/deploy-local.sh)').toBeGreaterThan(0);
    return emitters;
}

/**
 * The three order events `emitters` (every order emitter, unless named) logged
 * in the block range (the whole chain, unless given), read from the local
 * chain and parsed as the SDK's folds take them.
 */
export async function readOrderEvents(range: { fromBlock?: bigint; toBlock?: bigint } = {}, emitters: readonly Hex[] = orderEmitters()) {
    const read = (eventName: 'OrderCommitted' | 'OrderResolved' | 'ProcessResolved') => localPublicClient().getContractEvents({
        address: [...emitters], abi: CORE_ABI, eventName, fromBlock: range.fromBlock ?? 0n, toBlock: range.toBlock,
    });
    const [committed, resolved, processResolved] = await Promise.all([read('OrderCommitted'), read('OrderResolved'), read('ProcessResolved')]);
    type SdkLogs = Parameters<typeof parseOrderCommittedLogs>[0];
    return {
        orderCommitted: parseOrderCommittedLogs(committed as unknown as SdkLogs),
        orderResolved: parseOrderResolvedLogs(resolved as unknown as SdkLogs),
        processResolved: parseProcessResolvedLogs(processResolved as unknown as SdkLogs),
    };
}

/** The newest `ProcessResolved` either order emitter logged, up to `toBlock`. */
export async function newestResolvedProcess(emitters: readonly Hex[], toBlock?: bigint) {
    const resolved = (await readOrderEvents({ toBlock }, emitters)).processResolved;
    expect(resolved.length, 'the chain holds a resolved process (run the trading specs first)').toBeGreaterThan(0);
    return resolved.at(-1)!;
}

type DeploymentConfig = {
    figaroCore?: `0x${string}`;
    tokenAddress?: `0x${string}`;
    permitTokenAddress?: `0x${string}`;
    attestationCoordinator?: `0x${string}`;
    witnessSwapAndCommitCoordinator?: `0x${string}`;
    keyRegistry?: `0x${string}`;
    clauseRegistrationHelper?: `0x${string}`;
    membersRegistry?: `0x${string}`;
    batchVerifier?: `0x${string}`;
    daoTreasury?: `0x${string}`;
};

export function readLocalDeploymentConfig(): DeploymentConfig {
    // Sepolia: the committed public record is the source (never .env.local,
    // which is the devnet's); the ruled denomination rides SEPOLIA_USDC.
    if (E2E_CHAIN === 'sepolia') {
        const recordPath = path.resolve(__dirname, '../../../deployments/11155111.json');
        const record = JSON.parse(fs.readFileSync(recordPath, 'utf8')) as DeploymentConfig;
        return {
            ...record,
            tokenAddress: (process.env.SEPOLIA_USDC ?? process.env.SMOKE_TOKEN) as `0x${string}` | undefined,
        };
    }
    const envPath = path.resolve(__dirname, '../../.env.local');
    const deploymentPath = path.resolve(__dirname, '../../../.deployments/local.json');
    const env = readEnvLines(envPath);
    const config: DeploymentConfig = {
        figaroCore: env.NEXT_PUBLIC_FIGARO_CORE as Hex | undefined,
        tokenAddress: env.NEXT_PUBLIC_TOKEN_ADDRESS as Hex | undefined,
        permitTokenAddress: env.NEXT_PUBLIC_PERMIT_TOKEN_ADDRESS as Hex | undefined,
        attestationCoordinator: env.NEXT_PUBLIC_ATTESTATION_COORDINATOR as Hex | undefined,
        witnessSwapAndCommitCoordinator: env.NEXT_PUBLIC_WITNESS_SWAP_AND_COMMIT_COORDINATOR as Hex | undefined,
        keyRegistry: env.NEXT_PUBLIC_KEY_REGISTRY as Hex | undefined,
        clauseRegistrationHelper: env.NEXT_PUBLIC_CLAUSE_REGISTRATION_HELPER as Hex | undefined,
        membersRegistry: env.NEXT_PUBLIC_MEMBERS_REGISTRY as Hex | undefined,
        batchVerifier: env.NEXT_PUBLIC_BATCH_VERIFIER as Hex | undefined,
        daoTreasury: env.NEXT_PUBLIC_DAO_TREASURY as Hex | undefined,
    };

    if (fs.existsSync(deploymentPath)) {
        const contents = JSON.parse(fs.readFileSync(deploymentPath, 'utf8')) as DeploymentConfig;
        config.figaroCore = config.figaroCore ?? contents.figaroCore;
        config.tokenAddress = config.tokenAddress ?? contents.tokenAddress;
        config.attestationCoordinator = config.attestationCoordinator ?? (contents as any).attestationCoordinator;
        config.keyRegistry = config.keyRegistry ?? (contents as any).keyRegistry;
        config.clauseRegistrationHelper = config.clauseRegistrationHelper ?? (contents as any).clauseRegistrationHelper;
        config.membersRegistry = config.membersRegistry ?? contents.membersRegistry;
        config.batchVerifier = config.batchVerifier ?? (contents as any).batchVerifier;
        config.daoTreasury = config.daoTreasury ?? contents.daoTreasury;
    }

    return config;
}

/** The addresses the deployment holds under `names`: a spec fails here, by name, when the deployment holds none under one of them. */
export function deployed<Name extends keyof DeploymentConfig>(...names: Name[]): Record<Name, Hex> {
    const config = readLocalDeploymentConfig();
    return Object.fromEntries(names.map((name) => {
        expect(config[name], `the ${E2E_CHAIN} deployment names its ${name} (on the devnet, run ./scripts/deploy-local.sh)`).toMatch(/^0x[0-9a-fA-F]{40}$/);
        return [name, config[name]];
    })) as Record<Name, Hex>;
}

// Specs never call evm_snapshot/evm_revert (lint-no-devnet-revert): devnet is
// a mainnet REHEARSAL, so specs leave their state on-chain and stay idempotent
// via a per-run nonce (see probeProcessDesign.ts).
// (evmIncreaseTime is unused too: the local chain's registries are deployed
// with a cooldown of zero, so no spec has to wait one out.)


/** Minimal profile shape for `seedRegisteredMember`. Mirrors the required
 *  + most-common fields of `MemberProfileMetadata` so callers can author
 *  a registration JSON without pulling the full frontend metadata type. */
export interface SeedMemberProfile {
    name: string;
    description?: string;
    specialty?: string;
    catalogURI?: string;
    location?: { geohash?: string };
    acceptedTokens?: Array<{ address: `0x${string}`; symbol: string; chainId: number }>;
    defaultTokenAddress?: `0x${string}`;
    /** The process designs this seller adopts. The process-design-driven checkout only
     *  enables place-order for a seller whose profile binds a PUBLISHED
     *  process design — a profile without bindings is browse-only. */
    processDesignBindings?: Array<{
        bindingId: string;
        subjectAddress: `0x${string}`;
        /** The bound process design's full the list of keys (process design kind) process design hash. */
        processDesignHash: `0x${string}`;
        coSellerBindings: Array<{ clauseKey: string; addresses: string[] }>;
        /** The paths the seller accepts this process design's orders on
         *  (`acceptedPaths`); absent, the direct path alone. */
        paths?: Array<'direct' | 'batch'>;
    }>;
    /** Agent service endpoints (`MemberAgentServices`) — a declared `rest`
     *  makes the wallet an AGENT candidate: race/quote drafts POST there. A
     *  declared `relay` is a relay for the batch path (`profileRelayUrl`). */
    services?: { mcp?: string; a2a?: string; rest?: string; did?: string; ens?: string; relay?: string };
    /** The key others seal messages to this member with, signed by the member. */
    handoffSealingKey?: MemberSealingKey;
    /** The buyer's process design SUBSCRIPTIONS — the process designs this member buys
     *  through and monetizes records from (independent of the bindings). */
    buyerProcessDesigns?: Array<{ processDesignHash: `0x${string}` }>;
}

/** Result of `seedRegisteredMember`. Includes the on-chain address (derived
 *  from the wallet key) and the IPFS URI of the pinned profile JSON. */
export interface SeededSeller {
    address: `0x${string}`;
    profileURI: string;
    profileCid: string;
}

/**
 * Pin a fresh member profile JSON to local Kubo and register the wallet
 * on `MembersRegistry`. Pairs with `merchant-page.devnet.spec.ts`'s
 * inline seeder (which inlines this for the catalog+merchant case); the
 * helper here is the generic "any registered seller" seed, used by
 * Phase 4 C4 to set up the `/members/edit/*` UI tests (those routes
 * require a real IPFS-pinned profile so `MemberEditProfile` can mount
 * the form).
 *
 * Requires Kubo running at NEXT_PUBLIC_IPFS_API_URL (default
 * http://127.0.0.1:5001) and `./deploy-local.sh` having populated
 * NEXT_PUBLIC_MEMBERS_REGISTRY.
 */
export async function seedRegisteredMember(opts: {
    walletKey: `0x${string}`;
    profile: SeedMemberProfile;
}): Promise<SeededSeller> {
    const membersRegistry = membersRegistryAddress();

    const seller = privateKeyToAccount(opts.walletKey);

    // Pin the profile JSON. Frontend's MemberEditProfile.tsx fetches this
    // URI via gateway and parses with `tryParseMemberProfileDocument`, so
    // the shape must satisfy that parser. Required field: `name`.
    const profileDoc = {
        subjectAddress: seller.address,
        ...opts.profile,
    };
    const { cid, uri: profileURI } = await pinJSONToIPFS(profileDoc);

    // Idempotent on the PERSISTED devnet: `register` reverts AlreadyRegistered
    // for a wallet that holds a live registration, so a re-run goes through
    // `updateProfile` (profile updates are by design). Whether it does is the
    // registry's own `registered` view, the condition both calls check.
    const registered = await isRegisteredMember(seller.address);
    await sendAs(
        seller,
        { address: membersRegistry, abi: MEMBERS_REGISTRY_ABI, functionName: registered ? 'updateProfile' : 'register', args: [profileURI] },
        registered ? undefined : await registrationDeposit(membersRegistry),
    );

    return {
        address: seller.address as `0x${string}`,
        profileURI,
        profileCid: cid,
    };
}

/**
 * Pin a JSON document to the local Kubo daemon and return the CID + ipfs URI.
 *
 * Mirrors what `ipfsService.publishJSON` does in the browser, but talks to
 * Kubo from Node directly. Used by devnet tests that need to seed an
 * member profile or catalog document in IPFS without walking the
 * full onboarding wizard.
 */
export async function pinJSONToIPFS(data: unknown): Promise<{ cid: string; uri: string }> {
    return pinTextToIPFS(JSON.stringify(data));
}

/**
 * Pin witness bytes at the content address an `Attestation` event's
 * `contentRef` names: a raw block under its keccak-256 multihash (CIDv1, raw
 * codec), so any reader derives the address from the event alone (the
 * frontend's `fetchWitnessContent` seam, mirrored out of band). The caller
 * attests `keccak256(content)`.
 */
export async function pinWitnessBytes(content: Hex): Promise<void> {
    const form = new FormData();
    form.append('file', new Blob([hexToBytes(content) as unknown as BlobPart]));
    const res = await fetch(
        `${IPFS_API_URL}/api/v0/block/put?cid-codec=raw&mhtype=keccak-256&mhlen=-1&pin=true`,
        { method: 'POST', body: form },
    );
    expect(res.ok, `Kubo block/put accepted the witness bytes (${res.status})`).toBe(true);
}

/** Pin a clause spec the way a designer does: its CANONICAL JSON bytes
 *  (`canonicalize`), whose `keccak256` is the clause key the registration
 *  names. Returns the key beside the locator. */
export async function pinClauseSpec(spec: unknown): Promise<{ clauseKey: Hex; cid: string; uri: string }> {
    const { cid, uri } = await pinTextToIPFS(canonicalize(spec));
    return { clauseKey: computeClauseKey(spec), cid, uri };
}

/** Pin `text` through the app's own publishers (`contentPublishers.ts`), at
 *  the target the environment names (`scripts/contentPublishTarget.ts`): on a
 *  public network the pinning service its variables name, beside or in
 *  place of the node; on the devnet the local Kubo alone. */
async function pinTextToIPFS(text: string): Promise<{ cid: string; uri: string }> {
    const target = publishTargetFromEnv(appPublishers, IPFS_API_URL, E2E_CHAIN === 'sepolia' ? process.env : {});
    const cid: string = await publishBytesWith(target, checkContentAddress, new TextEncoder().encode(text));
    return { cid, uri: `ipfs://${cid}` };
}

// ── Standard scenario-authoring verification ────────────────────────────────
// After a scenario test publishes a process design, mainnet-compliance means it must
// be (1) anchored on-chain, (2) PINNED in IPFS, and (3) SURFACED on /processes.
// (1) is a getContractEvents check in the spec; (2) and (3) are these helpers,
// meant to be called by every scenario-<slug> authoring spec.

/**
 * Assert a CID is PINNED in the local Kubo node — proof the publish actually
 * persisted to IPFS, not that a CID was merely computed or a gateway served it
 * from cache. Mirrors `ipfs pin ls <cid>` against the Kubo HTTP API.
 */
export async function assertPinnedInIpfs(cid: string): Promise<void> {
    if (E2E_CHAIN === 'sepolia') {
        // No pin/ls on a managed service from a scoped key: the out-of-band
        // proof is the PUBLIC gateway serving the bytes (the site's own read
        // path), which a merely-computed CID never passes.
        const gateway = (process.env.NEXT_PUBLIC_IPFS_GATEWAY_URL ?? 'https://ipfs.io').replace(/\/$/, '');
        await expect.poll(async () => {
            const res = await fetch(`${gateway}/ipfs/${cid}`).catch(() => null);
            return res?.ok ?? false;
        }, { timeout: 420_000, intervals: [10_000], message: `CID ${cid} resolves on ${gateway}` }).toBe(true);
        return;
    }
    const res = await fetch(`${IPFS_API_URL}/api/v0/pin/ls?arg=${encodeURIComponent(cid)}`, { method: 'POST' });
    if (!res.ok) {
        throw new Error(
            `IPFS pin/ls failed for ${cid}: ${res.status} ${res.statusText} — not pinned in the local Kubo node`,
        );
    }
    const body = await res.json() as { Keys?: Record<string, { Type?: string }> };
    expect(body.Keys?.[cid], `CID ${cid} must be pinned in the local Kubo node`).toBeTruthy();
}





// ── Mainnet-faithful seller discovery ───────────────────────────────────────
// Runtime specs must consume sellers the way a mainnet client does: read
// MembersRegistry events, fetch each seller's profile from IPFS, and match on the
// on-chain `processDesignBindings`. NO roster, NO hardcoded addresses/names/keys — a
// spec that takes seller identity from a TS file is not testing mainnet usage.
// (This mirrors what `useRegisteredMembers` does; it additionally keeps
// the `processDesignBindings` that the buyer-facing `MemberCatalog` projection drops.)

// The registry's events are read through the SDK's `MEMBERS_REGISTRY_ABI`.
// De-surfacing is `MemberWithdrawalRequested`, the REQUEST, not the later ETH
// release (`MemberWithdrawn`): a member who has left is gone from discovery
// at once, while its deposit is still in cooldown.

export interface DiscoveredMember {
    address: `0x${string}`;
    name: string;
    /** The seller's home geohash (profile.location.geohash), discovered from IPFS. */
    geohash?: string;
    processDesignBindings: Array<{
        processDesignHash: `0x${string}`;
        coSellerBindings?: Array<{ clauseKey: string; addresses: string[] }>;
    }>;
}

/** Does this profile binding name the process design with this process design hash?
 *  A binding records the full hash; the slug a UI testid carries is derived
 *  from it. */
export function isBindingOf(binding: { processDesignHash?: string }, processDesignHash: string): boolean {
    return !!binding.processDesignHash && binding.processDesignHash.toLowerCase() === processDesignHash.toLowerCase();
}

/** The anchored process design `slug` is derived from, read back from the
 *  registry's events and IPFS. `message` is that of the check that the chain
 *  holds it. */
export async function anchoredProcessDesign(slug: string, message = `the process design ${slug} is anchored, and hydrates from chain → IPFS`): Promise<DiscoveredProcessDesign> {
    const found = (await discoverAnchoredProcessDesigns()).find((a) => a.slug === slug);
    expect(found, message).toBeTruthy();
    return found!;
}

/** The full process design hash of the ANCHORED process design a slug is derived
 *  from: what a profile binding records. */
export const anchoredProcessDesignHash = async (slug: string): Promise<`0x${string}`> => (await anchoredProcessDesign(slug)).processDesignHash;

/** The deposit a registration on `registry` locks (the members registry or the key registry), read from the chain. */
export const registrationDeposit = (registry: Hex): Promise<bigint> =>
    localPublicClient().readContract({ address: registry, abi: MEMBERS_REGISTRY_ABI, functionName: 'registrationDeposit' });

/** A registry event that carries a member's profile address: its registration, or an update. */
type ProfileEvent = { args: { member?: Hex; metadataURI?: string }; blockNumber: bigint; logIndex: number };

/** The profile address the newest of `events` carries, by block and place in it; undefined for none. */
const newestProfileURI = (events: readonly ProfileEvent[]): string | undefined =>
    [...events].sort((a, b) => Number(a.blockNumber - b.blockNumber) || a.logIndex - b.logIndex).at(-1)?.args.metadataURI;

/** Every LIVE registered seller, discovered from chain → IPFS (events +
 *  profile docs). Mainnet-realistic tolerance: a wallet that has left is skipped
 *  (registrations must outnumber withdrawal REQUESTS), a profile that fails to
 *  fetch or parse is skipped rather than crashing discovery — anyone can
 *  register a garbage URI; consumers must tolerate it — and the live profile
 *  is the most recent `MemberProfileUpdated` post-dating the surviving
 *  registration (mirrors `lib/core/indexer.ts`; `updateProfile` is a
 *  by-design MembersRegistry surface). */
export async function discoverMembers(): Promise<DiscoveredMember[]> {
    const publicClient = localPublicClient();
    const membersRegistry = membersRegistryAddress();
    const [events, updates, withdrawals] = await Promise.all([
        publicClient.getContractEvents({
            address: membersRegistry, abi: MEMBERS_REGISTRY_ABI, eventName: 'MemberRegistered', fromBlock: 0n,
        }),
        publicClient.getContractEvents({
            address: membersRegistry, abi: MEMBERS_REGISTRY_ABI, eventName: 'MemberProfileUpdated', fromBlock: 0n,
        }),
        publicClient.getContractEvents({
            address: membersRegistry, abi: MEMBERS_REGISTRY_ABI, eventName: 'MemberWithdrawalRequested', fromBlock: 0n,
        }),
    ]);
    const withdrawnCount = new Map<string, number>();
    for (const w of withdrawals) {
        const a = ((w.args as { member?: string }).member ?? '').toLowerCase();
        withdrawnCount.set(a, (withdrawnCount.get(a) ?? 0) + 1);
    }
    const registeredCount = new Map<string, number>();
    const out: DiscoveredMember[] = [];
    for (const ev of events) {
        const address = (ev.args as { member: `0x${string}` }).member;
        const key = address.toLowerCase();
        registeredCount.set(key, (registeredCount.get(key) ?? 0) + 1);
        if ((registeredCount.get(key) ?? 0) <= (withdrawnCount.get(key) ?? 0)) continue;
        // The live profile is the newest of this registration and the updates
        // after it: one made before a withdrawal and a new registration is older.
        const uri = newestProfileURI([ev, ...updates.filter((u) => u.args.member?.toLowerCase() === key)]) ?? '';
        let profile: {
            name?: string;
            location?: { geohash?: string };
            processDesignBindings?: DiscoveredMember['processDesignBindings'];
        };
        try {
            profile = await fetchPinnedJson(uri);
        } catch {
            continue; // unresolvable / non-JSON profile — not discoverable
        }
        out.push({
            address,
            name: profile.name ?? '',
            geohash: profile.location?.geohash,
            processDesignBindings: profile.processDesignBindings ?? [],
        });
    }
    return out;
}




/** The latest profile URI a member anchored on MembersRegistry (registration
 *  or the most recent update), read from events — the out-of-band truth specs
 *  verify gate effects against. */
export async function latestMemberProfileURI(member: `0x${string}`): Promise<string | undefined> {
    const publicClient = localPublicClient();
    const membersRegistry = membersRegistryAddress();
    const [registrations, updates] = await Promise.all([
        scanContractEvents(publicClient, {
            address: membersRegistry, abi: MEMBERS_REGISTRY_ABI, eventName: 'MemberRegistered',
            args: { member },
        }),
        scanContractEvents(publicClient, {
            address: membersRegistry, abi: MEMBERS_REGISTRY_ABI, eventName: 'MemberProfileUpdated',
            args: { member },
        }),
    ]);
    return newestProfileURI([...registrations, ...updates]);
}

/** The document a member's latest profile URI points at, fetched from the
 *  network and parsed as JSON. Undefined when the member anchored no profile;
 *  a fetch that fails throws. */
export async function latestMemberProfile<Doc = Record<string, unknown>>(member: `0x${string}`): Promise<Doc | undefined> {
    const uri = await latestMemberProfileURI(member);
    return uri ? await fetchPinnedJson<Doc>(uri) : undefined;
}

/** A member's OWN profile read from the chain at the moment it is needed —
 *  MembersRegistry's latest metadataURI for the member → the pinned document
 *  → the SDK's parse: the `readProfile` a seller handler takes. Null when the
 *  member has no profile; a read that fails throws (`MemberProfileReader`). */
export function chainProfileReader(): MemberProfileReader {
    return async (member) => {
        const document = await latestMemberProfile<unknown>(member);
        return document === undefined ? null : parseMemberProfileDocument(document);
    };
}

/**
 * Publish a sealing key for each wallet that will receive an order, before any
 * order is sent to it: every order goes sealed to the recipient's published
 * key, and nothing is sent to a wallet that publishes none. Each wallet does it
 * by its own act, on its Agents page (`MemberSealingKeyPanel`): the page makes
 * a key, keeps its private half in this browser context, and publishes the
 * public half in the profile. The tabs of one context share that storage, so
 * the wallet opens there what is sealed to it. A wallet whose published key
 * this context already keeps as current is left as it is. The chain fact read
 * back, out of band, is the key the wallet's latest profile publishes. The
 * wallet must already be a registered member.
 *
 * With `onlyWhenUnpublished` (the Sepolia specs, whose browser profile
 * persists across runs), the helper first reads the wallet's latest profile
 * on the chain. When it publishes a sealing key, nothing is published: the
 * context must keep that key's private half, found by its shape, a public and
 * a private half (`keptSealingPublicKeys`), and the helper fails, saying so,
 * when it does not. Only a profile that carries no sealing key gets one, so a
 * run re-pins the profile once, on the first run, and never after.
 */
export async function publishSealingKeys(
    page: Page,
    wallets: readonly Hex[],
    opts: { onlyWhenUnpublished?: boolean } = {},
): Promise<void> {
    const readProfile = chainProfileReader();
    // The key a wallet's profile publishes under that wallet's own signature
    // (`signedSealingKey`): the only key a sender seals to. An unsigned key
    // counts as none, and the wallet publishes again.
    const signedKeyOf = async (who: Hex): Promise<string | null> => {
        const field = (await readProfile(who))?.handoffSealingKey;
        const read = await verifyPublishedSealingKey(field, { member: who, chainId: LOCAL_ANVIL.id });
        return read.status === 'present' ? read.publicKeyHex.toLowerCase() : null;
    };
    for (const who of wallets) {
        if (opts.onlyWhenUnpublished) {
            const published = await signedKeyOf(who);
            if (published) {
                expect(await keptSealingPublicKeys(page),
                    `the profile of ${who} publishes a sealing key; this browser profile must keep its private half to open what is sealed to it`)
                    .toContain(published);
                continue;
            }
        }
        await gotoAsWallet(page, who, '/members/edit/agents?e2e=devnet');
        await waitForConnected(page);
        const standing = page.getByTestId('member-sealing-key-standing');
        await standing.waitFor({ state: 'visible', timeout: 30000 });
        // The page checks the published key's signature before it states a
        // standing; it says "checking" until then.
        await expect(standing).not.toHaveAttribute('data-standing', 'checking', { timeout: 30000 });
        if ((await standing.getAttribute('data-standing')) !== 'published-here') {
            // Publishing asks the wallet for one signature over the key; the
            // e2e wallet signs it.
            await page.getByTestId('member-sealing-key-make').click();
            // A confirmed save moves the page to /members/manage
            // (`useMemberProfileEditor`), so the standing line may be gone
            // before it reads "published-here": either one says the save
            // confirmed, and the chain read below says what was published.
            await expect.poll(async () => page.url().includes('/members/manage')
                || (await standing.getAttribute('data-standing', { timeout: 1000 }).catch(() => null)) === 'published-here', {
                timeout: 60000, message: `the profile save of ${who} confirms`,
            }).toBe(true);
        }
        await expect.poll(async () => signedKeyOf(who), {
            timeout: 60000, message: `the profile of ${who} publishes a sealing key its wallet signed`,
        }).not.toBeNull();
    }
}

/** Where the mock coordination bus keeps every message it carries. */
const MOCK_BUS_STORAGE_KEY = '__FIGARO_COORDINATION_MOCK_MESSAGES__';

/** The public halves of the sealing keys this browser context keeps, found
 *  by the shape of the stored value (a public and a private half), so the
 *  reader names no storage key of the app's. Lowercase. */
export async function keptSealingPublicKeys(page: Page): Promise<string[]> {
    return (await keptKeyPairs(page)).map((pair) => pair.publicKeyHex.toLowerCase());
}

/** The sealing key pairs this origin keeps, each under its storage key, found
 *  by the shape of the stored value. */
async function keptKeyPairs(page: Page): Promise<Array<{ storageKey: string; publicKeyHex: string; privateKeyHex: string }>> {
    const stored = await page.evaluate(() => Object.keys(window.localStorage)
        .map((storageKey) => ({ storageKey, value: window.localStorage.getItem(storageKey) ?? '' })));
    return stored.flatMap(({ storageKey, value }) => {
        try {
            const v = JSON.parse(value) as { publicKeyHex?: unknown; privateKeyHex?: unknown };
            return typeof v?.publicKeyHex === 'string' && typeof v?.privateKeyHex === 'string'
                ? [{ storageKey, publicKeyHex: v.publicKeyHex, privateKeyHex: v.privateKeyHex }]
                : [];
        } catch { return []; }
    });
}

/** Clear this origin's storage, sparing the sealing keys it keeps (found by
 *  their shape, as in `keptSealingPublicKeys`): a run starts with no state of
 *  an earlier run, and still opens what is sealed to the key its profile
 *  published then. */
export async function clearStorageKeepingSealingKeys(page: Page): Promise<void> {
    const kept = (await keptKeyPairs(page)).map((pair) => pair.storageKey);
    await page.evaluate((keep) => {
        for (const key of Object.keys(window.localStorage)) {
            if (!keep.includes(key)) window.localStorage.removeItem(key);
        }
    }, kept);
}

/** The design a payload's provenance names, read from the chain when it is
 *  needed — the list of keys (process design kind) → IPFS, each agreement verified against its key:
 *  the `readDesign` a seller handler takes. Null when no anchored process design has
 *  that process design hash. */
export function chainDesignReader(): (provenance: { processDesignHash: string }) => Promise<HydratedProcessDesign | null> {
    return async (provenance) => {
        const found = (await discoverAnchoredProcessDesigns())
            .find((a) => a.processDesignHash.toLowerCase() === provenance.processDesignHash.toLowerCase());
        return found?.hydrated ?? null;
    };
}

/** A seller's live process design bindings, read from its latest pinned profile
 *  (chain events → IPFS). Empty when unregistered or unresolvable. */
export async function memberProfileBindings(
    seller: `0x${string}`,
): Promise<DiscoveredMember['processDesignBindings']> {
    // A profile that cannot be fetched binds nothing a reader can see: the
    // specs poll this until the profile they wait for is served.
    const profile = await latestMemberProfile<{ processDesignBindings?: DiscoveredMember['processDesignBindings'] }>(seller).catch(() => undefined);
    return profile?.processDesignBindings ?? [];
}

/** Whether `member`'s latest pinned profile binds the process design `processDesignHash`. */
export const profileBinds = async (member: `0x${string}`, processDesignHash: string): Promise<boolean> =>
    (await memberProfileBindings(member)).some((b) => isBindingOf(b, processDesignHash));

/**
 * The catalog `member`'s latest pinned profile points at, read from the
 * network (chain events, then IPFS): its address and its document. Both are
 * absent when the member has no profile or the profile names no catalog.
 */
export async function pinnedCatalogOf<Doc = { items?: Array<{ id: string; name: string; price: string }> }>(
    member: `0x${string}`,
): Promise<{ catalogURI?: string; catalog?: Doc }> {
    const profile = await latestMemberProfile<{ catalogURI?: string }>(member);
    if (!profile?.catalogURI) return {};
    return { catalogURI: profile.catalogURI, catalog: await fetchPinnedJson<Doc>(profile.catalogURI) };
}

/** Confirm the buyer's agreement-preview gate once per ORDER until the share
 *  panel (the root's relay surface) appears. Every modal shares one testid
 *  and the next can replace the last faster than a hidden-state observation
 *  (the multi-order walk signs sub-orders back to back), so each confirm is
 *  keyed on the DISPLAYED checkoutHash — one confirm per distinct hash.
 *  `onPreview`, when given, reads each modal before its confirm, in the order
 *  the modals open. */
export async function confirmAgreementPreviews(
    page: import('@playwright/test').Page,
    expectedOrders: number,
    onPreview?: (checkoutHash: string) => Promise<void>,
): Promise<void> {
    const confirmed = new Set<string>();
    for (let i = 0; i < 600; i++) {
        // optional-ui: a read polled by this loop, which re-reads it every pass
        if (await page.getByTestId('buyer-share-panel').isVisible().catch(() => false)) break;
        const modal = page.getByTestId('agreement-preview-modal');
        if (i === 0) await modal.waitFor({ state: 'visible', timeout: 60000 });
        // Short-timeout read: between modals (or after the last one) there is
        // nothing to read — an unbounded locator read would block the loop
        // right past the share panel's arrival.
        const hash = (await page.getByTestId('preview-checkout-hash')
            .textContent({ timeout: 500 })
            .catch(() => null))?.trim();
        if (!hash || confirmed.has(hash)) continue; // same modal (or between modals) — poll on
        expect(confirmed.size, 'the confirm gate never shows more modals than orders')
            .toBeLessThan(expectedOrders);
        confirmed.add(hash);
        await onPreview?.(hash);
        await page.getByTestId('preview-confirm').click();
    }
    await page.getByTestId('buyer-share-panel').waitFor({ timeout: 60000 });
    expect(confirmed.size, `the buyer confirmed all ${expectedOrders} orders through the gate`)
        .toBe(expectedOrders);
}

/** An anchored process design HYDRATED — its process design verified against its
 *  process design hash, every agreement's registered agreement read from
 *  the list of keys (agreement kind) by key and verified against it — with each agreement
 *  own clauses resolved (its agreement's, its own fills merged over
 *  them): enough for a spec to select a process design by SHAPE (order count,
 *  clause keys) instead of a hardcoded slug. */
export interface DiscoveredProcessDesign {
    slug: string;
    processDesignHash: `0x${string}`;
    /** Per agreement, in process design order: its id, the agreement hash it binds,
     *  the clauses it instantiates, and the labels of the entries it follows. */
    agreements: Array<{ id: string; agreementHash: Hex; clauses: Record<string, Record<string, unknown>>; follows: string[] }>;
    /** The process design and the agreements beside it, as checkout reads them. */
    hydrated: HydratedProcessDesign;
    /** The designer's editorial prose from the pinned process design — what a
     *  reading surface must show instead of the bare slug. Absent when the
     *  designer wrote none. */
    name?: string;
    summary?: string;
}

/** The specs in `clauses/` as the seeding's `SpecSource` — each parsed view
 *  beside the key its raw file hashes to (`populate-clauses.mjs`
 *  `loadAuthoredSpecs`). */
function authoredSpecSource(): SpecSource {
    const dir = path.resolve(__dirname, '../../../clauses');
    const views: ProjectionSpecView[] = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((file) => {
        const raw = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
        const parsed = parseClauseSpec(raw);
        if (!parsed.ok) throw new Error(`clauses/${file} does not parse`);
        return { ...parsed.spec, clauseKey: computeClauseKey(raw), hints: parseProjectionHints(raw) };
    });
    const byKey = new Map(views.map((v) => [v.clauseKey.toLowerCase(), v]));
    return { get: (k) => byKey.get(k.toLowerCase()), list: () => views };
}

/** The authored agreements (`agreements/*.json`) composed by name over the
 *  authored specs — what the seeding registers. */
function authoredAgreementsBuilt(): Record<string, RegisteredAgreement> {
    const dir = path.resolve(__dirname, '../../../agreements');
    const authored: Record<string, object> = {};
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
        authored[file.replace(/\.json$/, '')] = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    }
    return Object.fromEntries(Object.entries(composeAuthoredAgreements(authored, authoredSpecSource())).map(([name, { document }]) => [name, document]));
}

/** A reference process design (`process-designs/<name>`) built exactly as the seeding
 *  builds it before registering: over the authored agreements its order
 *  entries name, each distinct agreement beside the process design (`composeAuthoredProcessDesign`). */
export function referenceProcessDesignBuilt(name: string): BuiltProcessDesign {
    const doc = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../process-designs', name), 'utf8')) as object;
    return composeAuthoredProcessDesign(doc, authoredAgreementsBuilt(), authoredSpecSource());
}

/** The slug of a REFERENCE process design identified by its IDENTITY — the
 *  processDesignHash over its canonical composition, the same one
 *  populate-test-data anchors it under (names resolved to keys first). A
 *  process design IS its composition; it is never a "kind" inferred from which
 *  clauses it happens to carry, so a spec that wants a SPECIFIC process design must
 *  name it by identity, never select it with a clause-shape heuristic.
 *  `name` is the file in `process-designs/`. */
export function referenceProcessDesignSlug(name: string): string {
    return deriveProcessDesignSlug(referenceProcessDesignHash(name));
}

/** The process design hash of a REFERENCE process design — the identity
 *  `referenceProcessDesignSlug` derives its slug from, and what a profile binding
 *  records. `name` is the file in `process-designs/`. */
export function referenceProcessDesignHash(name: string): `0x${string}` {
    return processDesignHashOf(referenceProcessDesignBuilt(name).processDesign);
}

/** Identity of a reference whose written copy leaves its denomination pin
 *  unfilled (a live token address is new every fresh deploy, so
 *  `process-designs/*.json` cannot ship a real one). The seeding fills the pin
 *  BEFORE anchoring (the SDK's `fillDeployTimeToken`) with the deployment's
 *  token, or with the record's entry the written file names
 *  (`deployTimeToken`, read by `deployTimeTokenOf`), so a spec wanting such a reference's slug hashes
 *  the FILLED, key-resolved process design — the raw file's hash never matches what
 *  is anchored. `name` is the file in `process-designs/`; `record` is the
 *  deployment the seeding read, keyed as the record is. */
export function referenceProcessDesignSlugWithLiveToken(
    name: string,
    tokenAddress: `0x${string}`,
    record: Readonly<Record<string, unknown>> = readLocalDeploymentConfig(),
): string {
    const written = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../process-designs', name), 'utf8')) as object;
    const token = deployTimeTokenOf(written, record, tokenAddress);
    const processDesign = fillDeployTimeToken(referenceProcessDesignBuilt(name).processDesign, token, authoredSpecSource());
    return deriveProcessDesignSlug(processDesignHashOf(processDesign));
}

/** A registered agreement's binding, read BY KEY from the list of keys under the agreement kind
 *  out of band — the chain fact a spec asserts. Null when unbound. */
export async function readAgreementBinding(agreementHash: Hex): Promise<{ registeredBy: `0x${string}`; stakeWithdrawn: boolean; contentURI: string } | null> {
    const { registeredBy, registeredAt, stakeWithdrawn, contentURI } = await readKeyBinding(AGREEMENT_KIND, agreementHash);
    return registeredAt > 0n ? { registeredBy, stakeWithdrawn, contentURI } : null;
}

/** A registered agreement read out of band: its binding BY KEY (any stake
 *  state), and the document at the binding's `contentURI` fetched through the
 *  gateway chain and parsed — unverified here, so the caller asserts the key
 *  itself (`agreementHashOf(document) === agreementHash`). Null when unbound. */
export async function readRegisteredAgreementDocument(agreementHash: Hex): Promise<{
    binding: { registeredBy: `0x${string}`; stakeWithdrawn: boolean; contentURI: string };
    document: { name?: string; clauses: Record<Hex, Record<string, unknown>> };
} | null> {
    const binding = await readAgreementBinding(agreementHash);
    if (!binding) return null;
    const bytes = await fetchPinnedBytes(binding.contentURI);
    return { binding, document: JSON.parse(new TextDecoder().decode(bytes)) };
}

/** Hydrate a process design out of band: each agreement's agreement read by key
 *  from the list of keys under the agreement kind (whatever its stake) and fetched from IPFS — the
 *  SDK verifies each against its key. Null when any is absent. */
async function hydrateFromChain(processDesign: ProcessDesign): Promise<HydratedProcessDesign | null> {
    return hydrateProcessDesign(processDesign, async (agreementHash) => {
        const binding = await readAgreementBinding(agreementHash);
        if (!binding) return null;
        return new Uint8Array(await fetchPinnedBytes(binding.contentURI));
    });
}

/** Every anchored process design, discovered from chain → IPFS (Registered
 *  events + process design docs, each agreement's agreement from the list of keys under the agreement kind
 *  → IPFS), in anchoring order. Mainnet-realistic tolerance: a process design or an
 *  agreement that fails to fetch, parse or verify is skipped — anyone can
 *  anchor a garbage URI; consumers must tolerate it. */
export async function discoverAnchoredProcessDesigns(): Promise<DiscoveredProcessDesign[]> {
    const publicClient = localPublicClient();
    const processRegistry = keyRegistryAddress();
    const anchored = await publicClient.getContractEvents({
        address: processRegistry, abi: KEY_REGISTRY_ABI,
        eventName: 'Registered', args: { kind: PROCESS_DESIGN_KIND }, fromBlock: 0n,
    });
    const out: DiscoveredProcessDesign[] = [];
    for (const ev of anchored) {
        const { key: processDesignHash, contentURI } = ev.args as { key?: `0x${string}`; contentURI?: string };
        if (!processDesignHash || !contentURI) continue;
        try {
            const processDesign = anchorProcessDesign(await fetchPinnedJson(contentURI), processDesignHash);
            if (!processDesign || processDesign.agreements.length === 0) continue;
            const hydrated = await hydrateFromChain(processDesign);
            if (!hydrated) continue;
            out.push({
                slug: deriveProcessDesignSlug(processDesignHash), processDesignHash,
                agreements: processDesign.agreements.map((entry) => ({
                    id: entry.id, agreementHash: entry.agreementHash, clauses: agreementClauses(hydrated, entry),
                    follows: processDesignFollows(entry),
                })),
                hydrated,
                name: processDesign.name,
                summary: processDesign.summary ?? processDesign.description,
            });
        } catch {
            continue; // unresolvable / non-JSON process design — not discoverable
        }
    }
    return out;
}

/** The token an anchored process design's designer pins (its process-design-scoped
 *  utility-token term, read by the clause's declared field); undefined for a
 *  design open to any token. A shape finder for a scenario that trades in the
 *  devnet's own token keeps to the open designs. Callers prime the clause specs first (`primeRegisteredClauseSpecs`). */
export function designerPinnedToken(a: DiscoveredProcessDesign): Hex | undefined {
    return readUtilityTokenPin(a.hydrated.processDesign.processDesignClauses ?? {}, specSource()) as Hex | undefined;
}

/** The pinned BYTES behind a registration's content URI: Kubo's `cat` for an
 *  `ipfs://` locator (the gateway when the API refuses), the URL otherwise.
 *  The cache parses them and checks the spec, without its `block`, against
 *  the key. */
async function fetchPinnedBytes(uri: string): Promise<Uint8Array> {
    if (uri.startsWith('ipfs://')) {
        const res = await ipfsCat(uri.slice('ipfs://'.length)).catch(() => null);
        if (res?.ok) return new Uint8Array(await res.arrayBuffer());
    }
    // A public gateway rate-limits a burst (429) and stalls (5xx): back off and
    // read again, then the fallback gateway the same way. The bytes are the
    // bytes whichever gateway serves them; the caller keys them.
    const gateways = [IPFS_GATEWAY_URL, process.env.NEXT_PUBLIC_IPFS_FALLBACK_GATEWAY_URL]
        .filter((g): g is string => !!g);
    let last = 'no gateway configured';
    for (const gateway of gateways) {
        for (let attempt = 0; attempt < 5; attempt++) {
            const res = await fetch(uri.startsWith('ipfs://') ? `${gateway}/ipfs/${uri.slice('ipfs://'.length)}` : uri).catch(() => null);
            if (res?.ok) return new Uint8Array(await res.arrayBuffer());
            last = `${gateway}: ${res ? res.status : 'unreachable'}`;
            if (res && res.status !== 429 && res.status < 500) break; // a definite answer: not here
            await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
        }
    }
    throw new Error(`${uri}: ${last}`);
}

/**
 * Prime the spec cache from the CHAIN: read every `Registered` event of
 * the list of keys (clause kind), fetch each registration's pinned bytes, and load them
 * under their key (the cache verifies `computeClauseKey(spec) == key`). A
 * registration whose bytes fail to fetch, hash or parse is skipped — anyone
 * can register a garbage URI. Re-callable: a re-call picks up registrations
 * made since (loads are idempotent). After it, `keyOf(name)` locates a clause
 * by the name its spec carries. Returns the registrations read.
 */
export async function primeRegisteredClauseSpecs(): Promise<{ clauseKey: Hex; contentURI: string; registeredBy: `0x${string}` }[]> {
    const registry = keyRegistryAddress();
    const events = await scanContractEvents(localPublicClient() as PublicClient, {
        address: registry, abi: KEY_REGISTRY_ABI, eventName: 'Registered', args: { kind: CLAUSE_KIND },
    });
    setClauseSpecFetcher(fetchPinnedBytes);
    const rows: { clauseKey: Hex; contentURI: string; registeredBy: `0x${string}` }[] = [];
    for (const ev of events) {
        const { key: clauseKey, contentURI, registeredBy } = ev.args as { key?: Hex; contentURI?: string; registeredBy?: `0x${string}` };
        if (!clauseKey || !contentURI || !registeredBy) continue;
        rows.push({ clauseKey, contentURI, registeredBy });
        await loadClauseSpec(clauseKey, contentURI).catch(() => undefined);
    }
    return rows;
}

/** A process-log LADDER's stage labels, read from the clause's chain-anchored
 *  spec (primed by `primeRegisteredClauseSpecs`): the enum ladder's values via
 *  its valueLabels — the labels the capability rail renders. Walk a ladder by
 *  asserting them in order. */
export function ladderLabelsOf(clauseKey: Hex): string[] {
    const ladder = clauseLadderField(clauseKey);
    if (!ladder) throw new Error(`${clauseKey} declares no enum ladder (or its spec is not primed)`);
    return ladder.values.map((v) => labelEnumValue(ladder, v));
}

/** Assert the order the buyer signed and relayed to `seller`, read from the
 *  relayed bytes themselves rather than the checkout screen. Every order goes
 *  sealed, so each sealed order on the bus is opened with the sealing keys
 *  this browser keeps (`publishSealingKeys` made the seller's here): exactly
 *  one of them opens to an order naming this buyer and seller, its
 *  `commitment.payment` is `payment` to the wei, and its buyer signature
 *  recovers to the buyer under this chain's FigaroCore domain. An e2e session
 *  relays over the mock coordination channel (`lib/data/handoff/channel.ts`), which
 *  persists each message under `lib/data/handoff/mockChannel.ts`'s
 *  MOCK_STORAGE_KEY in the page origin's localStorage. The kept keys are
 *  found by their shape, a public and a private half, so the reader names no
 *  storage key of the app's. */
export async function expectRelayedOrder(
    page: Page,
    order: { buyer: Hex; seller: Hex; payment: bigint },
): Promise<void> {
    const raw = await page.evaluate((key) => window.localStorage.getItem(key), MOCK_BUS_STORAGE_KEY);
    const keptKeys = (await keptKeyPairs(page)).map((pair) => pair.privateKeyHex);
    expect(keptKeys.length, 'this browser keeps a sealing key to open the relayed orders with').toBeGreaterThan(0);
    const core = readLocalDeploymentConfig().figaroCore;
    expect(core, 'the deployment names FigaroCore').toBeTruthy();
    const messages = (raw ? JSON.parse(raw) : []) as Array<{ type?: string; recipientIdentity?: string }>;
    expect(messages.some((m) => m.type === 'COMMITMENT_PAYLOAD'), 'no order crossed the bus unsealed').toBe(false);
    const relayed: CommitmentPayload[] = [];
    const toSeller = messages.filter((x) => x.type === 'SEALED_COMMITMENT_PAYLOAD'
        && x.recipientIdentity === order.seller.toLowerCase());
    for (const m of toSeller) {
        for (const privateKeyHex of keptKeys) {
            // openSealedOrder checks the message's shape and takes only the
            // sealed fields; the bus's own fields beside them are not read.
            const opened = await openSealedOrder({
                message: m as unknown as SealedCommitmentPayloadMessage,
                recipientAddress: order.seller,
                recipientPrivateKeyHex: privateKeyHex,
                deployment: { chainId: LOCAL_ANVIL.id, contract: core as Hex },
            }).catch(() => null);
            if (opened) { relayed.push(opened.order); break; }
        }
    }
    const named = relayed.filter((p) => p.commitment.buyer.toLowerCase() === order.buyer.toLowerCase()
        && p.commitment.seller.toLowerCase() === order.seller.toLowerCase());
    expect(named, `exactly one order from ${order.buyer} to ${order.seller} was relayed, sealed to the seller`).toHaveLength(1);
    const [{ commitment, buyerSig }] = named;
    expect(commitment.payment, 'the relayed order carries the payment the buyer signed').toBe(order.payment);
    expect(buyerSig, 'the relayed order carries the buyer signature').toBeTruthy();
    expect(
        await verifyCommitmentSignature(commitment, buyerSig!, order.buyer, { chainId: LOCAL_ANVIL.id, core: core! }),
        'the buyer signature recovers to the buyer over exactly this commitment',
    ).toBe(true);
}

/** The type of each message the mock coordination bus carried in this
 *  page's origin: the bus persists every message it carries in localStorage
 *  (`lib/data/handoff/mockChannel.ts`), so this reads what crossed it, out of
 *  band from the page that sent it. */
export async function mockBusMessageTypes(page: Page): Promise<Array<string | undefined>> {
    const stored = await page.evaluate((key) => window.localStorage.getItem(key), MOCK_BUS_STORAGE_KEY);
    return (JSON.parse(stored ?? '[]') as Array<{ type?: string }>).map((m) => m.type);
}

/** True when the e2e build runs its devnet sessions over a real XMTP broker
 *  in place of the mock bus (`lib/data/handoff/channel.ts`); the build and
 *  this process read the same frontend/.env.local. */
export const E2E_HANDOFF_OVER_XMTP = process.env.NEXT_PUBLIC_E2E_HANDOFF_CHANNEL === 'xmtp';

/** The inbox id the local XMTP broker holds for `address`, read out of band
 *  from the node named by NEXT_PUBLIC_XMTP_API_URL, or undefined while it
 *  holds none. The node takes gRPC or gRPC-Web and refuses Connect, so the
 *  unary call `ReplicationApi/GetInboxIds` goes as one gRPC-Web POST, framed
 *  and decoded in `./xmtpGrpcWeb.ts`. A grpc-status other than 0 throws. */
export async function xmtpInboxOnLocalBroker(address: string): Promise<string | undefined> {
    const node = process.env.NEXT_PUBLIC_XMTP_API_URL;
    if (!node) throw new Error('NEXT_PUBLIC_XMTP_API_URL names no local XMTP node');
    const res = await fetch(`${node.replace(/\/$/, '')}/xmtp.xmtpv4.message_api.ReplicationApi/GetInboxIds`, {
        method: 'POST',
        headers: { 'content-type': 'application/grpc-web+proto', 'x-grpc-web': '1' },
        body: grpcWebFrame(encodeGetInboxIdsRequest(address.toLowerCase())),
    });
    if (!res.ok) throw new Error(`GetInboxIds answered ${res.status}: ${await res.text()}`);
    const message = grpcWebUnaryMessage(new Uint8Array(await res.arrayBuffer()), res.headers);
    return decodeGetInboxIdsResponse(message)
        .find((r) => r.identifier.toLowerCase() === address.toLowerCase())?.inboxId || undefined;
}

/** Resolve an `ipfs://` URI to a Kubo-gateway URL. */
export function resolveIpfsURI(uri: string): string {
    return uri.startsWith('ipfs://')
        ? `${IPFS_GATEWAY_URL}/ipfs/${uri.slice('ipfs://'.length)}`
        : uri;
}

/** The JSON document pinned at `uri`, read once through the gateway; a read that fails, or bytes that are not JSON, throw. */
export async function fetchPinnedJson<Doc = unknown>(uri: string): Promise<Doc> {
    return await (await fetch(resolveIpfsURI(uri))).json() as Doc;
}








// ── The DELIVERY scenario process design (shared by local-commerce + buyer-assigned) ─
// One composition, one content-addressed identity: the seller-assigned and
// buyer-assigned runtimes are the SAME process design adopted differently (a binding
// WITH a courier designation vs one WITHOUT — coordination is an adoption
// property, not stored composition, post the figaro-coordination retirement).

/** The delivery composition's clauses by the names their specs carry —
 *  resolved to keys through `deliveryClauseKeys`, never used as identities. */
const DELIVERY_CLAUSE_NAMES = {
    merchant: 'figaro-merchant-process',
    courier: 'figaro-courier-process',
    modalities: 'figaro-modalities',
    handoff: 'figaro-handoff',
    geo: 'figaro-geolocation',
    proximity: 'figaro-proximity-policy',
} as const;

/** The delivery composition's clause KEYS, located by name over the specs
 *  `primeRegisteredClauseSpecs` loaded (call it first). */
export function deliveryClauseKeys(): Record<keyof typeof DELIVERY_CLAUSE_NAMES, Hex> {
    return Object.fromEntries(
        Object.entries(DELIVERY_CLAUSE_NAMES).map(([role, name]) => [role, keyOf(name)]),
    ) as Record<keyof typeof DELIVERY_CLAUSE_NAMES, Hex>;
}

/** The property-transfer clause's key, located by the name its spec carries over the specs
 *  `primeRegisteredClauseSpecs` loaded (call it first). */
export const propertyTransferClauseKey = (): Hex => keyOf('figaro-property-transfer');

/** The two process designs `frontend/scripts/populate-test-data.mjs` seeds, recognized
 *  by SHAPE among the anchored ones — never by slug, name or registration order
 *  (the deploy anchors the reference process designs before the seeds):
 *  - `blank` — the one-order composition with the fewest clauses: nothing beyond
 *    what every agreement folds (the earliest such, on a tie);
 *  - `chain` — three orders, a sub-order carrying the courier process clause. */
export async function discoverSeedProcessDesigns(): Promise<{
    anchored: DiscoveredProcessDesign[]; blank?: DiscoveredProcessDesign; chain?: DiscoveredProcessDesign;
}> {
    await primeRegisteredClauseSpecs();
    const { courier } = deliveryClauseKeys();
    const anchored = await discoverAnchoredProcessDesigns();
    const clauseCount = (a: DiscoveredProcessDesign) => Object.keys(a.agreements[0].clauses ?? {}).length;
    const blank = anchored
        .filter((a) => a.agreements.length === 1)
        .reduce<DiscoveredProcessDesign | undefined>((min, a) => (!min || clauseCount(a) < clauseCount(min) ? a : min), undefined);
    const chain = anchored.find(
        (a) => a.agreements.length === 3
            && a.agreements.some((o) => Object.keys(o.clauses ?? {}).includes(courier)),
    );
    return { anchored, blank, chain };
}

/** The Playwright-pinned device location the geolocation clause's device
 *  affordance reads at authoring time, and the typed destination cell. */
export const DELIVERY_DEVICE = { lat: 37.7749, lon: -122.4194, destination: '9q8yyk' } as const;

/** The page's browser allows reading its location, and stands at the delivery device's coordinates, or at `device`'s. */
export async function standAtDeliveryDevice(page: Page, device: { lat: number; lon: number } = DELIVERY_DEVICE): Promise<void> {
    await page.context().grantPermissions(['geolocation']);
    await page.context().setGeolocation({ latitude: device.lat, longitude: device.lon });
}

/** On the open checkout, the control of the clause `clauseKey`'s field `fieldPath`, suffix-matched: the testid
 *  is `checkout-field-<orderId>-<clauseKey>-<field>[-<option>]` and the
 *  process-design-local order id varies per process design. Strict: an act on it
 *  fails when two orders hold the field. */
export const soleCheckoutField = (page: Page, clauseKey: Hex, fieldPath: string): Locator =>
    page.locator(`[data-testid^="checkout-field-"][data-testid$="-${clauseKey}-${fieldPath}"]`);

/** `soleCheckoutField`'s control, the first order's where several orders hold the field. */
export function checkoutField(page: Page, clauseKey: Hex, fieldPath: string) {
    return soleCheckoutField(page, clauseKey, fieldPath).first();
}

/** Apply an action to EVERY order's control for a clause-field: several
 *  orders of one process design compose the same clause. `count` is how many
 *  orders compose it, where the spec knows: that many controls are awaited. */
export async function forEachCheckoutField(
    page: Page,
    clauseKey: Hex,
    fieldPath: string,
    action: (control: Locator) => Promise<void>,
    count?: number,
): Promise<void> {
    const controls = soleCheckoutField(page, clauseKey, fieldPath);
    if (count !== undefined) await expect(controls, `one control for ${clauseKey}.${fieldPath} per order that composes it`).toHaveCount(count, { timeout: 30000 });
    const n = await controls.count();
    expect(n, `at least one checkout control for ${clauseKey}.${fieldPath}`).toBeGreaterThan(0);
    for (let i = 0; i < n; i++) await action(controls.nth(i));
}

/** The checkout values of one aerial-survey order: the flight line, the
 *  window and the surveyor's credential as given, the route, and data terms
 *  that permit the buyer's disclosure. */
export function aerialSurveyFills(window: { windowStart: string; windowEnd: string }, credential: Record<string, unknown>) {
    return {
        [keyOf('figaro-commerce')]: {
            lineItems: [{ itemId: 'survey-flight', name: 'Aerial survey flight', quantity: 1, unitPrice: parseEther('1').toString() }],
        },
        [keyOf('figaro-schedule')]: window,
        [keyOf('figaro-geolocation')]: { geocodeStandard: 'geohash', origin: '9q8yyk', destination: '9q8yys' },
        [keyOf('figaro-credential')]: credential,
        [keyOf('figaro-data-terms')]: { buyerDisclosure: 'permit' },
    };
}

/** Fill the delivery process design's GENERAL-clause transaction particulars on the
 *  buyer's checkout view. Design time is STRUCTURAL:
 *  process designs arrive value-free by construction; the buyer authors the
 *  modality request, the hand-off mode, the proximity band, and the
 *  geolocation endpoints HERE. Call after `checkout-view` renders, before
 *  placing the order. */
export async function fillDeliveryCheckout(page: Page): Promise<void> {
    await primeRegisteredClauseSpecs();
    const DELIVERY_CLAUSES = deliveryClauseKeys();
    await checkoutField(page, DELIVERY_CLAUSES.modalities, 'modality-delivery').check();
    await checkoutField(page, DELIVERY_CLAUSES.handoff, 'handoff-face-to-face').check();
    await checkoutField(page, DELIVERY_CLAUSES.proximity, 'bands-zone-wifi').check();
    // geocodeStandard is its own control, an enum choice with no choice
    // made: left untouched the build commits the spec default ("geohash"),
    // and the endpoints below fill as geohash text.
    // The format-keyed device-capture control retired with the standards
    // generalization; its successor is standard-gated (punch-listed).
    await checkoutField(page, DELIVERY_CLAUSES.geo, 'origin')
        .fill(encodeGeohash(DELIVERY_DEVICE.lat, DELIVERY_DEVICE.lon, 6));
    await checkoutField(page, DELIVERY_CLAUSES.geo, 'destination').fill(DELIVERY_DEVICE.destination);
}

/** Fill the point-of-sale reference's particulars on the buyer's checkout
 *  view: the modality the buyer takes the goods by, and one place for both
 *  geolocation endpoints (the counter). */
export async function fillPosCheckout(page: Page, modality: 'consume-onsite' | 'pickup'): Promise<void> {
    await primeRegisteredClauseSpecs();
    await checkoutField(page, keyOf('figaro-modalities'), `modality-${modality}`).check();
    await checkoutField(page, keyOf('figaro-geolocation'), 'origin').fill(DELIVERY_DEVICE.destination);
    await checkoutField(page, keyOf('figaro-geolocation'), 'destination').fill(DELIVERY_DEVICE.destination);
}

/** The freelancer-value-chain reference (`process-designs/freelancer-value-chain.json`),
 *  found by SHAPE over the anchored process designs: exactly three orders, every
 *  one composing the content hand-off. Returns its slug. */
export async function findFreelancerChainProcessDesign(): Promise<string> {
    await primeRegisteredClauseSpecs();
    const content = keyOf('figaro-content-handoff');
    const t = (await discoverAnchoredProcessDesigns()).find((a) =>
        a.agreements.length === 3
        && a.agreements.every((o) => content in (o.clauses ?? {})));
    expect(t, 'the freelancer-value-chain reference is anchored (process-designs/ — run populate-test-data)').toBeTruthy();
    return t!.slug;
}

/** The checkout particulars every order of the freelancer value chain takes:
 *  the encrypted transfer and the jurisdiction geohashes on EVERY
 *  deliverable. Call after `checkout-view` renders, before placing the order. */
export async function fillFreelancerChainCheckout(page: Page): Promise<void> {
    await primeRegisteredClauseSpecs();
    await forEachCheckoutField(page, keyOf('figaro-content-handoff'), 'contentHandoff-encrypted-transfer', (c) => c.check());
    await forEachCheckoutField(page, keyOf('figaro-geolocation'), 'origin', (c) => c.fill('9q8yyk'));
    await forEachCheckoutField(page, keyOf('figaro-geolocation'), 'destination', (c) => c.fill('u15pk4'));
}

/** The designer composes the commerce clause on each canvas order named, as
 *  it composes any clause: nothing writes it in. The order drawer must be
 *  open; with one order on the canvas the drawer is already on it and no id
 *  is passed (the per-order tab row renders only with two or more). Leaves
 *  the drawer on the registry tab of the last order named. */
export async function composeCommerceOn(page: Page, orderIds: readonly string[] = []): Promise<void> {
    await primeRegisteredClauseSpecs();
    for (const id of orderIds.length > 0 ? orderIds : [undefined]) await composeClauseOn(page, keyOf('figaro-commerce'), id);
}

/** The checkbox of the clause `clauseKey` on the open drawer's registry tab. */
export const registryClause = (page: Page, clauseKey: Hex) => page.getByTestId(`drawer-registry-clause-${clauseKey}`);

/** The registry tab's row for `clauseKey`, awaited into existence: the drawer
 *  lists a clause once its spec is read from the chain and IPFS. */
export async function drawerClause(page: Page, clauseKey: Hex, message: string) {
    const box = registryClause(page, clauseKey);
    await expect(box, message).toHaveCount(1, { timeout: 20000 });
    return box;
}

/** On the open drawer's registry tab, the designer composes the clause `clauseKey` once the drawer lists it; `surfaced` is the message of that check. */
export async function composeClause(page: Page, clauseKey: Hex, surfaced: string): Promise<void> {
    await (await drawerClause(page, clauseKey, surfaced)).check();
}

/** The designer composes the clause `clauseKey` on the order `orderId` (or the one the open drawer is on), from its registry tab. */
export async function composeClauseOn(page: Page, clauseKey: Hex, orderId?: string, surfaced = `the drawer surfaces ${clauseKey}`): Promise<void> {
    await openOrderRegistry(page, orderId);
    await composeClause(page, clauseKey, surfaced);
}

/** On the open drawer's registry tab, the checkbox of the clause `clauseKey` nested under the field `host` of the clause that declares it. */
export const nestedRegistryClause = (page: Page, host: string, clauseKey: Hex): Locator =>
    page.getByTestId(`drawer-nested-${host}-${clauseKey}`).getByTestId(`drawer-registry-clause-${clauseKey}`);

/** On the canvas or the review screen, the checkbox of the clause `clauseKey` that the whole process design composes once. */
export const processDesignClause = (page: Page | Locator, clauseKey: Hex): Locator => page.getByTestId(`process-design-clauses-clause-${clauseKey}`);

/** The designer composes the clause `clauseKey` once for the whole process design, on the canvas's own panel. */
export async function composeProcessDesignClause(page: Page, clauseKey: Hex): Promise<void> {
    await expect(processDesignClause(page, clauseKey), `the process-design-clauses panel surfaces ${clauseKey}`).toHaveCount(1, { timeout: 20000 });
    await processDesignClause(page, clauseKey).check();
}

/** No order on the canvas or the review screen reads as having no terms. */
export const expectNoEmptyNodes = (page: Page, message: string): Promise<void> =>
    expect(page.locator('[data-testid^="node-clauses-empty-"]'), message).toHaveCount(0, { timeout: 30000 });

/** The registered clause that declares a presentation request and a presentation stage: its key, and the names of its
 *  fields. Located by the name its spec carries, then checked by its declared formats: the test fails, never skips,
 *  when no registered clause declares them. Callers prime the clause specs first (`primeRegisteredClauseSpecs`). */
export function credentialProofClause() {
    const key = keyOf('figaro-credential-proof');
    const spec = specSource().get(key) as ClauseSpec | undefined;
    const fields = spec ? presentationFieldsOf(spec) : null;
    expect(fields, 'a registered clause declares a presentation request and a presentation stage').toBeTruthy();
    return { key, ...fields! };
}

/** The open order drawer shows the registry's clauses: of the order `orderId`
 *  when one is named (its tab in the drawer), else of the order it is on. */
export async function openOrderRegistry(page: Page, orderId?: string): Promise<void> {
    await openDrawerTab(page, 'registry', orderId);
}

/** The open order drawer shows the registered agreements: of the order `orderId`
 *  when one is named (its tab in the drawer), else of the order it is on. */
export async function openOrderAgreements(page: Page, orderId?: string): Promise<void> {
    await openDrawerTab(page, 'agreements', orderId);
}

async function openDrawerTab(page: Page, tab: 'registry' | 'agreements', orderId?: string): Promise<void> {
    if (orderId !== undefined) await page.getByTestId(`drawer-node-tab-${orderId}`).click();
    await page.getByTestId(`drawer-tab-${tab}`).click();
    await page.getByTestId(`drawer-section-${tab}`).waitFor({ state: 'visible', timeout: 5000 });
}

/** The orders on the designer's canvas: their nodes, their ids, and the acts that open and draw them. */
export function canvasOrders(page: Page) {
    const nodes = page.locator('[data-testid^="order-node-"]:not([data-testid$="-delete"])');
    const ids = () => nodes.evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')!.replace('order-node-', '')));
    return {
        nodes,
        ids,
        /** The canvas holds one order, the root: its id. */
        async soleRootId(): Promise<string> {
            await expect(nodes).toHaveCount(1, { timeout: 10000 });
            return (await ids())[0];
        },
        /** Opens the drawer on the order `orderId`. */
        async open(orderId: string): Promise<void> {
            await page.locator(`[data-order-id="${orderId}"]`).first().click();
            await page.getByTestId('agreement-drawer').waitFor({ state: 'visible', timeout: 10000 });
        },
        /** Opens the drawer on the first order, the root. */
        async openRoot(): Promise<void> {
            await nodes.first().waitFor({ state: 'visible', timeout: 10000 });
            await nodes.first().click();
            await page.getByTestId('agreement-drawer').waitFor({ state: 'visible', timeout: 10000 });
        },
        /** Draws an order under `parentId`, and returns the id the canvas gave it. */
        async addUnder(parentId: string): Promise<string> {
            const before = await ids();
            await page.getByTestId(`btn-add-suborder-${parentId}`).click();
            await expect(nodes).toHaveCount(before.length + 1, { timeout: 10000 });
            return (await ids()).find((id) => !before.includes(id))!;
        },
    };
}

/**
 * A new design of two orders, on a fresh canvas: the root and one order drawn
 * under it, each composing the commerce clause. Leaves the drawer on the
 * drawn order's registry tab.
 */
export async function drawTwoOrderDesign(page: Page): Promise<{ rootId: string; subId: string }> {
    await openFreshDesigner(page);
    const canvas = canvasOrders(page);
    const rootId = await canvas.soleRootId();
    await canvas.openRoot();
    const subId = await canvas.addUnder(rootId);
    await composeCommerceOn(page, [rootId, subId]);
    await openOrderRegistry(page, subId);
    return { rootId, subId };
}

/** Wait for ClientInit's devnet auto-connect (the "Connect Wallet" button goes). */
export async function waitForConnected(page: Page): Promise<void> {
    await page.waitForFunction(
        () => !Array.from(document.querySelectorAll('button')).some((b) => b.textContent?.trim() === 'Connect Wallet'),
        null,
        { timeout: 30000 },
    );
}

/**
 * Open the designer on a new design, with no stored work: the new design's
 * autosave and the named drafts' index cleared before the page loads (the
 * store's own keys, `syntheticDesignStore`), then the canvas toolbar and its
 * saved hint waited for.
 */
export async function openFreshDesigner(page: Page): Promise<void> {
    await page.addInitScript((keys: string[]) => {
        try {
            for (const key of keys) window.localStorage.removeItem(key);
        } catch { /* noop */ }
    }, [NEW_DESIGN_AUTOSAVE_KEY, DRAFT_INDEX_KEY]);
    await openNewDesign(page);
}

/** The designer's page for a new design, asked to start fresh. */
export const NEW_DESIGN_PATH = '/processes/designer/new?fresh=1&e2e=devnet';

/** The designer's hub: the wallet's drafts, its published designs and its registered agreements. */
export const DESIGNER_HUB_PATH = '/processes/designer?e2e=devnet';

/** The designer's canvas is up: its toolbar, and the hint that it saved. */
export async function waitForDesignerCanvas(page: Page): Promise<void> {
    await page.getByTestId('designer-canvas-toolbar').waitFor({ timeout: 30000 });
    await page.getByTestId('designer-saved-hint').waitFor({ timeout: 15000 });
}

/**
 * Open the designer on a new design and wait for its canvas, as `wallet` when
 * one is named. Stored work is left as it is: a test of a reload or of Back
 * keeps its drafts (`openFreshDesigner` clears them on every navigation).
 */
export async function openNewDesign(page: Page, wallet?: string): Promise<void> {
    await (wallet === undefined ? page.goto(NEW_DESIGN_PATH, { waitUntil: 'domcontentloaded' }) : gotoAsWallet(page, wallet, NEW_DESIGN_PATH));
    await waitForDesignerCanvas(page);
}

/** The open Review screen says the composition is anchored already, and its publish is closed. Returns the slug it names. */
export async function expectAlreadyAnchored(page: Page): Promise<string> {
    const anchored = page.getByTestId('review-already-anchored');
    await expect(anchored, 'the Review screen says the composition is anchored').toBeVisible({ timeout: 30000 });
    await expect(page.getByTestId('review-confirm-publish'), 'publish is closed for an anchored composition').toBeDisabled();
    const slug = (await anchored.locator('a').textContent())?.trim() ?? '';
    expect(slug, 'the notice names the anchored content slug').toMatch(/^process-design-/);
    return slug;
}

/**
 * PUBLISH OR ADOPT the reviewed composition and return its content slug. Opens
 * the Review screen for the draft `handle` with the publish intent and reads the
 * composition it would anchor from `designer-process-design-hash`'s title. The
 * chain fact — the list of keys' `bindings(kind, key)`, read out-of-band — decides the
 * branch: unbound, the publish anchors it and the receipt names the slug; bound
 * (first-write-wins), the Review screen reads that binding at the edge, closes
 * publish, and its `review-already-anchored` notice names the anchored slug,
 * which the caller ADOPTS. Either way the slug is the network's answer, never
 * derived locally. `onPublishScreen` runs on the publish screen before either
 * branch — a caller's assertion on what is about to be anchored. The caller's
 * page must be on the devnet wallet.
 */
export async function publishOrAdoptReviewed(
    page: Page,
    handle: string,
    onPublishScreen?: () => Promise<void>,
): Promise<string> {
    await page.goto(`/processes/designer/view?slug=${handle}&intent=publish&e2e=devnet`, { waitUntil: 'domcontentloaded' });
    const confirmBtn = page.getByTestId('review-confirm-publish');
    await confirmBtn.waitFor({ state: 'visible', timeout: 30000 });
    await waitForConnected(page);
    await onPublishScreen?.();
    const reviewedHash = await reviewedProcessDesignHash(page);
    const { registeredAt } = await readKeyBinding(PROCESS_DESIGN_KIND, reviewedHash);
    if (registeredAt > 0n) {
        return expectAlreadyAnchored(page);
    }
    // Enabled = wallet ready AND the clause-spec cache warmed (the button
    // gates on the clause specs having loaded).
    await expect(confirmBtn).toBeEnabled({ timeout: 30000 });
    await confirmBtn.click();
    await expect(page.getByTestId('process-design-publish-receipt')).toBeVisible({ timeout: 60000 });
    const slug = (await page.getByTestId('receipt-slug').textContent())?.trim() ?? '';
    expect(slug, 'publish receipt shows the content slug').toMatch(/^process-design-/);
    return slug;
}

/**
 * Hold the page's Kubo API requests until `release()` — the agreement pin a
 * Send makes before it hands the signed order to the channel. On the devnet the
 * channel answers at once, so the wait a user sees on a public network never
 * shows; holding the real request (nothing is faked: it continues untouched)
 * keeps the Send in flight long enough to assert what the page shows meanwhile.
 */
export async function holdIpfsApi(page: Page): Promise<{ release: () => void }> {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => { open = resolve; });
    // Released, the route stays as a pass-through: an unroute while a held
    // request is in its handler would hand that request on twice.
    await page.route('**/api/v0/**', async (route) => {
        await gate;
        await route.continue();
    });
    return { release: () => open() };
}

/**
 * The contract an order's commit went through. The site sends `commit` or
 * `swapAndCommit` beside the order fee in one Multicall3 `aggregate3Value`
 * (docs/DESIGN_DECISIONS.md § 62): the transaction goes to Multicall3, and the
 * one call in it that carries calldata is the commit. The fee's transfers carry
 * none.
 */
export async function committedThrough(client: PublicClient, hash: Hex): Promise<string> {
    const tx = await client.getTransaction({ hash });
    expect(tx.to?.toLowerCase(), 'the commit went with the order fee, through Multicall3').toBe(MULTICALL3_ADDRESS.toLowerCase());
    const { args } = decodeFunctionData({ abi: MULTICALL3_ABI, data: tx.input });
    const calls = (args[0] as readonly { target: string; callData: Hex }[]).filter((c) => c.callData !== '0x');
    expect(calls, 'one call in the bundle commits').toHaveLength(1);
    return calls[0].target.toLowerCase();
}

/**
 * Hold an order fee's shares to the chain's own ETH balances: in the block of
 * the transaction that paid them, each recipient's balance rose by exactly
 * the shares paid to it. A recipient paid more than one share, as the DAO is
 * when it is paid the designer's for want of a designer, rose by their sum.
 * The transaction must be alone in its block, so nothing else moved a
 * balance there; the account that sent it also paid its value and its gas,
 * which are counted back.
 */
export async function expectOrderFeeSharesReceived(
    client: PublicClient,
    hash: Hex,
    shares: readonly { role: string; to: string; value: bigint }[],
): Promise<void> {
    const [tx, receipt] = await Promise.all([client.getTransaction({ hash }), client.getTransactionReceipt({ hash })]);
    const blockNumber = receipt.blockNumber;
    expect((await client.getBlock({ blockNumber })).transactions, 'the transaction that paid the order fee is alone in its block').toEqual([hash]);
    const due = new Map<string, { roles: string[]; value: bigint }>();
    for (const share of shares) {
        const entry = due.get(share.to.toLowerCase()) ?? { roles: [], value: 0n };
        due.set(share.to.toLowerCase(), { roles: [...entry.roles, share.role], value: entry.value + share.value });
    }
    for (const [to, { roles, value }] of due) {
        const [before, after] = await Promise.all([blockNumber - 1n, blockNumber].map((at) => client.getBalance({ address: to as Hex, blockNumber: at })));
        const spent = to === receipt.from.toLowerCase() ? tx.value + receipt.gasUsed * receipt.effectiveGasPrice : 0n;
        expect(after - before + spent, `${to} received exactly the ${roles.join(' and ')} share of the order fee in the transaction that paid it`).toBe(value);
    }
}

/**
 * Hold the page's first wallet send of a transaction to `to` (directly, or
 * inside the order fee's Multicall3 bundle) until `whileHeld` has run its
 * check, then let it go on untouched. On the devnet the injected
 * wallet answers at once, so what a page shows while a real wallet asks
 * (the gas cost of a call that exists only once an earlier step has run)
 * never stays on screen; holding the real request (nothing is faked: it is
 * sent as asked once released) keeps it there long enough to assert.
 *
 * The hold wraps the injected wallet's `request` from an init script, so it
 * catches a send whether the wallet forwards it to the node or signs it with
 * a local key. Installed before the navigation that loads the act's page;
 * once released, no later page of the tab holds a send.
 */
export async function holdWalletSend(page: Page, to: Hex): Promise<{ whileHeld: (check: () => Promise<void>) => Promise<void> }> {
    await page.addInitScript(({ target, multicall3 }: { target: string; multicall3: string }) => {
        type Provider = { request: (args: { method: string; params?: unknown[] }) => Promise<unknown>; __figaroHeld?: true };
        const w = window as unknown as {
            ethereum?: Provider;
            __FIGARO_SEND_HELD__?: boolean;
            __FIGARO_RELEASE_SEND__?: () => void;
        };
        const releasedKey = `figaro-e2e-send-released:${target}`;
        let release: (() => void) | null = null;
        w.__FIGARO_RELEASE_SEND__ = () => {
            sessionStorage.setItem(releasedKey, '1');
            release?.();
        };
        const wrap = (provider: Provider) => {
            if (provider.__figaroHeld) return;
            provider.__figaroHeld = true;
            const original = provider.request.bind(provider);
            provider.request = async (args) => {
                const tx = args.method === 'eth_sendTransaction' ? (args.params?.[0] as { to?: string; data?: string } | undefined) : undefined;
                // A commit goes inside the order fee's Multicall3 bundle, which carries its target in its calldata.
                const reaches = tx && (String(tx.to).toLowerCase() === target
                    || (String(tx.to).toLowerCase() === multicall3 && String(tx.data ?? '').toLowerCase().includes(target.slice(2))));
                if (reaches && sessionStorage.getItem(releasedKey) !== '1') {
                    await new Promise<void>((resolve) => {
                        release = resolve;
                        w.__FIGARO_SEND_HELD__ = true;
                    });
                }
                return original(args);
            };
        };
        if (w.ethereum) {
            wrap(w.ethereum);
            return;
        }
        // The wallet's own init script has not run yet: wrap it as it is set.
        let installed: Provider | undefined;
        Object.defineProperty(window, 'ethereum', {
            configurable: true,
            get: () => installed,
            set: (provider: Provider) => {
                installed = provider;
                wrap(provider);
            },
        });
    }, { target: to.toLowerCase(), multicall3: MULTICALL3_ADDRESS.toLowerCase() });
    return {
        whileHeld: async (check) => {
            await page.waitForFunction(() => (window as unknown as { __FIGARO_SEND_HELD__?: boolean }).__FIGARO_SEND_HELD__ === true, null, { timeout: 120000 });
            try {
                await check();
            } finally {
                await page.evaluate(() => (window as unknown as { __FIGARO_RELEASE_SEND__: () => void }).__FIGARO_RELEASE_SEND__());
            }
        },
    };
}

/**
 * Authorize the chosen funding token when it needs it, and return only once the
 * funding panel reads `ready`. The panel's `data-authorization` is the app's own
 * derived state (reading → needed → authorizing → ready), and the action beside
 * the panel stays disabled until it is `ready`. A look for the authorize button
 * the instant the token is picked finds nothing — the allowance has not been
 * read yet — and skips an authorization the chain needs: on a fresh chain that
 * was a commit reverting `ERC20InsufficientAllowance`.
 */
export async function authorizeFundingToken(page: Page): Promise<void> {
    const panel = page.getByTestId('swap-funding-panel');
    await expect(panel, "the chosen funding token's allowance has been read")
        .toHaveAttribute('data-authorization', /^(needed|ready)$/, { timeout: 30000 });
    if ((await panel.getAttribute('data-authorization')) === 'needed') {
        await page.getByTestId('funding-authorize').click();
    }
    await expect(panel, 'the funding token is authorized before the act')
        .toHaveAttribute('data-authorization', 'ready', { timeout: 60000 });
}

/** On the open registry tab, checks the hand-off clause and, nested under it,
 *  the proximity policy (the hand-off witness). */
export async function composeHandoffProximity(page: Page): Promise<void> {
    const { handoff, proximity } = deliveryClauseKeys();
    await registryClause(page, handoff).check();
    await nestedRegistryClause(page, 'handoff', proximity).check();
}

/** The delivery process design's SHAPE — how every consumer recognizes it on-chain
 *  without a hardcoded slug: exactly two orders, the sub-order carrying the
 *  courier process clause, the hand-off clause (the QR-interaction declarer),
 *  geolocation, AND the proximity policy (the hand-off witness) — and no
 *  token pinned by its designer (`designerPinnedToken`). Internal —
 *  consumers go through `ensureDeliveryProcessDesign`. */
async function findDeliveryProcessDesign(): Promise<string | undefined> {
    await primeRegisteredClauseSpecs();
    const DELIVERY_CLAUSES = deliveryClauseKeys();
    const processDesigns = await discoverAnchoredProcessDesigns();
    return processDesigns.find(
        (t) => t.agreements.length === 2
            && designerPinnedToken(t) === undefined
            && t.agreements.some((o) => {
                const clauses = Object.keys(o.clauses ?? {});
                return clauses.includes(DELIVERY_CLAUSES.courier)
                    && clauses.includes(DELIVERY_CLAUSES.handoff)
                    && clauses.includes(DELIVERY_CLAUSES.geo)
                    && clauses.includes(DELIVERY_CLAUSES.proximity);
            }),
    )?.slug;
}

/**
 * Ensure the delivery process design is ANCHORED — discover it by shape, and when
 * absent AUTHOR it on the real designer canvas and publish (idempotent: the
 * composition is content-addressed, first-write-wins; a re-run adopts).
 * Caller must have granted geolocation permission and pinned the device
 * coordinates (`DELIVERY_DEVICE`) on the browser context. Returns the slug.
 */
export async function ensureDeliveryProcessDesign(page: Page): Promise<string> {
    return findOrAuthor(findDeliveryProcessDesign, async () => {
        const { courier, merchant, modalities, geo } = deliveryClauseKeys();
        // The courier order is DRAWN: a second co-equal node under the root
        // (never spawned by a checkbox; the drawn edge IS delivery reality).
        // It composes the courier's process ladder, the hand-off point, the
        // single-band proximity witness and the geolocation.
        const { rootId } = await drawTwoOrderDesign(page);
        await registryClause(page, courier).check();
        await composeHandoffProximity(page);
        await registryClause(page, geo).check();
        // The root order, the merchant's item: the merchant's process ladder
        // and the modalities clause. Design time is STRUCTURAL: which
        // modality, the hand-off mode, the proximity band and the geohashes
        // are transaction particulars, the buyer's at checkout
        // (`fillDeliveryCheckout`), never here.
        await openOrderRegistry(page, rootId);
        await registryClause(page, merchant).check();
        await registryClause(page, modalities).check();
        return publishOrAdoptReviewed(page, await reviewDraft(page, {
            name: 'Local commerce',
            summary: 'Merchant delivery: a merchant order plus one co-equal courier order.',
            description: 'The local-commerce runtime: the buyer orders with the delivery modality; the courier order carries the goods; each transfer is attested; one resolve pays both.',
        }));
    }, 'the published delivery process design is discoverable by shape');
}

/**
 * The slug of the design `find` recognises among the anchored ones, drawn and
 * published by `author` when the chain holds none; either way `find` then
 * reads it back. `found` is the message of that last check.
 */
export async function findOrAuthor(find: () => Promise<string | undefined>, author: () => Promise<string>, found: string): Promise<string> {
    const published = await find() ?? await author();
    const slug = await find();
    expect(slug, found).toBe(published);
    return slug!;
}

/** Names and describes the design on the canvas, opens its review and returns
 *  the draft's handle, which the review's URL carries. `beforeReview` reads
 *  the canvas once it is named, before the review opens. */
export async function reviewDraft(
    page: Page, text: { name: string; summary: string; description: string }, beforeReview?: () => Promise<void>,
): Promise<string> {
    await page.getByTestId('designer-name-input').fill(text.name);
    await page.getByTestId('designer-summary-input').fill(text.summary);
    await page.getByTestId('designer-description-input').fill(text.description);
    await beforeReview?.();
    await expect(page.getByTestId('designer-review')).toBeEnabled({ timeout: 5000 });
    await page.getByTestId('designer-review').click();
    await page.waitForURL(/\/processes\/designer\/view\/?\?slug=process-design-/, { timeout: 15000 });
    const handle = page.url().match(/[?&]slug=(process-design-[a-z0-9-]+)/)?.[1];
    expect(handle, 'review navigated to a draft handle').toBeTruthy();
    return handle!;
}

/** Saves the design on the canvas as a draft, which lands on the hub, and
 *  returns the handle the canvas gave it, read from the first row of the
 *  hub's drafts (a draft's handle is random: the hub is its only source). */
export async function saveDraft(page: Page): Promise<string> {
    await expect(page.getByTestId('designer-save')).toBeEnabled({ timeout: 5000 });
    await page.getByTestId('designer-save').click();
    // Save lands on the hub, preserving ?e2e=devnet in the query.
    await page.waitForURL(/\/processes\/designer\/?(\?|$)/, { timeout: 15000 });
    const row = page.locator('[data-testid^="draft-row-"]').first();
    await row.waitFor({ state: 'visible', timeout: 15000 });
    const slug = (await row.getAttribute('data-testid'))?.replace(/^draft-row-/, '');
    expect(slug, 'the hub lists the saved draft').toBeTruthy();
    return slug as string;
}

/** Opens the saved draft `slug` in the designer's editor and waits for its canvas. */
export async function reopenDraft(page: Page, slug: string): Promise<void> {
    await page.goto(`/processes/designer/edit?slug=${slug}&e2e=devnet`, { waitUntil: 'domcontentloaded' });
    await waitForDesignerCanvas(page);
}

/** The drafts this browser holds: the index the hub lists them by, and each saved draft by its handle. */
export async function readDrafts(page: Page) {
    return page.evaluate((indexKey) => {
        const read = <T,>(key: string, none: T): T => JSON.parse(window.localStorage.getItem(key) ?? 'null') as T ?? none;
        const saved = Object.keys(window.localStorage).filter((key) => key.startsWith(`${indexKey}:`));
        return {
            index: read<{ slug: string; name: string }[]>(indexKey, []),
            saved: Object.fromEntries(saved.map((key) => [
                key.slice(indexKey.length + 1), read<{ slug: string; name: string; orders: unknown[] } | null>(key, null)!,
            ])),
        };
    }, DRAFT_INDEX_KEY);
}

/**
 * A new design of one order, drawn on a canvas with no stored work: the root
 * composes the commerce clause, `compose` composes the rest on the open
 * registry tab, and the design is reviewed under `text`, then published or
 * adopted. Returns the slug the network answers.
 */
export async function publishSingleOrderDesign(
    page: Page, text: { name: string; summary: string; description: string }, compose: () => Promise<void>,
): Promise<string> {
    await openFreshDesigner(page);
    await canvasOrders(page).openRoot();
    await composeCommerceOn(page);
    await compose();
    return publishOrAdoptReviewed(page, await reviewDraft(page, text));
}

/** Unchecks every box `checked` still finds: a wizard walk in update mode starts from none. */
export async function uncheckAll(checked: Locator): Promise<void> {
    while ((await checked.count()) > 0) await checked.first().uncheck();
}

/** From the open wizard step on to the step `step`, by its Next button; `timeout` is how long that step's page is waited for. */
export async function wizardNext(page: Page, step: string, timeout?: number): Promise<void> {
    await page.getByRole('button', { name: /^Next/ }).click();
    await expect(page).toHaveURL(new RegExp(`/members/${step}`), { timeout });
}

/** From the wizard's catalog step, through the agents and endpoints steps, to
 *  review; `timeout` is how long the review page is waited for. */
export async function advanceToReview(page: Page, timeout = 30000): Promise<void> {
    await wizardNext(page, 'agents');
    await wizardNext(page, 'endpoints');
    await wizardNext(page, 'review', timeout);
}

/** On the wizard's review step, the member publishes its profile, and the receipt says so within `timeout`. */
export async function publishProfile(page: Page, timeout = 60000): Promise<void> {
    await page.getByTestId('review-confirm-publish').click();
    await expect(page.getByRole('heading', { name: /Registered\.|Profile updated/i })).toBeVisible({ timeout });
}

/** On the open step that binds designs, the seller checks the row of the design `slug`, which may take `patience` to show. */
export async function checkDesignRow(page: Page, slug: string, patience = 30000): Promise<void> {
    const row = page.getByTestId(`seller-process-design-row-${slug}`);
    await row.waitFor({ state: 'visible', timeout: patience });
    await row.locator('input[type="checkbox"]').first().check();
}

/** The rows of the step that binds designs whose checkbox is checked: the checkboxes. */
export const boundDesignBoxes = (page: Page): Locator =>
    page.locator('[data-testid^="seller-process-design-row-"] input[type="checkbox"]:checked');

/** On the open step that binds designs, the seller names its co-sellers for the design `slug`: under each clause key, the addresses in the order the sub-orders take them. */
export async function fillCoSellers(page: Page, slug: string, coSellers: Record<Hex, readonly Hex[]>): Promise<void> {
    const editor = page.getByTestId(`seller-process-design-co-sellers-${slug}`);
    await editor.waitFor({ state: 'visible', timeout: 30000 });
    for (const [clauseKey, addresses] of Object.entries(coSellers)) {
        for (const [i, address] of addresses.entries()) {
            // The editor opens with one address row; the next ones are added.
            if (i > 0) await editor.getByTestId(`co-seller-${clauseKey}-add`).click();
            await editor.getByTestId(`co-seller-${clauseKey}-input-${i}`).fill(address);
        }
    }
}

/** On the open catalog step, the first item's mass in grams, its volume in millilitres and its packaged sides in millimetres. */
export async function fillBoxedItem(page: Page, box: { mass: number; volume: number; length: number; width: number; height: number }): Promise<void> {
    for (const [field, value] of Object.entries(box)) await page.locator(`[id^="item-"][id$="-${field}"]`).first().fill(String(value));
}

/** `/members/manage` settled for the page's wallet: a registered one reads its dashboard, an unregistered one was sent to the Identity step. */
export async function waitForMembersReady(page: Page): Promise<void> {
    await page.waitForFunction(
        () => (document.body.textContent || '').includes('View public profile')
            || window.location.pathname.startsWith('/members/identity'),
        null, { timeout: 60_000 },
    );
}

/** The wizard writes its draft to wallet-scoped localStorage in an effect after
 *  paint; a person cannot reload faster than that, but a spec can. Wait for the
 *  draft to carry `needle` before reloading, so the reload measures persistence
 *  and not the race. */
export async function draftCarries(page: Page, needle: string): Promise<void> {
    await expect.poll(
        () => page.evaluate((n) => Object.keys(window.localStorage).some((k) => (window.localStorage.getItem(k) ?? '').includes(n)), needle),
        { timeout: 15_000, message: `the wizard draft carries ${needle}` },
    ).toBe(true);
}

/** Walk the registration wizard for a seller wallet: profile, the local token
 *  accepted as default, each process design of `slugs` bound (with a co-seller
 *  designated when `designate` is set), one catalog item, and publish. With
 *  `only`, every design an earlier run left bound is unbound first. When
 *  `product.rate` is set, the item is priced by rate per unit, with the
 *  quantity read from the declared source. `onProcesses` and `onCatalog` run
 *  on their step before it is left, for what one test fills there. */
export async function onboardSeller(page: Page, opts: {
    wallet: Hex;
    name: string;
    specialty: string;
    geohash: string;
    slugs: readonly string[];
    only?: boolean;
    product: { name: string; price: string; rate?: { unit: string; source: string } };
    designate?: { clauseKey: Hex; coSeller: Hex };
    onProcesses?: () => Promise<void> | undefined;
    onCatalog?: () => Promise<void> | undefined;
}): Promise<void> {
    const token = readLocalDeploymentConfig().tokenAddress as Hex;
    await gotoAsWallet(page, opts.wallet, '/members/identity?e2e=devnet');
    await expect(page.locator('#profile-name')).toBeVisible({ timeout: 30000 });
    await page.locator('#profile-name').fill(opts.name);
    await page.locator('#profile-specialty').fill(opts.specialty);
    await page.locator('#profile-geohash').fill(opts.geohash);
    await page.getByRole('button', { name: /\+ MOCK$/ }).click();
    // The radio of the token just accepted, named by its address.
    await page.getByRole('radio', { name: new RegExp(token, 'i') }).check();
    await wizardNext(page, 'processes');

    await sellerProcessDesignRows(page).first().waitFor({ state: 'visible', timeout: 30000 });
    if (opts.only) await uncheckAll(boundDesignBoxes(page));
    for (const slug of opts.slugs) {
        const row = page.getByTestId(`seller-process-design-row-${slug}`);
        await row.waitFor({ state: 'visible', timeout: 30000 });
        // The bind checkbox sits in the row's label, beside the slug; the
        // co-seller editor's controls below it are not in that label.
        await row.getByRole('checkbox', { name: new RegExp(slug) }).check();
    }
    if (opts.designate) await fillCoSellers(page, opts.slugs[0], { [opts.designate.clauseKey]: [opts.designate.coSeller] });
    await opts.onProcesses?.();
    await wizardNext(page, 'buyer');
    await wizardNext(page, 'catalog');

    const itemNames = page.locator('[id^="item-"][id$="-name"]');
    await expect(itemNames, 'the catalog step opens with one item row').toHaveCount(1);
    await itemNames.fill(opts.product.name);
    await page.locator('[id^="item-"][id$="-price"]').fill(opts.product.price);
    if (opts.product.rate) {
        // The wizard's pricing-policy axis writes the rate into the catalog.
        await page.locator('[data-testid^="item-"][data-testid$="-pricing-policy"]').selectOption('rate');
        await page.locator('[data-testid^="item-"][data-testid$="-rate-unit"]').fill(opts.product.rate.unit);
        await page.locator('[data-testid^="item-"][data-testid$="-rate-source"]').selectOption(opts.product.rate.source);
    }
    await opts.onCatalog?.();
    await advanceToReview(page);
    await expect(page.getByText(opts.name).first(), 'the review names the member').toBeVisible({ timeout: 30000 });
    await publishProfile(page);
}
