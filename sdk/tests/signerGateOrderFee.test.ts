/**
 * The signer's gate on an order fee's bundle (`evaluateOrderFeeBundle`,
 * `src/signer/gate.ts`): Multicall3's `aggregate3Value` carrying the fee's
 * transfers and one committing call. Multicall3 calls for whoever asks, so
 * the gate reads every call, and each test changes one of them.
 */
import { describe, it, expect } from "vitest";
import { encodeFunctionData, type Address, type Hex } from "viem";
import { validatePolicy, evaluateTransaction, type SignerPolicy } from "../src/signer/index.js";
import { policyCallsFromRecord, AGGREGATE3_VALUE_SELECTOR, MULTICALL3_TARGET } from "../src/signer/operatedCalls.js";
import { MULTICALL3_ABI, MULTICALL3_ADDRESS, orderFee, orderFeeCalls, orderFeeShares, type Call3Value } from "../src/orderFee.js";
import { CORE_ABI } from "../src/abis.js";
import type { Commitment } from "../src/types.js";

const CHAIN = 31337;
const addr = (b: string) => `0x${b.repeat(20)}` as Address;
const RECORD = {
    figaroCore: addr("c0"), attestationCoordinator: addr("a7"), witnessSwapAndCommitCoordinator: addr("c5"),
    keyRegistry: addr("4e"), membersRegistry: addr("3e"), batchVerifier: addr("b7"),
};
const TOKEN = addr("70");
const DESIGNER = addr("d1");
const DAO = addr("da");
const FOUNDER = addr("f0");
const SIG = `0x${"ab".repeat(65)}` as Hex;
const ROOT: Commitment = {
    processId: `0x${"00".repeat(32)}`, buyer: addr("b1"), seller: addr("51"), token: TOKEN,
    payment: 100n, runningTotal: 100n, checkoutHash: `0x${"cc".repeat(32)}`, salt: 7n, commitDeadline: 1_900_000_000n,
};
const CAP = 10n ** 9n;
const GAS = 600_000n;
/** The fee at the transaction's own fee cap: the most a bundle may transfer. */
const MOST = orderFee(true, CAP);

function policy(contracts?: Record<string, Hex[]>): SignerPolicy {
    const derived = policyCallsFromRecord(RECORD, TOKEN);
    const r = validatePolicy({
        chainId: CHAIN,
        verifyingContracts: derived.verifyingContracts,
        contracts: contracts ?? derived.contracts,
        token: TOKEN,
        ceilings: { perAction: "1000", perPeriod: "1000", periodSecs: 86400, perActionNative: String(10n ** 18n), perPeriodNative: String(10n ** 18n) },
        egress: ["https://rpc.example"],
        rpcUrl: "https://rpc.example",
    });
    if (!r.ok) throw new Error(r.errors.join("; "));
    return r.policy;
}

/** The bundle the SDK sends for `ROOT` at a base fee: three shares and the commit. */
function bundle(baseFee = CAP): { calls: Call3Value[]; value: bigint } {
    const shares = orderFeeShares(orderFee(true, baseFee), { designer: DESIGNER, dao: DAO, founder: FOUNDER });
    return orderFeeCalls(RECORD.figaroCore, ROOT, SIG, SIG, shares);
}
const send = (calls: readonly Call3Value[], value: bigint, p = policy()) => evaluateTransaction(p, {
    to: MULTICALL3_ADDRESS,
    data: encodeFunctionData({ abi: MULTICALL3_ABI, functionName: "aggregate3Value", args: [calls] }),
    value, gas: GAS, maxFeePerGas: CAP, chainId: CHAIN,
}, { token: 0n, native: 0n });
const refused = (reason: string) => ({ allow: false, risk: { token: 0n, native: 0n }, reason });
const sum = (calls: readonly Call3Value[]) => calls.reduce((s, c) => s + c.value, 0n);

