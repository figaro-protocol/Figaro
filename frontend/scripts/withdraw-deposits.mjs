/**
 * withdraw-deposits.mjs — bulk-reclaim registration deposits from the clause,
 * agreement and process registries, the withdraw half of populate-clauses.mjs (which
 * is the bulk-deposit half). Built for the Sepolia redeploy day: every id the
 * acting wallet registered on the OLD stack is withdrawn (no cooldown), the
 * stakes return, and the new stack is seeded fresh. Withdrawing de-surfaces;
 * the bindings stay permanent — this script moves only the stakes.
 *
 * ONE actor per invocation — the same three modes as the populate scripts:
 *
 *   REGISTRAR_PRIVATE_KEY     — EOA signs each withdrawDeposit directly
 *   REGISTRAR_LEDGER_HD_PATH  — Ledger signs each on the device (one tap per id)
 *   REGISTRAR_VAULT           — the vault is the registeredBy of record; each
 *     withdrawDeposit routes through the multisig (VAULT_OWNER_KEYS approvals,
 *     + VAULT_LEDGER_HD_PATH for a device owner) and the ETH returns TO THE
 *     VAULT, which forwards per the day's plan — this script never moves it.
 *
 * Discovery is from the chain, never a list: Registered /
 * Registered / Registered events are scanned (SCAN_FROM_BLOCK trims public-network
 * scans), narrowed to rows whose registeredBy is the actor, and each live
 * deposit is withdrawn. Already-withdrawn ids are skipped, so a re-run
 * converges — same idempotence discipline as the populate scripts. The old
 * stack's events carry the pre-rename arg names on-chain, but names are
 * labels, not topics: the current ABI decodes them as `registeredBy`.
 *
 * DRY_RUN=1 prints the manifest (each id, its registry, its stake) and sends
 * nothing — the written-plan-reviewed-before-broadcast gate.
 *
 * Env:
 *   RPC_URL                       — required
 *   NEXT_PUBLIC_KEY_REGISTRY      — the list of keys; falls back to frontend/.env.local; a
 *                                   stack without one has no agreements to
 *                                   withdraw
 *   SCAN_FROM_BLOCK               — first block to scan (default 0)
 *   WITHDRAW_CLAUSES              — csv of clause keys (bytes32 hex):
 *                                   build the manifest from these EXPLICIT keys
 *                                   instead of the event scan (public gateways'
 *                                   log indexes are load-balanced and flaky —
 *                                   state reads are not). WITHDRAW_ASSEMBLIES
 *                                   is its sibling (csv of processDesignHashes),
 *                                   and WITHDRAW_AGREEMENTS (csv of agreement
 *                                   hashes); any one alone skips the other
 *                                   families' scans.
 *   DRY_RUN                       — print the manifest, send nothing
 *   ACTOR                         — DRY_RUN only: manifest for this address
 *                                   without constructing a signer (no device)
 */

