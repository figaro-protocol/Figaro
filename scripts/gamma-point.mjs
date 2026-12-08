#!/usr/bin/env node
// State what one fabricated count costs on a deployment, under the tally the
// rewards counter keeps: one count for each seller of each resolved process
// that names a process design (src/rewards/UsageCounter.sol, "THE TALLY").
//
//   node scripts/gamma-point.mjs deployments/<chainId>.expected.json [--rpc URL]
//       [--record PATH] [--priority-gas-price WEI] [--proof-words K] [--json]
//
// What a count costs, and what the code gives for each part.
//
//   1. Gas, per count, at the chain's present gas price. On the batch path a
//      count rides one process: its commit, its resolve and its usage claim.
//      Two figures are stated, each in gas:
//        g1  a process of one order, the first order of its process: a commit
//            entry, a signed resolve of one order, a usage claim naming the
//            process design with a proof of --proof-words words (default 0, a
//            one-leaf agreement), and one use the counter counts;
//        gn  one more seller in a process already made: a commit entry, its
//            commitment inside the resolve, a usage claim naming no process
//            design (the counter matches it by its signed processId), and one
//            use. As the sellers of one process grow, the gas per count falls
//            toward gn.
//      Every constant is read from the relay's gas plan
//      (prover/sequencer/src/gas.rs, `settle_gas_estimate`) and the stream's
//      grammar and widths (prover/lib/src/operation_stream.rs), never copied
//      here. The batch's fixed costs (the proof's verification, the call's
//      execution) spread over the batch, and each wallet's net position is per
//      wallet and per batch, not per count; both are left out. The relay's
//      constants are ceilings on the chain's charge, and SETTLE_GAS_PER_USE is
//      the dearest use, so g1 and gn are ceilings on the least marginal gas.
//      The stream's quadratic memory term is a property of the batch's size
//      and is left out.
//
//   2. The stakes, held over the seasoning time. A seller counts only once
//      its member stake has stood the seasoning time S, and a process design
//      only once its registration has; the member stake returns only T after a
//      request to withdraw (src/registries/MembersRegistry.sol). So each seller
//      wallet holds the member stake D for at least S + T, and the process
//      design holds its stake K for at least S. The counter counts one seller
//      in any number of processes, so these stakes are shared across every
//      count they carry, and no rule bounds that number.
//      Their time value needs a rate of return on the chain's own currency.
//      The repository holds none, so this script states the amount and the
//      least time each stake is held, and leaves their time value out.
//
//   Left out, and why: the time value of the bonds a process locks (a rate the
//   repository does not hold; every bond is refunded at the closing), the gas
//   of the direct path (no gas plan in the repository states it per count),
//   and the design stake's time past S, which depends on when the period
//   closes and the claim is sent.
//
// Inputs, each printed beside its source:
//   D, T     registries.membersRegistrationDeposit and membersWithdrawalCooldown
//            of the expectations file;
//   K        registries.keyRegistrationDeposit of the expectations file;
//   S        usageCounter.seasoning of the expectations file, checked against
//            the SEASONING constant of script/DeployBase.s.sol and, when the
//            deployment record (--record, else deployments/<chainId>.json
//            beside the expectations file) names a counter, against the
//            deployed UsageCounter's seasoning();
//   gas price the latest block's base gas price plus a priority gas price:
//            --priority-gas-price, else the node's eth_maxPriorityFeePerGas.
//
// It sends nothing and writes nothing. --json prints the result as JSON, which
// the public deploy wrappers keep beside the record they wrote as
// <chainId>.gamma-point.json (`keep_gamma_point`, scripts/deploy-common.sh;
// docs/RELEASE_READINESS.md Task 3).
// scripts/test-gamma-point.mjs holds the arithmetic and the source reads.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { withUrlHosts } from "./url-host.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const GAS_PLAN_FILE = "prover/sequencer/src/gas.rs";
export const STREAM_FILE = "prover/lib/src/operation_stream.rs";
export const DEPLOY_SCRIPT = "script/DeployBase.s.sol";

/** The relay's constants g1 and gn are built from, by name, as gas.rs declares them. */
export const GAS_PLAN_NAMES = [
    "SETTLE_GAS_PER_USE",
    "SETTLE_GAS_PER_STREAM_WORD",
    "SETTLE_GAS_PER_STREAM_COMMIT",
    "SETTLE_GAS_PER_STREAM_RESOLVED_ORDER",
    "SETTLE_GAS_PER_STREAM_RESOLUTION",
    "SETTLE_GAS_PER_STREAM_CLAIM",
    "CALLDATA_NONZERO_BYTE_GAS",
];

