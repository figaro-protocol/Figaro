#!/usr/bin/env node
/**
 * populate-clauses.mjs — the ONE clause-population path for PRODUCTION / TESTNET /
 * MAINNET. Pre-populates the list of keys (clause kind) + IPFS with the protocol's clause specs.
 *
 * For each Layer-A clause spec in `clauses/*.json` (the canonical seed data,
 * the single origin pinned to IPFS and anchored on-chain):
 *   1. pin the spec's CANONICAL JSON bytes (`canonicalize`, `block` included)
 *      to IPFS (real CID), and
 *   2. `register(CLAUSE_KIND, clauseKey, contentURI)` on the list of keys, where the
 *      clause key is keccak256 of the canonical bytes of the spec without its
 *      top-level `block` (`computeClauseKey`) — so any reader fetches the
 *      document from chain state alone and checks its spec against the key.
 *
 * The reference assemblies (`process-designs/*.json`) and the SEED_CLAUSES list are
 * AUTHORED by clause name (`name` or `name@version`); every name is resolved
 * to the key of the loaded spec it names (`resolveAuthoredClauseKeys`) here,
 * at seed time, before anything is pinned — everything pinned carries keys.
 * Each authored agreement (`agreements/*.json`) is composed over the specs
 * (`composeAuthoredAgreements`, keyed); each
 * reference assembly is built over the agreements its agreements name
 * (`composeAuthoredProcessDesign`: the entry binds the named agreement's hash and carries
 * its own topology parents); every DISTINCT agreement is pinned and
 * registered once on the list of keys under the agreement kind (a key the registry already binds is
 * skipped), then the assembly is registered on the list of keys under the process design kind.
 *
 * No deploy script anchors a placeholder hash, and no clause spec ships bundled
 * in the frontend: `clauses/*.json` pinned to IPFS and anchored here is the only
 * source, so every clause is genuinely on-chain + on-IPFS — one SSoT.
 *
 * Idempotent: a clause already on the registry is skipped (first-write-wins).
 *
 * Env (from frontend/.env.local unless overridden):
 *   NEXT_PUBLIC_KEY_REGISTRY     — the list of keys' address (required)
 *   NEXT_PUBLIC_IPFS_API_URL     — Kubo API (default http://127.0.0.1:5001)
 *   RPC_URL                      — chain RPC (default http://127.0.0.1:8545)
 *   REGISTRAR_PRIVATE_KEY        — signer; defaults to anvil[0] on the devnet
 *                                  (31337), and is required on any other chain
 *   REGISTRAR_LEDGER_HD_PATH     — instead of a key: the registrar is a Ledger
 *                                  account (Ledger Live path `m/44'/60'/N'/0/0`);
 *                                  every registration is signed ON THE DEVICE via
 *                                  Foundry's `cast send --ledger`, its stake paid
 *                                  from that account (the founder's own artifacts:
 *                                  the reference clauses + assemblies the chain's
 *                                  registration plan gives no other wallet —
 *                                  RELEASE_READINESS Task 13)
 *   REGISTRAR_IMPERSONATE        — fork rehearsal only: the registrar is this
 *                                  address, impersonated on an Anvil node
 *                                  (`anvil_impersonateAccount`), so the plan
 *                                  is rehearsed under the real wallets'
 *                                  addresses without their devices; refused on
 *                                  any node that is not Anvil. It stands
 *                                  wherever REGISTRAR_LEDGER_HD_PATH does.
 *
 * VAULT-REGISTRAR MODE (docs/RELEASE_READINESS.md Task 13). This script always
 * acts FOR exactly one registrar per invocation, and registrar is a PER-WALLET
 * role — a wallet registers only what it claims ownership of. The default
 * registrar is an EOA (REGISTRAR_PRIVATE_KEY). When the registrar is a
 * multisig VAULT — the DAO's vault for the genesis seed set (the endowment
 * rule: the registrant of record is the literal registrar, the
 * `registeredBy` of the registry's `bindings(key)`) — set:
 *   REGISTRAR_VAULT    — the vault's address; it becomes msg.sender/registrar
 *                        via its approve/execute cycle, staking deposits from
 *                        its own ETH balance (fund it first). The vault is a
 *                        Safe (v1.4.1) or the devnet's mock multisig; which
 *                        one is read from the contract (`vaultInterface`).
 *                        On a Safe each signer below that is not the executor
 *                        sends `approveHash`, and the first key owner sends
 *                        `execTransaction`, which counts as its approval.
 *   VAULT_OWNER_KEYS   — comma-separated owner private keys (threshold many,
 *                        or threshold-minus-one alongside a Ledger owner)
 *   VAULT_LEDGER_HD_PATH — an owner whose key lives on a Ledger device: its
 *                        approvals are signed ON THE DEVICE through Foundry's
 *                        `cast send --ledger` (one tap per registration; the
 *                        device screen shows the vault address). The path is
 *                        the Ledger Live account path `m/44'/60'/N'/0/0`. The
 *                        script refuses a path that does not resolve to a
 *                        vault owner (a wrong N signs nothing).
 *   VAULT_IMPERSONATE_OWNER — fork rehearsal only: an owner impersonated on an
 *                        Anvil node, in place of VAULT_LEDGER_HD_PATH.
 *   VAULT_IMPERSONATE_THRESHOLD=1 — fork rehearsal only, refused on a node
 *                        that is not Anvil: the owners and the threshold are
 *                        read from the vault itself (a Safe's getOwners and
 *                        getThreshold), a key in VAULT_OWNER_KEYS that is not
 *                        an owner is left out with a line that says so, and
 *                        as many owners as the threshold still needs are
 *                        impersonated, VAULT_IMPERSONATE_OWNER first
 *                        (`ownersToImpersonate`). Unset, a key that is not an
 *                        owner is refused.
 * The vault confers no special role: any wallet — the founder's address, a
 * stranger's — is registrar of its own artifacts through the same registries.
 *
 * REFERENCE ASSEMBLIES ride the same invocation when the token is set: each
 * reference assembly's agreements register in the list of keys under the
 * agreement kind first, then the assembly under the process design kind.
 *   PROCESS_DESIGN_TOKEN_ADDRESS  — the deployment's token, filled into the
 *                                   denomination pin a written reference
 *                                   leaves unfilled (Sepolia: USDC)
 *   DEPLOYMENT_RECORD             — the deployment record's path: a written
 *                                   reference that names an address of the deployment for
 *                                   its pin (`deployTimeCurrency`, e.g. the
 *                                   florin-gated twins' `florinToken`) is
 *                                   filled with that entry's address instead
 *
 * INCREMENTAL RELEASE controls (the nudge-per-session Sepolia rollout):
 *   SEED_PROCESS_DESIGNS  — comma-separated reference process design names (the
 *                           `process-designs/<name>.json` basenames): anchor ONLY
 *                           these, and register ONLY the clauses they compose
 *                           (`processDesignComposedClauseKeys`) — a nudge is a
 *                           usable assembly plus its prerequisites, not an
 *                           alphabetical prefix of the clause set. Unset =
 *                           everything.
 *   SEED_CLAUSES          — comma-separated clause names (`name` or
 *                           `name@version`, resolved to keys over the
 *                           loaded specs): register ONLY these
 *                           (unioned with the SEED_PROCESS_DESIGNS-derived set when
 *                           both are given). The vault-registrar genesis run
 *                           names exactly the clauses the registration plan
 *                           gives the DAO's vault here.
 *   SEED_LIMIT            — cap NEW registrations this run (one shared budget:
 *                           clauses first, assemblies get the remainder; an
 *                           assembly's own agreements register with it and
 *                           are not counted apart)
 *   IPFS_PIN_SERVICE_JWT  — pin via a pinning service as well as, or in place
 *                           of, local Kubo (public seeding: the DAO's own
 *                           token, so seed specs outlive any one laptop)
 *   IPFS_PIN_SERVICE_API  — that service's endpoint, required with the token
 *   IPFS_PIN_SERVICE_INTERFACE — the interface it speaks, by its registered
 *                           role name (`lib/shared/contentPublishers.ts`);
 *                           unset, the app's default (`scripts/contentPublish.mjs`)
 *   IPFS_WARM_GATEWAY_URL — after every pin-service pin, fetch the CID once
 *                           through this public gateway so it resolves and
 *                           caches the content BEFORE a visitor asks (a fresh
 *                           pin otherwise 504s on public gateways until the
 *                           provider record propagates). Default https://ipfs.io
 *                           when a pin service is used; empty disables.
 */
