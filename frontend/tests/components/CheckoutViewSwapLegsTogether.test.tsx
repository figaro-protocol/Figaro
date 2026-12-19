/**
 * CheckoutView — the swap legs of one checkout are checked together.
 *
 * Each swap-funded order's swap pulls its own signed maximum input through
 * Permit2 from the one allowance (`WitnessSwapAndCommitCoordinator._fund`),
 * one commit after another. So the funding panel is asked for the cap of
 * each order's buyer bond, one leg per order; every order of one attempt is
 * quoted together before the first signature (`quoteBuyerFunding`), and
 * each sign receives the request that quote returned. A new attempt quotes
 * again.
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { FUNDING_TOKEN, SELLER, subOrderPlan, type SwapRecord } from "../support/checkoutPageMock";

const H = vi.hoisted(() => ({ attempts: [], quoted: [], marginAsked: [], floor: false }) as SwapRecord);

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock());
vi.mock("@/lib/registries/useRegisteredCatalogs", async () => {
    const { catalogsMock, kitchen, DENOM, FUNDING_TOKEN } = await import("../support/checkoutPageMock");
    return catalogsMock(kitchen({ acceptedTokens: [{ address: DENOM, symbol: "DNM" }, { address: FUNDING_TOKEN, symbol: "FND" }] }));
});
vi.mock("@/lib/registries/useMemberBoundAssemblies", async () => (await import("../support/checkoutPageMock")).twoOrderDesignMock());
vi.mock("@figaro-protocol/sdk", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@figaro-protocol/sdk")>()),
    readUtilityTokenPin: () => "0x00000000000000000000000000000000000000d2",
    agreementClauses: () => ({}),
    processDesignHashOf: () => `0x${"ab".repeat(32)}`,
    planSubOrderSellers: () => subOrderPlan(),
}));
vi.mock("@/lib/checkout", async () => {
    const { checkoutMock, recordedSigning } = await import("../support/checkoutPageMock");
    const signing = recordedSigning(H);
    return checkoutMock(() => "0x00000000000000000000000000000000000000b1", () => ({
        balance: 10n ** 30n, ...signing,
    }));
});
// Two orders: the root and one sub-order.
vi.mock("@/lib/checkout/assemblyCheckout", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/checkout/assemblyCheckout")>()),
    checkoutMeasureRefusals: () => [],
    executeAssemblyCheckout: (await import("../support/checkoutPageMock")).refusedWalk(H, 1),
}));
vi.mock("@/lib/checkout/cartStore", async () => (await import("../support/checkoutPageMock")).cartMock());
vi.mock("@/lib/checkout/dispatchRace", async () => (await import("../support/checkoutPageMock")).wonRaceMock());
// The buyer chose a funding token and authorized Permit2 for 1000 of it.
vi.mock("@/lib/composability/useSwapFunding", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/composability/useSwapFunding")>()),
    useSwapFunding: () => ({
        contracts: null,
        candidates: [{ address: "0x00000000000000000000000000000000000000f1", symbol: "FND" }],
        fundingToken: "0x00000000000000000000000000000000000000f1",
        setFundingToken: () => undefined,
        authorizationFor: () => "ready",
        allowance: 1000n,
        authorize: () => undefined,
        authorizeFailed: false,
    }),
}));
vi.mock("@/lib/composability/useFundingMargin", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/composability/useFundingMargin")>()),
    useFundingMargin: (await import("../support/checkoutPageMock")).recordedMargin(H),
}));
vi.mock("@/lib/core/useTokenApproval", () => ({ default: () => ({ needsApproval: () => false, allowanceKnown: true }) }));
vi.mock("@/hooks/useApproveThenAct", () => ({ useApproveThenAct: () => ({ runWithApproval: (_amount: unknown, act: () => void) => act() }) }));
vi.mock("@/hooks/useTokenSymbol", () => ({ useTokenSymbol: () => ({ data: undefined }) }));
vi.mock("@/lib/core/useTokenBalance", () => ({ default: () => ({ read: { status: "present", value: 10n ** 30n }, refetch: () => {} }) }));
vi.mock("@/components/runtime/DispatchRacePanel", () => ({ DispatchRacePanel: () => null }));
vi.mock("@/app/(app)/s/checkout/_components/SwapFundingPanel", () => ({ SwapFundingPanel: () => null }));

import "../support/checkoutPageQuiet";
import { CheckoutView } from "@/app/(app)/s/checkout/_components/CheckoutView";

describe("CheckoutView — the swap legs of one checkout", () => {
    it("the panel is asked for each order's buyer bond, one leg each", async () => {
        const view = render(<CheckoutView sellerAddress={SELLER} />);
        await screen.findByTestId("btn-place-order");
        // The root's payment is the cart (5 tokens of 18 decimals), the raced
        // sub-order's the winner's price (2 tokens): bonds of twice each.
        expect(H.marginAsked.at(-1)).toEqual([10n * 10n ** 18n, 4n * 10n ** 18n]);
        view.unmount();
    });

    it("every order of one attempt is quoted together before the first signature, each sign receives that quote's request, and a new attempt quotes again", async () => {
        H.attempts = [];
        H.quoted = [];
        const view = render(<CheckoutView sellerAddress={SELLER} />);
        fireEvent.click(await screen.findByTestId("btn-place-order"));
        await waitFor(() => expect(H.attempts[0]).toHaveLength(2));
        expect(H.quoted).toHaveLength(1);
        expect(H.quoted[0].orders).toBe(2);
        expect(H.quoted[0].request).toMatchObject({ inputToken: FUNDING_TOKEN, approvedInput: 1000n });
        for (const funding of H.attempts[0]) expect(funding).toBe(H.quoted[0].request);

        await waitFor(() => expect(screen.getByText(/the relay refused/)).toBeTruthy());
        view.rerender(<CheckoutView sellerAddress={SELLER} />);
        fireEvent.click(screen.getByTestId("btn-place-order"));
        await waitFor(() => expect(H.attempts[1]).toHaveLength(2));
        expect(H.quoted).toHaveLength(2);
        for (const funding of H.attempts[1]) expect(funding).toBe(H.quoted[1].request);
        expect(H.quoted[1].request).not.toBe(H.quoted[0].request);
        view.unmount();
    });
});

describe("CheckoutView — sub-orders signed with no push channel open", () => {
    it("says the sub-orders were signed and not sent, and where they wait; says nothing of the kind when they were sent", async () => {
        H.attempts = [];
        const sent = render(<CheckoutView sellerAddress={SELLER} />);
        fireEvent.click(await screen.findByTestId("btn-place-order"));
        await waitFor(() => expect(H.attempts[0]).toHaveLength(2));
        await waitFor(() => expect(screen.getByText(/the relay refused/)).toBeTruthy());
        expect(screen.queryByTestId("checkout-sub-orders-not-sent")).toBeNull();
        sent.unmount();

        H.floor = true;
        try {
            const view = render(<CheckoutView sellerAddress={SELLER} />);
            fireEvent.click(await screen.findByTestId("btn-place-order"));
            // The walk went on past the sub-order to the root.
            await waitFor(() => expect(H.attempts[1]).toHaveLength(2));
            expect((await screen.findByTestId("checkout-sub-orders-not-sent")).textContent).toBe(
                "One sub-order was signed and not sent: no push channel is open for this wallet. Your Orders page lists it under “Signed, not yet sent”; copy each one there and hand it to its seller.",
            );
            view.unmount();
        } finally {
            H.floor = false;
        }
    });
});
