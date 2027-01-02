import { beforeEach, describe, expect, it, vi } from "vitest";
import { TOKEN, RECIPIENT } from "../support/parties";
import { gasPricedClient } from "../support/gasClient";
import { fireEvent, render, screen } from "@testing-library/react";

/**
 * The payout panel parses no amount until the token's own decimals are read:
 * the decimals hook falls back to 18 while the read is in flight, and an amount
 * parsed at 18 on a 6-decimal token is 10^12× what the seller typed — the
 * exact-total approve would mine before the simulate refuses the batch.
 *
 * The contract it routes through is the seller's own setting: with none named
 * the panel says what it is for and offers the setting, shows no address and
 * offers no split; once named, the address is shown in full before anything
 * routes.
 */

const decimalsState: { decimals: number | undefined; ready: boolean } = { decimals: undefined, ready: false };
const routeTokenPayout = vi.fn(async () => `0x${"ab".repeat(32)}` as `0x${string}`);
const named: { contract: `0x${string}` | null } = { contract: null };
// Which split interface the named contract answers, as the hook reads it.
const split: { interface: { status: "reading" } | { status: "none" } | { status: "answered"; role: string } } = { interface: { status: "answered", role: "recipient-and-amount-arrays" } };
const setContract = vi.fn((address: string | null) => {
    if (address !== null && !/^0x[0-9a-fA-F]{40}$/.test(address.trim())) return false;
    named.contract = address === null ? null : (address.trim() as `0x${string}`);
    return true;
});

vi.mock("@/lib/core/useTokenDecimals", () => ({ default: () => ({ ...decimalsState, loading: !decimalsState.ready }) }));
vi.mock("@/hooks/useTokenSymbol", () => ({ useTokenSymbol: () => ({ data: "USDC" }) }));
const OWNER = "0x00000000000000000000000000000000000000aa" as const;
// The two calls a split sends, as the hook builds them (`payoutRoutingCalls`).
const payoutCalls = (token: string, legs: { recipient: string; amount: bigint }[]) => named.contract ? {
    approve: { address: token, abi: [], functionName: "approve", args: [named.contract, legs.reduce((t, l) => t + l.amount, 0n)], account: OWNER },
    split: { address: named.contract, abi: [], functionName: "disperseToken", args: [token, legs.map((l) => l.recipient), legs.map((l) => l.amount)], account: OWNER },
} : null;
vi.mock("@/lib/composability/usePayoutRoutingActions", () => ({
    usePayoutRoutingActions: () => ({ contract: named.contract, account: OWNER, setContract, splitInterface: split.interface, routeTokenPayout, payoutCalls, isRouting: false, isAvailable: true }),
}));
// The routing contract's allowance from the wallet, as the approval hook reads it.
const allowance: { known: boolean; value: bigint } = { known: true, value: 0n };
vi.mock("@/lib/core/useTokenApproval", () => ({
    default: () => ({ allowanceKnown: allowance.known, needsApproval: (amount: bigint) => allowance.value < amount }),
}));
// The page's public client, one object as wagmi's is: it prices the first
// transaction at 60,000 gas at 1 gwei.
const estimated: Array<{ functionName: string; args: unknown[] }> = [];
const client = gasPricedClient({
    gas: 60_000n,
    gasPrice: 1_000_000_000n,
    estimated: (config: { functionName: string; args: unknown[] }) => { estimated.push(config); },
});
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ client: () => client }));

import { PayoutRoutingPanel } from "@/components/runtime/PayoutRoutingPanel";
import { STORAGE_REFUSED_SETTING } from "@/lib/shared/storage";
import { flushReads } from "../support/readStates";

const ROUTER = "0x00000000000000000000000000000000000d15e5" as const;

function fillOneLeg(amount: string) {
    fireEvent.change(screen.getByTestId("payout-routing-recipient-0"), { target: { value: RECIPIENT } });
    fireEvent.change(screen.getByTestId("payout-routing-amount-0"), { target: { value: amount } });
}

