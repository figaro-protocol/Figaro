/**
 * Paying for an order on the batch path: what an order can cost under a
 * relay's quote, the ERC-7715 request for exactly that, and what the wallet
 * answers. The request's field names are the wallet's, written out here so a
 * renamed field fails.
 */
import { describe, expect, it } from "vitest";
import { decodeAbiParameters, keccak256, parseAbiParameters, toHex, verifyTypedData } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { computeCheckoutHash, computeProvenanceLeaf, verifyInclusionProof, type Agreement } from "../src/agreement.js";
import { batchPayment, type SequencerQuote } from "../src/agent/sequencer.js";
import { orderFee } from "../src/orderFee.js";
import { DELEGATION_FRAMEWORK, batchOrderCost, grantsOrderAllowance, orderAllowanceRequest, requestOrderAllowance, signOrderAllowance, type WalletRpc } from "../src/orderPayment.js";
import type { Address, Hex } from "../src/types.js";

const OPERATOR: Address = "0x1111111111111111111111111111111111111111";
const MANAGER: Address = "0x2222222222222222222222222222222222222222";
const PARTY: Address = "0x3333333333333333333333333333333333333333";
const quote: SequencerQuote = {
    operator: OPERATOR,
    delegation_manager: MANAGER,
    dao: "0x4444444444444444444444444444444444444444",
    founder: "0x5555555555555555555555555555555555555555",
    base_fee_per_gas: 1_000_000_007n,
    max_base_fee_per_gas: 2_000_000_014n,
    max_gas_share: 1_000_000,
    landing_secs: 3600,
};

const wallet = (answers: Record<string, unknown>): WalletRpc & { asked: { method: string; params?: unknown }[] } => {
    const asked: { method: string; params?: unknown }[] = [];
    return {
        asked,
        request: async (args) => {
            asked.push(args);
            if (!(args.method in answers)) throw new Error("the method does not exist");
            return answers[args.method];
        },
    };
};

describe("what a batched order costs", () => {
    it("is the direct path's fee and the order's share of the gas, and the allowance is both at the quote's highest base fee", () => {
        for (const root of [true, false]) {
            expect(batchOrderCost(quote, root)).toEqual({
                fee: orderFee(root, 1_000_000_007n),
                gasShare: 1_000_000n * 1_000_000_007n,
                allowance: orderFee(root, 2_000_000_014n) + 1_000_000n * 2_000_000_014n,
            });
        }
    });
});

describe("the request for the allowance", () => {
    const cost = batchOrderCost(quote, true);
    const request = orderAllowanceRequest({ quote, cost, chainId: 11155111, from: PARTY, now: 1_700_000_000.9, justification: "One order" });

    it("asks for this order's cost alone, to the operator, ending when the operator says it lands", () => {
        expect(request).toEqual({
            chainId: "0xaa36a7",
            from: PARTY,
            to: OPERATOR,
            permission: {
                type: "native-token-allowance",
                isAdjustmentAllowed: true,
                data: { allowanceAmount: toHex(cost.allowance), startTime: null, justification: "One order" },
            },
            rules: [{ type: "expiry", data: { timestamp: 1_700_003_600 } }],
        });
    });

    it("is asked of a wallet that grants one on this chain, and of no other", async () => {
        const grants = (answer: unknown) => grantsOrderAllowance(wallet({ wallet_getSupportedExecutionPermissions: answer }), 11155111);
        const kind = { chainIds: ["0x1", "0xaa36a7"], ruleTypes: ["expiry"] };
        expect(await grants({ "native-token-allowance": kind })).toBe(true);
        expect(await grants({ "native-token-allowance": { ...kind, chainIds: ["0x1"] } })).toBe(false);
        expect(await grants({ "native-token-allowance": { ...kind, ruleTypes: [] } })).toBe(false);
        expect(await grants({ "erc20-token-stream": kind })).toBe(false);
        expect(await grants(null)).toBe(false);
        expect(await grantsOrderAllowance(wallet({}), 11155111)).toBe(false);
    });

    it("returns the delegation the wallet grants, whatever kind the party made of it", async () => {
        const granted = { ...request, permission: { type: "another-kind", data: {} }, context: "0xabcd", dependencies: [], delegationManager: MANAGER };
        const w = wallet({ wallet_requestExecutionPermissions: [granted] });
        expect(await requestOrderAllowance(w, request, MANAGER)).toBe("0xabcd");
        expect(w.asked).toEqual([{ method: "wallet_requestExecutionPermissions", params: [request] }]);
        for (const [broken, why] of [
            [{ ...granted, to: PARTY }, /another account/],
            [{ ...granted, delegationManager: PARTY }, /another DelegationManager/],
            [{ ...granted, dependencies: [{ factory: PARTY, factoryData: "0x" }] }, /not on this chain/],
            [{ ...granted, context: "0x" }, /no delegation/],
        ] as const) {
            await expect(requestOrderAllowance(wallet({ wallet_requestExecutionPermissions: [broken] }), request, MANAGER)).rejects.toThrow(why);
        }
        await expect(requestOrderAllowance(wallet({ wallet_requestExecutionPermissions: [] }), request, MANAGER)).rejects.toThrow(/granted no allowance/);
        await expect(requestOrderAllowance(wallet({}), request, MANAGER)).rejects.toThrow();
    });
});

