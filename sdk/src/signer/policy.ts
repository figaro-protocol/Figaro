/**
 * @figaro-protocol/sdk/signer — the out-of-model policy.
 *
 * The policy is CONFIGURATION THE MODEL CANNOT REACH: a JSON file the signer
 * process owns, loaded at start, validated strictly — a malformed policy
 * refuses to start rather than defaulting anything open. Everything the gate
 * decides (sdk/README.md § "`@figaro-protocol/sdk/signer` — The Policy Signer")
 * derives from this object plus the request; nothing is decided by the model
 * that proposes the signature.
 */

import type { Address, Hex } from "viem";
import { isAddressHex, isPlainRecord, isQuantityString } from "../types.js";

/** Value ceilings, all amounts as decimal strings in base units.
 *
 *  Token risk (approvals at their amount, bonds at the wallet's side of the
 *  2× math) counts against `perAction`/`perPeriod` in the denomination's
 *  base units. Native risk (a transaction's `value` — registry stakes — plus
 *  the most gas it can cost) counts against `perActionNative` /
 *  `perPeriodNative` in wei; ABSENT means ZERO — every transaction that
 *  costs gas is refused unless the policy grants a native ceiling. */
export interface SignerCeilings {
    perAction: string;
    perPeriod: string;
    periodSecs: number;
    perActionNative?: string;
    perPeriodNative?: string;
}

/** The EIP-712 structs the gate reads, each by its primary type: the
 *  Commitment (both paths), and the batch path's resolve and attestation
 *  authorizations. A type outside this list is never signed. */
export const GATED_PRIMARY_TYPES = ["Commitment", "ResolveProcess", "AttestSeller", "AttestBuyer"] as const;
export type GatedPrimaryType = (typeof GATED_PRIMARY_TYPES)[number];

/**
 * The signer policy — JSON alongside the deployment record.
 *
 * `verifyingContracts` carries BOTH EIP-712 domains a Figaro wallet signs
 * under: `FigaroCore` (the direct path) and `FigaroBatchVerifier` (the batch
 * universe signs over the VERIFIER's domain). A typed-data
 * request binding any other domain is refused outright.
 */
export interface SignerPolicy {
    chainId: number;
    /** EIP-712 verifyingContract allowlist (lowercased at validation). */
    verifyingContracts: Address[];
    /** The batch verifiers the deployment replaced (lowercased at
     *  validation), from its record's `retiredBatchVerifiers`. A process
     *  committed through one stays there until its buyer resolves it, so the
     *  wallet signs under such a verifier's domain for a process it already
     *  holds: an attestation, a resolve, and a further order (a Commitment
     *  that names a process). A Commitment that begins a process is refused
     *  there. Absent when the deployment replaced none. */
    retiredBatchVerifiers?: Address[];
    /** Transaction targets: address → allowed 4-byte selectors (lowercased). */
    contracts: Record<Address, Hex[]>;
    /** The denomination whose `approve` amounts are counted as risk. Its
     *  entry in `contracts`, if any, may allowlist `approve` alone. */
    token: Address;
    ceilings: SignerCeilings;
    /** Egress allowlist, consumed by the sandbox wrapper (validated here so
     *  one file carries the whole boundary). */
    egress: string[];
    /** The RPC the simulation veto calls — part of the egress boundary. */
    rpcUrl: string;
    /** The EIP-712 primary types the wallet may sign, a subset of
     *  `GATED_PRIMARY_TYPES`; absent means all four, and an empty list signs
     *  no typed data. The resolve and attestation structs name no party: a
     *  `ResolveProcess` carries the process id and the cumulative value, an
     *  attestation the order, the clause, the stage and the content. The
     *  process id is the root Commitment's digest, so the gate cannot tell
     *  from the message whether the wallet is the buyer. A wallet that must
     *  never resolve or attest, such as a buyer's agent a prompt could steer,
     *  leaves those types out. */
    primaryTypes?: GatedPrimaryType[];
}

export type PolicyResult =
    | { ok: true; policy: SignerPolicy }
    | { ok: false; errors: string[] };

/** `approve(address,uint256)` — the one selector whose calldata is risk, and
 *  so the one selector a policy may allowlist on its denomination `token`. */
export const APPROVE_SELECTOR: Hex = "0x095ea7b3";

const SELECTOR_RE = /^0x[0-9a-fA-F]{8}$/;
const DECIMAL_RE = /^[0-9]+$/;