describe("PayoutRoutingPanel", () => {
    beforeEach(() => {
        routeTokenPayout.mockClear();
        setContract.mockClear();
        named.contract = ROUTER;
        split.interface = { status: "answered", role: "recipient-and-amount-arrays" };
        allowance.known = true;
        allowance.value = 0n;
        estimated.length = 0;
    });

    it("prices the approval of the total first, while the allowance falls short of it", async () => {
        Object.assign(decimalsState, { decimals: 6, ready: true });
        render(<PayoutRoutingPanel token={TOKEN} />);
        expect(screen.queryByTestId("payout-routing-gas-cost")).toBeNull();
        fillOneLeg("1.5");
        // 60,000 gas at 1 gwei: 0.00006 tokens of the native token.
        expect((await screen.findByTestId("payout-routing-gas-cost-figure")).textContent).toBe("0.00006");
        expect(estimated.at(-1)).toMatchObject({ functionName: "approve", args: [ROUTER, 1_500_000n] });
        expect(routeTokenPayout).not.toHaveBeenCalled();
    });

    it("prices the split itself once the allowance covers the total", async () => {
        Object.assign(decimalsState, { decimals: 6, ready: true });
        allowance.value = 1_500_000n;
        render(<PayoutRoutingPanel token={TOKEN} />);
        fillOneLeg("1.5");
        await screen.findByTestId("payout-routing-gas-cost-figure");
        expect(estimated.at(-1)).toMatchObject({ functionName: "disperseToken", args: [TOKEN, [RECIPIENT], [1_500_000n]] });
    });

    it("prices nothing while the allowance is unread", async () => {
        Object.assign(decimalsState, { decimals: 6, ready: true });
        allowance.known = false;
        render(<PayoutRoutingPanel token={TOKEN} />);
        fillOneLeg("1.5");
        await flushReads();
        expect(screen.queryByTestId("payout-routing-gas-cost")).toBeNull();
        expect(screen.queryByTestId("payout-routing-gas-cost-reading")).toBeNull();
        expect(estimated).toEqual([]);
    });

    it("waits while the token's decimals are unread — a complete leg cannot route", () => {
        Object.assign(decimalsState, { decimals: undefined, ready: false });
        render(<PayoutRoutingPanel token={TOKEN} />);
        fillOneLeg("1.5");
        const execute = screen.getByTestId("payout-routing-execute");
        expect(execute).toBeDisabled();
        fireEvent.click(execute);
        expect(routeTokenPayout).not.toHaveBeenCalled();
    });

    it("parses at the token's own decimals once read", async () => {
        Object.assign(decimalsState, { decimals: 6, ready: true });
        render(<PayoutRoutingPanel token={TOKEN} />);
        fillOneLeg("1.5");
        const execute = screen.getByTestId("payout-routing-execute");
        expect(execute).toBeEnabled();
        fireEvent.click(execute);
        expect(await screen.findByTestId("payout-routing-success")).toBeInTheDocument();
        expect(routeTokenPayout).toHaveBeenCalledExactlyOnceWith(TOKEN, [{ recipient: RECIPIENT, amount: 1_500_000n }]);
    });

    it("an unparseable amount stays incomplete, never a crash", () => {
        Object.assign(decimalsState, { decimals: 6, ready: true });
        render(<PayoutRoutingPanel token={TOKEN} />);
        fillOneLeg("1.2.3");
        expect(screen.getByTestId("payout-routing-execute")).toBeDisabled();
    });

    it("shows the named contract's address in full before anything routes", () => {
        Object.assign(decimalsState, { decimals: 6, ready: true });
        render(<PayoutRoutingPanel token={TOKEN} />);
        expect(screen.getByTestId("payout-routing-contract-address").textContent).toBe(ROUTER);
    });

    it("with no contract named, says what it is for and offers the setting, with no default address and no split", () => {
        Object.assign(decimalsState, { decimals: 6, ready: true });
        named.contract = null;
        render(<PayoutRoutingPanel token={TOKEN} />);
        const panel = screen.getByTestId("payout-routing");
        expect(panel.textContent).toMatch(/Split what you were paid/);
        expect(screen.getByTestId("payout-routing-contract-setting")).toBeInTheDocument();
        expect((screen.getByTestId("payout-routing-contract-input") as HTMLInputElement).value).toBe("");
        expect(panel.textContent ?? "").not.toMatch(/0x[0-9a-fA-F]{40}/);
        expect(screen.queryByTestId("payout-routing-execute")).toBeNull();
    });

    it("a named address is saved to the setting, then shown in full", () => {
        Object.assign(decimalsState, { decimals: 6, ready: true });
        named.contract = null;
        const { rerender } = render(<PayoutRoutingPanel token={TOKEN} />);
        fireEvent.change(screen.getByTestId("payout-routing-contract-input"), { target: { value: "not an address" } });
        fireEvent.click(screen.getByTestId("payout-routing-contract-save"));
        expect(screen.getByTestId("payout-routing-contract-refused").textContent).toMatch(/Not a valid address/);
        fireEvent.change(screen.getByTestId("payout-routing-contract-input"), { target: { value: ROUTER } });
        fireEvent.click(screen.getByTestId("payout-routing-contract-save"));
        expect(setContract).toHaveBeenLastCalledWith(ROUTER);
        rerender(<PayoutRoutingPanel token={TOKEN} />);
        expect(screen.getByTestId("payout-routing-contract-address").textContent).toBe(ROUTER);
    });

    it("Clear removes the named contract, and the panel then asks for one and offers no split", () => {
        Object.assign(decimalsState, { decimals: 6, ready: true });
        const { rerender } = render(<PayoutRoutingPanel token={TOKEN} />);
        fireEvent.click(screen.getByTestId("payout-routing-contract-clear"));
        expect(setContract).toHaveBeenLastCalledWith(null);
        rerender(<PayoutRoutingPanel token={TOKEN} />);
        expect((screen.getByTestId("payout-routing-contract-input") as HTMLInputElement).value).toBe("");
        expect(screen.queryByTestId("payout-routing-execute")).toBeNull();
    });

    it("Cancel leaves the named contract as it was", () => {
        Object.assign(decimalsState, { decimals: 6, ready: true });
        render(<PayoutRoutingPanel token={TOKEN} />);
        fireEvent.click(screen.getByTestId("payout-routing-contract-change"));
        fireEvent.change(screen.getByTestId("payout-routing-contract-input"), { target: { value: RECIPIENT } });
        fireEvent.click(screen.getByTestId("payout-routing-contract-cancel"));
        expect(setContract).not.toHaveBeenCalled();
        expect(screen.getByTestId("payout-routing-contract-address").textContent).toBe(ROUTER);
    });

    it("a write this browser's storage refuses says so, and never calls a well-formed address invalid", () => {
        Object.assign(decimalsState, { decimals: 6, ready: true });
        named.contract = null;
        render(<PayoutRoutingPanel token={TOKEN} />);
        setContract.mockReturnValueOnce(false);
        fireEvent.change(screen.getByTestId("payout-routing-contract-input"), { target: { value: ROUTER } });
        fireEvent.click(screen.getByTestId("payout-routing-contract-save"));
        const line = screen.getByTestId("payout-routing-contract-refused").textContent ?? "";
        expect(line).toBe(STORAGE_REFUSED_SETTING);
        expect(line).not.toMatch(/Not a valid address/);
        // Nothing was named: the setting stays open on what was typed.
        expect((screen.getByTestId("payout-routing-contract-input") as HTMLInputElement).value).toBe(ROUTER);
    });
});