import { loadAppPublishing } from './contentPublish.mjs';
import { publishBytesWith, publishTargetFromEnv } from './contentPublishTarget.ts';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    concatHex, createPublicClient, createWalletClient, defineChain, encodeFunctionData, getAddress, http, pad,
    zeroAddress, zeroHash,
} from 'viem';
import { mnemonicToAccount, privateKeyToAccount } from 'viem/accounts';
// Protocol canonicals come from the SDK (@figaro-protocol/sdk, file:../sdk — the
// compiled dist resolves from plain node ESM): the registry ABI, the clause
// key, and the canonical-JSON convention. Nothing is re-implemented here.
import {
    KEY_REGISTRY_ABI, CLAUSE_KIND, AGREEMENT_KIND, PROCESS_DESIGN_KIND, computeClauseKey, canonicalize,
    processDesignHashOf, deriveProcessDesignSlug, parseProjectionHints,
    processDesignComposedClauseKeys, resolveAuthoredClauseKeys, composeAuthoredAgreements, composeAuthoredProcessDesign,
    agreementHashOf, fillDeployTimeCurrency, deployTimeCurrencyOf,
} from '@figaro-protocol/sdk';
import { parseClauseSpec } from '@figaro-protocol/sdk/clauses';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Canonical Layer-A specs / the list of keys (clause kind) seed data — the single origin,
// pinned to IPFS and anchored on-chain. Nothing bundles a copy.
export const CLAUSES_DIR = path.resolve(__dirname, '../../clauses');
/** The authored agreements (`agreements/*.json`, clause names with the
 *  designer's fills) the reference assemblies' agreements name. */
export const AGREEMENTS_DIR = path.resolve(__dirname, '../../agreements');

/** The reference assemblies — the user-onboarding set, `clauses/`' sibling:
 *  authored assemblies whose agreements' agreements register on
 *  the list of keys (agreement kind) and whose assemblies anchor on the list of keys under the process design kind at
 *  populate time (affixed documents in `process-designs/documents/`). */
export const PROCESS_DESIGNS_DIR = path.resolve(__dirname, '../../process-designs');
const RPC_URL = process.env.RPC_URL ?? 'http://127.0.0.1:8545';
const ANVIL_MNEMONIC = 'test test test test test test test test test test test junk';

export const LOCAL_ANVIL = defineChain({
    id: 31337,
    name: 'Localhost',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [RPC_URL] } },
});

/** Resolve the ACTUAL chain at RPC_URL (devnet 31337, Sepolia 11155111, …).
 *  The chain id is read from the node, never assumed — a hardcoded devnet
 *  chain would make viem refuse every write on a public network. */
export async function resolveChain() {
    const probe = createPublicClient({ transport: http(RPC_URL) });
    const id = await probe.getChainId();
    return defineChain({
        id,
        name: `chain-${id}`,
        nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
        rpcUrls: { default: { http: [RPC_URL] } },
    });
}

/** Minimal MockTreasuryMultisig surface for the genesis-seed path — a
 *  mirror-by-necessity of `src/mocks/MockTreasuryMultisig.sol` (the mock has
 *  no SDK ABI export; keep in lockstep). The vault on a public chain is a
 *  Safe, which speaks `SAFE_ABI`; `vaultInterface` reads which one a vault
 *  speaks. Both answer `isOwner(address)` in the same shape. */
