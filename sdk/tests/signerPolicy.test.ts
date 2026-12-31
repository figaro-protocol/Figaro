/**
 * The signer's policy reader, `validatePolicy` of `src/signer/policy.ts`: the
 * policy it returns, and each defect by the one error it names.
 */
import { describe, expect, it } from "vitest";
import { APPROVE_SELECTOR, parseAmount, validatePolicy } from "../src/signer/policy.js";
import { CHAIN_ID, CORE, RETIRED_VERIFIER, TOKEN, VERIFIER as OTHER } from "./parties.js";

const lower = (s: string) => s.toLowerCase();

const base = () => ({
    chainId: CHAIN_ID,
    verifyingContracts: [CORE],
    contracts: { [CORE]: ["0xABCDEF01"], [TOKEN]: [APPROVE_SELECTOR] } as Record<string, unknown>,
    token: TOKEN as string,
    ceilings: { perAction: "5", perPeriod: "50", periodSecs: 3600 } as Record<string, unknown>,
    egress: ["https://rpc.example"] as unknown[],
    rpcUrl: "https://rpc.example" as unknown,
});
type Raw = ReturnType<typeof base>;

/** The errors of the base policy after `change`. */
function errorsOf(change: (p: Raw) => void): string[] {
    const p = base();
    change(p);
    const r = validatePolicy(p);
    return r.ok ? [] : r.errors;
}
const withCeilings = (patch: Record<string, unknown>) => (p: Raw) => { p.ceilings = { ...p.ceilings, ...patch }; };

describe("signer policy — what it returns", () => {
    it("returns the policy with every address and selector in lowercase", () => {
        expect(validatePolicy(base())).toStrictEqual({
            ok: true,
            policy: {
                chainId: CHAIN_ID,
                verifyingContracts: [lower(CORE)],
                contracts: { [lower(CORE)]: ["0xabcdef01"], [lower(TOKEN)]: [APPROVE_SELECTOR] },
                token: lower(TOKEN),
                ceilings: { perAction: "5", perPeriod: "50", periodSecs: 3600 },
                egress: ["https://rpc.example"],
                rpcUrl: "https://rpc.example",
            },
        });
    });

    it("takes ceilings of zero, in the token and in the native token", () => {
        const p = base();
        p.ceilings = { perAction: "0", perPeriod: "0", periodSecs: 1, perActionNative: "0", perPeriodNative: "0" };
        const r = validatePolicy(p);
        expect(r).toMatchObject({ ok: true, policy: { ceilings: p.ceilings } });
    });

    it("reads an amount as a decimal string and nothing else", () => {
        expect(parseAmount("0")).toBe(0n);
        expect(parseAmount("12")).toBe(12n);
        for (const v of [12, "-1", "1.5", "0x10", "", null, undefined]) expect(parseAmount(v)).toBeNull();
    });
});

