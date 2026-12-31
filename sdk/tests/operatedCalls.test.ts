/**
 * The calls an operated wallet may make, by record key — the one source a
 * signer policy's `contracts` and `verifyingContracts` are derived from
 * (`src/signer/operatedCalls.ts`). The selectors are computed from the SDK's
 * ABIs by function name, so a policy follows the code, never one deployment's
 * file; and a published policy is checked against the same source, so a stale
 * selector in it is named.
 */

import { describe, it, expect } from "vitest";
import { toFunctionSelector, type Address, type Hex } from "viem";

import {
    OPERATED_CALLS, SIGNING_DOMAINS, operatedSelectors, selectorNames,
    policyCallsFromRecord, checkPolicyCalls, validatePolicy, APPROVE_SELECTOR,
} from "../src/signer/index.js";
import { CHAIN_ID, RETIRED_VERIFIER } from "./parties.js";

const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
const TOKEN = A(0xee);

/** A record holding every key the source names, each at its own address. */
function fullRecord(): Record<string, unknown> {
    const keys = new Set<string>([...Object.keys(OPERATED_CALLS), ...SIGNING_DOMAINS]);
    return Object.fromEntries([["chainId", CHAIN_ID], ...[...keys].map((k, i) => [k, A(i + 1)])]);
}

const sig = (s: string) => toFunctionSelector(s);
const TUPLE = "(bytes32,address,address,address,uint256,uint256,bytes32,uint256,uint256)";

describe("the source: function names by record key, selectors from the SDK's ABIs", () => {
    it("names, for each record key, the functions the reference policy allowed", () => {
        expect(Object.fromEntries(Object.entries(OPERATED_CALLS).map(([k, v]) => [k, [...v.functions]]))).toEqual({
            figaroCore: ["commit", "resolveProcess"],
            attestationCoordinator: ["attestAsSeller", "attestAsBuyer"],
            witnessSwapAndCommitCoordinator: ["swapAndCommit"],
            keyRegistry: ["register", "requestWithdrawal", "withdraw"],
            membersRegistry: ["register", "updateProfile", "requestWithdrawal", "withdraw"],
            batchVerifier: ["settleBatch"],
        });
        expect([...SIGNING_DOMAINS]).toEqual(["figaroCore", "batchVerifier"]);
    });

    it("computes each selector from the function's signature in the ABI", () => {
        const s = operatedSelectors();
        expect(s.figaroCore).toEqual([
            sig(`commit(${TUPLE},bytes,bytes)`),
            sig(`resolveProcess(bytes32,${TUPLE}[])`),
        ]);
        // The list of keys: registering a key under a kind, asking for its
        // stake back, and claiming it to a named address after the wait.
        expect(s.keyRegistry).toEqual([
            sig("register(bytes32,bytes32,string)"),
            sig("requestWithdrawal(bytes32,bytes32)"),
            sig("withdraw(bytes32,bytes32,address)"),
        ]);
        expect(s.attestationCoordinator).toEqual([
            sig(`attestAsSeller(${TUPLE},bytes32,uint8,bytes32,bytes32[],bytes32)`),
            sig(`attestAsBuyer(${TUPLE},bytes32,uint8,bytes32,bytes32[],bytes32)`),
        ]);
        expect(s.membersRegistry).toEqual([
            "0xf2c298be", "0x009299e3", "0xdbaf2145", "0x51cff8d9",
        ]);
        // The selectors of the compiled FigaroBatchVerifier and
        // WitnessSwapAndCommitCoordinator (abi/*.json), written out: a
        // parameter dropped from the SDK's ABI moves either one.
        expect(s.batchVerifier).toEqual(["0x05eae54c"]);
        expect(s.witnessSwapAndCommitCoordinator).toEqual(["0x82f0fccc"]);
        for (const sels of Object.values(s)) for (const x of sels) expect(x).toMatch(/^0x[0-9a-f]{8}$/);
    });

    it("names every selector it computes, and approve", () => {
        const names = selectorNames();
        expect(names.get(sig("register(bytes32,bytes32,string)"))).toBe("keyRegistry.register");
        expect(names.get(sig("register(string)"))).toBe("membersRegistry.register");
        expect(names.get(APPROVE_SELECTOR)).toBe("token.approve");
    });
});