describe("the payment sent with a commit", () => {
    const agreement: Agreement = {
        version: "a1",
        buyer: PARTY,
        seller: OPERATOR,
        clauses: [{ clause: keccak256(toHex("a clause")), data: { value: "1" } }],
        provenance: { agreementHash: `0x${"a1".repeat(32)}`, processDesignHash: `0x${"d1".repeat(32)}` },
    };

    it("opens the provenance leaf against the hash the parties sign", () => {
        const { provenance, delegation } = batchPayment(agreement, "0xabcd");
        expect(delegation).toBe("0xabcd");
        const leaf = computeProvenanceLeaf(provenance!.agreement_hash, provenance!.process_design_hash);
        expect(verifyInclusionProof(computeCheckoutHash(agreement), leaf, provenance!.inclusion_proof as Hex[])).toBe(true);
    });

    it("names no design where the agreement names none", () => {
        const { provenance: _named, ...bare } = agreement;
        expect(batchPayment(bare, "0xabcd")).toEqual({ delegation: "0xabcd" });
        expect(batchPayment(undefined)).toEqual({});
    });
});

describe("the allowance a program signs with its own key", () => {
    const account = privateKeyToAccount(`0x${"11".repeat(32)}`);

    it("is one delegation to the operator, limited to the amount and ended at the expiry, signed under the DelegationManager's domain", async () => {
        const context = await signOrderAllowance(account, { operator: OPERATOR, amount: 5n, chainId: 11155111, expiry: 1_700_003_600, salt: 7n });
        const [chain] = decodeAbiParameters(parseAbiParameters([
            "Delegation[]",
            "struct Delegation { address delegate; address delegator; bytes32 authority; Caveat[] caveats; uint256 salt; bytes signature; }",
            "struct Caveat { address enforcer; bytes terms; bytes args; }",
        ]), context);
        expect(chain).toHaveLength(1);
        const { signature, ...delegation } = chain[0];
        expect(delegation).toEqual({
            delegate: OPERATOR,
            delegator: account.address,
            authority: `0x${"ff".repeat(32)}`,
            caveats: [
                { enforcer: DELEGATION_FRAMEWORK.nativeTokenTransferAmountEnforcer, terms: `0x${"5".padStart(64, "0")}`, args: "0x" },
                // The first half of the word: no start; the second: the end.
                { enforcer: DELEGATION_FRAMEWORK.timestampEnforcer, terms: `0x${"0".repeat(32)}${(1_700_003_600).toString(16).padStart(32, "0")}`, args: "0x" },
            ],
            salt: 7n,
        });
        expect(await verifyTypedData({
            address: account.address,
            domain: { name: "DelegationManager", version: "1", chainId: 11155111, verifyingContract: DELEGATION_FRAMEWORK.delegationManager },
            types: {
                Delegation: [
                    { name: "delegate", type: "address" }, { name: "delegator", type: "address" }, { name: "authority", type: "bytes32" },
                    { name: "caveats", type: "Caveat[]" }, { name: "salt", type: "uint256" },
                ],
                Caveat: [{ name: "enforcer", type: "address" }, { name: "terms", type: "bytes" }],
            },
            primaryType: "Delegation",
            message: delegation,
            signature,
        })).toBe(true);
    });
});
