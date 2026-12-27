/**
 * CheckoutView — the funding panel's Authorize button reaches the Permit2
 * approval.
 *
 * The join under test: the real `SwapFundingPanel`'s click → the page's
 * handler → the real `useSwapFunding` → the real `useTokenApproval` → the
 * wallet's write. The stand-ins are the wallet (wagmi's read and write
 * hooks), the coordinator's stated contracts and the margin field's quote.
 * The amounts that differ on a network differ here: the quoted input (900),
 * the signed maximum input (909), the allowance already given (100) and the
 * bond in the process's token are four figures, and Permit2 is not the
 * coordinator, the router or the Core.
 *
 * Each approval the checkout can send shows its gas cost before the act: the
 * funding token's Permit2 approval beside its Authorize button, and the
 * bond's approval beside Place order while the allowance is short.
 *
 * The quote of the payment in a token this browser names (`PaymentQuoteLine`)
 * is asked for the payment and the coordinator's router, once, and never for
 * the locked total or beside the bond.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SELLER } from "../support/parties";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ERC20_ABI } from "@/lib/core/contracts";
import { activeChain } from "@/lib/shared/chains";
import { parseEther } from "viem";
import { FUNDING_TOKEN, WON_RACE, type SwapRecord } from "../support/checkoutPageMock";
import { DEADLINE_PASSED_TEXT } from "@/lib/checkout/commitDeadline";

const H = vi.hoisted(() => ({ attempts: [], quoted: [], marginAsked: [], floor: false, bondApprovalOwed: false }) as SwapRecord & {
    /** Whether the bond's allowance is short of the locked total. */
    bondApprovalOwed: boolean;
});

const W = vi.hoisted(() => ({
    writeContract: (() => {}) as (args: unknown) => void,
    /** The allowance the buyer already gave each spender on the funding token. */
    allowanceFor: ((spender: string) => (spender.toLowerCase() === "0x00000000000000000000000000000000000000a2" ? 100n : 0n)) as (spender: string) => bigint,
}));
// The client also answers the two reads a gas cost takes: 46,000 gas at
// 3 gwei for any call, each call it was asked to estimate recorded.
const CLIENT = vi.hoisted(() => ({
    estimated: [] as Array<{ address: string; functionName: string; args: readonly unknown[] }>,
    /** The time of the chain's latest block, held against a won race's deadline. */
    time: 1_000_000_000n,
}));
vi.mock("wagmi", async () => {
    const { gasPricedClient } = await import("../support/gasClient");
    const client = gasPricedClient({
        gas: 46_000n,
        gasPrice: 3_000_000_000n,
        estimated: (config: { address: string; functionName: string; args: readonly unknown[] }) => { CLIENT.estimated.push(config); },
        simulateContract: async () => ({}),
    });
    const { chainTimeClient } = await import("../support/chainTimeMock");
    Object.assign(client, chainTimeClient(() => ({ timestamp: CLIENT.time })));
    return (await import("../support/wagmiMock")).wagmiMock({ client: () => client }, {
        useReadContract: (config: { args?: readonly string[]; query?: { enabled?: boolean } }) => ({
            data: config.query?.enabled === false || !config.args ? undefined : W.allowanceFor(config.args[1]),
            isFetched: config.query?.enabled !== false, isRefetching: false, refetch: () => undefined,
        }),
        useWriteContract: () => ({ writeContract: W.writeContract, data: undefined, isPending: false, isError: false }),
        useWaitForTransactionReceipt: () => ({ data: undefined, isLoading: false, isSuccess: false, isError: false }),
    });
});
vi.mock("@/lib/composability/useSwapComposition", () => ({
    useSwapComposition: () => ({
        status: "present",
        value: {
            coordinator: "0x00000000000000000000000000000000000000c0",
            permit2: "0x00000000000000000000000000000000000000a2",
            router: "0x00000000000000000000000000000000000000d0",
        },
    }),
}));
vi.mock("@/lib/registries/useRegisteredCatalogs", async () => (await import("../support/checkoutPageMock")).twoTokenKitchenMock());
vi.mock("@/lib/registries/useMemberBoundProcessDesigns", async () => (await import("../support/checkoutPageMock")).twoOrderDesignMock());
vi.mock("@figaro-protocol/sdk", async (importOriginal) =>
    (await import("../support/checkoutPageMock")).unboundSubOrderSdkMock(await importOriginal<typeof import("@figaro-protocol/sdk")>()));
