/**
 * Shape assertions for the external-canonical-contract ABIs the swap-funded
 * bond path composes with: the Uniswap SwapRouter02 the venue seam
 * (`frontend/lib/composability/swapVenue.ts`) encodes against, published under
 * `@figaro-protocol/sdk/uniswap-v3`. These are curated
 * constants for EXTERNAL contracts (not Figaro's), same rationale as
 * `ERC20_ABI` — so no FigaroCore/registry-style behavioral test applies. This file
 * pins the function surfaces with their expected arity, so a future edit can't
 * silently narrow or rename them out from under integrators — and freezes one
 * golden `exactOutputSingle` calldata vector that the frontend venue seam's
 * own suite (`frontend/tests/lib/swapVenue.test.ts`) must reproduce byte for
 * byte from `route()`: the cross-surface lockstep proof that what an
 * integrator builds from this package is what the shipped venue seam signs.
 */
import { describe, expect, it } from "vitest";
import type { Abi, AbiFunction, AbiParameter } from "viem";
import { encodeFunctionData, getAddress } from "viem";
import { readFileSync } from "node:fs";
import path from "node:path";
import { SWAP_ROUTER_02_ABI } from "../src/uniswap-v3/index.js";

const GOLDEN = JSON.parse(readFileSync(path.resolve(__dirname, "../../test/fixtures/swap-router-vectors.json"), "utf8")) as {
    exactOutputSingle: { calldata: string };
};

function findFunctions(abi: Abi, name: string): AbiFunction[] {
    return abi.filter((item): item is AbiFunction => item.type === "function" && item.name === name);
}

/** A tuple parameter's components; any other parameter has none. */
function components(p: AbiParameter | undefined): readonly AbiParameter[] {
    return p !== undefined && "components" in p ? p.components : [];
}

describe("SWAP_ROUTER_02_ABI", () => {
    it("carries exactly the venue shapes the coordinator's route composes: factory (the probe) and exactOutputSingle", () => {
        const functions = (SWAP_ROUTER_02_ABI as Abi).filter((item): item is AbiFunction => item.type === "function");
        expect(functions.map((f) => f.name).sort()).toEqual(["exactOutputSingle", "factory"]);
    });

    it("exactOutputSingle takes SwapRouter02's single 7-field params tuple (NO deadline — that was SwapRouter01), payable", () => {
        const [fn] = findFunctions(SWAP_ROUTER_02_ABI, "exactOutputSingle");
        expect(fn).toBeDefined();
        expect(fn!.inputs).toHaveLength(1);
        const params = fn!.inputs[0]!;
        expect(params.type).toBe("tuple");
        expect(components(params).map((c) => [c.name, c.type])).toEqual([
            ["tokenIn", "address"],
            ["tokenOut", "address"],
            ["fee", "uint24"],
            ["recipient", "address"],
            ["amountOut", "uint256"],
            ["amountInMaximum", "uint256"],
            ["sqrtPriceLimitX96", "uint160"],
        ]);
        expect(fn!.stateMutability).toBe("payable");
        expect(fn!.outputs.map((o) => o.type)).toEqual(["uint256"]);
    });

    it("factory is the view probe the venue seam derives the venue kind from", () => {
        const [fn] = findFunctions(SWAP_ROUTER_02_ABI, "factory");
        expect(fn).toBeDefined();
        expect(fn!.inputs).toHaveLength(0);
        expect(fn!.stateMutability).toBe("view");
        expect(fn!.outputs.map((o) => o.type)).toEqual(["address"]);
    });

    // The golden vector, frozen in test/fixtures/swap-router-vectors.json:
    // this test encodes these parameters, and frontend/tests/lib/swapVenue.test.ts
    // has the venue's route() produce the same byte string from the same ones.
    // Regenerate the fixture from a fresh encode if the ABI ever legitimately
    // changes, never by editing its hex.
    it("encodes exactOutputSingle calldata under the canonical SwapRouter02 selector 0x5023b4df (golden vector)", () => {
        const calldata = encodeFunctionData({
            abi: SWAP_ROUTER_02_ABI,
            functionName: "exactOutputSingle",
            args: [{
                tokenIn: ("0x" + "11".repeat(20)) as `0x${string}`,
                tokenOut: ("0x" + "22".repeat(20)) as `0x${string}`,
                fee: 100,
                recipient: getAddress("0x" + "c0".repeat(20)),
                amountOut: 3_000_000n,
                amountInMaximum: 1_255n,
                sqrtPriceLimitX96: 0n,
            }],
        });
        expect(calldata.slice(0, 10)).toBe("0x5023b4df");
        expect(calldata).toBe(GOLDEN.exactOutputSingle.calldata);
    });
});