export const VAULT_ABI = [
    { type: 'function', name: 'threshold', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
    { type: 'function', name: 'ownerCount', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
    { type: 'function', name: 'owners', stateMutability: 'view', inputs: [{ type: 'uint256' }], outputs: [{ type: 'address' }] },
    {
        type: 'function', name: 'transactionHash', stateMutability: 'view',
        inputs: [
            { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' },
            { name: 'data', type: 'bytes' }, { name: '_nonce', type: 'uint256' },
        ],
        outputs: [{ type: 'bytes32' }],
    },
    { type: 'function', name: 'approveHash', stateMutability: 'nonpayable', inputs: [{ name: 'txHash', type: 'bytes32' }], outputs: [] },
    {
        type: 'function', name: 'execute', stateMutability: 'nonpayable',
        inputs: [
            { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' },
            { name: 'data', type: 'bytes' }, { name: '_nonce', type: 'uint256' },
        ],
        outputs: [],
    },
    {
        type: 'function', name: 'approvedBy', stateMutability: 'view',
        inputs: [{ type: 'bytes32' }, { type: 'address' }], outputs: [{ type: 'bool' }],
    },
    { type: 'function', name: 'executed', stateMutability: 'view', inputs: [{ type: 'bytes32' }], outputs: [{ type: 'bool' }] },
    { type: 'function', name: 'isOwner', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'bool' }] },
];

/** The surface of a Safe (v1.4.1) the vault path drives: its owners and
 *  threshold, its transaction hash at its present nonce, an owner's approval
 *  of that hash on chain (`approveHash`, read back through `approvedHashes`),
 *  and the execution. */
export const SAFE_ABI = [
    { type: 'function', name: 'VERSION', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] },
    { type: 'function', name: 'getThreshold', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
    { type: 'function', name: 'getOwners', stateMutability: 'view', inputs: [], outputs: [{ type: 'address[]' }] },
    { type: 'function', name: 'isOwner', stateMutability: 'view', inputs: [{ name: 'owner', type: 'address' }], outputs: [{ type: 'bool' }] },
    { type: 'function', name: 'nonce', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
    {
        type: 'function', name: 'getTransactionHash', stateMutability: 'view',
        inputs: [
            { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'data', type: 'bytes' },
            { name: 'operation', type: 'uint8' }, { name: 'safeTxGas', type: 'uint256' }, { name: 'baseGas', type: 'uint256' },
            { name: 'gasPrice', type: 'uint256' }, { name: 'gasToken', type: 'address' }, { name: 'refundReceiver', type: 'address' },
            { name: '_nonce', type: 'uint256' },
        ],
        outputs: [{ type: 'bytes32' }],
    },
    { type: 'function', name: 'approveHash', stateMutability: 'nonpayable', inputs: [{ name: 'hashToApprove', type: 'bytes32' }], outputs: [] },
    {
        type: 'function', name: 'approvedHashes', stateMutability: 'view',
        inputs: [{ type: 'address' }, { type: 'bytes32' }], outputs: [{ type: 'uint256' }],
    },
    {
        type: 'function', name: 'execTransaction', stateMutability: 'payable',
        inputs: [
            { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'data', type: 'bytes' },
            { name: 'operation', type: 'uint8' }, { name: 'safeTxGas', type: 'uint256' }, { name: 'baseGas', type: 'uint256' },
            { name: 'gasPrice', type: 'uint256' }, { name: 'gasToken', type: 'address' }, { name: 'refundReceiver', type: 'address' },
            { name: 'signatures', type: 'bytes' },
        ],
        outputs: [{ type: 'bool' }],
    },
];

/** Which interface the contract at `vault` speaks, read from the contract
 *  itself: 'safe' when it answers `VERSION()` and `getThreshold()`, 'mock'
 *  when it answers the mock multisig's `threshold()` and `executed(bytes32)`.
 *  Throws when it answers neither. */
export async function vaultInterface({ publicClient, vault }) {
    const answers = (abi, functionName, args = []) =>
        publicClient.readContract({ address: vault, abi, functionName, args }).then(() => true, () => false);
    if (await answers(SAFE_ABI, 'VERSION') && await answers(SAFE_ABI, 'getThreshold')) return 'safe';
    if (await answers(VAULT_ABI, 'threshold') && await answers(VAULT_ABI, 'executed', [zeroHash])) return 'mock';
    throw new Error(`the vault ${vault} answers neither a Safe's VERSION() and getThreshold() nor the mock multisig's threshold() and executed(bytes32)`);
}

/** The `signatures` argument of a Safe's `execTransaction` for owners that
 *  each approved the hash on chain or send the execution: per owner, `r` its
 *  address as one word, `s` zero, `v` 1; owners in ascending address order,
 *  as the Safe's signature check requires. */
export function safeApprovalSignatures(owners) {
    const sorted = [...new Set(owners.map((a) => getAddress(a)))]
        .sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0));
    return concatHex(sorted.map((owner) => concatHex([pad(owner, { size: 32 }), zeroHash, '0x01']))).toLowerCase();
}

/** Which owners carry a vault transaction to `threshold`, before anything is
 *  sent: the executor when its sending counts as its approval (a Safe), then
 *  the owners whose approval already stands on chain, then the signers that
 *  still have to approve, in their order. `{ counted, toApprove }`: `counted`
 *  holds `threshold` owners, `toApprove` the signers among them that send
 *  `approveHash`. Throws when the approvals available are fewer than the
 *  threshold. Addresses compare without case. */
export function planVaultApprovals({ threshold, executor, executorCounts, standing, signers }) {
    const counted = [];
    const toApprove = [];
    const has = (a) => counted.some((c) => c.toLowerCase() === a.toLowerCase());
    const need = Number(threshold);
    if (executorCounts && executor) counted.push(executor);
    for (const a of standing) if (counted.length < need && !has(a)) counted.push(a);
    for (const a of signers) {
        if (counted.length >= need) break;
        if (!has(a)) { counted.push(a); toApprove.push(a); }
    }
    if (counted.length < need) {
        throw new Error(`the vault needs ${need} approvals and ${counted.length} are available (${counted.join(', ') || 'none'}) — add an owner's key to VAULT_OWNER_KEYS, or the Ledger owner through VAULT_LEDGER_HD_PATH`);
    }
    return { counted, toApprove };
}

/** A wallet whose key never leaves a Ledger device — usable both as a vault
 *  OWNER (approvals) and as a direct REGISTRAR (registrations, stake attached).
 *  Same shape as the viem wallet clients the rest of this script drives
 *  (`account.address` + `writeContract` resolving to a tx hash), so every
 *  caller is signer-agnostic; the signing itself is Foundry's
 *  `cast send --ledger` — the device prompts, the maintainer verifies the
 *  target address (and value) on its screen and taps. The address is read
 *  from the device at construction, so a wrong derivation index surfaces
 *  before anything is signed. */
export function ledgerWalletClient({ hdPath, rpcUrl, log = console.log }) {
    let address;
    for (let attempt = 1; ; attempt++) {
        try {
            address = execFileSync('cast', ['wallet', 'address', '--ledger', '--hd-path', hdPath], {
                stdio: ['inherit', 'pipe', 'pipe'],
            }).toString().trim();
            break;
        } catch (err) {
            const stderr = (err.stderr ?? '').toString();
            if (!/Could not connect to Ledger device/.test(stderr) || attempt >= LEDGER_RETRIES) {
                throw new Error(`Ledger address read failed after ${attempt} attempt(s): ${stderr.trim() || err.message.split('\n')[0]}`);
            }
            log(`  … Ledger not reachable (attempt ${attempt}/${LEDGER_RETRIES}) — unlock it, open the Ethereum app, quit Ledger Live; retrying in ${LEDGER_RETRY_MS / 1000}s`);
            execFileSync('sleep', [String(LEDGER_RETRY_MS / 1000)]);
        }
    }
    return {
        account: { address },
        async writeContract({ address: to, abi, functionName, args = [], value }) {
            const fn = abi.find((item) => item.type === 'function' && item.name === functionName);
            if (!fn) throw new Error(`ledgerWalletClient: ${functionName} is not in the given ABI`);
            const sig = `${functionName}(${fn.inputs.map((input) => input.type).join(',')})`;
            const argv = args.map((a) => (typeof a === 'bigint' ? a.toString() : String(a)));
            const valueArgs = value ? ['--value', value.toString()] : [];
            log(`  ⧗ Ledger ${hdPath} (${address}): sign ${sig} → ${to}${value ? ` with ${value} wei` : ''} on the device — verify the address on its screen`);
            // The device locks itself between the chain confirmations that
            // pace the taps; an unreachable device is a wait, not a failure
            // of the nudge (every step before this one is already on-chain and
            // idempotent). Retry until it answers or the maintainer gives up.
            for (let attempt = 1; ; attempt++) {
                try {
                    const out = execFileSync('cast', [
                        'send', '--ledger', '--hd-path', hdPath, '--rpc-url', rpcUrl, '--json', ...valueArgs,
                        to, sig, ...argv,
                    ], { stdio: ['inherit', 'pipe', 'pipe'] }).toString();
                    return JSON.parse(out).transactionHash;
                } catch (err) {
                    const stderr = (err.stderr ?? '').toString();
                    if (!/Could not connect to Ledger device/.test(stderr) || attempt >= LEDGER_RETRIES) {
                        // Never echo cast's command line: it carries the RPC URL (a keyed endpoint).
                        throw new Error(`Ledger signing failed after ${attempt} attempt(s): ${stderr.trim() || err.message.split('\n')[0]}`);
                    }
                    log(`  … Ledger not reachable (attempt ${attempt}/${LEDGER_RETRIES}) — unlock it, open the Ethereum app, quit Ledger Live; retrying in ${LEDGER_RETRY_MS / 1000}s`);
                    await new Promise((r) => setTimeout(r, LEDGER_RETRY_MS));
                }
            }
        },
    };
}
const LEDGER_RETRIES = 60;

/** A wallet client that sends as `address` on an Anvil node, which signs for it
 *  (`anvil_impersonateAccount`): the fork rehearsal's stand-in for a device, so
 *  the plan runs under the real wallets' addresses. Refused on a node that does
 *  not answer Anvil's own methods — a public chain is never asked to sign. */
export async function impersonatedWalletClient({ address, chain, rpcUrl }) {
    const probe = await anvilNode({ rpcUrl, why: `impersonating ${address}` });
    await probe.request({ method: 'anvil_impersonateAccount', params: [address] });
    return createWalletClient({ account: address, chain, transport: http(rpcUrl) });
}

/** A client of the node at `rpcUrl`, refused unless the node answers Anvil's
 *  own `anvil_nodeInfo`; `why` names what needs a fork. */
async function anvilNode({ rpcUrl, why }) {
    const probe = createPublicClient({ transport: http(rpcUrl) });
    const isAnvil = await probe.request({ method: 'anvil_nodeInfo' }).then(() => true, () => false);
    if (!isAnvil) throw new Error(`${why} needs an Anvil node; ${new URL(rpcUrl).host} is not one — a public chain is signed for by its device`);
    return probe;
}

/** The one registrar of an invocation that is not a vault: the Ledger account
 *  (REGISTRAR_LEDGER_HD_PATH), an address impersonated on a fork
 *  (REGISTRAR_IMPERSONATE), or a key (REGISTRAR_PRIVATE_KEY; anvil[0] on the devnet). */
export async function registrarWalletClient({ chain, rpcUrl }) {
    if (process.env.REGISTRAR_LEDGER_HD_PATH && process.env.REGISTRAR_IMPERSONATE) {
        throw new Error('REGISTRAR_LEDGER_HD_PATH and REGISTRAR_IMPERSONATE are two registrars — one per invocation');
    }
    if (process.env.REGISTRAR_LEDGER_HD_PATH) return ledgerWalletClient({ hdPath: process.env.REGISTRAR_LEDGER_HD_PATH, rpcUrl });
    if (process.env.REGISTRAR_IMPERSONATE) return impersonatedWalletClient({ address: process.env.REGISTRAR_IMPERSONATE, chain, rpcUrl });
    return createWalletClient({ account: registrarAccount(chain.id), chain, transport: http(rpcUrl) });
}

/** The vault's owner clients: each key in VAULT_OWNER_KEYS (the first executes),
 *  then the Ledger owner (VAULT_LEDGER_HD_PATH) or an owner impersonated on a
 *  fork (VAULT_IMPERSONATE_OWNER), which only approve. With
 *  VAULT_IMPERSONATE_THRESHOLD=1, on an Anvil node only, the owners and the
 *  threshold are read from the vault: a key that is not an owner is left out
 *  with a line that says so, and the owners the threshold still needs are
 *  impersonated (`ownersToImpersonate`); the first client left executes. */
export async function vaultOwnerClients({ chain, rpcUrl, publicClient, vault, log = console.log }) {
    const keys = (process.env.VAULT_OWNER_KEYS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    let clients = keys.map((k) => createWalletClient({ account: privateKeyToAccount(k), chain, transport: http(rpcUrl) }));
    if (process.env.VAULT_LEDGER_HD_PATH) clients.push(ledgerWalletClient({ hdPath: process.env.VAULT_LEDGER_HD_PATH, rpcUrl }));
    const preferred = process.env.VAULT_IMPERSONATE_OWNER;
    if (process.env.VAULT_IMPERSONATE_THRESHOLD !== '1') {
        if (preferred) clients.push(await impersonatedWalletClient({ address: preferred, chain, rpcUrl }));
        return clients;
    }
    await anvilNode({ rpcUrl, why: 'VAULT_IMPERSONATE_THRESHOLD' });
    const { owners, threshold } = await vaultOwnersAndThreshold({ publicClient, vault });
    const isOwner = (a) => owners.some((o) => o.toLowerCase() === a.toLowerCase());
    clients = clients.filter((c) => {
        if (isOwner(c.account.address)) return true;
        log(`  · ${c.account.address} is not an owner of the vault ${vault}: left out on this fork`);
        return false;
    });
    const add = ownersToImpersonate({
        owners, threshold, signers: clients.map((c) => c.account.address), preferred: preferred ? [preferred] : [],
    });
    for (const address of add) {
        clients.push(await impersonatedWalletClient({ address, chain, rpcUrl }));
        log(`  · ${address}, an owner of the vault, impersonated on this fork`);
    }
    return clients;
}
const LEDGER_RETRY_MS = 10_000;

/** The vault's owners and threshold, read from the contract in the interface
 *  it speaks (`vaultInterface`): a Safe's `getOwners()` and `getThreshold()`,
 *  the mock's `owners(i)` up to `ownerCount()` and `threshold()`. */
export async function vaultOwnersAndThreshold({ publicClient, vault, kind }) {
    kind ??= await vaultInterface({ publicClient, vault });
    if (kind === 'safe') {
        const read = (functionName) => publicClient.readContract({ address: vault, abi: SAFE_ABI, functionName });
        return { owners: await read('getOwners'), threshold: await read('getThreshold') };
    }
    const read = (functionName, args = []) => publicClient.readContract({ address: vault, abi: VAULT_ABI, functionName, args });
    const ownerCount = await read('ownerCount');
    const owners = [];
    for (let i = 0n; i < ownerCount; i++) owners.push(await read('owners', [i]));
    return { owners, threshold: await read('threshold') };
}

/** Which of the vault's `owners` a fork run impersonates so that its signers
 *  reach `threshold`: none when the `signers` that are owners already reach
 *  it, otherwise the owners in `preferred` first, then the rest in the vault's
 *  own order, each once and none already a signer. Throws when the vault has
 *  too few owners. Addresses compare without case; each returned address is
 *  spelled as the vault returns it.
 *  @param {{ owners: string[], threshold: bigint | number, signers: string[], preferred?: string[] }} args
 */
export function ownersToImpersonate({ owners, threshold, signers, preferred = [] }) {
    const same = (a, b) => a.toLowerCase() === b.toLowerCase();
    const isOwner = (a) => owners.some((o) => same(o, a));
    const signing = signers.filter(isOwner).filter((a, i, all) => all.findIndex((b) => same(a, b)) === i);
    const need = Number(threshold) - signing.length;
    const chosen = [];
    for (const a of [...preferred.filter(isOwner), ...owners]) {
        if (chosen.length >= need) break;
        if (!signing.some((s) => same(s, a)) && !chosen.some((c) => same(c, a))) chosen.push(owners.find((o) => same(o, a)));
    }
    if (chosen.length < need) {
        throw new Error(`the vault needs ${Number(threshold)} owners and has ${owners.length}`);
    }
    return chosen;
}

/** One call as the vault's transaction, in the interface the vault speaks
 *  (`vaultInterface`): its hash, whether it already ran, the threshold, the
 *  owners, whether an owner approved the hash on chain, and its execution.
 *  A Safe's hash is taken at the Safe's present nonce, which moves only when
 *  a transaction runs: a call re-run after a partial run meets the same hash
 *  and the approvals already standing for it, and a call that already ran is
 *  skipped by the caller's own read of the registry (`registered`,
 *  `bindings`). The mock's hash takes the caller's `nonce`, and the mock
 *  keeps which hashes ran. */
export async function vaultTransaction({ publicClient, vault, to, value, data, nonce }) {
    const kind = await vaultInterface({ publicClient, vault });
    if (kind === 'safe') {
        const read = (functionName, args = []) => publicClient.readContract({ address: vault, abi: SAFE_ABI, functionName, args });
        // A plain call (operation 0) with no gas refund: the executor pays its own gas.
        const call = [to, value, data, 0, 0n, 0n, 0n, zeroAddress, zeroAddress];
        const txHash = await read('getTransactionHash', [...call, await read('nonce')]);
        return {
            kind, abi: SAFE_ABI, txHash, executed: false,
            ...await vaultOwnersAndThreshold({ publicClient, vault, kind }),
            // The Safe counts the sender of execTransaction as an owner that approved.
            executorCounts: true,
            approved: async (owner) => (await read('approvedHashes', [owner, txHash])) !== 0n,
            execute: (client, counted) => client.writeContract({
                address: vault, abi: SAFE_ABI, functionName: 'execTransaction', args: [...call, safeApprovalSignatures(counted)],
            }),
        };
    }
    const read = (functionName, args = []) => publicClient.readContract({ address: vault, abi: VAULT_ABI, functionName, args });
    const txHash = await read('transactionHash', [to, value, data, nonce]);
    return {
        kind, abi: VAULT_ABI, txHash,
        executed: await read('executed', [txHash]),
        ...await vaultOwnersAndThreshold({ publicClient, vault, kind }),
        executorCounts: false,
        approved: (owner) => read('approvedBy', [txHash, owner]),
        execute: (client) => client.writeContract({
            address: vault, abi: VAULT_ABI, functionName: 'execute', args: [to, value, data, nonce],
        }),
    };
}

/** Route one call through the vault, a Safe or the mock multisig: the
 *  threshold's approvals, then one execution by the first owner client.
 *  Approvals that already stand on chain, by any owner, are counted and not
 *  sent again; when the approvals available are fewer than the threshold it
 *  refuses before sending anything. `nonce` is the mock's: unique per logical
 *  action and deterministic (callers derive it from the content key) so a
 *  re-run converges instead of re-registering; a Safe uses its own. */
export async function vaultExecute({ publicClient, vault, ownerClients, to, value, data, nonce, log = console.log }) {
    const tx = await vaultTransaction({ publicClient, vault, to, value, data, nonce });
    if (tx.executed) {
        log('  · vault tx already executed, skipped');
        return;
    }
    const executor = ownerClients[0];
    const standing = [];
    for (const owner of tx.owners) if (await tx.approved(owner)) standing.push(owner);
    const { counted, toApprove } = planVaultApprovals({
        threshold: tx.threshold,
        executor: executor.account.address,
        executorCounts: tx.executorCounts,
        standing,
        signers: ownerClients.map((c) => c.account.address),
    });
    for (const address of toApprove) {
        const ownerClient = ownerClients.find((c) => c.account.address.toLowerCase() === address.toLowerCase());
        const hash = await ownerClient.writeContract({
            address: vault, abi: tx.abi, functionName: 'approveHash', args: [tx.txHash],
        });
        await publicClient.waitForTransactionReceipt({ hash });
        log(`  · ${address} approved vault tx ${tx.txHash}`);
    }
    const execHash = await tx.execute(executor, counted);
    const receipt = await publicClient.waitForTransactionReceipt({ hash: execHash });
    if (receipt.status !== 'success') throw new Error(`the vault's execution ${execHash} of ${tx.txHash} reverted`);
    log(`  · the ${tx.kind === 'safe' ? 'Safe' : 'vault'} executed ${tx.txHash} with ${counted.join(', ')} (tx ${execHash})`);
}

/** Read frontend/.env.local into a flat key→value map. */
export function readEnvLocal() {
    const envPath = path.resolve(__dirname, '../.env.local');
    const out = {};
    if (!fs.existsSync(envPath)) return out;
    for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eq = trimmed.indexOf('=');
        if (eq === -1) continue;
        out[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
    }
    return out;
}

/** The pinning service the environment names (`IPFS_PIN_SERVICE_JWT` with
 *  `IPFS_PIN_SERVICE_API`), or null when it names none and the bytes go to
 *  the node alone. Public seeding pins under the DAO's own token, so seed
 *  specs outlive any one laptop; the devnet leaves it unset and pins to local
 *  Kubo. The publish itself goes through the app's own publishers
 *  (`scripts/contentPublish.mjs`). */
export function pinService() {
    if (!(process.env.IPFS_PIN_SERVICE_JWT ?? '')) return null;
    return { api: (process.env.IPFS_PIN_SERVICE_API ?? '').replace(/\/$/, '') };
}

/** Publish `bytes` through the app's publishers, at the target the
 *  environment names over the node at `apiUrl`; warm the gateway for content
 *  that sits at a service. Returns the checked address. */
async function pinBytes(apiUrl, bytes) {
    const { publishers, checkContentAddress } = await loadAppPublishing();
    const target = publishTargetFromEnv(publishers, apiUrl);
    const cid = await publishBytesWith(target, checkContentAddress, bytes).catch((err) => {
        throw new Error(target.service ? err.message : `${err.message} (is Kubo running at ${apiUrl}?)`);
    });
    if (target.service) await warmGateway(cid);
    return cid;
}

/** The public gateway a pin is warmed through (pin-service runs only). */
function warmGatewayUrl() {
    if (!pinService()) return null;
    const url = process.env.IPFS_WARM_GATEWAY_URL ?? 'https://ipfs.io';
    return url ? url.replace(/\/$/, '') : null;
}

/** Ask the public gateway for the CID once so it fetches + caches it now.
 *  Best-effort: a gateway timeout is logged, never fatal — the pin itself is
 *  already durable and any gateway serves it once the record propagates. */
export async function warmGateway(cid, log = console.log) {
    const base = warmGatewayUrl();
    if (!base) return false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 90_000);
    try {
        const res = await fetch(`${base}/ipfs/${cid}`, { signal: controller.signal });
        if (res.ok) { log(`  · warmed ${base}/ipfs/${cid}`); return true; }
        log(`  · warm ${cid} via ${base}: HTTP ${res.status} (gateway will fetch on first visit)`);
    } catch (err) {
        log(`  · warm ${cid} via ${base}: ${err?.name === 'AbortError' ? 'timed out' : err?.message} (gateway will fetch on first visit)`);
    } finally {
        clearTimeout(timer);
    }
    return false;
}

/** Pin an already-serialized JSON string; return the ipfs:// URI. */
export async function pinJSON(apiUrl, json) {
    return `ipfs://${await pinBytes(apiUrl, new TextEncoder().encode(json))}`;
}

/** Pin a file's RAW BYTES (byte-exact — an affixed document's keccak and CID
 *  must reproduce wherever it pins). Returns the bare CID. */
export async function pinFile(apiUrl, filePath) {
    return pinBytes(apiUrl, new Uint8Array(fs.readFileSync(filePath)));
}

/** Resolve the signing account on chain `chainId`: REGISTRAR_PRIVATE_KEY,
 *  else anvil[0] on the devnet only. Anvil's keys are world-known, so with no
 *  key on any other chain this refuses rather than sign for anyone. */
export function registrarAccount(chainId) {
    if (process.env.REGISTRAR_PRIVATE_KEY) return privateKeyToAccount(process.env.REGISTRAR_PRIVATE_KEY);
    if (chainId !== LOCAL_ANVIL.id) {
        throw new Error(`REGISTRAR_PRIVATE_KEY is not set and chain ${chainId} is not the devnet (${LOCAL_ANVIL.id}) — refusing to sign as anvil[0], a world-known key`);
    }
    return mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: 0 });
}

