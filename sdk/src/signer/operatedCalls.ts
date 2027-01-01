/**
 * @figaro-protocol/sdk/signer — the calls an operated wallet may make, by
 * record key.
 *
 * A signer policy pairs each contract address with the 4-byte selectors the
 * gate lets through. The address is a fact about one deployment, read from its
 * record; the functions are a fact about the code. This module states the
 * second ONCE, by the deployment record's key and the function NAME, and
 * computes each selector from the SDK's ABIs, so a policy for any record —
 * a devnet's, a public network's after its redeploy — is derived from this
 * source and that record, never copied from another deployment's policy file.
 * `checkPolicyCalls` reads a published policy against the same source.
 */

import { toFunctionSelector, type Abi, type AbiFunction, type Address, type Hex } from "viem";
import { CORE_ABI, ATTESTATION_COORDINATOR_ABI, BATCH_VERIFIER_ABI } from "../abis.js";
import { KEY_REGISTRY_ABI, MEMBERS_REGISTRY_ABI } from "../registries/abis.js";
import { WITNESS_SWAP_AND_COMMIT_COORDINATOR_ABI } from "../composability/abis.js";
import { MULTICALL3_ABI, MULTICALL3_ADDRESS } from "../orderFee.js";
import { isAddressHex } from "../types.js";
import { APPROVE_SELECTOR } from "./policy.js";

/** Record key → the ABI of the contract the record names there, and the
 *  functions an operated wallet may call on it. */
export const OPERATED_CALLS = {
    /** Commit an order; close a process as its buyer. */
    figaroCore: { abi: CORE_ABI, functions: ["commit", "resolveProcess"] },
    /** Report on a clause of one's own order, as its seller or its buyer. */
    attestationCoordinator: { abi: ATTESTATION_COORDINATOR_ABI, functions: ["attestAsSeller", "attestAsBuyer"] },
    /** Commit with a bond funded by a swap. */
    witnessSwapAndCommitCoordinator: { abi: WITNESS_SWAP_AND_COMMIT_COORDINATOR_ABI, functions: ["swapAndCommit"] },
    /** The list of keys: register a clause, an agreement or a process design
     *  under its kind, and take its stake back. */
    keyRegistry: { abi: KEY_REGISTRY_ABI, functions: ["register", "requestWithdrawal", "withdraw"] },
    /** Publish a member profile under a stake, change it, and take the stake back. */
    membersRegistry: { abi: MEMBERS_REGISTRY_ABI, functions: ["register", "updateProfile", "requestWithdrawal", "withdraw"] },
    /** Submit a proven batch. */
    batchVerifier: { abi: BATCH_VERIFIER_ABI, functions: ["settleBatch"] },
} as const satisfies Record<string, { abi: Abi; functions: readonly string[] }>;

export type OperatedRecordKey = keyof typeof OPERATED_CALLS;

/** The calls that commit an order and read no sender, so Multicall3 may make
 *  them as the last call of an order fee's bundle
 *  (`docs/DESIGN_DECISIONS.md` § 62), by record key and function name. */
export const COMMITTING_CALLS = [
    ["figaroCore", "commit"],
    ["witnessSwapAndCommitCoordinator", "swapAndCommit"],
] as const satisfies readonly (readonly [keyof typeof OPERATED_CALLS, string])[];

/** Multicall3's address, lowercased, and the one selector an operated wallet
 *  may call on it: `aggregate3Value`, which carries the order fee and the
 *  commit. No record names Multicall3: its address is the same on every chain. */
export const MULTICALL3_TARGET = MULTICALL3_ADDRESS.toLowerCase() as Address;
export const AGGREGATE3_VALUE_SELECTOR = selectorOf(MULTICALL3_ABI as Abi, "aggregate3Value", "multicall3");

/** The selectors of `COMMITTING_CALLS`, lowercased. */
export function committingSelectors(): Hex[] {
    return COMMITTING_CALLS.map(([key, name]) => selectorOf(OPERATED_CALLS[key].abi as Abi, name, key));
}

