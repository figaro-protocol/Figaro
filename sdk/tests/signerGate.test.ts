/**
 * The signer's gate, `src/signer/gate.ts`, at the edge of each check: the
 * exact decision for a value just inside and just outside what the gate
 * grants, and for a field of the wrong kind. Each decision is compared whole,
 * its reason and its risk figures included.
 */

import { describe, it, expect } from "vitest";
import type { Address, Hex } from "viem";
import {
    validatePolicy, evaluateTypedData, evaluateTransaction, evaluateSimulation, APPROVE_SELECTOR,
    type SignerPolicy,
} from "../src/signer/index.js";

const ME = "0x7777777777777777777777777777777777777777" as Address;
const LOW = "0x0000000000000000000000000000000000000001" as Address;
const HIGH = "0xffffffffffffffffffffffffffffffffffffffff" as Address;
const CORE = "0x1111111111111111111111111111111111111111" as Address;
const TOKEN = "0x3333333333333333333333333333333333333333" as Address;
/** An allowlisted contract whose address sorts after the token's. */
const AFTER_TOKEN = "0x4444444444444444444444444444444444444444" as Address;
const COMMIT_SELECTOR = "0xaaaaaaaa" as Hex;
const CHAIN = 11155111;

function policy(ceilings: Record<string, unknown> = {}): SignerPolicy {
    const r = validatePolicy({
        chainId: CHAIN,
        verifyingContracts: [CORE],
        contracts: {
            [CORE]: [COMMIT_SELECTOR, APPROVE_SELECTOR],
            [AFTER_TOKEN]: [APPROVE_SELECTOR],
            [TOKEN]: [APPROVE_SELECTOR],
        },
        token: TOKEN,
        ceilings: { perAction: "2000000", perPeriod: "5000000", periodSecs: 86400, perActionNative: "5000000", perPeriodNative: "5000000", ...ceilings },
        egress: ["https://rpc.example"],
        rpcUrl: "https://rpc.example",
    });
    if (!r.ok) throw new Error(r.errors.join("; "));
    return r.policy;
}

const NOTHING_SPENT = { token: 0n, native: 0n };
const refusal = (reason: string) => ({ allow: false, risk: { token: 0n, native: 0n }, reason });

describe("gate — typed data, the domain", () => {
    const typed = (domain: Record<string, unknown>) =>
        evaluateTypedData(policy(), ME, { domain, primaryType: "AttestSeller", message: {} }, NOTHING_SPENT);

    it("grants the policy's chain and refuses the chain one above it and one below it", () => {
        expect(typed({ chainId: CHAIN, verifyingContract: CORE })).toEqual({
            allow: true, risk: { token: 0n, native: 0n }, reason: `ok: AttestSeller under ${CORE}`,
        });
        for (const chainId of [CHAIN + 1, CHAIN - 1, BigInt(CHAIN) + 1n, String(CHAIN + 1)]) {
            expect(typed({ chainId, verifyingContract: CORE })).toEqual(refusal(`domain chainId ${String(chainId)} is not the policy chain ${CHAIN}`));
        }
    });

    it("refuses a chain id that is no quantity, a symbol included, and never throws", () => {
        for (const chainId of [Symbol("x"), undefined, null, true, {}, -1, 1.5, "0x", "1e3"]) {
            expect(typed({ chainId, verifyingContract: CORE })).toEqual(refusal(`domain chainId ${String(chainId)} is not the policy chain ${CHAIN}`));
        }
    });

    it("names a verifying contract that is no string as missing", () => {
        for (const verifyingContract of [undefined, 5, true, null, {}, ""]) {
            expect(typed({ chainId: CHAIN, verifyingContract })).toEqual(refusal("verifyingContract (missing) is not on the domain allowlist"));
        }
        expect(typed({ chainId: CHAIN, verifyingContract: HIGH })).toEqual(refusal(`verifyingContract ${HIGH} is not on the domain allowlist`));
    });
});