/** What the script leaves out, stated in its output as well as its header. */
export const LEFT_OUT = [
    "the time value of the member stake and the design stake: the repository holds no rate of return",
    "the time value of the bonds a process locks: the repository holds no rate of return, and every bond is refunded at the closing",
    "the batch's fixed costs and each wallet's net position: they are per batch and per wallet, not per count",
    "the gas of the direct path: no gas plan in the repository states it per count",
];

/** `const NAME: u64 = 120_000;` (with or without `pub`) in a Rust source, by name. */
export function readRustConstants(file, names) {
    const src = fs.readFileSync(path.resolve(root, file), "utf8");
    const out = {};
    for (const name of names) {
        const m = src.match(new RegExp(`(?:pub\\s+)?const\\s+${name}\\s*:\\s*\\w+\\s*=\\s*([^;]+);`));
        if (!m) throw new Error(`${file} declares no constant ${name}`);
        const expr = m[1].trim();
        if (!/^[0-9_+\s]+$/.test(expr)) throw new Error(`${file}: ${name} is not a sum of integers: ${expr}`);
        out[name] = expr.split("+").reduce((a, t) => a + BigInt(t.trim().replace(/_/g, "")), 0n);
    }
    return out;
}

/** The gas plan's constants and the stream's widths, read from their sources. */
export function readGasInputs() {
    return {
        plan: readRustConstants(GAS_PLAN_FILE, GAS_PLAN_NAMES),
        stream: readRustConstants(STREAM_FILE, ["COMMITMENT_BYTES", "SIGNATURE_BYTES"]),
    };
}

/**
 * The stream bytes one count adds, by the grammar in operation_stream.rs:
 *   0x01 commitment sig sig                               (Commit)
 *   0x02 processId(32) sig count(2) commitment            (Resolve, one order)
 *   0x03 commitment 0x01 agreementHash(32) processDesignHash(32) count(2) word(32)*k
 *                                                         (UsageClaim, a first order)
 *   0x03 commitment 0x00                                  (UsageClaim, a later order)
 * `first` is a process of one order; `further` is one more order of a process
 * already made, whose resolve carries one more commitment.
 */
export function countStreamBytes({ COMMITMENT_BYTES: c, SIGNATURE_BYTES: s }, proofWords = 0n) {
    const commit = 1n + c + 2n * s;
    const first = {
        commit,
        resolve: 1n + 32n + s + 2n + c,
        claim: 1n + c + 1n + 32n + 32n + 2n + 32n * BigInt(proofWords),
    };
    const further = { commit, resolve: c, claim: 1n + c + 1n };
    const total = (b) => b.commit + b.resolve + b.claim;
    return { first: { ...first, total: total(first) }, further: { ...further, total: total(further) } };
}

function gasOf(plan, totalBytes, entries) {
    const parts = {
        calldata: totalBytes * plan.CALLDATA_NONZERO_BYTE_GAS,
        // the stream's linear term, per byte: words · SETTLE_GAS_PER_STREAM_WORD over 32 bytes a word
        streamWords: (totalBytes * plan.SETTLE_GAS_PER_STREAM_WORD + 31n) / 32n,
        entries,
        use: plan.SETTLE_GAS_PER_USE,
    };
    return { parts, gas: parts.calldata + parts.streamWords + parts.entries + parts.use };
}

/** g1 and gn in gas: what `settle_gas_estimate` adds for one more count of each kind. */
export function countGas({ plan, stream }, proofWords = 0n) {
    const bytes = countStreamBytes(stream, proofWords);
    const first = gasOf(
        plan,
        bytes.first.total,
        plan.SETTLE_GAS_PER_STREAM_COMMIT +
            plan.SETTLE_GAS_PER_STREAM_RESOLVED_ORDER +
            plan.SETTLE_GAS_PER_STREAM_RESOLUTION +
            plan.SETTLE_GAS_PER_STREAM_CLAIM,
    );
    const further = gasOf(
        plan,
        bytes.further.total,
        plan.SETTLE_GAS_PER_STREAM_COMMIT + plan.SETTLE_GAS_PER_STREAM_RESOLVED_ORDER + plan.SETTLE_GAS_PER_STREAM_CLAIM,
    );
    return { bytes, first, further };
}

const need = (inputs, names) => {
    const missing = names.filter((n) => inputs[n] === undefined || inputs[n] === null || inputs[n] === "");
    if (missing.length) throw new Error(`missing input: ${missing.join(", ")}`);
};

