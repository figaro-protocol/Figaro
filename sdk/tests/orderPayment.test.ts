/**
 * Paying for an order on the batch path: what an order can cost under a
 * relay's quote, the ERC-7715 request for exactly that, and what the wallet
 * answers. The request's field names are the wallet's, written out here so a
 * renamed field fails.
 */
import { describe, expect, it } from "vitest";
import { decodeAbiParameters, encodeAbiParameters, encodeFunctionData, encodePacked, getAddress, toHex, verifyTypedData } from "viem";
import { labelHash, word, upperHex } from "./hex.js";
import { privateKeyToAccount } from "viem/accounts";
import { computeCheckoutHash, computeProvenanceLeaf, verifyInclusionProof, type Agreement } from "../src/agreement.js";
import { batchPayment, type SequencerQuote } from "../src/agent/sequencer.js";
import { BATCH_VERIFIER_ABI } from "../src/abis.js";
import { orderFee, orderFeeShares, type OrderFeeShare } from "../src/orderFee.js";
import {
    BATCH_LANDING_ABI, DELEGATIONS_PARAMETERS, DELEGATION_FRAMEWORK, EXECUTIONS_PARAMETERS, batchOrderCost, batchOrderFeesPaidIn, grantsOrderAllowance, orderAllowanceRequest,
    requestOrderAllowance, signOrderAllowance, type WalletRpc,
} from "../src/orderPayment.js";
import type { Address, Hex } from "../src/types.js";
import { CHAIN_ID, SEPOLIA_CHAIN_ID } from "./parties.js";
import { FEE_ENFORCER as ENFORCER, FEE_FOUNDER, FEE_SELLER as SELLER } from "../../test/fixtures/tradeAddresses.js";
import { totalOf } from "./madeUpCommitment.js";

const OPERATOR: Address = "0x1111111111111111111111111111111111111111";
const MANAGER: Address = "0x2222222222222222222222222222222222222222";
const PARTY: Address = "0x3333333333333333333333333333333333333333";
/** The base fee per gas the relay quotes at. */
const BASE_FEE = 1_000_000_007n;
/** When the allowances the wallet grants end, in seconds. */
const EXPIRY = 1_700_003_600;
const quote: SequencerQuote = {
    operator: OPERATOR,
    delegation_manager: MANAGER,
    dao: "0x4444444444444444444444444444444444444444",
    founder: "0x5555555555555555555555555555555555555555",
    base_fee_per_gas: BASE_FEE,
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
                fee: orderFee(root, BASE_FEE),
                gasShare: 1_000_000n * BASE_FEE,
                allowance: orderFee(root, 2_000_000_014n) + 1_000_000n * 2_000_000_014n,
            });
        }
    });
});