describe("gate — typed data, a Commitment", () => {
    const commit = (message: Record<string, unknown>, spent = NOTHING_SPENT) => evaluateTypedData(
        policy(), ME,
        { domain: { chainId: CHAIN, verifyingContract: CORE }, primaryType: "Commitment", message: { token: TOKEN, payment: "100", runningTotal: "300", ...message } },
        spent,
    );
    const granted = (token: bigint) => ({ allow: true, risk: { token, native: 0n }, reason: `ok: Commitment under ${CORE}` });

    it("counts the seller's bond alone when the buyer is another wallet, whichever sorts first", () => {
        for (const buyer of [LOW, HIGH]) expect(commit({ buyer, seller: ME })).toEqual(granted(600n));
    });

    it("counts the buyer's bond alone when the seller is another wallet, whichever sorts first", () => {
        for (const seller of [LOW, HIGH]) expect(commit({ buyer: ME, seller })).toEqual(granted(200n));
    });

    it("reads a party that is no string as another wallet", () => {
        for (const other of [undefined, 5, true, null, {}]) {
            expect(commit({ buyer: other, seller: ME })).toEqual(granted(600n));
            expect(commit({ buyer: ME, seller: other })).toEqual(granted(200n));
        }
    });

    it("refuses a Commitment the wallet is no party of, wherever the two parties sort", () => {
        const neither = refusal("wallet is neither buyer nor seller of the Commitment");
        for (const [buyer, seller] of [[LOW, HIGH], [HIGH, LOW], [LOW, LOW], [HIGH, HIGH]]) {
            expect(commit({ buyer, seller })).toEqual(neither);
        }
    });

    it("refuses a payment or a running total that is no quantity, each alone", () => {
        const notQuantities = refusal("Commitment payment/runningTotal are not quantities");
        for (const bad of [null, undefined, "abc", -1, {}]) {
            expect(commit({ buyer: ME, seller: HIGH, payment: bad })).toEqual(notQuantities);
            expect(commit({ buyer: ME, seller: HIGH, runningTotal: bad })).toEqual(notQuantities);
        }
    });

    it("grants a payment of zero and a running total of zero", () => {
        expect(commit({ buyer: LOW, seller: ME, payment: "0" })).toEqual(granted(600n));
        expect(commit({ buyer: ME, seller: HIGH, payment: 0n, runningTotal: 0n })).toEqual(granted(0n));
        expect(commit({ buyer: ME, seller: HIGH, payment: 0, runningTotal: 0 })).toEqual(granted(0n));
    });

    it("refuses a token that is not the policy's, lower or higher, and names one that is no string as missing", () => {
        for (const token of [LOW, HIGH]) {
            expect(commit({ buyer: ME, seller: HIGH, token })).toEqual(refusal(`Commitment token ${token} is not the policy token`));
        }
        for (const token of [undefined, 5, true, null, ""]) {
            expect(commit({ buyer: ME, seller: HIGH, token })).toEqual(refusal("Commitment token (missing) is not the policy token"));
        }
    });
});

describe("gate — typed data, a resolution and an unknown type", () => {
    const PROCESS = `0x${"ab".repeat(32)}`;
    const typed = (primaryType: string, message: Record<string, unknown>) =>
        evaluateTypedData(policy(), ME, { domain: { chainId: CHAIN, verifyingContract: CORE }, primaryType, message }, NOTHING_SPENT);

    it("grants a resolution that accepts a running total of zero", () => {
        expect(typed("ResolveProcess", { processId: PROCESS, runningTotal: "0" })).toEqual({
            allow: true, risk: { token: 0n, native: 0n },
            reason: `ok: ResolveProcess of ${PROCESS} accepting cumulative value 0 under ${CORE}`,
        });
    });

    it("refuses a process id that is no string, and never throws", () => {
        for (const processId of [undefined, 5, true, null, {}]) {
            expect(typed("ResolveProcess", { processId, runningTotal: "1" })).toEqual(refusal("ResolveProcess processId is not a bytes32"));
        }
        expect(typed("ResolveProcess", { processId: PROCESS, runningTotal: null })).toEqual(refusal("ResolveProcess runningTotal is not a quantity"));
    });

    it("refuses an unknown type by its name, wherever the name sorts", () => {
        for (const name of ["Aardvark", "Permit", "Zed", "commitment", ""]) {
            expect(typed(name, { processId: PROCESS, runningTotal: "1" })).toEqual(refusal(`unknown primaryType ${name} — never signed blind`));
        }
    });
});