describe("policyCallsFromRecord — the source paired with one record's addresses", () => {
    it("builds contracts and verifying contracts that the policy validator accepts", () => {
        const record = fullRecord();
        const calls = policyCallsFromRecord(record, TOKEN);
        expect(calls.missing).toEqual([]);
        expect(calls.verifyingContracts).toEqual([record.figaroCore, record.batchVerifier]);
        expect(calls.contracts[record.keyRegistry as Address]).toEqual(operatedSelectors().keyRegistry);
        expect(calls.contracts[TOKEN]).toEqual([APPROVE_SELECTOR]);
        const r = validatePolicy({
            chainId: CHAIN_ID, verifyingContracts: calls.verifyingContracts, contracts: calls.contracts, token: TOKEN,
            ceilings: { perAction: "1", perPeriod: "2", periodSecs: 86400 },
            egress: ["http://127.0.0.1:8545"], rpcUrl: "http://127.0.0.1:8545",
        });
        expect(r.ok, r.ok ? "" : r.errors.join("; ")).toBe(true);
    });

    it("names each key the record does not hold as an address", () => {
        const record = fullRecord();
        delete record.keyRegistry;
        record.batchVerifier = "";
        const calls = policyCallsFromRecord(record, TOKEN);
        expect(calls.missing).toEqual(["keyRegistry", "batchVerifier"]);
        expect(calls.verifyingContracts).toEqual([record.figaroCore]);
    });
});

