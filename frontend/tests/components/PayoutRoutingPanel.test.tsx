import { beforeEach, describe, expect, it, vi } from "vitest";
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
const setContract = vi.fn((address: string | null) => {
    if (address !== null && !/^0x[0-9a-fA-F]{40}$/.test(address.trim())) return false;
    named.contract = address === null ? null : (address.trim() as `0x${string}`);
    return true;
});

vi.mock("@/lib/core/useTokenDecimals", () => ({ default: () => ({ ...decimalsState, loading: !decimalsState.ready }) }));
vi.mock("@/hooks/useTokenSymbol", () => ({ useTokenSymbol: () => ({ data: "USDC" }) }));
vi.mock("@/lib/composability/usePayoutRoutingActions", () => ({
    usePayoutRoutingActions: () => ({ contract: named.contract, setContract, routeTokenPayout, isRouting: false, isAvailable: true }),
}));

import { PayoutRoutingPanel } from "@/components/runtime/PayoutRoutingPanel";

const TOKEN = "0x00000000000000000000000000000000000007ed" as const;
const RECIPIENT = "0x0000000000000000000000000000000000005e11";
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
    });

    it("waits while the token's decimals are unread — a complete leg cannot route", () => {
        Object.assign(decimalsState, { decimals: undefined, ready: false });
        render(<PayoutRoutingPanel currency={TOKEN} />);
        fillOneLeg("1.5");
        const execute = screen.getByTestId("payout-routing-execute");
        expect(execute).toBeDisabled();
        fireEvent.click(execute);
        expect(routeTokenPayout).not.toHaveBeenCalled();
    });

    it("parses at the token's own decimals once read", async () => {
        Object.assign(decimalsState, { decimals: 6, ready: true });
        render(<PayoutRoutingPanel currency={TOKEN} />);
        fillOneLeg("1.5");
        const execute = screen.getByTestId("payout-routing-execute");
        expect(execute).toBeEnabled();
        fireEvent.click(execute);
        expect(await screen.findByTestId("payout-routing-success")).toBeInTheDocument();
        expect(routeTokenPayout).toHaveBeenCalledExactlyOnceWith(TOKEN, [{ recipient: RECIPIENT, amount: 1_500_000n }]);
    });

    it("an unparseable amount stays incomplete, never a crash", () => {
        Object.assign(decimalsState, { decimals: 6, ready: true });
        render(<PayoutRoutingPanel currency={TOKEN} />);
        fillOneLeg("1.2.3");
        expect(screen.getByTestId("payout-routing-execute")).toBeDisabled();
    });

    it("shows the named contract's address in full before anything routes", () => {
        Object.assign(decimalsState, { decimals: 6, ready: true });
        render(<PayoutRoutingPanel currency={TOKEN} />);
        expect(screen.getByTestId("payout-routing-contract-address").textContent).toBe(ROUTER);
    });

    it("with no contract named, says what it is for and offers the setting, with no default address and no split", () => {
        Object.assign(decimalsState, { decimals: 6, ready: true });
        named.contract = null;
        render(<PayoutRoutingPanel currency={TOKEN} />);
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
        const { rerender } = render(<PayoutRoutingPanel currency={TOKEN} />);
        fireEvent.change(screen.getByTestId("payout-routing-contract-input"), { target: { value: "not an address" } });
        fireEvent.click(screen.getByTestId("payout-routing-contract-save"));
        expect(screen.getByTestId("payout-routing-contract-error").textContent).toMatch(/Not a valid address/);
        fireEvent.change(screen.getByTestId("payout-routing-contract-input"), { target: { value: ROUTER } });
        fireEvent.click(screen.getByTestId("payout-routing-contract-save"));
        expect(setContract).toHaveBeenLastCalledWith(ROUTER);
        rerender(<PayoutRoutingPanel currency={TOKEN} />);
        expect(screen.getByTestId("payout-routing-contract-address").textContent).toBe(ROUTER);
    });
});