describe("gate — a transaction", () => {
    const TX = { to: CORE, data: `${COMMIT_SELECTOR}00`, value: 0n, gas: 100_000n, maxFeePerGas: 10n, chainId: CHAIN };
    const tx = (over: Record<string, unknown>, spent = NOTHING_SPENT, p = policy()) => evaluateTransaction(p, { ...TX, ...over }, spent);
    const granted = (native: bigint, token = 0n, selector: string = COMMIT_SELECTOR, to: string = CORE) =>
        ({ allow: true, risk: { token, native }, reason: `ok: ${selector} on ${to}` });

    it("passes over a field that is undefined, whatever its name, and reads on to the fields after it", () => {
        expect(tx({ bogus: undefined })).toEqual(granted(1_000_000n));
        expect(evaluateTransaction(policy(), { gasPrice: undefined, ...TX, bogus: 1 }, NOTHING_SPENT))
            .toEqual(refusal("transaction field bogus is not one the gate evaluates — never signed blind"));
    });

    it("refuses the chain one above the policy's, and names a chain id of zero as zero", () => {
        expect(tx({ chainId: CHAIN + 1 })).toEqual(refusal(`transaction chainId ${CHAIN + 1} is not the policy chain ${CHAIN}`));
        expect(tx({ chainId: CHAIN - 1 })).toEqual(refusal(`transaction chainId ${CHAIN - 1} is not the policy chain ${CHAIN}`));
        expect(tx({ chainId: 0 })).toEqual(refusal(`transaction chainId 0 is not the policy chain ${CHAIN}`));
        expect(tx({ chainId: undefined })).toEqual(refusal(`transaction chainId (missing) is not the policy chain ${CHAIN}`));
    });

    it("refuses a target that is no string as a contract creation, and never throws", () => {
        for (const to of [undefined, 5, true, null, {}, ""]) {
            expect(tx({ to })).toEqual(refusal("transaction has no target — contract creation is refused"));
        }
    });

    it("refuses call data that is no string, or shorter than a selector, as carrying no selector", () => {
        for (const data of [undefined, 5, true, null, {}, "", "0x", "0xaaaaaaa"]) {
            expect(tx({ data })).toEqual(refusal("calldata carries no selector"));
        }
    });

    it("grants call data that is a selector and nothing more", () => {
        expect(tx({ data: COMMIT_SELECTOR })).toEqual(granted(1_000_000n));
    });

    it("grants a gas limit of zero and a fee cap of zero, each a fee of nothing", () => {
        expect(tx({ gas: 0n })).toEqual(granted(0n));
        expect(tx({ maxFeePerGas: 0n, value: 7n })).toEqual(granted(7n));
        expect(tx({ maxFeePerGas: undefined, gasPrice: 0n })).toEqual(granted(0n));
    });

    it("bounds the fee by the larger of the two caps, whichever of them it is", () => {
        expect(tx({ maxFeePerGas: 10n, gasPrice: 3n })).toEqual(granted(1_000_000n));
        expect(tx({ maxFeePerGas: 3n, gasPrice: 10n })).toEqual(granted(1_000_000n));
        expect(tx({ maxFeePerGas: 4n, gasPrice: 4n })).toEqual(granted(400_000n));
    });

    it("adds the window to the native risk: refuses one unit past the period's ceiling, grants at it", () => {
        // perPeriodNative is 5,000,000; the fee is 1,000,000.
        expect(tx({}, { token: 0n, native: 4_000_000n })).toEqual(granted(1_000_000n));
        expect(tx({}, { token: 0n, native: 4_000_001n }))
            .toEqual(refusal("native risk 1000000 + window 4000001 exceeds perPeriodNative ceiling 5000000"));
        // A window of 1 beside a fee of 5,000,000: their sum passes the ceiling, their product does not.
        expect(tx({ maxFeePerGas: 50n }, { token: 0n, native: 1n }))
            .toEqual(refusal("native risk 5000000 + window 1 exceeds perPeriodNative ceiling 5000000"));
        // A window of 3 beside a fee of 2,000,000: their product passes the ceiling, their sum does not.
        expect(tx({ maxFeePerGas: 20n }, { token: 0n, native: 3n })).toEqual(granted(2_000_000n));
    });
});