describe("checkPolicyCalls — a published policy against the source and its record", () => {
    function derivedPolicy(record: Record<string, unknown>) {
        const calls = policyCallsFromRecord(record, TOKEN);
        return { verifyingContracts: calls.verifyingContracts, contracts: calls.contracts, token: TOKEN };
    }

    it("finds nothing in a policy derived from the same source and record", () => {
        const record = fullRecord();
        const c = checkPolicyCalls(derivedPolicy(record), record);
        expect(c.mismatched).toEqual([]);
        expect(c.notInRecord).toEqual([]);
        expect(c.unnamed).toEqual([]);
        expect(c.domains).toEqual([]);
    });

    it("fails a key the record holds whose selectors differ, naming both sides", () => {
        const record = fullRecord();
        const p = derivedPolicy(record);
        const at = record.attestationCoordinator as Address;
        p.contracts[at] = ["0x5b14b858" as Hex, sig(`attestAsBuyer(${TUPLE},bytes32,uint8,bytes32,bytes32[],bytes32)`)];
        const c = checkPolicyCalls(p, record);
        expect(c.mismatched).toHaveLength(1);
        expect(c.mismatched[0]).toMatchObject({ key: "attestationCoordinator", address: at });
        expect(c.mismatched[0].policyOnly).toEqual(["0x5b14b858"]);
        expect(c.mismatched[0].sourceOnly).toEqual(["attestationCoordinator.attestAsSeller"]);
    });

    it("fails a key the source names whose address the policy does not grant", () => {
        const record = fullRecord();
        const p = derivedPolicy(record);
        delete p.contracts[record.membersRegistry as Address];
        const c = checkPolicyCalls(p, record);
        expect(c.mismatched.map((m) => m.key)).toEqual(["membersRegistry"]);
    });

    it("reports, never fails, a key the record does not hold", () => {
        const record = fullRecord();
        const p = derivedPolicy(record);
        delete p.contracts[record.keyRegistry as Address];
        delete record.keyRegistry;
        const c = checkPolicyCalls(p, record);
        expect(c.mismatched).toEqual([]);
        expect(c.notInRecord).toEqual(["keyRegistry"]);
    });

    it("reports a granted contract whose record key the source does not name", () => {
        const record = { ...fullRecord(), clauseRegistry: A(0xc1) };
        const p = derivedPolicy(record);
        p.contracts[A(0xc1)] = ["0x48cf704a" as Hex];
        const c = checkPolicyCalls(p, record);
        expect(c.mismatched).toEqual([]);
        expect(c.unnamed).toEqual([{ key: "clauseRegistry", address: A(0xc1), selectors: ["0x48cf704a"] }]);
    });

    it("fails a granted address that is no address of the record", () => {
        const record = fullRecord();
        const p = derivedPolicy(record);
        p.contracts[A(0xdead)] = ["0x12345678" as Hex];
        const c = checkPolicyCalls(p, record);
        expect(c.mismatched).toEqual([{ key: null, address: A(0xdead), policyOnly: ["0x12345678"], sourceOnly: [] }]);
    });

    it("reads every granted contract, whatever stands before it in the policy", () => {
        // Two contracts under record keys the source does not name, then two
        // addresses the record does not hold, each pair listed first: every
        // one is reported, and the mismatch after them is still found.
        const record: Record<string, unknown> = { ...fullRecord(), clauseRegistry: A(0xc1), agreementRegistry: A(0xc2) };
        const derived = derivedPolicy(record);
        const p = {
            ...derived,
            contracts: {
                [A(0xc1)]: ["0x48cf704a" as Hex],
                [A(0xc2)]: ["0x48cf704b" as Hex],
                [A(0xdead)]: ["0x12345678" as Hex],
                [A(0xbeef)]: ["0x87654321" as Hex],
                ...derived.contracts,
            } as Record<Address, Hex[]>,
        };
        delete p.contracts[record.membersRegistry as Address];
        const c = checkPolicyCalls(p, record);
        expect(c.unnamed.map((u) => u.key)).toEqual(["clauseRegistry", "agreementRegistry"]);
        expect(c.mismatched.map((m) => [m.key, m.address])).toEqual([
            [null, A(0xdead)],
            [null, A(0xbeef)],
            ["membersRegistry", record.membersRegistry],
        ]);
    });

    it("names the approve target as the token, and no other contract so", () => {
        // A token below every contract in address order, where the other
        // tests' token stands above them all.
        const record = fullRecord();
        const low = A(0);
        const calls = policyCallsFromRecord(record, low);
        const p = { verifyingContracts: calls.verifyingContracts, contracts: calls.contracts, token: low };
        p.contracts[low] = [APPROVE_SELECTOR, "0xdeadbeef" as Hex];
        delete p.contracts[record.membersRegistry as Address];
        const c = checkPolicyCalls(p, record);
        expect(c.mismatched.map((m) => [m.key, m.address, m.policyOnly])).toEqual(expect.arrayContaining([
            ["token", low, ["0xdeadbeef"]],
            ["membersRegistry", record.membersRegistry, []],
        ]));
        expect(c.mismatched).toHaveLength(2);
    });

    it("derives the replaced verifiers from the record's list, the live one left out, and accepts a policy that names them", () => {
        const record: Record<string, unknown> = { ...fullRecord(), retiredBatchVerifiers: [RETIRED_VERIFIER, RETIRED_VERIFIER.toLowerCase(), fullRecord().batchVerifier, "0x12"] };
        const calls = policyCallsFromRecord(record, TOKEN);
        expect(calls.retiredBatchVerifiers).toEqual([RETIRED_VERIFIER.toLowerCase()]);
        expect(calls.verifyingContracts).toEqual([record.figaroCore, record.batchVerifier]);
        expect(policyCallsFromRecord(fullRecord(), TOKEN).retiredBatchVerifiers).toEqual([]);
        expect(checkPolicyCalls({ ...derivedPolicy(record), retiredBatchVerifiers: [RETIRED_VERIFIER] }, record).domains).toEqual([]);
    });

    it("fails a policy that leaves out a replaced verifier, names one the record does not list, or signs every order under one", () => {
        const record = { ...fullRecord(), retiredBatchVerifiers: [RETIRED_VERIFIER] };
        const lower = RETIRED_VERIFIER.toLowerCase();
        expect(checkPolicyCalls(derivedPolicy(record), record).domains).toEqual([`retiredBatchVerifiers ${lower}`]);
        expect(checkPolicyCalls({ ...derivedPolicy(fullRecord()), retiredBatchVerifiers: [RETIRED_VERIFIER] }, fullRecord()).domains).toEqual([`retiredBatchVerifiers ${lower}`]);
        const p = derivedPolicy(record);
        p.verifyingContracts = [...p.verifyingContracts, RETIRED_VERIFIER];
        expect(checkPolicyCalls(p, record).domains).toEqual([lower, `retiredBatchVerifiers ${lower}`]);
    });

    it("fails a verifying contract set that differs from the source's", () => {
        const record = fullRecord();
        const p = derivedPolicy(record);
        p.verifyingContracts = [record.figaroCore as Address];
        const c = checkPolicyCalls(p, record);
        expect(c.domains).toEqual(["batchVerifier"]);
    });
});
