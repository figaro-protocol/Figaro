#!/usr/bin/env node
// The deployed addresses, read from forge's broadcast file instead of forge's
// stdout. A broadcast that stopped part way and was continued with
// `forge script --resume` does not print the addresses of the contracts that
// landed before the stop; the broadcast file (broadcast/<Script>.s.sol/<chainId>/
// run-latest.json) holds every creation and its receipt.
//
//   node scripts/broadcast-addresses.mjs <run-latest.json> --chain-id <id> \
//        --founder <addr> --supporters <addr> --dao <addr>
//
// It prints the lines scripts/deploy-common.sh's parse_stack_addresses reads from
// the script's summary (NEXT_PUBLIC_*=<address>, FLORIN_GENESIS_*_WEI=<n>), plus
// DEPLOYMENT_BLOCK=<n> (the lowest block of a creation) and NEXT_PUBLIC_DAO_TREASURY
// (the wallet the script was handed as DAO_WALLET), so the wrapper reads one format
// from either source. It exits 1, naming the contract, when a contract the record
// needs (VERIFIED_CONTRACTS, scripts/verify-etherscan.mjs) has no creation, has
// more than one, or has a creation whose receipt is absent or not status 0x1.
// A contract created only where a variable is set (the swap coordinator, only
// with SWAP_ROUTER) and absent from the file is left out, and no line is printed
// for it; the wrapper's read-back then refuses it when SWAP_ROUTER is set
// (_expect_swap_wiring, scripts/deploy-common.sh).
// The genesis balances are read from the mint calls of the file, by recipient.

import fs from "node:fs";
import { VERIFIED_CONTRACTS } from "./verify-etherscan.mjs";
import { isProgram } from "./run-as-program.mjs";

/** Record key → the line the script prints for it. */
export const PRINTED_NAMES = {
    figaroCore: "NEXT_PUBLIC_FIGARO_CORE",
    attestationCoordinator: "NEXT_PUBLIC_ATTESTATION_COORDINATOR",
    keyRegistry: "NEXT_PUBLIC_KEY_REGISTRY",
    membersRegistry: "NEXT_PUBLIC_MEMBERS_REGISTRY",
    florinToken: "NEXT_PUBLIC_FLORIN_TOKEN_ADDRESS",
    usageCounter: "NEXT_PUBLIC_USAGE_COUNTER",
    rpgfMinter: "NEXT_PUBLIC_RPGF_MINTER",
    batchVerifier: "NEXT_PUBLIC_BATCH_VERIFIER",
    witnessSwapAndCommitCoordinator: "NEXT_PUBLIC_WITNESS_SWAP_AND_COMMIT_COORDINATOR",
};

const lower = (s) => String(s).toLowerCase();

/** record key → address, from a parsed broadcast run. Throws an Error naming the fault. */
export function addressesFromBroadcast(run, { chainId } = {}) {
    if (chainId !== undefined && Number(run.chain) !== Number(chainId)) {
        throw new Error(`the broadcast file is for chain ${run.chain}, not ${chainId}`);
    }
    const receipts = new Map((run.receipts ?? []).map((r) => [lower(r.transactionHash), r]));
    const creates = (run.transactions ?? []).filter(
        (t) => t.transactionType === "CREATE" || t.transactionType === "CREATE2");
    const out = {};
    const blocks = [];
    for (const { key, name, optional } of VERIFIED_CONTRACTS) {
        const found = creates.filter((t) => t.contractName === name);
        if (found.length === 0 && optional) continue;
        if (found.length === 0) throw new Error(`${name}: no creation in the broadcast file`);
        if (found.length > 1) throw new Error(`${name}: ${found.length} creations in the broadcast file, which one stands is ambiguous`);
        const [tx] = found;
        const receipt = receipts.get(lower(tx.hash));
        if (!receipt) throw new Error(`${name}: creation ${tx.hash} has no receipt (the broadcast stopped before it landed)`);
        if (receipt.status !== "0x1") throw new Error(`${name}: creation ${tx.hash} has receipt status ${receipt.status}, not 0x1`);
        if (!/^0x[0-9a-fA-F]{40}$/.test(tx.contractAddress ?? "")) throw new Error(`${name}: creation ${tx.hash} carries no address`);
        out[key] = tx.contractAddress;
        blocks.push(parseInt(receipt.blockNumber, 16));
    }
    out.deploymentBlock = Math.min(...blocks);
    return out;
}

/** The genesis balances, by recipient, from the file's mint(address,uint256) calls. */
export function genesisFromBroadcast(run, { founder, supporters, dao }) {
    const mints = new Map();
    for (const t of run.transactions ?? []) {
        if (t.transactionType === "CALL" && t.function === "mint(address,uint256)") {
            mints.set(lower(t.arguments[0]), t.arguments[1]);
        }
    }
    const pick = (label, who) => {
        const v = mints.get(lower(who));
        if (v === undefined) throw new Error(`no genesis mint to the ${label} wallet ${who} in the broadcast file`);
        return v;
    };
    return { founder: pick("founder", founder), supporters: pick("supporters", supporters), dao: pick("dao", dao) };
}

/** The lines parse_stack_addresses reads. */
export function printedLines(map, genesis, dao) {
    return [
        ...VERIFIED_CONTRACTS.filter(({ key }) => map[key]).map(({ key }) => `${PRINTED_NAMES[key]}=${map[key]}`),
        `NEXT_PUBLIC_DAO_TREASURY=${dao}`,
        `FLORIN_GENESIS_FOUNDER_WEI=${genesis.founder}`,
        `FLORIN_GENESIS_SUPPORTERS_WEI=${genesis.supporters}`,
        `FLORIN_GENESIS_DAO_WEI=${genesis.dao}`,
        `DEPLOYMENT_BLOCK=${map.deploymentBlock}`,
    ].join("\n");
}

function main() {
    const argv = process.argv.slice(2);
    const opt = {};
    const pos = [];
    for (let i = 0; i < argv.length; i++) {
        if (argv[i].startsWith("--")) opt[argv[i].slice(2)] = argv[++i];
        else pos.push(argv[i]);
    }
    try {
        if (!pos[0] || !opt["chain-id"] || !opt.founder || !opt.supporters || !opt.dao) {
            throw new Error("usage: broadcast-addresses.mjs <run-latest.json> --chain-id <id> --founder <addr> --supporters <addr> --dao <addr>");
        }
        const run = JSON.parse(fs.readFileSync(pos[0], "utf8"));
        const map = addressesFromBroadcast(run, { chainId: opt["chain-id"] });
        const genesis = genesisFromBroadcast(run, opt);
        console.log(printedLines(map, genesis, opt.dao));
    } catch (e) {
        console.error(`❌ ${e.message}`);
        process.exit(1);
    }
}

if (isProgram(import.meta.url)) main();