/** The record keys of the two EIP-712 domains a Figaro wallet signs under:
 *  the direct path's and the batch path's. */
export const SIGNING_DOMAINS = ["figaroCore", "batchVerifier"] as const;

/** The selector of the one function named `name` in `abi`, lowercased. */
function selectorOf(abi: Abi, name: string, key: string): Hex {
    return toFunctionSelector(functionNamed(abi, name, key)).toLowerCase() as Hex;
}

/** The one function named `name` in `abi`; an absent or overloaded name is
 *  an error, since a name must pick exactly one selector. */
function functionNamed(abi: Abi, name: string, key: string): AbiFunction {
    const found = abi.filter((i): i is AbiFunction => i.type === "function" && i.name === name);
    if (found.length !== 1) {
        throw new Error(`${key}.${name}: ${found.length === 0 ? "no such function" : `${found.length} overloads`} in the SDK's ABI`);
    }
    return found[0];
}

/** Record key → the selectors of its allowed functions, in the source's
 *  order, lowercased. */
export function operatedSelectors(): Record<OperatedRecordKey, Hex[]> {
    const out = {} as Record<OperatedRecordKey, Hex[]>;
    for (const [key, { abi, functions }] of Object.entries(OPERATED_CALLS) as [OperatedRecordKey, (typeof OPERATED_CALLS)[OperatedRecordKey]][]) {
        out[key] = functions.map((f) => selectorOf(abi as Abi, f, key));
    }
    return out;
}

/** Selector → `recordKey.functionName`, for every selector the source
 *  computes, and `token.approve`. */
export function selectorNames(): Map<Hex, string> {
    const names = new Map<Hex, string>([[APPROVE_SELECTOR, "token.approve"], [AGGREGATE3_VALUE_SELECTOR, "multicall3.aggregate3Value"]]);
    const sels = operatedSelectors();
    for (const [key, list] of Object.entries(sels) as [OperatedRecordKey, Hex[]][]) {
        list.forEach((s, i) => names.set(s, `${key}.${OPERATED_CALLS[key].functions[i]}`));
    }
    return names;
}

/** The part of a signer policy one record decides. */
export interface PolicyCalls {
    verifyingContracts: Address[];
    /** The record's `retiredBatchVerifiers`, lowercased, the live verifier
     *  left out: the policy's list of the same name. */
    retiredBatchVerifiers: Address[];
    contracts: Record<Address, Hex[]>;
    /** Each record key the source names that the record does not hold as an
     *  address. */
    missing: string[];
}

/**
 * The source paired with one record: each named key's address gets its
 * selectors, `token` gets `approve` alone, Multicall3 gets `aggregate3Value`
 * alone, and the signing domains are the
 * record's addresses under `SIGNING_DOMAINS`. A key the record does not hold
 * is listed in `missing`; whether that is an error is the caller's to say.
 */
export function policyCallsFromRecord(record: Record<string, unknown>, token: Address): PolicyCalls {
    const missing: string[] = [];
    const contracts: Record<Address, Hex[]> = {};
    const sels = operatedSelectors();
    for (const key of Object.keys(OPERATED_CALLS) as OperatedRecordKey[]) {
        const addr = record[key];
        if (!isAddressHex(addr)) { missing.push(key); continue; }
        contracts[addr] = sels[key];
    }
    contracts[token] = [APPROVE_SELECTOR];
    contracts[MULTICALL3_TARGET] = [AGGREGATE3_VALUE_SELECTOR];
    const verifyingContracts = SIGNING_DOMAINS.map((k) => record[k]).filter(isAddressHex);
    const live = verifyingContracts.map((a) => a.toLowerCase());
    const listed = Array.isArray(record.retiredBatchVerifiers) ? record.retiredBatchVerifiers : [];
    const retiredBatchVerifiers = [...new Set(listed.filter(isAddressHex).map((a) => a.toLowerCase() as Address))]
        .filter((a) => !live.includes(a));
    return { verifyingContracts, retiredBatchVerifiers, contracts, missing };
}

