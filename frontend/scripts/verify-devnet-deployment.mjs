#!/usr/bin/env node

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { ENV_LOCAL_PATH, readEnvLocal } from '../../scripts/env-local.mjs';
import { isAddressHex } from '../../scripts/same-hex.mjs';
import { errorMessage } from '../../sdk/src/errorMessage.ts';
import { DEVNET_RPC_URL } from '../../scripts/devnet-rpc.mjs';
import { noCode } from '../../scripts/no-code.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rpcUrl = process.env.RPC_URL ?? DEVNET_RPC_URL;
const expectedChainId = '0x7a69';

const requiredContracts = [
    { key: 'NEXT_PUBLIC_FIGARO_CORE', label: 'FigaroCore' },
    { key: 'NEXT_PUBLIC_TOKEN_ADDRESS', label: 'MockERC20' },
    { key: 'NEXT_PUBLIC_PERMIT_TOKEN_ADDRESS', label: 'MockPermitToken' },
    { key: 'NEXT_PUBLIC_ATTESTATION_COORDINATOR', label: 'AttestationCoordinator' },
];

const optionalContracts = [
    { key: 'NEXT_PUBLIC_KEY_REGISTRY', label: 'KeyRegistry, the list of keys' },
    { key: 'NEXT_PUBLIC_MEMBERS_REGISTRY', label: 'MembersRegistry' },
];

function fail(message) {
    console.error(`\n[devnet-preflight] ${message}`);
    console.error('[devnet-preflight] Expected local setup:');
    console.error('[devnet-preflight]   1. Start Anvil: anvil --port 8545');
    console.error('[devnet-preflight]   2. Redeploy from repo root: ./deploy-local.sh');
    console.error('[devnet-preflight]   3. Restart the frontend if .env.local changed');
    process.exit(1);
}

async function rpc(method, params = []) {
    let response;
    try {
        response = await fetch(rpcUrl, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method,
                params,
            }),
        });
    } catch (error) {
        fail(`Could not reach RPC at ${rpcUrl}: ${errorMessage(error)}`);
    }

    if (!response.ok) {
        fail(`RPC at ${rpcUrl} returned HTTP ${response.status}.`);
    }

    const payload = await response.json();
    if (payload.error) {
        fail(`RPC ${method} failed: ${payload.error.message || JSON.stringify(payload.error)}`);
    }

    return payload.result;
}

async function main() {
    if (!fs.existsSync(ENV_LOCAL_PATH)) {
        fail(`Missing ${path.relative(path.resolve(__dirname, '..'), ENV_LOCAL_PATH)}.`);
    }
    const env = readEnvLocal();

    for (const contract of requiredContracts) {
        const value = env[contract.key];
        if (!value) {
            fail(`Missing required ${contract.key} in .env.local.`);
        }
        if (!isAddressHex(value)) {
            fail(`${contract.key} is not a valid Ethereum address: ${value}`);
        }
    }

    for (const contract of optionalContracts) {
        const value = env[contract.key];
        if (value && !isAddressHex(value)) {
            fail(`${contract.key} is not a valid Ethereum address: ${value}`);
        }
    }

    const chainId = await rpc('eth_chainId');
    if (chainId !== expectedChainId) {
        fail(`RPC ${rpcUrl} is on chain ${chainId}, expected ${expectedChainId} (31337).`);
    }

    const configuredContracts = [...requiredContracts, ...optionalContracts]
        .map((contract) => ({ ...contract, address: env[contract.key] }))
        .filter((contract) => Boolean(contract.address));

    const missingCode = [];
    for (const contract of configuredContracts) {
        const code = await rpc('eth_getCode', [contract.address, 'latest']);
        if (noCode(code)) {
            missingCode.push(`${contract.label} (${contract.key}=${contract.address})`);
        }
    }

    if (missingCode.length > 0) {
        fail(`Configured contracts have no bytecode on ${rpcUrl}:\n[devnet-preflight]   ${missingCode.join('\n[devnet-preflight]   ')}`);
    }

    console.log(`[devnet-preflight] Verified ${configuredContracts.length} contract addresses against ${rpcUrl}.`);
}

await main();