/**
 * Every spec in `clauses/`, each with the clause key its canonical bytes hash
 * to. The set seeding resolves authored names against
 * (`resolveAuthoredClauseKeys`'s `AuthoredSpecSet`) and derives agreements
 * over (a `SpecSource`: `get` by key, `list()` — each entry the parsed spec
 * view beside its key, its own `clauseId` and `version`, its file and raw spec).
 */
export function loadAuthoredSpecs() {
    const specs = fs.readdirSync(CLAUSES_DIR).filter((f) => f.endsWith('.json')).sort().map((file) => {
        const spec = JSON.parse(fs.readFileSync(path.join(CLAUSES_DIR, file), 'utf8'));
        if (!spec.clauseId) throw new Error(`${file} has no clauseId`);
        const parsed = parseClauseSpec(spec);
        if (!parsed.ok) throw new Error(`${file} does not parse as a clause spec`);
        return {
            ...parsed.spec, hints: parseProjectionHints(spec),
            file, spec, clauseKey: computeClauseKey(spec), clauseId: spec.clauseId, version: spec.version,
        };
    });
    const byKey = new Map(specs.map((s) => [s.clauseKey.toLowerCase(), s]));
    return { specs, list: () => specs, get: (clauseKey) => byKey.get(String(clauseKey).toLowerCase()) };
}