/** A granted contract whose selectors differ from the source's. `key` is the
 *  record key the source names it by, or null for an address no record key
 *  holds. */
export interface PolicyCallMismatch {
    key: string | null;
    address: Address;
    /** Selectors the policy grants and the source does not compute. */
    policyOnly: Hex[];
    /** `recordKey.function` the source allows and the policy does not grant. */
    sourceOnly: string[];
}

export interface PolicyCallsCheck {
    /** Fail: a key the record holds, granted otherwise than the source says. */
    mismatched: PolicyCallMismatch[];
    /** Fail: a signing domain of the source the policy's `verifyingContracts`
     *  lacks, or an address there the source does not name (by record key,
     *  or the address itself when no key holds it). */
    domains: string[];
    /** Report: a key the source names that the record does not hold. */
    notInRecord: string[];
    /** Report: a granted contract under a record key the source does not name
     *  (a contract the code no longer has, still in that deployment). */
    unnamed: { key: string; address: Address; selectors: Hex[] }[];
}

/**
 * Read a published policy against the source and the record it was made
 * for. The policy's own `token` stands for the approve target, since a
 * record need not name the denomination.
 */
export function checkPolicyCalls(
    policy: { verifyingContracts: readonly string[]; retiredBatchVerifiers?: readonly string[]; contracts: Record<string, readonly string[]>; token: string },
    record: Record<string, unknown>,
): PolicyCallsCheck {
    const lower = (a: string) => a.toLowerCase();
    const derived = policyCallsFromRecord(record, policy.token as Address);
    const names = selectorNames();
    const keyOf = new Map<string, string>();
    for (const [k, v] of Object.entries(record)) if (isAddressHex(v)) keyOf.set(lower(v), k);

    const granted = new Map(Object.entries(policy.contracts).map(([a, s]) => [lower(a), s.map(lower) as Hex[]]));
    const wanted = new Map(Object.entries(derived.contracts).map(([a, s]) => [lower(a), s]));

    const mismatched: PolicyCallMismatch[] = [];
    const unnamed: PolicyCallsCheck["unnamed"] = [];
    for (const addr of new Set([...granted.keys(), ...wanted.keys()])) {
        const have = granted.get(addr) ?? [];
        const want = wanted.get(addr);
        const key = keyOf.get(addr) ?? null;
        if (want === undefined) {
            if (key !== null) { unnamed.push({ key, address: addr as Address, selectors: have }); continue; }
            mismatched.push({ key: null, address: addr as Address, policyOnly: have, sourceOnly: [] });
            continue;
        }
        const policyOnly = have.filter((s) => !want.includes(s));
        const sourceOnly = want.filter((s) => !have.includes(s)).map((s) => names.get(s) ?? s);
        if (policyOnly.length || sourceOnly.length) {
            mismatched.push({ key: lower(policy.token) === addr ? "token" : addr === MULTICALL3_TARGET ? "multicall3" : key, address: addr as Address, policyOnly, sourceOnly });
        }
    }

    const vcs = new Set(policy.verifyingContracts.map(lower));
    const wantVcs = new Set(derived.verifyingContracts.map(lower));
    const domains = [
        ...[...wantVcs].filter((a) => !vcs.has(a)).map((a) => keyOf.get(a) ?? a),
        ...[...vcs].filter((a) => !wantVcs.has(a)).map((a) => keyOf.get(a) ?? a),
    ];

    // The replaced verifiers are compared apart: one the policy lists under
    // `verifyingContracts` would let the wallet begin a process there.
    const replaced = new Set((policy.retiredBatchVerifiers ?? []).map(lower));
    const wantReplaced = new Set<string>(derived.retiredBatchVerifiers);
    domains.push(
        ...[...wantReplaced].filter((a) => !replaced.has(a)).map((a) => `retiredBatchVerifiers ${a}`),
        ...[...replaced].filter((a) => !wantReplaced.has(a)).map((a) => `retiredBatchVerifiers ${a}`),
    );

    return { mismatched, domains, notInRecord: derived.missing, unnamed };
}