describe("signer policy — each defect by its one error", () => {
    it("a policy that is no JSON object", () => {
        for (const raw of [null, [], "x", 5]) {
            expect(validatePolicy(raw)).toStrictEqual({ ok: false, errors: ["policy must be a JSON object"] });
        }
        expect(validatePolicy({}).ok).toBe(false);
    });

    it("a chain id or a period that is no positive integer", () => {
        for (const bad of ["1", 1.5, 0, -1, undefined]) {
            expect(errorsOf((p) => { p.chainId = bad as never; })).toEqual(["chainId must be a positive integer"]);
            expect(errorsOf(withCeilings({ periodSecs: bad }))).toEqual(["ceilings.periodSecs must be a positive integer"]);
        }
    });

    it("verifying contracts that are no list, an empty list, or hold a value that is no address", () => {
        expect(errorsOf((p) => { p.verifyingContracts = "x" as never; })).toEqual(["verifyingContracts must be a non-empty array"]);
        expect(errorsOf((p) => { p.verifyingContracts = []; })).toEqual(["verifyingContracts must be a non-empty array"]);
        expect(errorsOf((p) => { p.verifyingContracts = ["0x12", CORE]; })).toEqual(["verifyingContracts: not an address: 0x12"]);
    });

    it("replaced verifiers that are no list, hold a value that is no address, or name a verifying contract", () => {
        const set = (value: unknown) => (p: Raw) => { (p as Record<string, unknown>).retiredBatchVerifiers = value; };
        expect(errorsOf(set("x"))).toEqual(["retiredBatchVerifiers must be an array of addresses when present"]);
        expect(errorsOf(set(["0x12"]))).toEqual(["retiredBatchVerifiers: not an address: 0x12"]);
        expect(errorsOf(set([CORE.toUpperCase().replace("0X", "0x")]))).toEqual([`retiredBatchVerifiers: ${CORE.toUpperCase().replace("0X", "0x")} is also in verifyingContracts`]);
    });

    it("replaced verifiers in lowercase, once each, and no list when there is none", () => {
        const withList = (value: unknown) => { const r = validatePolicy({ ...base(), retiredBatchVerifiers: value }); return r.ok ? r.policy.retiredBatchVerifiers : r.errors; };
        expect(withList([RETIRED_VERIFIER, RETIRED_VERIFIER.toLowerCase()])).toEqual([RETIRED_VERIFIER.toLowerCase()]);
        const none = validatePolicy({ ...base(), retiredBatchVerifiers: [] });
        expect(none.ok && "retiredBatchVerifiers" in none.policy).toBe(false);
    });

    it("contracts that are no object or grant nothing", () => {
        const refusal = "contracts must be a non-empty object of address → selectors";
        expect(errorsOf((p) => { p.contracts = {}; })).toEqual([refusal]);
        expect(errorsOf((p) => { p.contracts = [] as never; })).toEqual([refusal]);
    });

    it("every defective entry of contracts, never the first alone", () => {
        expect(errorsOf((p) => { p.contracts = { nope: ["0x12345678"], [CORE]: ["0x12"] }; })).toEqual([
            "contracts: not an address: nope",
            `contracts[${CORE}]: not a 4-byte selector: 0x12`,
        ]);
        expect(errorsOf((p) => { p.contracts = { [OTHER]: [], [CORE]: "x", [TOKEN]: [5, "0x1234567g"] }; })).toEqual([
            `contracts[${OTHER}]: selectors must be a non-empty array`,
            `contracts[${CORE}]: selectors must be a non-empty array`,
            `contracts[${TOKEN}]: not a 4-byte selector: 5`,
            `contracts[${TOKEN}]: not a 4-byte selector: 0x1234567g`,
        ]);
    });

    it("a token that is no address", () => {
        expect(errorsOf((p) => { p.token = "usdc"; })).toEqual(["token must be an address"]);
    });

    // transfer, increaseAllowance and permit each move the token at a risk
    // the gate would count as zero.
    it("any selector but approve on the denomination token, wherever it sorts", () => {
        const refused = (s: string) =>
            `contracts[${lower(TOKEN)}]: selector ${s} on the denomination token is not one the gate can price — only approve (${APPROVE_SELECTOR}) is allowed`;
        expect(errorsOf((p) => { p.contracts[TOKEN] = ["0x00000000", APPROVE_SELECTOR, "0xA9059CBB", "0x39509351", "0xd505accf"]; }))
            .toEqual(["0x00000000", "0xa9059cbb", "0x39509351", "0xd505accf"].map(refused));
        // The same selector on another contract is that contract's business.
        expect(errorsOf((p) => { p.contracts[OTHER] = ["0xa9059cbb"]; })).toEqual([]);
    });

    it("the same on a token whose address is all zeros", () => {
        const zero = `0x${"0".repeat(40)}`;
        expect(errorsOf((p) => { p.token = zero; p.contracts[zero] = ["0xa9059cbb"]; })).toHaveLength(1);
    });

    it("ceilings that are no object, or an amount that is no decimal string", () => {
        expect(errorsOf((p) => { p.ceilings = "x" as never; })).toEqual(["ceilings must be an object"]);
        expect(errorsOf(withCeilings({ perAction: "-1" }))).toEqual(["ceilings.perAction must be a decimal string"]);
        expect(errorsOf(withCeilings({ perAction: 5 }))).toEqual(["ceilings.perAction must be a decimal string"]);
        expect(errorsOf(withCeilings({ perPeriod: "x" }))).toEqual(["ceilings.perPeriod must be a decimal string"]);
        expect(errorsOf(withCeilings({ perActionNative: "x" }))).toEqual(["ceilings.perActionNative must be a decimal string when present"]);
        expect(errorsOf(withCeilings({ perPeriodNative: 5 }))).toEqual(["ceilings.perPeriodNative must be a decimal string when present"]);
    });

    it("a ceiling for one action above the period's, a period ceiling of zero included", () => {
        const refusal = "ceilings.perAction must not exceed ceilings.perPeriod";
        expect(errorsOf(withCeilings({ perAction: "51" }))).toEqual([refusal]);
        expect(errorsOf(withCeilings({ perAction: "1", perPeriod: "0" }))).toEqual([refusal]);
        expect(errorsOf(withCeilings({ perAction: "50" }))).toEqual([]);
    });

    it("an egress that is no list, or an entry that is no origin", () => {
        expect(errorsOf((p) => { delete (p as Partial<Raw>).egress; })).toEqual(["egress must be an array of origins"]);
        expect(errorsOf((p) => { p.egress = "https://rpc.example" as never; })).toEqual(["egress must be an array of origins"]);
        expect(errorsOf((p) => { p.egress = ["", 5, "https://rpc.example"]; })).toEqual(["egress: not an origin: ", "egress: not an origin: 5"]);
    });

    it("an RPC address that is no http or https URL", () => {
        for (const bad of [5, "ftp://rpc.example", "unix:///tmp/x", "rpc.example", undefined]) {
            expect(errorsOf((p) => { p.rpcUrl = bad; })).toEqual(["rpcUrl must be an http(s) URL"]);
        }
    });

    it("a key the policy does not know", () => {
        expect(errorsOf((p) => { (p as Record<string, unknown>).cielings = {}; })).toEqual(["unknown key: cielings"]);
    });
});