/** Whether the policy forbids a primary type the gate reads: one its
 *  `primaryTypes` leaves out. A policy with no list forbids none, and a type
 *  the gate does not read is left to the gate's own refusal. */
export function policyForbidsPrimaryType(policy: SignerPolicy, primaryType: string): boolean {
    if (policy.primaryTypes === undefined) return false;
    return (GATED_PRIMARY_TYPES as readonly string[]).includes(primaryType)
        && !(policy.primaryTypes as readonly string[]).includes(primaryType);
}

/** The fields of a transaction that hold a quantity. The gate refuses one it
 *  cannot read, and the daemon revives exactly these off the wire. */
export const QUANTITY_TX_FIELDS = [
    "value", "gas", "maxFeePerGas", "maxPriorityFeePerGas", "gasPrice", "nonce", "chainId",
] as const;

/** A quantity in one of the spellings the signer reads, or null: a
 *  non-negative bigint or safe integer, or digits in decimal or 0x hex. The
 *  one reading of the gate that judges a request and the daemon that signs it. */
export function readQuantity(v: unknown): bigint | null {
    if (typeof v === "bigint") return v;
    if (typeof v === "number" && Number.isSafeInteger(v) && v >= 0) return BigInt(v);
    if (isQuantityString(v)) return BigInt(v);
    return null;
}

/** Parse a non-negative decimal-string amount, or null. */
export function parseAmount(v: unknown): bigint | null {
    if (typeof v !== "string" || !DECIMAL_RE.test(v)) return null;
    return BigInt(v);
}

/**
 * Validate an untrusted policy object into a `SignerPolicy` with every
 * address and selector lowercased (comparisons downstream are exact). Strict:
 * unknown top-level keys are errors — a typo must fail loudly, not silently
 * grant nothing.
 */