describe("gate — an approve", () => {
    const word = (hex: string) => hex.replace(/^0x/, "").padStart(64, "0");
    const approve = (spender: string, amount: bigint, trailing = "") => `${APPROVE_SELECTOR}${word(spender)}${amount.toString(16).padStart(64, "0")}${trailing}`;
    const tx = (to: string, data: string) => evaluateTransaction(
        policy(), { to, data, value: 0n, gas: 100_000n, maxFeePerGas: 10n, chainId: CHAIN }, NOTHING_SPENT,
    );
    const granted = (token: bigint, to: string) => ({ allow: true, risk: { token, native: 1_000_000n }, reason: `ok: ${APPROVE_SELECTOR} on ${to}` });

    it("counts the amount as token risk on the policy's token", () => {
        expect(tx(TOKEN, approve(CORE, 123n))).toEqual(granted(123n, TOKEN));
    });

    it("counts no token risk for the same selector on another allowlisted contract, before or after the token", () => {
        expect(tx(CORE, approve(CORE, 123n))).toEqual(granted(0n, CORE));
        expect(tx(AFTER_TOKEN, approve(CORE, 123n))).toEqual(granted(0n, AFTER_TOKEN));
    });

    it("refuses call data one character short of the two words, and reads the two words of longer call data", () => {
        expect(tx(TOKEN, approve(CORE, 123n).slice(0, -1))).toEqual(refusal("approve calldata is truncated"));
        expect(tx(TOKEN, APPROVE_SELECTOR)).toEqual(refusal("approve calldata is truncated"));
        expect(tx(TOKEN, approve(CORE, 123n, "ff"))).toEqual(granted(123n, TOKEN));
        expect(tx(TOKEN, approve(CORE, 123n, "ff".repeat(40)))).toEqual(granted(123n, TOKEN));
    });

    it("reads the whole amount word, its highest bit included", () => {
        const amount = (1n << 255n) + 5n;
        expect(tx(TOKEN, approve(CORE, amount))).toEqual(refusal(`token risk ${amount} exceeds perAction ceiling 2000000`));
    });

    it("refuses a spender outside the allowlist", () => {
        expect(tx(TOKEN, approve(HIGH, 1n))).toEqual(refusal(`approve spender ${HIGH} is not an allowlisted contract`));
    });
});

describe("gate — the simulation's outcome", () => {
    const CLEAN = { allow: true, risk: { token: 0n, native: 0n }, reason: "simulation clean" };

    it("grants an outflow below the per-action ceiling and at it, and refuses one unit past it", () => {
        // perAction is 2,000,000.
        expect(evaluateSimulation(policy(), { reverted: false, tokenDelta: -1n })).toEqual(CLEAN);
        expect(evaluateSimulation(policy(), { reverted: false, tokenDelta: -1_999_999n })).toEqual(CLEAN);
        expect(evaluateSimulation(policy(), { reverted: false, tokenDelta: -2_000_000n })).toEqual(CLEAN);
        expect(evaluateSimulation(policy(), { reverted: false, tokenDelta: -2_000_001n }))
            .toEqual(refusal("simulated token outflow 2000001 exceeds perAction ceiling 2000000"));
    });

    it("grants an inflow of any size, a delta of zero and no delta", () => {
        for (const tokenDelta of [9_000_000n, 2_000_000n, 0n, undefined]) {
            expect(evaluateSimulation(policy(), { reverted: false, tokenDelta })).toEqual(CLEAN);
        }
    });

    it("names a revert with its reason, and without one", () => {
        expect(evaluateSimulation(policy(), { reverted: true, revertReason: "Nope" })).toEqual(refusal("simulation reverted: Nope"));
        expect(evaluateSimulation(policy(), { reverted: true })).toEqual(refusal("simulation reverted"));
        expect(evaluateSimulation(policy(), { reverted: false, traceError: "" })).toEqual(refusal("asset trace failed: "));
    });
});