vi.mock("@/lib/checkout", async () => (await import("../support/checkoutPageMock")).recordedCheckoutMock(H, () => ({
    balance: 1n, needsAuthorization: () => H.bondApprovalOwed,
    // The bond's approval as `useTokenApproval` names it, for the amount asked.
    authorizationCall: (amount: bigint) => ({
        address: "0x00000000000000000000000000000000000000d2", abi: ERC20_ABI, functionName: "approve",
        args: ["0x00000000000000000000000000000000000000e1", amount], account: "0x00000000000000000000000000000000000000b1",
    }),
})));
// Three orders: the root and two sub-orders.
vi.mock("@/lib/checkout/processDesignCheckout", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/checkout/processDesignCheckout")>()),
    checkoutMeasureRefusals: () => [],
    executeProcessDesignCheckout: (await import("../support/checkoutPageMock")).refusedWalk(H, 2),
}));
vi.mock("@/lib/checkout/cartStore", async () => (await import("../support/checkoutPageMock")).cartMock());
vi.mock("@/lib/checkout/dispatchRace", async () => (await import("../support/checkoutPageMock")).wonRaceMock());
vi.mock("@/lib/composability/useFundingMargin", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/composability/useFundingMargin")>()),
    useFundingMargin: (await import("../support/checkoutPageMock")).recordedMargin(H),
}));
vi.mock("@/hooks/useApproveThenAct", () => ({ useApproveThenAct: () => ({ runWithApproval: (_amount: unknown, act: () => void) => act() }) }));
vi.mock("@/hooks/useTokenSymbol", () => ({ useTokenSymbol: () => ({ data: undefined }) }));
vi.mock("@/lib/core/useTokenBalance", () => ({ default: () => ({ read: { status: "present", value: 10n ** 30n }, refetch: () => {} }) }));
vi.mock("@/components/runtime/DispatchRacePanel", () => ({ DispatchRacePanel: () => null }));
// The quote of the payment, stood in by what it was asked to quote.
vi.mock("@/app/(app)/s/checkout/_components/PaymentQuoteLine", () => ({
    PaymentQuoteLine: ({ token, amount, router }: { token?: string | null; amount: bigint | null; router?: string | null }) => (
        <p data-testid="payment-quote-asked">{`${token}|${String(amount)}|${router}`}</p>
    ),
}));

import "../support/checkoutPageQuiet";
import { CheckoutView } from "@/app/(app)/s/checkout/_components/CheckoutView";

const PERMIT2 = "0x00000000000000000000000000000000000000a2";

describe("CheckoutView — the gas cost of each approval, before the act", () => {
    beforeEach(() => {
        W.writeContract = vi.fn();
        CLIENT.estimated = [];
        H.bondApprovalOwed = false;
    });

    it("beside the funding token's Authorize, the gas cost of approve(Permit2, the signed maximum input)", async () => {
        const view = render(<CheckoutView sellerAddress={SELLER} />);
        fireEvent.click(await screen.findByTestId(`funding-token-option-${FUNDING_TOKEN}`));
        expect((await screen.findByTestId("funding-authorize-gas-cost-figure")).textContent).toBe("0.000138");
        expect(CLIENT.estimated).toContainEqual(expect.objectContaining({
            address: FUNDING_TOKEN, functionName: "approve", args: [PERMIT2, 909n],
        }));
        expect(W.writeContract).not.toHaveBeenCalled();
        view.unmount();
    });

    it("beside Place order, the bond approval's gas cost for the locked total, only while that approval is owed", async () => {
        H.bondApprovalOwed = true;
        const view = render(<CheckoutView sellerAddress={SELLER} />);
        expect((await screen.findByTestId("checkout-approval-gas-cost-figure")).textContent).toBe("0.000138");
        const locked = parseEther((await screen.findByTestId("checkout-locked-total")).textContent ?? "");
        expect(CLIENT.estimated).toContainEqual(expect.objectContaining({
            functionName: "approve", args: ["0x00000000000000000000000000000000000000e1", locked],
        }));
        view.unmount();

        H.bondApprovalOwed = false;
        CLIENT.estimated = [];
        const again = render(<CheckoutView sellerAddress={SELLER} />);
        await screen.findByTestId("checkout-locked-total");
        expect(screen.queryByTestId("checkout-approval-gas-cost")).toBeNull();
        expect(screen.queryByTestId("checkout-approval-gas-cost-reading")).toBeNull();
        expect(CLIENT.estimated.filter((c) => c.args[0] === "0x00000000000000000000000000000000000000e1")).toEqual([]);
        again.unmount();
    });
});