describe("gate — an order fee's bundle", () => {
    it("signs the bundle the SDK sends, and counts its value and its gas as native risk", () => {
        const { calls, value } = bundle();
        expect(value).toBe(MOST);
        expect(send(calls, value)).toEqual({
            allow: true,
            risk: { token: 0n, native: value + GAS * CAP },
            reason: `ok: ${AGGREGATE3_VALUE_SELECTOR} on ${MULTICALL3_TARGET}`,
        });
    });

    it("signs a bundle at a base fee below the cap, one with no designer, and one whose fee is zero", () => {
        const low = bundle(CAP / 2n);
        expect(send(low.calls, low.value).allow).toBe(true);
        const shares = orderFeeShares(MOST, { dao: DAO, founder: FOUNDER });
        const noDesigner = orderFeeCalls(RECORD.figaroCore, ROOT, SIG, SIG, shares);
        expect(send(noDesigner.calls, noDesigner.value).allow).toBe(true);
        const free = bundle(0n);
        expect(free.calls).toHaveLength(1);
        expect(send(free.calls, 0n).allow).toBe(true);
    });

    it("refuses transfers that add up to one wei above an order's fee at the fee cap", () => {
        const { calls } = bundle();
        const more = calls.map((c, i) => (i === 0 ? { ...c, value: c.value + 1n } : c));
        expect(send(more, sum(more))).toEqual(refused(`the Multicall3 bundle transfers ${MOST + 1n}, above an order's fee at the transaction's fee cap (${MOST})`));
    });

    it("refuses a transaction whose value is not the sum of the transfers", () => {
        const { calls, value } = bundle();
        expect(send(calls, value - 1n)).toEqual(refused(`the transaction's value ${value - 1n} is not the sum of the bundle's transfers ${value}`));
    });

    it("refuses a call that may fail", () => {
        const { calls, value } = bundle();
        const loose = calls.map((c, i) => (i === 1 ? { ...c, allowFailure: true } : c));
        expect(send(loose, value)).toEqual(refused("a call of the Multicall3 bundle may fail — the fee and the commit land together or not at all"));
    });

    it("refuses a last call that commits no order: another function of the Core, a target outside the policy, or a transfer", () => {
        const { calls, value } = bundle();
        const resolve = encodeFunctionData({ abi: CORE_ABI, functionName: "resolveProcess", args: [`0x${"11".repeat(32)}`, [ROOT]] });
        const asResolve = [...calls.slice(0, -1), { ...calls.at(-1)!, callData: resolve }];
        expect(send(asResolve, value).reason).toBe(`the Multicall3 bundle's last call (${resolve.slice(0, 10)} on ${RECORD.figaroCore}) is not an allowlisted call that commits an order`);
        const elsewhere = [...calls.slice(0, -1), { ...calls.at(-1)!, target: addr("ee") }];
        expect(send(elsewhere, value).reason).toMatch(/is not an allowlisted call that commits an order$/);
        const onlyTransfers = calls.slice(0, -1);
        expect(send(onlyTransfers, sum(onlyTransfers)).allow).toBe(false);
    });

    it("refuses a committing call that carries value", () => {
        const { calls, value } = bundle(CAP / 2n);
        const paid = calls.map((c, i) => (i === calls.length - 1 ? { ...c, value: 1n } : c));
        expect(send(paid, value + 1n)).toEqual(refused("the Multicall3 bundle's committing call carries value"));
    });

    it("refuses a call with calldata before the commit, an approve of the token among them", () => {
        const { calls, value } = bundle();
        const approve = `0x095ea7b3${"00".repeat(12)}${"ee".repeat(20)}${"ff".repeat(32)}` as Hex;
        const withApprove = calls.map((c, i) => (i === 0 ? { ...c, target: TOKEN, callData: approve } : c));
        expect(send(withApprove, value)).toEqual(refused(`the Multicall3 bundle calls ${TOKEN} before the commit — only ETH transfers go there`));
    });

    it("refuses a fourth transfer, a transfer of nothing, an empty bundle and calldata that is no bundle", () => {
        const { calls } = bundle(CAP / 2n);
        const four = [{ target: addr("ee"), allowFailure: false, value: 1n, callData: "0x" as Hex }, ...calls];
        expect(send(four, sum(four))).toEqual(refused("the Multicall3 bundle carries 4 transfers — an order fee has at most three shares"));
        const nothing = calls.map((c, i) => (i === 0 ? { ...c, value: 0n } : c));
        expect(send(nothing, sum(nothing))).toEqual(refused("the Multicall3 bundle carries a transfer of nothing"));
        expect(send([], 0n)).toEqual(refused("the Multicall3 bundle is empty"));
        expect(evaluateTransaction(policy(), { to: MULTICALL3_ADDRESS, data: `${AGGREGATE3_VALUE_SELECTOR}00`, value: 0n, gas: GAS, maxFeePerGas: CAP, chainId: CHAIN }, { token: 0n, native: 0n }))
            .toEqual(refused("Multicall3 calldata does not decode as aggregate3Value — never signed blind"));
    });

    it("refuses a committing call that may fail, and a bundle that is transfers alone", () => {
        const { calls, value } = bundle();
        const looseCommit = calls.map((c, i) => (i === calls.length - 1 ? { ...c, allowFailure: true } : c));
        expect(send(looseCommit, value)).toEqual(refused("a call of the Multicall3 bundle may fail — the fee and the commit land together or not at all"));
        // With no committing call the last transfer is read as one, and is none.
        const transfersAlone = calls.slice(0, -1);
        expect(send(transfersAlone, sum(transfersAlone)).reason).toMatch(/is not an allowlisted call that commits an order$/);
    });

    it("signs a bundle with two transfers to one address: a share paid to the DAO beside the DAO's own", () => {
        const shares = orderFeeShares(orderFee(true, CAP), { dao: DAO, founder: FOUNDER });
        expect(shares.map((s) => s.to)).toEqual([DAO, DAO, FOUNDER]);
        const { calls, value } = orderFeeCalls(RECORD.figaroCore, ROOT, SIG, SIG, shares);
        expect(send(calls, value).allow).toBe(true);
    });

    it("refuses any other function of Multicall3, even one a policy grants", () => {
        const derived = policyCallsFromRecord(RECORD, TOKEN);
        const other = "0x82ad56cb" as Hex; // aggregate3
        const p = policy({ ...derived.contracts, [MULTICALL3_TARGET]: [AGGREGATE3_VALUE_SELECTOR, other] });
        expect(evaluateTransaction(p, { to: MULTICALL3_ADDRESS, data: `${other}00`, value: 0n, gas: GAS, maxFeePerGas: CAP, chainId: CHAIN }, { token: 0n, native: 0n }))
            .toEqual(refused(`selector ${other} on Multicall3 is not one the gate reads — only aggregate3Value (${AGGREGATE3_VALUE_SELECTOR})`));
    });

    it("counts the bundle against the native ceilings", () => {
        const { calls, value } = bundle();
        const derived = policyCallsFromRecord(RECORD, TOKEN);
        const tight = validatePolicy({
            chainId: CHAIN, verifyingContracts: derived.verifyingContracts, contracts: derived.contracts, token: TOKEN,
            ceilings: { perAction: "1000", perPeriod: "1000", periodSecs: 86400, perActionNative: String(value + GAS * CAP - 1n), perPeriodNative: String(10n ** 18n) },
            egress: ["https://rpc.example"], rpcUrl: "https://rpc.example",
        });
        if (!tight.ok) throw new Error(tight.errors.join("; "));
        expect(send(calls, value, tight.policy).reason).toBe(`native risk ${value + GAS * CAP} exceeds perActionNative ceiling ${value + GAS * CAP - 1n}`);
    });
});

describe("the policy derived from a record", () => {
    it("grants Multicall3 aggregate3Value alone", () => {
        expect(policyCallsFromRecord(RECORD, TOKEN).contracts[MULTICALL3_TARGET]).toEqual([AGGREGATE3_VALUE_SELECTOR]);
    });
});