import { createPublicClient, createWalletClient, encodeFunctionData, formatEther, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { getAbiItem } from 'viem';
import {
    KEY_REGISTRY_ABI, CLAUSE_KIND, AGREEMENT_KIND, PROCESS_DESIGN_KIND, DEFAULT_LOG_CHUNK_SIZE, fetchLogsChunked, isBytes32Hex,
} from '@figaro-protocol/sdk';
import {
    VAULT_ABI, ledgerWalletClient, readEnvLocal, registrarAccount, resolveChain, vaultExecute,
} from './populate-clauses.mjs';

const RPC_URL = process.env.RPC_URL;
if (!RPC_URL) throw new Error('RPC_URL is required');

/** Public gateways cap one `eth_getLogs` range (Infura 10k, publicnode ~50k);
 *  a from-deployment scan outgrows a single call within days of a public
 *  deploy. The SDK's reader walks the range in chunks under the cap, asks
 *  again on pruned history or a rate limit, and refuses a log from any
 *  contract but the one asked about. */
const SCAN_CHUNK_BLOCKS = process.env.SCAN_CHUNK_BLOCKS ? BigInt(process.env.SCAN_CHUNK_BLOCKS) : DEFAULT_LOG_CHUNK_SIZE;
async function scanContractEvents(publicClient, { address, abi, eventName }, fromBlock) {
    return fetchLogsChunked(publicClient, {
        address, fromBlock, toBlock: 'latest', chunkSize: SCAN_CHUNK_BLOCKS,
        events: [getAbiItem({ abi, name: eventName })],
    });
}

async function main() {
    const envLocal = readEnvLocal();
    // One list of keys holds every kind: each family below reads and withdraws
    // its own entries by their kind.
    const keyRegistry = process.env.NEXT_PUBLIC_KEY_REGISTRY ?? envLocal.NEXT_PUBLIC_KEY_REGISTRY;
    if (!keyRegistry) throw new Error('the list of keys\' address is missing (NEXT_PUBLIC_KEY_REGISTRY, env or frontend/.env.local)');
    const clauseRegistry = keyRegistry;
    const processRegistry = keyRegistry;
    const agreementRegistry = keyRegistry;

    const chain = await resolveChain();
    const publicClient = createPublicClient({ chain, transport: http(RPC_URL) });
    const fromBlock = BigInt(process.env.SCAN_FROM_BLOCK ?? 0);
    const dryRun = !!process.env.DRY_RUN;

    // ── ONE actor per invocation: a key, a Ledger account, or a vault. ──
    const vault = process.env.REGISTRAR_VAULT;
    if (vault && process.env.REGISTRAR_LEDGER_HD_PATH) {
        throw new Error('REGISTRAR_VAULT and REGISTRAR_LEDGER_HD_PATH are two actors — this script acts for exactly one per invocation');
    }
    if (process.env.ACTOR && !dryRun) throw new Error('ACTOR is a DRY_RUN-only manifest override — a live run signs, so it needs a key, a Ledger, or a vault');
    const walletClient = process.env.ACTOR
        ? { account: { address: process.env.ACTOR } }
        : process.env.REGISTRAR_LEDGER_HD_PATH
            ? ledgerWalletClient({ hdPath: process.env.REGISTRAR_LEDGER_HD_PATH, rpcUrl: RPC_URL })
            : vault ? null : createWalletClient({ account: registrarAccount(chain.id), chain, transport: http(RPC_URL) });
    const ownerClients = [];
    if (vault) {
        for (const key of (process.env.VAULT_OWNER_KEYS ?? '').split(',').filter(Boolean)) {
            ownerClients.push(createWalletClient({ account: privateKeyToAccount(key), chain, transport: http(RPC_URL) }));
        }
        if (process.env.VAULT_LEDGER_HD_PATH) {
            ownerClients.push(ledgerWalletClient({ hdPath: process.env.VAULT_LEDGER_HD_PATH, rpcUrl: RPC_URL }));
        }
        if (!ownerClients.length) throw new Error('REGISTRAR_VAULT needs VAULT_OWNER_KEYS and/or VAULT_LEDGER_HD_PATH');
    }
    const actor = (vault ?? walletClient.account.address).toLowerCase();
    console.log(`Withdrawing deposits registered by ${vault ? `vault ${vault}` : walletClient.account.address}${dryRun ? ' (DRY RUN)' : ''}`);

    // ── Discover from the chain: every live deposit the actor holds. ──
    const manifest = [];

    const clauseDeposit = await publicClient.readContract({
        address: clauseRegistry, abi: KEY_REGISTRY_ABI, functionName: 'registrationDeposit',
    });
    const explicitClauses = (process.env.WITHDRAW_CLAUSES ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const explicitAssemblies = (process.env.WITHDRAW_ASSEMBLIES ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const explicitAgreements = (process.env.WITHDRAW_AGREEMENTS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const explicit = explicitClauses.length || explicitAssemblies.length || explicitAgreements.length;
    const clauseRows = explicit
        ? explicitClauses.map((s) => {
            if (!isBytes32Hex(s)) throw new Error(`WITHDRAW_CLAUSES: "${s}" is not a clause key (bytes32 hex)`);
            return { key: s.toLowerCase() };
        })
        : (await scanContractEvents(publicClient, {
            address: clauseRegistry, abi: KEY_REGISTRY_ABI, eventName: 'Registered', args: { kind: CLAUSE_KIND },
        }, fromBlock))
            .filter((e) => String(e.args.registeredBy ?? '').toLowerCase() === actor)
            .map((e) => ({ key: e.args.key }));
    for (const r of clauseRows) {
        const key = r.key;
        const [registeredBy, , withdrawn] = await publicClient.readContract({
            address: clauseRegistry, abi: KEY_REGISTRY_ABI, functionName: 'bindings', args: [CLAUSE_KIND, key],
        });
        // Explicit ids are still gated by state: never withdraw what the actor
        // does not hold (the contract would revert; refusing here is cheaper).
        if (registeredBy.toLowerCase() !== actor) { console.log(`  · clause ${key} — not this actor's (registeredBy ${registeredBy}), skipped`); continue; }
        if (withdrawn) { console.log(`  · clause ${key} — already withdrawn, skipped`); continue; }
        manifest.push({
            registry: clauseRegistry, abi: KEY_REGISTRY_ABI, kind: CLAUSE_KIND, key, stake: clauseDeposit,
            label: `clause ${key}`,
        });
    }

    const assemblyDeposit = await publicClient.readContract({
        address: processRegistry, abi: KEY_REGISTRY_ABI, functionName: 'registrationDeposit',
    });
    const assemblyKeys = explicit
        ? explicitAssemblies
        : (await scanContractEvents(publicClient, {
            address: processRegistry, abi: KEY_REGISTRY_ABI, eventName: 'Registered', args: { kind: PROCESS_DESIGN_KIND },
        }, fromBlock))
            .filter((e) => String(e.args.registeredBy ?? '').toLowerCase() === actor)
            .map((e) => e.args.key);
    for (const key of assemblyKeys) {
        const [registeredBy, , depositWithdrawn] = await publicClient.readContract({
            address: processRegistry, abi: KEY_REGISTRY_ABI, functionName: 'bindings', args: [PROCESS_DESIGN_KIND, key],
        });
        if (registeredBy.toLowerCase() !== actor) { console.log(`  · assembly ${key} — not this actor's (registeredBy ${registeredBy}), skipped`); continue; }
        if (depositWithdrawn) { console.log(`  · assembly ${key} — already withdrawn, skipped`); continue; }
        manifest.push({
            registry: processRegistry, abi: KEY_REGISTRY_ABI, kind: PROCESS_DESIGN_KIND, key, stake: assemblyDeposit,
            label: `assembly ${key}`,
        });
    }

    if (agreementRegistry) {
        const agreementDeposit = await publicClient.readContract({
            address: agreementRegistry, abi: KEY_REGISTRY_ABI, functionName: 'registrationDeposit',
        });
        const agreementHashes = explicit
            ? explicitAgreements.map((s) => {
                if (!isBytes32Hex(s)) throw new Error(`WITHDRAW_AGREEMENTS: "${s}" is not an agreement hash (bytes32 hex)`);
                return s.toLowerCase();
            })
            : (await scanContractEvents(publicClient, {
                address: agreementRegistry, abi: KEY_REGISTRY_ABI, eventName: 'Registered', args: { kind: AGREEMENT_KIND },
            }, fromBlock))
                .filter((e) => String(e.args.registeredBy ?? '').toLowerCase() === actor)
                .map((e) => e.args.key);
        for (const key of agreementHashes) {
            const [registeredBy, , depositWithdrawn] = await publicClient.readContract({
                address: agreementRegistry, abi: KEY_REGISTRY_ABI, functionName: 'bindings', args: [AGREEMENT_KIND, key],
            });
            if (registeredBy.toLowerCase() !== actor) { console.log(`  · agreement ${key} — not this actor's (registeredBy ${registeredBy}), skipped`); continue; }
            if (depositWithdrawn) { console.log(`  · agreement ${key} — already withdrawn, skipped`); continue; }
            manifest.push({
                registry: agreementRegistry, abi: KEY_REGISTRY_ABI, kind: AGREEMENT_KIND, key, stake: agreementDeposit,
                label: `agreement ${key}`,
            });
        }
    }

    // ── The manifest is the written plan: print it whole before anything moves. ──
    const total = manifest.reduce((sum, m) => sum + m.stake, 0n);
    console.log(`\n${manifest.length} live deposit(s) to withdraw — ${formatEther(total)} ETH returns to ${vault ? 'the vault' : 'the actor'}:`);
    for (const m of manifest) console.log(`  - ${m.label} (${formatEther(m.stake)} ETH)`);
    if (dryRun) { console.log('\nDRY RUN — nothing sent.'); return; }

    for (const m of manifest) {
        if (vault) {
            await vaultExecute({
                publicClient, vault, ownerClients,
                to: m.registry, value: 0n,
                data: encodeFunctionData({ abi: m.abi, functionName: 'withdrawDeposit', args: [m.kind, m.key] }),
                nonce: BigInt(m.key) ^ BigInt(m.kind),
            });
        } else {
            const hash = await walletClient.writeContract({
                address: m.registry, abi: m.abi, functionName: 'withdrawDeposit', args: [m.kind, m.key],
            });
            await publicClient.waitForTransactionReceipt({ hash });
        }
        console.log(`  ✓ ${m.label} — withdrawn`);
    }
    console.log(`\nDone — ${manifest.length} deposit(s) reclaimed (${formatEther(total)} ETH).`);
}

main();