/** The keys of the clauses an authored name list names (`name` or
 *  `name@version`), resolved over the loaded specs — seed time only. */
export function resolveAuthoredClauseNames(names, authored = loadAuthoredSpecs()) {
    const doc = resolveAuthoredClauseKeys(
        { agreements: [], processClauses: Object.fromEntries(names.map((n) => [n, {}])) },
        authored,
    );
    return Object.keys(doc.processClauses);
}

/** Every authored agreement (`agreements/*.json`) composed over the loaded
 *  specs, by its name (the file's basename): the document the seeding pins
 *  and the key it registers under (`composeAuthoredAgreements`). */
export function loadAuthoredAgreements(authored = loadAuthoredSpecs()) {
    const authoredByName = {};
    for (const file of fs.readdirSync(AGREEMENTS_DIR).filter((f) => f.endsWith('.json')).sort()) {
        authoredByName[path.basename(file, '.json')] = JSON.parse(fs.readFileSync(path.join(AGREEMENTS_DIR, file), 'utf8'));
    }
    return Object.fromEntries(Object.entries(composeAuthoredAgreements(authoredByName, authored)).map(([name, { document }]) => [name, document]));
}

/** An authored reference assembly (`process-designs/<file>`) built over the
 *  authored agreements its agreements name: `{ assembly, agreements }` —
 *  the assembly seeding anchors and the agreements its agreements bind,
 *  keyed (`composeAuthoredProcessDesign`). Seed time only. */
export function readBuiltAssembly(file, authored = loadAuthoredSpecs(), agreementsByName = loadAuthoredAgreements(authored)) {
    return composeAuthoredProcessDesign(JSON.parse(fs.readFileSync(file, 'utf8')), agreementsByName, authored);
}

/** An authored reference assembly built as a deployment anchors it: its
 *  denomination pin, when the written file leaves it unfilled, filled with
 *  the token the file names in the deployment record (`deployTimeCurrency`,
 *  e.g. the record's `florinToken`) or else with `deploymentToken`
 *  (`deployTimeCurrencyOf`, then `fillDeployTimeCurrency`, both the SDK's).
 *  `{ assembly, agreements, token }`; throws when the token is not decided.
 *  The ONE build every anchoring and every check of an anchored key reads.
 *  Seed time only. */
export function readDeployedAssembly(file, { record = {}, deploymentToken } = {}, authored = loadAuthoredSpecs(), agreementsByName = loadAuthoredAgreements(authored)) {
    const written = JSON.parse(fs.readFileSync(file, 'utf8'));
    const built = composeAuthoredProcessDesign(written, agreementsByName, authored);
    const token = deployTimeCurrencyOf(written, record, deploymentToken);
    return { assembly: fillDeployTimeCurrency(built.assembly, token, authored), agreements: built.agreements, token };
}

