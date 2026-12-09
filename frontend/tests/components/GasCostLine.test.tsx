/**
 * GasCostLine — the gas cost of one transaction before it is sent, read
 * through the page's public client: the chain's estimate for exactly that
 * call times the chain's current gas price.
 *
 * The stand-in is the public client (wagmi's `usePublicClient`). The gas,
 * the gas price and their product are three different figures, so a line
 * that showed the gas or the price alone would fail. Every failed read shows
 * nothing at all: no figure, no loading line, no stand-in.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { Abi } from "viem";
import { ERC20_ABI } from "@/lib/core/contracts";
import type { ContractCall } from "@/lib/shared/contractWrite";

const C = vi.hoisted(() => ({
    client: undefined as unknown,
    /** Each call the client was asked to estimate. */
    estimated: [] as unknown[],
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ client: () => C.client }));

import { GasCostLine } from "@/components/runtime/GasCostLine";

const TOKEN = "0x00000000000000000000000000000000000000d2" as const;
const SPENDER = "0x00000000000000000000000000000000000000c0" as const;
const OWNER = "0x00000000000000000000000000000000000000aa" as const;
const CALL: ContractCall = { address: TOKEN, abi: ERC20_ABI as Abi, functionName: "approve", args: [SPENDER, 909n], account: OWNER };

/** 46,000 gas at 3 gwei: 0.000138 tokens of the native token. */
const GAS = 46_000n;
const PRICE = 3_000_000_000n;

function client(over: { estimate?: () => Promise<bigint>; price?: () => Promise<bigint> } = {}) {
    return {
        chain: { id: 31337 },
        estimateContractGas: (config: unknown) => {
            C.estimated.push(config);
            return over.estimate ? over.estimate() : Promise.resolve(GAS);
        },
        getGasPrice: over.price ?? (() => Promise.resolve(PRICE)),
    };
}

/** Let every pending promise resolve or reject, then re-render. */
async function flushReads() {
    await new Promise((r) => setTimeout(r, 0));
}

afterEach(() => {
    cleanup();
    C.estimated = [];
});

describe("GasCostLine — the gas cost of one transaction before it is sent", () => {
    it("shows the estimate for exactly this call times the gas price, in the native token", async () => {
        C.client = client();
        render(<GasCostLine call={CALL} testId="gas" />);
        expect(await screen.findByTestId("gas-figure")).toHaveTextContent(/^0\.000138$/);
        expect(screen.getByTestId("gas")).toHaveTextContent("tokens of the chain’s native token");
        expect(screen.queryByTestId("gas-reading")).toBeNull();
        expect(C.estimated).toEqual([{ address: TOKEN, abi: ERC20_ABI, functionName: "approve", args: [SPENDER, 909n], value: undefined, account: OWNER }]);
    });

    it("shows a loading line while the reads are in flight, and no figure", () => {
        C.client = client({ estimate: () => new Promise<bigint>(() => {}) });
        render(<GasCostLine call={CALL} testId="gas" />);
        expect(screen.getByTestId("gas-reading")).toBeInTheDocument();
        expect(screen.queryByTestId("gas")).toBeNull();
    });

    it("shows nothing when the estimate fails, as for a call that would revert", async () => {
        C.client = client({ estimate: () => Promise.reject(new Error("execution reverted")) });
        const { container } = render(<GasCostLine call={CALL} testId="gas" />);
        await waitFor(() => expect(screen.queryByTestId("gas-reading")).toBeNull());
        await flushReads();
        expect(container).toBeEmptyDOMElement();
    });

    it("shows nothing when the gas price read fails", async () => {
        C.client = client({ price: () => Promise.reject(new Error("rpc down")) });
        const { container } = render(<GasCostLine call={CALL} testId="gas" />);
        await waitFor(() => expect(screen.queryByTestId("gas-reading")).toBeNull());
        await flushReads();
        expect(container).toBeEmptyDOMElement();
    });

    it("shows nothing when the chain estimates no gas, which no sent call costs", async () => {
        C.client = client({ estimate: () => Promise.resolve(0n) });
        const { container } = render(<GasCostLine call={CALL} testId="gas" />);
        await waitFor(() => expect(screen.queryByTestId("gas-reading")).toBeNull());
        await flushReads();
        expect(container).toBeEmptyDOMElement();
    });

    it("shows nothing, and reads nothing, with no connection to the chain", async () => {
        C.client = undefined;
        const { container } = render(<GasCostLine call={CALL} testId="gas" />);
        await flushReads();
        expect(container).toBeEmptyDOMElement();
        expect(C.estimated).toEqual([]);
    });

    it("shows nothing, and reads nothing, while there is no call to price", async () => {
        C.client = client();
        const { container } = render(<GasCostLine call={null} testId="gas" />);
        await flushReads();
        expect(container).toBeEmptyDOMElement();
        expect(C.estimated).toEqual([]);
    });

    it("reads a changed call again, and not the same call rebuilt", async () => {
        C.client = client();
        const { rerender } = render(<GasCostLine call={CALL} testId="gas" />);
        await screen.findByTestId("gas-figure");
        rerender(<GasCostLine call={{ ...CALL, args: [SPENDER, 909n] }} testId="gas" />);
        await flushReads();
        expect(C.estimated).toHaveLength(1);
        rerender(<GasCostLine call={{ ...CALL, args: [SPENDER, 910n] }} testId="gas" />);
        await waitFor(() => expect(C.estimated).toHaveLength(2));
    });
});