describe("CheckoutView — authorizing the funding token", () => {
    beforeEach(() => {
        W.writeContract = vi.fn();
    });

    it("the Authorize click sends approve(Permit2, the signed maximum input) on the chosen token", async () => {
        const view = render(<CheckoutView sellerAddress={SELLER} />);
        fireEvent.click(await screen.findByTestId(`funding-token-option-${FUNDING_TOKEN}`));
        const authorize = await screen.findByTestId("funding-authorize");
        expect(authorize.textContent).toMatch(/^Authorize /);
        fireEvent.click(authorize);
        await waitFor(() => expect(W.writeContract).toHaveBeenCalledTimes(1));
        expect(W.writeContract).toHaveBeenCalledWith({
            address: FUNDING_TOKEN, abi: ERC20_ABI, functionName: "approve", args: [PERMIT2, 909n], chainId: activeChain.id,
        });
        view.unmount();
    });

    it("no approval leaves before the click, and none once the allowance covers the maximum input", async () => {
        const before = W.allowanceFor;
        W.allowanceFor = (spender) => (spender.toLowerCase() === PERMIT2 ? 909n : 0n);
        try {
            const view = render(<CheckoutView sellerAddress={SELLER} />);
            fireEvent.click(await screen.findByTestId(`funding-token-option-${FUNDING_TOKEN}`));
            expect((await screen.findByTestId("funding-authorization-status")).textContent).toBe("This token is authorized.");
            expect(screen.queryByTestId("funding-authorize")).toBeNull();
            expect(W.writeContract).not.toHaveBeenCalled();
            view.unmount();
        } finally {
            W.allowanceFor = before;
        }
    });
});

describe("CheckoutView — a won race whose deadline has passed on the chain", () => {
    beforeEach(() => {
        W.writeContract = vi.fn();
        H.bondApprovalOwed = false;
        H.attempts = [];
        CLIENT.time = WON_RACE.deadline + 1n;
    });
    afterEach(() => { CLIENT.time = 1_000_000_000n; });

    it("sends no Permit2 authorization and says the order can no longer be sent", async () => {
        const view = render(<CheckoutView sellerAddress={SELLER} />);
        fireEvent.click(await screen.findByTestId(`funding-token-option-${FUNDING_TOKEN}`));
        fireEvent.click(await screen.findByTestId("funding-authorize"));
        expect((await screen.findByTestId("funding-authorize-error")).textContent).toBe(DEADLINE_PASSED_TEXT);
        expect(W.writeContract).not.toHaveBeenCalled();
        view.unmount();
    });

    it("sends no bond approval and signs nothing", async () => {
        const before = W.allowanceFor;
        W.allowanceFor = (spender) => (spender.toLowerCase() === PERMIT2 ? 909n : 0n);
        H.bondApprovalOwed = true;
        try {
            const view = render(<CheckoutView sellerAddress={SELLER} />);
            fireEvent.click(await screen.findByTestId(`funding-token-option-${FUNDING_TOKEN}`));
            await screen.findByTestId("funding-authorization-status");
            fireEvent.click(await screen.findByTestId("btn-place-order"));
            expect((await screen.findByTestId("seller-checkout-error")).textContent).toBe(DEADLINE_PASSED_TEXT);
            expect(H.attempts).toEqual([]);
            view.unmount();
        } finally {
            W.allowanceFor = before;
            H.bondApprovalOwed = false;
        }
    });
});

describe("CheckoutView — a quote of the payment, never of a bond", () => {
    it("asks the quote once, for the payment in the process's token through the coordinator's router, and not beside the bond", async () => {
        const view = render(<CheckoutView sellerAddress={SELLER} />);
        const locked = parseEther((await screen.findByTestId("checkout-locked-total")).textContent ?? "");
        const asked = await screen.findAllByTestId("payment-quote-asked");
        expect(asked).toHaveLength(1);
        const [token, amount, router] = (asked[0].textContent ?? "").split("|");
        const payment = parseEther((screen.queryByTestId("cart-kit-total") ?? screen.getByText("Payment to seller").nextElementSibling)?.textContent ?? "");
        expect(token).toBe("0x00000000000000000000000000000000000000d2");
        expect(BigInt(amount)).toBe(payment);
        expect(BigInt(amount)).not.toBe(locked);
        expect(router).toBe("0x00000000000000000000000000000000000000d0");
        expect(screen.getByTestId("checkout-bond-arithmetic").querySelector("[data-testid='payment-quote-asked']")).toBeNull();
        expect(screen.getByTestId("checkout-locked-total").parentElement?.querySelector("[data-testid='payment-quote-asked']")).toBeNull();
        view.unmount();
    });
});