/** The key a reference process design (`process-designs/<name>.json`) is
 *  registered under by a deployment: the hash of the design as
 *  `readDeployedAssembly` builds it, its denomination pin filled. The key is
 *  derived from the design's files, and a design that pins its token gets a
 *  key that follows the deployment's token, so the key is computed for one
 *  deployment and never stored in a file. Seed time only. */
export function deployedProcessDesignHash(name, deployment = {}, authored = loadAuthoredSpecs(), agreementsByName = loadAuthoredAgreements(authored)) {
    const file = path.join(PROCESS_DESIGNS_DIR, `${name}.json`);
    if (!fs.existsSync(file)) throw new Error(`process-designs/${name}.json does not exist`);
    return processDesignHashOf(readDeployedAssembly(file, deployment, authored, agreementsByName).assembly);
}

/** A member profile as it is pinned: each entry of `buyerProcessDesigns`
 *  that names a reference process design (`{ "processDesign": "<name>" }`)
 *  becomes `{ "processDesignHash": <the key this deployment registers it
 *  under> }` (`deployedProcessDesignHash`); an entry that already carries a
 *  hash is kept. The sibling of `resolveAuthoredClauseKeys` for the designs
 *  a profile names. Seed time only. */
export function resolveAuthoredProcessDesigns(profile, deployment = {}, authored = loadAuthoredSpecs(), agreementsByName = loadAuthoredAgreements(authored)) {
    if (!Array.isArray(profile.buyerProcessDesigns)) return profile;
    return {
        ...profile,
        buyerProcessDesigns: profile.buyerProcessDesigns.map((entry) => {
            if (entry === null || typeof entry !== 'object' || !('processDesign' in entry)) return entry;
            const { processDesign, ...rest } = entry;
            return { ...rest, processDesignHash: deployedProcessDesignHash(processDesign, deployment, authored, agreementsByName) };
        }),
    };
}

/** The deployment record `DEPLOYMENT_RECORD` names (its path), parsed; `{}`
 *  when unset. A reference assembly that pins an address of the deployment
 *  (`deployTimeCurrency`) reads its token here. */
export function readDeploymentRecordEnv() {
    const file = process.env.DEPLOYMENT_RECORD;
    return file ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
}

/**
 * The authored clauses a founder's Ledger run leaves out: those the chain's
 * registration plan (`registrations` of `deployments/<chainId>.expected.json`)
 * gives a wallet other than its default. A first registration is permanent
 * (the list of keys' `AlreadyRegistered`), so with no expectations file, or
 * one with no `registrations`, this throws before any transaction: a run
 * with no plan would register every clause under the founder's wallet.
 * @param expected the parsed expectations file, or undefined when none exists
 * @param specs    the authored clause list (`loadAuthoredSpecs().list()`)
 * @param planFile the expectations file's path, for the message
 */
export function clausesPlannedForOthers(expected, specs, planFile) {
    const plan = expected?.registrations;
    if (!plan || typeof plan !== 'object') {
        throw new Error(`no registration plan for this chain: ${planFile} ${expected ? 'has no registrations' : 'does not exist'} — a Ledger run registers nothing until the plan says which wallet registers each clause, since a first registration is permanent`);
    }
    return specs.filter((s) => plan.byClause?.[s.clauseId] !== undefined && plan.byClause[s.clauseId] !== plan.default);
}

/**
 * Pin + register every clause spec. Reusable from the test-data script.
 * `only` is a set of clause KEYS (resolved from authored names by the caller).
 * @returns the number of clauses newly registered.
 */
export async function populateClauses({ publicClient, walletClient, account, registry, ipfsApiUrl, vault, ownerClients, limit, only, log = console.log }) {
    const { specs } = loadAuthoredSpecs();
    // First pass: what actually needs registering (idempotent skips are free).
    let pending = [];
    for (const { spec, clauseKey } of specs) {
        // SEED_PROCESS_DESIGNS / SEED_CLAUSES: only the selected clauses.
        if (only && !only.has(clauseKey)) continue;
        const label = `${spec.clauseId} v${spec.version}`;
        const [, registeredAt] = await publicClient.readContract({
            address: registry, abi: KEY_REGISTRY_ABI, functionName: 'bindings', args: [CLAUSE_KIND, clauseKey],
        });
        if (registeredAt > 0n) {
            log(`  · ${label} — already registered, skipped`);
            continue;
        }
        pending.push({ spec, clauseKey, label });
    }
    // SEED_LIMIT: the incremental release registers a NUDGE per session — cap
    // this run to what the session's ETH covers. Never a silent cap: the
    // deferred remainder is named.
    if (limit != null && pending.length > limit) {
        log(`  · SEED_LIMIT ${limit}: registering ${limit} of ${pending.length} outstanding clauses (${pending.length - limit} deferred to a later run)`);
        pending = pending.slice(0, limit);
    }
    let registered = 0;
    if (vault && pending.length > 0) {
        // Genesis-seed preflight: deposits are paid from the vault's own
        // balance (execute forwards value), so an underfunded vault fails
        // here with arithmetic, not mid-run with a revert. Only UNREGISTERED
        // clauses cost a deposit.
        const deposit = await publicClient.readContract({
            address: registry, abi: KEY_REGISTRY_ABI, functionName: 'registrationDeposit',
        });
        const balance = await publicClient.getBalance({ address: vault });
        const need = deposit * BigInt(pending.length);
        if (balance < need) {
            throw new Error(`vault ${vault} holds ${balance} wei but the ${pending.length} outstanding clause deposits need ${need} wei — fund it first`);
        }
    }
    for (const { spec, clauseKey, label } of pending) {

        // Pin the spec's CANONICAL bytes (sorted keys at every depth, no
        // whitespace, `block` included). The clause key is keccak256 of the
        // canonical spec without `block`; a reader parses what it fetches,
        // drops `block` and checks the result against the key.
        const contentURI = await pinJSON(ipfsApiUrl, canonicalize(spec));

        // Registering = staked intent (K4): every registration posts the
        // registry's deposit, reclaimable via withdrawDeposit (which
        // de-surfaces the clause).
        const deposit = await publicClient.readContract({
            address: registry, abi: KEY_REGISTRY_ABI, functionName: 'registrationDeposit',
        });
        // No reward tag: the 600M reward is UNIFORM — the
        // registry stores no incentive input. The only classification a clause
        // carries is block.design.article, a reader grouping that stays off-chain.
        if (vault) {
            // Vault-registrar: the vault is msg.sender, so the vault's owner
            // (the DAO, for genesis) — not any EOA — is registrar/author-of-
            // record for THIS artifact. Nonce = the clause key itself: unique
            // per clause, deterministic across re-runs.
            await vaultExecute({
                publicClient, vault, ownerClients,
                to: registry,
                value: deposit,
                data: encodeFunctionData({
                    abi: KEY_REGISTRY_ABI,
                    functionName: 'register',
                    args: [CLAUSE_KIND, clauseKey, contentURI],
                }),
                nonce: BigInt(clauseKey),
                log,
            });
        } else {
            await publicClient.simulateContract({
                account: account.address,
                address: registry,
                abi: KEY_REGISTRY_ABI,
                functionName: 'register',
                args: [CLAUSE_KIND, clauseKey, contentURI],
                value: deposit,
            });
            // Write through the client's own shape (never the simulated
            // request — it carries a JSON-RPC account and needs the node to
            // hold the key; the devnet's unlocked accounts masked this).
            const hash = await walletClient.writeContract({
                address: registry, abi: KEY_REGISTRY_ABI, functionName: 'register',
                args: [CLAUSE_KIND, clauseKey, contentURI], value: deposit,
            });
            await publicClient.waitForTransactionReceipt({ hash });
        }
        registered += 1;
        log(`  ✓ ${label} ${clauseKey} — pinned ${contentURI} (article ${spec.block?.design?.article ?? '-'})`);
    }
    return registered;
}

// ── Reference assemblies (`process-designs/*.json`, `clauses/`' sibling) ─────────