describe("the request for the allowance", () => {
    const cost = batchOrderCost(quote, true);
    const request = orderAllowanceRequest({ quote, cost, chainId: SEPOLIA_CHAIN_ID, from: PARTY, now: 1_700_000_000.9, justification: "One order" });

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
            rules: [{ type: "expiry", data: { timestamp: EXPIRY } }],
        });
    });

    it("is asked of a wallet that grants one on this chain, and of no other", async () => {
        const grants = (answer: unknown) => grantsOrderAllowance(wallet({ wallet_getSupportedExecutionPermissions: answer }), SEPOLIA_CHAIN_ID);
        const kind = { chainIds: ["0x1", "0xaa36a7"], ruleTypes: ["expiry"] };
        expect(await grants({ "native-token-allowance": kind })).toBe(true);
        for (const chainIds of [["0x1"], ["0Xaa36a7"], ["0x"]]) expect(await grants({ "native-token-allowance": { ...kind, chainIds } })).toBe(false);
        expect(await grants({ "native-token-allowance": { ...kind, ruleTypes: [] } })).toBe(false);
        expect(await grants({ "erc20-token-stream": kind })).toBe(false);
        expect(await grants(null)).toBe(false);
        expect(await grantsOrderAllowance(wallet({}), SEPOLIA_CHAIN_ID)).toBe(false);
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
        clauses: [{ clause: labelHash("a clause"), data: { value: "1" } }],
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
        const context = await signOrderAllowance(account, { operator: OPERATOR, amount: 5n, chainId: SEPOLIA_CHAIN_ID, expiry: EXPIRY, salt: 7n });
        const [chain] = decodeAbiParameters(DELEGATIONS_PARAMETERS, context);
        expect(chain).toHaveLength(1);
        const { signature, ...delegation } = chain[0];
        expect(delegation).toEqual({
            delegate: OPERATOR,
            delegator: account.address,
            authority: `0x${"ff".repeat(32)}`,
            caveats: [
                { enforcer: DELEGATION_FRAMEWORK.nativeTokenTransferAmountEnforcer, terms: word(5), args: "0x" },
                // The first half of the word: no start; the second: the end.
                { enforcer: DELEGATION_FRAMEWORK.timestampEnforcer, terms: `0x${"0".repeat(32)}${EXPIRY.toString(16).padStart(32, "0")}`, args: "0x" },
            ],
            salt: 7n,
        });
        expect(await verifyTypedData({
            address: account.address,
            domain: { name: "DelegationManager", version: "1", chainId: SEPOLIA_CHAIN_ID, verifyingContract: DELEGATION_FRAMEWORK.delegationManager },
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

/**
 * The fee read back from the transaction that lands a batch, built here as
 * the relay builds it (`bundle_calldata`, `prover/sequencer/src/payment.rs`;
 * its test `the_bundle_pulls_what_it_pays_and_settles_last` states the
 * layout): in the operator account's own `execute`, the two hooks around one
 * `redeemDelegations` when any order has a redemption, three transfers for
 * each order in the order of the commits, and `settleBatch` last.
 */
describe("batchOrderFeesPaidIn: the fee read back from the transaction that landed the batch", () => {
    const VERIFIER: Address = "0x00000000000000000000000000000000000000b7";
    const DESIGNER = getAddress("0x00000000000000000000000000000000000000d1");
    const DAO = getAddress("0x00000000000000000000000000000000000000da");
    const FOUNDER = getAddress(FEE_FOUNDER);
    const buyerA = privateKeyToAccount(`0x${"a1".repeat(32)}`);
    const buyerB = privateKeyToAccount(`0x${"b2".repeat(32)}`);
    const MODE_BATCH: Hex = `0x01${"00".repeat(31)}`;
    const MODE_SINGLE: Hex = word(0);
    const GAS_SHARE = 500_000n * BASE_FEE;
    const SETTLE = encodeFunctionData({ abi: BATCH_VERIFIER_ABI, functionName: "settleBatch", args: ["0x01", "0x02", [], { attestations: [] }, "0x03"] });

    const recipients = { designer: DESIGNER, dao: DAO, founder: FOUNDER };
    const whole = orderFeeShares(orderFee(true, BASE_FEE), recipients);
    const joining = orderFeeShares(orderFee(false, BASE_FEE), recipients);
    const noDesigner = orderFeeShares(orderFee(true, BASE_FEE), { dao: DAO, founder: FOUNDER });
    const founderRefused = orderFeeShares(orderFee(true, BASE_FEE), recipients, ["founder"]);
    const transfersOf = (shares: readonly OrderFeeShare[]) => shares.map((s) => ({ to: s.to, value: s.value }));

    type Call = { target: Address; value: bigint; callData: Hex };
    /** One order's payment: its shares, and the account whose delegation pays
     *  them with the gas share; none where the operator pays itself. */
    interface Charge { shares: readonly OrderFeeShare[]; from?: typeof buyerA; draws?: bigint }

    /** An order's three transfers: each role's share, or zero wei to the DAO
     *  in the place of a share of zero wei, which the fee's rule leaves out. */
    const threeOf = (shares: readonly OrderFeeShare[]): Call[] => (["designer", "dao", "founder"] as const).map((role) => {
        const share = shares.find((s) => s.role === role);
        return { target: share?.to ?? DAO, value: share?.value ?? 0n, callData: "0x" };
    });

    async function landing(
        charges: readonly Charge[],
        change: { settle?: { target: Address; callData: Hex }; transfers?: (calls: Call[]) => Call[] } = {},
    ): Promise<Hex> {
        const calls: Call[] = [];
        const pulled = charges.filter((c) => c.from);
        if (pulled.length > 0) {
            const contexts = await Promise.all(pulled.map((c, i) => signOrderAllowance(c.from!, { operator: OPERATOR, amount: 10n ** 18n, chainId: CHAIN_ID, expiry: EXPIRY, salt: BigInt(i) })));
            const redeem = encodeFunctionData({
                abi: BATCH_LANDING_ABI,
                functionName: "redeemDelegations",
                args: [contexts, pulled.map(() => MODE_SINGLE), pulled.map((c) => encodePacked(["address", "uint256"], [OPERATOR, c.draws ?? totalOf(c.shares) + GAS_SHARE]))],
            });
            // The reader decodes neither hook: it takes the two calls around the redemption.
            calls.push({ target: ENFORCER, value: 0n, callData: "0xd3eddcc5" }, { target: DELEGATION_FRAMEWORK.delegationManager, value: 0n, callData: redeem }, { target: ENFORCER, value: 0n, callData: "0xed463367" });
        }
        const transfers = charges.flatMap((c) => threeOf(c.shares));
        calls.push(...(change.transfers?.(transfers) ?? transfers));
        calls.push({ ...(change.settle ?? { target: VERIFIER, callData: SETTLE }), value: 0n });
        return encodeFunctionData({ abi: BATCH_LANDING_ABI, functionName: "execute", args: [MODE_BATCH, encodeAbiParameters(EXECUTIONS_PARAMETERS, [calls])] });
    }
    const tx = (input: Hex) => ({ from: OPERATOR, to: OPERATOR, input });
    const commitOf = (buyer: Address) => ({ buyer, seller: SELLER });
    const operators = { buyer: SELLER, seller: OPERATOR };
    const unread = { unread: expect.stringContaining("is not laid out as this project's relay lays one out") };

    it("reads a batch of one commit: the three shares, their sum, and the account whose delegation was redeemed, without the gas share", async () => {
        const read = batchOrderFeesPaidIn(tx(await landing([{ shares: whole, from: buyerA }])), VERIFIER, [commitOf(buyerA.address)]);
        expect(read).toEqual({ fees: [{ payer: buyerA.address, fee: orderFee(true, BASE_FEE), transfers: transfersOf(whole) }] });
    });

    it("reads each order of a batch of several by its place, whoever each share was paid to", async () => {
        expect(noDesigner.map((s) => s.to)).toEqual([DAO, DAO, FOUNDER]);
        expect(founderRefused.map((s) => s.to)).toEqual([DESIGNER, DAO, DAO]);
        const input = await landing([
            { shares: noDesigner, from: buyerA },
            { shares: joining, from: buyerB },
            { shares: founderRefused, from: buyerA },
            { shares: [], from: buyerB },
        ]);
        const read = batchOrderFeesPaidIn(tx(input), VERIFIER, [commitOf(buyerA.address), commitOf(buyerB.address), { buyer: SELLER, seller: buyerA.address }, commitOf(buyerB.address)]);
        expect(read).toEqual({ fees: [
            // The designer's share was paid to the DAO: the same fee, in three
            // transfers, two of them to the DAO.
            { payer: buyerA.address, fee: orderFee(true, BASE_FEE), transfers: transfersOf(noDesigner) },
            { payer: buyerB.address, fee: orderFee(false, BASE_FEE), transfers: transfersOf(joining) },
            { payer: buyerA.address, fee: orderFee(true, BASE_FEE), transfers: transfersOf(founderRefused) },
            // A fee of zero, at a base fee of zero.
            { payer: buyerB.address, fee: 0n, transfers: [] },
        ] });
    });

    it("reads the operator as the payer of each order it is the buyer or the seller of, which has no redemption", async () => {
        const alone = batchOrderFeesPaidIn(tx(await landing([{ shares: whole }])), VERIFIER, [operators]);
        expect(alone).toEqual({ fees: [{ payer: OPERATOR, fee: totalOf(whole), transfers: transfersOf(whole) }] });
        const input = await landing([{ shares: whole, from: buyerA }, { shares: noDesigner }, { shares: joining, from: buyerB }]);
        const mixed = batchOrderFeesPaidIn(tx(input), VERIFIER, [commitOf(buyerA.address), { buyer: OPERATOR, seller: SELLER }, commitOf(buyerB.address)]);
        expect(mixed).toEqual({ fees: [
            { payer: buyerA.address, fee: totalOf(whole), transfers: transfersOf(whole) },
            { payer: OPERATOR, fee: totalOf(noDesigner), transfers: transfersOf(noDesigner) },
            { payer: buyerB.address, fee: totalOf(joining), transfers: transfersOf(joining) },
        ] });
    });

    it("gives null for the settleBatch call itself, which carries no payment", () => {
        expect(batchOrderFeesPaidIn({ from: OPERATOR, to: upperHex(VERIFIER), input: SETTLE }, VERIFIER, [commitOf(buyerA.address)])).toBeNull();
    });

    it("names as unread a transaction whose transfers are not three for each commit", async () => {
        const commits = [commitOf(buyerA.address), commitOf(buyerB.address)];
        // The second order's fee is one wei, the founder's: its other two shares are zero wei.
        const charges = [{ shares: whole, from: buyerA }, { shares: orderFeeShares(1n, recipients), from: buyerB }];
        // A share of zero wei left out with nothing in its place, as a relay built from other source might.
        expect(batchOrderFeesPaidIn(tx(await landing(charges, { transfers: (calls) => calls.filter((c) => c.value > 0n) })), VERIFIER, commits)).toEqual(unread);
        expect(batchOrderFeesPaidIn(tx(await landing(charges, { transfers: (calls) => [...calls, calls[0]] })), VERIFIER, commits)).toEqual(unread);
        expect(batchOrderFeesPaidIn(tx(await landing(charges, { transfers: (calls) => calls.map((c, i) => (i === 0 ? { ...c, callData: "0x12345678" as Hex } : c)) })), VERIFIER, commits)).toEqual(unread);
        expect(batchOrderFeesPaidIn(tx(await landing(charges)), VERIFIER, commits.slice(0, 1))).toEqual(unread);
    });

    it("names as unread a transaction whose redemptions are not one for each order the operator is no party of", async () => {
        const input = await landing([{ shares: whole, from: buyerA }]);
        // A redemption by an account that is no party of the order.
        expect(batchOrderFeesPaidIn(tx(input), VERIFIER, [commitOf(buyerB.address)])).toEqual(unread);
        // A redemption for an order the operator is a party of.
        expect(batchOrderFeesPaidIn(tx(input), VERIFIER, [{ buyer: buyerA.address, seller: OPERATOR }])).toEqual(unread);
        // No redemption for an order the operator is no party of.
        expect(batchOrderFeesPaidIn(tx(await landing([{ shares: whole }])), VERIFIER, [commitOf(buyerA.address)])).toEqual(unread);
        expect(batchOrderFeesPaidIn(tx(await landing([{ shares: whole, from: buyerA }, { shares: whole }])), VERIFIER, [commitOf(buyerA.address), commitOf(buyerB.address)])).toEqual(unread);
        // A redemption that draws less than the order's transfers.
        expect(batchOrderFeesPaidIn(tx(await landing([{ shares: whole, from: buyerA, draws: totalOf(whole) - 1n }])), VERIFIER, [commitOf(buyerA.address)])).toEqual(unread);
        // A redemption at another DelegationManager than the framework's.
        expect(batchOrderFeesPaidIn(tx(input), VERIFIER, [commitOf(buyerA.address)], MANAGER)).toEqual(unread);
    });

    it("names as unread every transaction that is not the operator's call to its own account ending in settleBatch", async () => {
        const input = await landing([{ shares: whole, from: buyerA }]);
        const commits = [commitOf(buyerA.address)];
        expect(batchOrderFeesPaidIn({ from: OPERATOR, to: PARTY, input }, VERIFIER, commits)).toEqual(unread);
        expect(batchOrderFeesPaidIn({ from: OPERATOR, to: null, input }, VERIFIER, commits)).toEqual(unread);
        // Not `execute`, and not its batch mode.
        expect(batchOrderFeesPaidIn(tx(SETTLE), VERIFIER, commits)).toEqual(unread);
        expect(batchOrderFeesPaidIn(tx(input.replace(MODE_BATCH.slice(2), MODE_SINGLE.slice(2)) as Hex), VERIFIER, commits)).toEqual(unread);
        // The last call is not `settleBatch` on the verifier.
        expect(batchOrderFeesPaidIn(tx(input), PARTY, commits)).toEqual(unread);
        expect(batchOrderFeesPaidIn(tx(await landing([{ shares: whole }], { settle: { target: VERIFIER, callData: "0x12345678" } })), VERIFIER, [operators])).toEqual(unread);
    });
});