/**
 * The stakes a fabricator holds, and for how long at least, in wei and seconds.
 * A seller wallet's member stake D stands S before its first count and returns
 * T after a request to withdraw; a process design's stake K stands S before
 * its first count. Throws on a missing input.
 */
export function stakesHeld({ D, T, K, S }) {
    need({ D, T, K, S }, ["D", "T", "K", "S"]);
    for (const [n, v] of Object.entries({ D, T, K, S })) if (BigInt(v) < 0n) throw new Error(`${n} must not be negative`);
    return {
        member: { wei: BigInt(D), seconds: BigInt(S) + BigInt(T) },
        design: { wei: BigInt(K), seconds: BigInt(S) },
    };
}

/** The SEASONING constant the deploy script builds the counter with, in seconds. */
export function seasoningFromDeployScript(file = DEPLOY_SCRIPT) {
    const src = fs.readFileSync(path.resolve(root, file), "utf8");
    const units = { days: 86_400n, weeks: 604_800n, hours: 3_600n };
    const m = src.match(/uint64\s+(?:(?:internal|private|public)\s+)?constant\s+SEASONING\s*=\s*([0-9_]+)\s*(days|weeks|hours)\s*;/);
    if (!m) throw new Error(`${file} states no SEASONING constant this script can read`);
    return BigInt(m[1].replace(/_/g, "")) * units[m[2]];
}

/** The member stake, the wait, the design stake and the seasoning from an expectations file. */
export function readExpectations(file) {
    const plan = JSON.parse(fs.readFileSync(file, "utf8"));
    const r = plan.registries ?? {};
    const u = plan.usageCounter ?? {};
    const out = {
        chainId: plan.chainId,
        D: r.membersRegistrationDeposit,
        T: r.membersWithdrawalCooldown,
        K: r.keyRegistrationDeposit,
        S: u.seasoning,
    };
    need(out, ["chainId", "D", "T", "K", "S"]);
    return { ...out, D: BigInt(out.D), T: BigInt(out.T), K: BigInt(out.K), S: BigInt(out.S) };
}

const eth = (wei) => `${(Number(wei) / 1e18).toPrecision(6)} ETH`;
const gwei = (wei) => `${wei} wei (${(Number(wei) / 1e9).toPrecision(6)} gwei)`;
const days = (s) => `${s} s (${Number(s) / 86400} days)`;