/** Register one agreement on the list of keys under the agreement kind (idempotent — the
 *  key is content-derived, first-write-wins: a key the registry already
 *  binds is skipped). The pinned document carries the editorial `name` beside
 *  the keyed clauses. In vault mode the multisig is msg.sender, so the DAO is
 *  the agreement's designer of record. */
export async function registerAgreement({ publicClient, walletClient, account, registry, ipfsApiUrl, agreementHash, document, vault, ownerClients, log = console.log }) {
    const [, registeredAt] = await publicClient.readContract({
        address: registry, abi: KEY_REGISTRY_ABI, functionName: 'bindings', args: [AGREEMENT_KIND, agreementHash],
    });
    if (registeredAt !== 0n && registeredAt !== 0) {
        log(`    · agreement ${agreementHash} — already registered, skipped`);
        return { registered: false };
    }
    const contentURI = await pinJSON(ipfsApiUrl, canonicalize(document));
    const deposit = await publicClient.readContract({
        address: registry, abi: KEY_REGISTRY_ABI, functionName: 'registrationDeposit',
    });
    if (vault) {
        await vaultExecute({
            publicClient, vault, ownerClients,
            to: registry,
            value: deposit,
            data: encodeFunctionData({ abi: KEY_REGISTRY_ABI, functionName: 'register', args: [AGREEMENT_KIND, agreementHash, contentURI] }),
            // Nonce = the agreement hash: unique per agreement, deterministic across re-runs.
            nonce: BigInt(agreementHash),
            log,
        });
    } else {
        await publicClient.simulateContract({
            account: account.address, address: registry, abi: KEY_REGISTRY_ABI,
            functionName: 'register', args: [AGREEMENT_KIND, agreementHash, contentURI], value: deposit,
        });
        const hash = await walletClient.writeContract({
            address: registry, abi: KEY_REGISTRY_ABI, functionName: 'register',
            args: [AGREEMENT_KIND, agreementHash, contentURI], value: deposit,
        });
        await publicClient.waitForTransactionReceipt({ hash });
    }
    log(`    ✓ agreement ${agreementHash} — registered; document ${contentURI}`);
    return { registered: true };
}

/** Register a built assembly's agreements (each DISTINCT key once, in order
 *  entry order; the document pinned is the written agreement's own — its name
 *  and summary beside its clauses — and a document written without a name
 *  is named after the assembly and the first agreement binding it), then
 *  anchor its assembly. */
export async function anchorBuiltAssembly({ built, agreementRegistry, ...args }) {
    const { assembly, agreements } = built;
    for (const [i, entry] of assembly.agreements.entries()) {
        const doc = agreements[entry.agreementHash];
        if (!doc || assembly.agreements.findIndex((s) => s.agreementHash === entry.agreementHash) !== i) continue;
        await registerAgreement({
            ...args,
            registry: agreementRegistry,
            agreementHash: entry.agreementHash,
            document: doc.name
                ? doc
                : { ...(assembly.name ? { name: `${assembly.name} · ${entry.id}` } : {}), clauses: doc.clauses },
        });
    }
    return anchorProcessDesign({ ...args, assembly });
}

/** Anchor one Assembly (idempotent — processDesignHash is content-derived,
 *  first-write-wins). In vault mode the multisig is msg.sender, so the DAO
 *  becomes the assembly's designer of record. */
export async function anchorProcessDesign({ publicClient, walletClient, account, registry, ipfsApiUrl, assembly, vault, ownerClients, log = console.log }) {
    // Assembly hash over the COMPOSITION ONLY (editorial excluded); the slug
    // is presentation, derived off-chain. Both from the SDK single home — the
    // registry keys bindings by processDesignHash.
    const processDesignHash = processDesignHashOf(assembly);
    const slug = deriveProcessDesignSlug(processDesignHash);

    // Idempotency via STATE, not an event scan: `bindings[hash].registeredAt`
    // is the contract's own already-registered test. A fromBlock:0 log scan
    // works on devnet's short chain but exceeds every public provider's
    // getLogs range cap on a real network (as the Sepolia fork shows).
    const [, registeredAt] = await publicClient.readContract({
        address: registry, abi: KEY_REGISTRY_ABI, functionName: 'bindings', args: [PROCESS_DESIGN_KIND, processDesignHash],
    });
    if (registeredAt !== 0n && registeredAt !== 0) {
        log(`  · ${slug} — already anchored, skipped`);
        return { slug, anchored: false };
    }

    const contentURI = await pinJSON(ipfsApiUrl, canonicalize(assembly));
    const deposit = await publicClient.readContract({
        address: registry, abi: KEY_REGISTRY_ABI, functionName: 'registrationDeposit',
    });
    if (vault) {
        // Nonce = the processDesignHash itself: unique per assembly,
        // deterministic across re-runs.
        await vaultExecute({
            publicClient, vault, ownerClients,
            to: registry,
            value: deposit,
            data: encodeFunctionData({
                abi: KEY_REGISTRY_ABI,
                functionName: 'register',
                args: [PROCESS_DESIGN_KIND, processDesignHash, contentURI],
            }),
            nonce: BigInt(processDesignHash),
            log,
        });
    } else {
        await publicClient.simulateContract({
            account: account.address, address: registry, abi: KEY_REGISTRY_ABI,
            functionName: 'register', args: [PROCESS_DESIGN_KIND, processDesignHash, contentURI], value: deposit,
        });
        const hash = await walletClient.writeContract({
            address: registry, abi: KEY_REGISTRY_ABI, functionName: 'register',
            args: [PROCESS_DESIGN_KIND, processDesignHash, contentURI], value: deposit,
        });
        await publicClient.waitForTransactionReceipt({ hash });
    }
    log(`  ✓ ${slug} — anchored; assembly ${contentURI}`);
    return { slug, anchored: true };
}

/** Pin the affixed documents, then anchor every reference assembly
 *  (`process-designs/*.json`) with the live denomination filled into the pin the
 *  written file leaves unfilled: `tokenAddress`, or the `record`'s entry the
 *  file names (`readDeployedAssembly`). The ONE reference-assembly population
 *  path — devnet (EOA, mock token) and testnet/mainnet (vault, ruled token)
 *  differ only in the arguments. */
export async function populateReferenceAssemblies({ publicClient, walletClient, account, registry, agreementRegistry, ipfsApiUrl, tokenAddress, record = {}, vault, ownerClients, limit, only, log = console.log }) {
    const documentsDir = path.join(PROCESS_DESIGNS_DIR, 'documents');
    if (fs.existsSync(documentsDir)) {
        for (const file of fs.readdirSync(documentsDir).sort()) {
            const cid = await pinFile(ipfsApiUrl, path.join(documentsDir, file));
            log(`  · document ${file} — pinned ipfs://${cid}`);
        }
    }
    // SEED_LIMIT counts NEW anchors only — already-anchored skips are free.
    let anchored = 0;
    const authored = loadAuthoredSpecs();
    const agreementsByName = loadAuthoredAgreements(authored);
    const files = fs.readdirSync(PROCESS_DESIGNS_DIR).filter((f) => f.endsWith('.json')).sort()
        .filter((f) => !only || only.has(path.basename(f, '.json')));
    for (const file of files) {
        if (limit != null && anchored >= limit) {
            log(`  · SEED_LIMIT ${limit} reached — remaining reference assemblies deferred to a later run`);
            break;
        }
        const { assembly, agreements } = readDeployedAssembly(path.join(PROCESS_DESIGNS_DIR, file), { record, deploymentToken: tokenAddress }, authored, agreementsByName);
        const result = await anchorBuiltAssembly({
            built: { assembly, agreements }, agreementRegistry,
            publicClient, walletClient, account, registry, ipfsApiUrl, vault, ownerClients, log,
        });
        if (result.anchored) anchored += 1;
    }
    return anchored;
}

