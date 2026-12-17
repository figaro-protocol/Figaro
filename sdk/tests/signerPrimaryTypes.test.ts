/**
 * The policy names the EIP-712 primary types its wallet signs. A buyer's
 * agent that a prompt could steer into resolving early runs under a policy
 * without `ResolveProcess`; a policy that names none keeps the four types
 * the gate reads, so a policy file written before the field keeps working.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";
import type { Address } from "viem";
import {
    validatePolicy, evaluateTypedData, GATED_PRIMARY_TYPES, type SignerPolicy,
} from "../src/signer/index.js";
import { policyForbidsPrimaryType } from "../src/signer/policy.js";

const ME = "0x7777777777777777777777777777777777777777" as Address;
const CORE = "0x1111111111111111111111111111111111111111" as Address;
const TOKEN = "0x3333333333333333333333333333333333333333" as Address;
const CHAIN = 11155111;
const PROCESS = `0x${"ab".repeat(32)}`;
const ORDER = `0x${"cd".repeat(32)}`;

const RAW = {
    chainId: CHAIN,
    verifyingContracts: [CORE],
    contracts: { [CORE]: ["0xaaaaaaaa"] },
    token: TOKEN,
    ceilings: { perAction: "2000000", perPeriod: "5000000", periodSecs: 86400 },
    egress: ["https://rpc.example"],
    rpcUrl: "https://rpc.example",
};

function policy(extra: Record<string, unknown> = {}): SignerPolicy {
    const r = validatePolicy({ ...RAW, ...extra });
    if (!r.ok) throw new Error(r.errors.join("; "));
    return r.policy;
}

const MESSAGES: Record<string, Record<string, unknown>> = {
    ResolveProcess: { processId: PROCESS, runningTotal: "1" },
    AttestSeller: { orderHash: ORDER, clauseId: PROCESS, stage: 1, contentRef: ORDER },
    AttestBuyer: { processId: PROCESS, orderHash: ORDER, clauseId: PROCESS, stage: 1, contentRef: ORDER },
};

const sign = (p: SignerPolicy, primaryType: string) =>
    evaluateTypedData(p, ME, { domain: { chainId: CHAIN, verifyingContract: CORE }, primaryType, message: MESSAGES[primaryType] ?? {} }, { token: 0n, native: 0n });

describe("policy — the primary types a wallet signs", () => {
    it("a policy that names none allows the four types the gate reads", () => {
        expect(policy().primaryTypes).toBeUndefined();
        for (const t of ["ResolveProcess", "AttestSeller", "AttestBuyer"]) expect(sign(policy(), t).allow).toBe(true);
    });

    it("the published Sepolia policy still loads, and forbids none of the four types", () => {
        const file = path.resolve(__dirname, "../../deployments/signer-policy.11155111.json");
        const r = validatePolicy(JSON.parse(readFileSync(file, "utf8")));
        if (!r.ok) throw new Error(`the Sepolia policy does not load: ${r.errors.join("; ")}`);
        expect(r.policy.primaryTypes).toBeUndefined();
        for (const t of GATED_PRIMARY_TYPES) expect(policyForbidsPrimaryType(r.policy, t)).toBe(false);
    });

    it("a policy without ResolveProcess refuses a resolution and grants the rest", () => {
        const p = policy({ primaryTypes: ["Commitment", "AttestSeller", "AttestBuyer"] });
        expect(sign(p, "ResolveProcess")).toEqual({
            allow: false, risk: { token: 0n, native: 0n },
            reason: "primaryType ResolveProcess is not one the policy allows (Commitment, AttestSeller, AttestBuyer)",
        });
        expect(sign(p, "AttestSeller").allow).toBe(true);
        expect(sign(p, "AttestBuyer").allow).toBe(true);
    });

    it("an empty list signs no typed data", () => {
        const p = policy({ primaryTypes: [] });
        for (const t of ["ResolveProcess", "AttestSeller", "AttestBuyer"]) {
            expect(sign(p, t)).toEqual({ allow: false, risk: { token: 0n, native: 0n }, reason: `primaryType ${t} is not one the policy allows (none)` });
        }
    });

    it("a type the gate does not read is still refused by its name", () => {
        expect(sign(policy({ primaryTypes: ["ResolveProcess"] }), "Permit").reason).toBe("unknown primaryType Permit — never signed blind");
    });

    it("refuses to load a list that names a type the gate does not read, or is no list", () => {
        const bad = validatePolicy({ ...RAW, primaryTypes: ["ResolveProcess", "Permit"] });
        if (bad.ok) throw new Error("a list naming Permit loaded");
        expect(bad.errors.join("; ")).toMatch(/primaryTypes: Permit is not a type the gate reads/);
        const notList = validatePolicy({ ...RAW, primaryTypes: "ResolveProcess" });
        expect(notList.ok).toBe(false);
    });

    it("keeps one entry for a type named twice", () => {
        expect(policy({ primaryTypes: ["AttestSeller", "AttestSeller"] }).primaryTypes).toEqual(["AttestSeller"]);
    });
});