function parseArgs(argv) {
    const args = { positional: [] };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === "--json") args.json = true;
        else if (a.startsWith("--")) args[a.slice(2)] = argv[++i];
        else args.positional.push(a);
    }
    return args;
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    const file = args.positional[0];
    if (!file) throw new Error("usage: node scripts/gamma-point.mjs deployments/<chainId>.expected.json [--rpc URL] [--record PATH]");
    const exp = readExpectations(file);
    const scriptS = seasoningFromDeployScript();
    if (scriptS !== exp.S) throw new Error(`${file} names a seasoning of ${exp.S} s, ${DEPLOY_SCRIPT} builds ${scriptS} s`);
    const recordFile = args.record ?? path.join(path.dirname(file), `${exp.chainId}.json`);
    const record = fs.existsSync(recordFile) ? JSON.parse(fs.readFileSync(recordFile, "utf8")) : null;
    const rpc = args.rpc ?? process.env.RPC_URL ?? record?.rpcUrl;
    if (!rpc) throw new Error("no RPC: pass --rpc, set RPC_URL, or keep an rpcUrl in the deployment record");

    const { createPublicClient, http } = await import("viem");
    const client = createPublicClient({ transport: http(rpc) });
    const chainId = await client.getChainId();
    if (chainId !== Number(exp.chainId)) throw new Error(`the RPC serves chain ${chainId}, the file names ${exp.chainId}`);

    let seasoningSource = `${file} usageCounter.seasoning, equal to ${DEPLOY_SCRIPT} SEASONING`;
    if (record?.usageCounter) {
        // The counter's own ABI, from the SDK's build output.
        const { USAGE_COUNTER_ABI } = await import("../sdk/dist/index.js");
        const onChain = BigInt(await client.readContract({ address: record.usageCounter, abi: USAGE_COUNTER_ABI, functionName: "seasoning" }));
        if (onChain !== exp.S) throw new Error(`the deployed UsageCounter's seasoning is ${onChain} s, ${file} names ${exp.S} s`);
        seasoningSource += ` and to UsageCounter ${record.usageCounter} seasoning()`;
    }

    const block = await client.getBlock({ blockTag: "latest" });
    const baseGasPrice = block.baseFeePerGas;
    if (baseGasPrice == null) throw new Error("the latest block carries no base gas price");
    const priorityGiven = args["priority-gas-price"] !== undefined;
    const priority = priorityGiven
        ? BigInt(args["priority-gas-price"])
        : BigInt(await client.request({ method: "eth_maxPriorityFeePerGas" }));
    const gasPrice = baseGasPrice + priority;

    const proofWords = BigInt(args["proof-words"] ?? 0);
    const gas = countGas(readGasInputs(), proofWords);
    const stakes = stakesHeld(exp);
    const str = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v.toString()]));

    const result = {
        chainId: exp.chainId,
        block: { number: block.number.toString(), timestamp: block.timestamp.toString() },
        inputs: {
            D: { wei: exp.D.toString(), source: `${file} registries.membersRegistrationDeposit` },
            T: { seconds: exp.T.toString(), source: `${file} registries.membersWithdrawalCooldown` },
            K: { wei: exp.K.toString(), source: `${file} registries.keyRegistrationDeposit` },
            S: { seconds: exp.S.toString(), source: seasoningSource },
            baseGasPrice: { wei: baseGasPrice.toString(), source: `block ${block.number} baseFeePerGas` },
            priorityGasPrice: { wei: priority.toString(), source: priorityGiven ? "--priority-gas-price" : "the node's eth_maxPriorityFeePerGas" },
            gasPlan: `${GAS_PLAN_FILE} and ${STREAM_FILE}`,
        },
        gasPerCount: {
            first: {
                about: `a process of one order: one commit, one signed resolve of one order, one usage claim naming the process design with ${proofWords} proof words, one use`,
                gas: gas.first.gas.toString(),
                wei: (gas.first.gas * gasPrice).toString(),
                streamBytes: str(gas.bytes.first),
                parts: str(gas.first.parts),
            },
            further: {
                about: "one more seller in a process already made: one commit, its commitment in the resolve, one usage claim naming no process design, one use",
                gas: gas.further.gas.toString(),
                wei: (gas.further.gas * gasPrice).toString(),
                streamBytes: str(gas.bytes.further),
                parts: str(gas.further.parts),
            },
        },
        stakesHeld: {
            about: "the least each stake is held; shared across every count it carries, which no rule bounds",
            memberStakePerSellerWallet: { wei: stakes.member.wei.toString(), leastSeconds: stakes.member.seconds.toString(), why: "S before the first count, then T after a request to withdraw" },
            designStake: { wei: stakes.design.wei.toString(), leastSeconds: stakes.design.seconds.toString(), why: "S before the first count" },
        },
        leftOut: LEFT_OUT,
    };

    if (args.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
    }
    console.log(`The cost of one fabricated count, chain ${exp.chainId}, block ${block.number}`);
    console.log(`  D      ${eth(exp.D)}  ← ${result.inputs.D.source}`);
    console.log(`  T      ${days(exp.T)}  ← ${result.inputs.T.source}`);
    console.log(`  K      ${eth(exp.K)}  ← ${result.inputs.K.source}`);
    console.log(`  S      ${days(exp.S)}  ← ${seasoningSource}`);
    console.log(`  gas price  ${gwei(gasPrice)} = base ${gwei(baseGasPrice)} + priority ${gwei(priority)} (${result.inputs.priorityGasPrice.source})`);
    for (const [name, g] of [["g1", gas.first], ["gn", gas.further]]) {
        const key = name === "g1" ? "first" : "further";
        console.log(`  ${name}     ${g.gas} gas × gas price = ${eth(g.gas * gasPrice)}  (${result.gasPerCount[key].about})`);
        console.log(`         calldata ${g.parts.calldata} + stream words ${g.parts.streamWords} + entries ${g.parts.entries} + use ${g.parts.use}`);
    }
    console.log(`  member stake per seller wallet  ${eth(stakes.member.wei)} held at least ${days(stakes.member.seconds)} (S + T)`);
    console.log(`  design stake                    ${eth(stakes.design.wei)} held at least ${days(stakes.design.seconds)} (S)`);
    console.log("  Both stakes are shared across every count they carry, and no rule bounds that number.");
    console.log("  Left out:");
    for (const l of LEFT_OUT) console.log(`    - ${l}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main().catch((e) => {
        // An RPC error quotes the endpoint, whose path or query can carry a key.
        console.error(withUrlHosts(e.message));
        process.exit(1);
    });
}