export function validatePolicy(raw: unknown): PolicyResult {
    const errors: string[] = [];
    if (!isPlainRecord(raw)) return { ok: false, errors: ["policy must be a JSON object"] };

    const KNOWN = new Set([
        "chainId", "verifyingContracts", "retiredBatchVerifiers", "contracts", "token", "ceilings", "egress", "rpcUrl", "primaryTypes",
    ]);
    for (const key of Object.keys(raw)) {
        if (!KNOWN.has(key)) errors.push(`unknown key: ${key}`);
    }

    const chainId = raw.chainId;
    if (typeof chainId !== "number" || !Number.isInteger(chainId) || chainId <= 0) {
        errors.push("chainId must be a positive integer");
    }

    const vcs: Address[] = [];
    if (!Array.isArray(raw.verifyingContracts) || raw.verifyingContracts.length === 0) {
        errors.push("verifyingContracts must be a non-empty array");
    } else {
        for (const a of raw.verifyingContracts) {
            if (!isAddressHex(a)) {
                errors.push(`verifyingContracts: not an address: ${String(a)}`);
            } else {
                vcs.push(a.toLowerCase() as Address);
            }
        }
    }

    const retired: Address[] = [];
    if (raw.retiredBatchVerifiers !== undefined && !Array.isArray(raw.retiredBatchVerifiers)) {
        errors.push("retiredBatchVerifiers must be an array of addresses when present");
    } else if (raw.retiredBatchVerifiers !== undefined) {
        for (const a of raw.retiredBatchVerifiers as unknown[]) {
            if (!isAddressHex(a)) {
                errors.push(`retiredBatchVerifiers: not an address: ${String(a)}`);
            } else if (vcs.includes(a.toLowerCase() as Address)) {
                // One address cannot be both: under `verifyingContracts` the
                // wallet begins a process, under this list it never does.
                errors.push(`retiredBatchVerifiers: ${a} is also in verifyingContracts`);
            } else if (!retired.includes(a.toLowerCase() as Address)) {
                retired.push(a.toLowerCase() as Address);
            }
        }
    }

    const contracts: Record<Address, Hex[]> = {};
    if (!isPlainRecord(raw.contracts) || Object.keys(raw.contracts).length === 0) {
        errors.push("contracts must be a non-empty object of address → selectors");
    } else {
        for (const [addr, sels] of Object.entries(raw.contracts)) {
            if (!isAddressHex(addr)) {
                errors.push(`contracts: not an address: ${addr}`);
                continue;
            }
            if (!Array.isArray(sels) || sels.length === 0) {
                errors.push(`contracts[${addr}]: selectors must be a non-empty array`);
                continue;
            }
            const clean: Hex[] = [];
            for (const s of sels) {
                if (typeof s !== "string" || !SELECTOR_RE.test(s)) {
                    errors.push(`contracts[${addr}]: not a 4-byte selector: ${String(s)}`);
                } else {
                    clean.push(s.toLowerCase() as Hex);
                }
            }
            contracts[addr.toLowerCase() as Address] = clean;
        }
    }

    let token: Address | null = null;
    if (!isAddressHex(raw.token)) {
        errors.push("token must be an address");
    } else {
        token = raw.token.toLowerCase() as Address;
    }

    // The gate prices the denomination's outflow by counting every `approve`
    // at its amount, which bounds it only while value leaves the wallet by
    // allowance alone. Any other selector on the token (`transfer`,
    // `increaseAllowance`, `permit`) moves value the gate would count as
    // zero, so a policy allowlisting one refuses to load.
    if (token !== null && contracts[token] !== undefined) {
        for (const s of contracts[token]) {
            if (s !== APPROVE_SELECTOR) {
                errors.push(
                    `contracts[${token}]: selector ${s} on the denomination token is not one the gate can price — only approve (${APPROVE_SELECTOR}) is allowed`,
                );
            }
        }
    }

    let ceilings: SignerCeilings | null = null;
    if (!isPlainRecord(raw.ceilings)) {
        errors.push("ceilings must be an object");
    } else {
        const c = raw.ceilings;
        const perAction = parseAmount(c.perAction);
        const perPeriod = parseAmount(c.perPeriod);
        if (perAction === null) errors.push("ceilings.perAction must be a decimal string");
        if (perPeriod === null) errors.push("ceilings.perPeriod must be a decimal string");
        if (perAction !== null && perPeriod !== null && perAction > perPeriod) {
            errors.push("ceilings.perAction must not exceed ceilings.perPeriod");
        }
        if (typeof c.periodSecs !== "number" || !Number.isInteger(c.periodSecs) || c.periodSecs <= 0) {
            errors.push("ceilings.periodSecs must be a positive integer");
        }
        for (const k of ["perActionNative", "perPeriodNative"] as const) {
            if (c[k] !== undefined && parseAmount(c[k]) === null) {
                errors.push(`ceilings.${k} must be a decimal string when present`);
            }
        }
        if (errors.length === 0) {
            ceilings = {
                perAction: c.perAction as string,
                perPeriod: c.perPeriod as string,
                periodSecs: c.periodSecs as number,
                ...(c.perActionNative !== undefined ? { perActionNative: c.perActionNative as string } : {}),
                ...(c.perPeriodNative !== undefined ? { perPeriodNative: c.perPeriodNative as string } : {}),
            };
        }
    }

    const egress: string[] = [];
    if (!Array.isArray(raw.egress)) {
        errors.push("egress must be an array of origins");
    } else {
        for (const e of raw.egress) {
            if (typeof e !== "string" || e.length === 0) errors.push(`egress: not an origin: ${String(e)}`);
            else egress.push(e);
        }
    }

    if (typeof raw.rpcUrl !== "string" || !/^https?:\/\//.test(raw.rpcUrl)) {
        errors.push("rpcUrl must be an http(s) URL");
    }

    const primaryTypes: GatedPrimaryType[] = [];
    if (raw.primaryTypes !== undefined && !Array.isArray(raw.primaryTypes)) {
        errors.push("primaryTypes must be an array of EIP-712 primary types when present");
    } else if (raw.primaryTypes !== undefined) {
        for (const t of raw.primaryTypes as unknown[]) {
            if (!(GATED_PRIMARY_TYPES as readonly unknown[]).includes(t)) {
                errors.push(`primaryTypes: ${String(t)} is not a type the gate reads (${GATED_PRIMARY_TYPES.join(", ")})`);
            } else if (!primaryTypes.includes(t as GatedPrimaryType)) {
                primaryTypes.push(t as GatedPrimaryType);
            }
        }
    }

    if (errors.length > 0 || token === null || ceilings === null) {
        return { ok: false, errors };
    }
    return {
        ok: true,
        policy: {
            chainId: chainId as number,
            verifyingContracts: vcs,
            ...(retired.length > 0 ? { retiredBatchVerifiers: retired } : {}),
            contracts,
            token,
            ceilings,
            egress,
            rpcUrl: raw.rpcUrl as string,
            ...(raw.primaryTypes !== undefined ? { primaryTypes } : {}),
        },
    };
}