async function main() {
    const env = readEnvLocal();
    const registry = process.env.NEXT_PUBLIC_KEY_REGISTRY ?? env.NEXT_PUBLIC_KEY_REGISTRY;
    const ipfsApiUrl = process.env.NEXT_PUBLIC_IPFS_API_URL ?? env.NEXT_PUBLIC_IPFS_API_URL ?? 'http://127.0.0.1:5001';
    if (!registry) throw new Error('NEXT_PUBLIC_KEY_REGISTRY missing — deploy the contracts first.');

    const chain = await resolveChain();
    const publicClient = createPublicClient({ chain, transport: http(RPC_URL) });
    // ONE registrar per invocation: a key, a Ledger account, or a vault.
    const vault = process.env.REGISTRAR_VAULT;
    const founderStyle = process.env.REGISTRAR_LEDGER_HD_PATH || process.env.REGISTRAR_IMPERSONATE;
    if (vault && founderStyle) {
        throw new Error('REGISTRAR_VAULT and REGISTRAR_LEDGER_HD_PATH / REGISTRAR_IMPERSONATE are two registrars — this script acts for exactly one per invocation');
    }
    let ownerClients;
    if (vault) {
        if (!(process.env.VAULT_OWNER_KEYS ?? '').trim() && process.env.VAULT_IMPERSONATE_THRESHOLD !== '1') {
            throw new Error('REGISTRAR_VAULT is set but VAULT_OWNER_KEYS is missing — the multisig needs threshold-many owner keys to approve');
        }
        // Key owners first: ownerClients[0] executes (and pays that gas); the
        // Ledger (or impersonated) owner, when configured, only ever approves.
        // On a fork with VAULT_IMPERSONATE_THRESHOLD=1 and no key an owner, an
        // impersonated owner executes.
        ownerClients = await vaultOwnerClients({ chain, rpcUrl: RPC_URL, publicClient, vault });
    }
    // In vault mode the executing owner sends every transaction the run sends.
    const walletClient = vault ? ownerClients[0] : await registrarWalletClient({ chain, rpcUrl: RPC_URL });
    const account = walletClient.account;

    if (vault) {
        // Every configured signer must be a vault owner — a non-owner's
        // approveHash reverts, but only after the device tap; refuse up front.
        for (const c of ownerClients) {
            const ok = await publicClient.readContract({ address: vault, abi: VAULT_ABI, functionName: 'isOwner', args: [c.account.address] });
            if (!ok) throw new Error(`${c.account.address} is not an owner of vault ${vault} — check VAULT_OWNER_KEYS / VAULT_LEDGER_HD_PATH`);
        }
    }

    // SEED_PROCESS_DESIGNS: a nudge = named reference assemblies + exactly the
    // clauses they compose. Resolved from the assemblies themselves, so the
    // prerequisite set can never drift from the composition.
    let onlyAssemblies;
    let onlyClauses;
    if (process.env.SEED_PROCESS_DESIGNS) {
        onlyAssemblies = new Set(process.env.SEED_PROCESS_DESIGNS.split(',').map((s) => s.trim()).filter(Boolean));
        onlyClauses = new Set();
        const authoredSpecs = loadAuthoredSpecs();
        const agreementsByName = loadAuthoredAgreements(authoredSpecs);
        for (const name of onlyAssemblies) {
            const file = path.join(PROCESS_DESIGNS_DIR, `${name}.json`);
            if (!fs.existsSync(file)) throw new Error(`SEED_PROCESS_DESIGNS names "${name}" but ${file} does not exist`);
            const built = readBuiltAssembly(file, authoredSpecs, agreementsByName);
            for (const key of processDesignComposedClauseKeys(built.assembly, built.agreements)) onlyClauses.add(key);
        }
        console.log(`SEED_PROCESS_DESIGNS ${[...onlyAssemblies].join(', ')} → clause set ${[...onlyClauses].sort().join(', ')}`);
    }
    if (process.env.SEED_CLAUSES) {
        onlyClauses ??= new Set();
        const names = process.env.SEED_CLAUSES.split(',').map((s) => s.trim()).filter(Boolean);
        for (const key of resolveAuthoredClauseNames(names)) onlyClauses.add(key);
        console.log(`SEED_CLAUSES → ${[...onlyClauses].sort().join(', ')}`);
    }

    // A Ledger-driven founder run registers the founder's own artifacts and
    // never a clause the chain's registration plan gives another wallet
    // (`deployments/<chainId>.expected.json` § registrations.byClause, the
    // plan `scripts/check-deployment.mjs` holds the chain to; RELEASE_READINESS
    // Task 13): first write wins forever. An assembly's prerequisite set
    // carries every clause its agreements name, so such a clause is taken back
    // out here unless SEED_CLAUSES names it by hand (a deliberate act, logged
    // as such). A chain with no plan stops the run here, before any
    // transaction (`clausesPlannedForOthers`). The devnet's one-key seeding
    // (no Ledger, no vault) is untouched.
    if (founderStyle && !vault) {
        const authored = loadAuthoredSpecs();
        const named = process.env.SEED_CLAUSES
            ? new Set(resolveAuthoredClauseNames(process.env.SEED_CLAUSES.split(',').map((s) => s.trim()).filter(Boolean)).map((k) => k.toLowerCase()))
            : new Set();
        const planFile = path.resolve(__dirname, `../../deployments/${chain.id}.expected.json`);
        const expected = fs.existsSync(planFile) ? JSON.parse(fs.readFileSync(planFile, 'utf8')) : undefined;
        const others = clausesPlannedForOthers(expected, authored.list(), planFile);
        const skipped = [];
        onlyClauses ??= new Set(authored.list().map((s) => s.clauseKey));
        for (const m of others) {
            if (named.has(m.clauseKey.toLowerCase())) { console.log(`  SEED_CLAUSES names ${m.clauseId}@${m.version} by hand — the founder registers it`); continue; }
            for (const key of [...onlyClauses]) if (key.toLowerCase() === m.clauseKey.toLowerCase()) { onlyClauses.delete(key); skipped.push(`${m.clauseId}@${m.version}`); }
        }
        if (skipped.length) console.log(`  the registration plan gives these clauses another wallet, not the founder — skipped: ${skipped.join(', ')}`);
    }

    // SEED_LIMIT: one shared budget per run — clauses consume first (they must
    // exist before assemblies that compose them can resolve), assemblies get
    // the remainder.
    const seedLimit = process.env.SEED_LIMIT ? Number(process.env.SEED_LIMIT) : undefined;
    if (seedLimit !== undefined && (!Number.isInteger(seedLimit) || seedLimit < 0)) {
        throw new Error(`SEED_LIMIT must be a non-negative integer, got "${process.env.SEED_LIMIT}"`);
    }

    console.log(`Populating clauses → the list of keys ${registry} (chain ${chain.id})`);
    console.log(vault ? `  registrar (vault) ${vault}` : `  registrar ${account.address}`);
    console.log(`  IPFS      ${pinService() ? `pin service (${pinService().api})` : ipfsApiUrl}\n`);
    const n = await populateClauses({ publicClient, walletClient, account, registry, ipfsApiUrl, vault, ownerClients, limit: seedLimit, only: onlyClauses });
    console.log(`\nDone — ${n} clause(s) newly registered + pinned.`);

    // Reference assemblies ride the same invocation when the registry and the
    // denomination fill are both provided (testnet/mainnet: Sepolia USDC;
    // devnet's populate-test-data passes its mock instead). An assembly's
    // agreements register under the agreement kind before the assembly anchors
    // under the process design kind, in the same list of keys.
    const processDesignToken = process.env.PROCESS_DESIGN_TOKEN_ADDRESS;
    if (processDesignToken) {
        const remaining = seedLimit === undefined ? undefined : Math.max(0, seedLimit - n);
        if (remaining === 0) {
            console.log(`\nSEED_LIMIT ${seedLimit} exhausted by clauses — reference assemblies deferred to a later run.`);
        } else {
            console.log(`\nPopulating reference assemblies → the list of keys ${registry} (token ${processDesignToken})`);
            const a = await populateReferenceAssemblies({
                publicClient, walletClient, account, registry, agreementRegistry: registry, ipfsApiUrl,
                tokenAddress: processDesignToken, record: readDeploymentRecordEnv(), vault, ownerClients, limit: remaining, only: onlyAssemblies,
            });
            console.log(`Done — ${a} reference assembly(ies) newly anchored.`);
        }
    }
}

// Run as a script (not when imported).
if (import.meta.url === `file://${process.argv[1]}`) {
    main().catch((err) => { console.error(err); process.exit(1); });
}
