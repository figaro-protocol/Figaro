/**
 * CheckoutView, from the click to what is signed and approved, over the real
 * checkout walk (`executeAssemblyCheckout`).
 *
 * A process of two orders: the root, the cart's meal (a payment of 5), and a
 * sub-order to a courier for a ride (a payment of 2, so a running total of
 * 7, which differs from its payment). Each order handed to the signing call
 * carries the process's token, its own payment, the running total through it,
 * and the `checkoutHash` of the agreement handed with it. The bond the page
 * approves before it signs is the sum of the buyer's two bonds, twice each
 * payment, to the contract of the path the buyer signs for: the Core here.
 *
 * Proves: the figures and the fingerprint the page hands the signing call and
 * the approval, for these fixtures. Does not prove: the wallet's signature
 * (`orderCommitmentFlowSign.test.tsx`), the signing modal (the shared setup
 * approves it), the token approval's own write (`contractWriteSites`), or
 * any clause: the process design is two agreements that carry none, and the
 * SDK's design readers are stood in for.
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { computeCheckoutHash, type Agreement, type Commitment } from "@figaro-protocol/sdk";

const SELLER = "0x00000000000000000000000000000000000000aa";
const COURIER = "0x00000000000000000000000000000000000000cc";
const BUYER = "0x00000000000000000000000000000000000000b1";
const DENOM = "0x00000000000000000000000000000000000000d2";
const CORE = "0x1111111111111111111111111111111111111111";

const H = vi.hoisted(() => ({
    /** Each order the page handed the signing call: the root and each sub-order. */
    signed: [] as Array<{ as: "root" | "sub"; commitment: unknown; agreement: unknown }>,
    /** The amount the page approved before it signed. */
    approved: [] as bigint[],
    /** The spender the page named for the bond token. */
    spenders: [] as unknown[],
}));

// The wallet's client: the chain's block gas limit bounds the orders one
// resolve can pay (`maxOrdersResolvablePerProcess`).
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({
    address: () => "0x00000000000000000000000000000000000000b1",
    client: () => ({ chain: { id: 31337 }, getBlock: async () => ({ timestamp: 1_900_000_000n, gasLimit: 30_000_000n }) }),
}));
// The chain's clock, read by the standalone public client: each commitment's
// deadline is an hour past it.
vi.mock("@/lib/shared/publicClient", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/shared/publicClient")>()),
    publicClient: { chain: { id: 31337 }, getBlock: async () => ({ timestamp: 1_900_000_000n }) },
}));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { contracts: { core: "0x1111111111111111111111111111111111111111", batchVerifier: "" } }));
const CATALOG_LIST = vi.hoisted(() => [
    {
        address: "0x00000000000000000000000000000000000000aa",
        name: "Kitchen",
        defaultTokenAddress: "0x00000000000000000000000000000000000000d2",
        acceptedTokens: [{ address: "0x00000000000000000000000000000000000000d2", symbol: "DNM" }],
        items: [],
    },
    {
        address: "0x00000000000000000000000000000000000000cc",
        name: "Courier",
        defaultTokenAddress: "0x00000000000000000000000000000000000000d2",
        acceptedTokens: [{ address: "0x00000000000000000000000000000000000000d2", symbol: "DNM" }],
        items: [{ id: "ride", name: "Ride", price: "2", available: true }],
    },
]);
vi.mock("@/lib/registries/useRegisteredCatalogs", () => ({ useRegisteredCatalogs: () => ({ read: { status: "present", value: CATALOG_LIST } }) }));
// A process design of two agreements, as its registry entry names them by
// their registered keys; its clauses are not this test's subject.
const BOUND_LIST = vi.hoisted(() => [{
    slug: "two",
    name: "Two",
    hydratedAssembly: {
        assembly: {
            agreements: [
                { id: "agreement-0", agreementHash: `0x${"a0".repeat(32)}`, clauses: {} },
                { id: "agreement-1", agreementHash: `0x${"a1".repeat(32)}`, clauses: {} },
            ],
            assemblyClauses: {},
        },
        // Each agreement's registered agreement, by its key, as the hydration reads it.
        agreements: { [`0x${"a0".repeat(32)}`]: { clauses: {} }, [`0x${"a1".repeat(32)}`]: { clauses: {} } },
    },
    coSellerBindings: [],
}]);
vi.mock("@/lib/registries/useMemberBoundAssemblies", () => ({
    useMemberBoundAssemblies: () => ({ status: "present", value: BOUND_LIST }),
    withBoundCoSellers: (a: unknown) => a,
}));
vi.mock("@figaro-protocol/sdk", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@figaro-protocol/sdk")>()),
    readUtilityTokenPin: () => "0x00000000000000000000000000000000000000d2",
    agreementClauses: () => ({}),
    processDesignHashOf: () => `0x${"ab".repeat(32)}`,
    planSubOrderSellers: () => [{
        node: { nodeId: "agreement-1", clauses: {} },
        seller: "0x00000000000000000000000000000000000000cc",
        itemId: "ride",
    }],
}));
vi.mock("@/lib/checkout", () => ({
    useCommerce: () => ({ address: "0x00000000000000000000000000000000000000b1" }),
    useCheckout: (_token: unknown, spender: unknown) => {
        H.spenders.push(spender);
        const hand = (as: "root" | "sub") => async (preview: { commitment: unknown; agreement: unknown }) => {
            H.signed.push({ as, commitment: preview.commitment, agreement: preview.agreement });
            return { commitment: preview.commitment, agreement: preview.agreement, buyerSig: "0x" };
        };
        return {
            decimals: 18, decimalsReady: true, balance: 10n ** 30n, needsAuthorization: () => false, authorize: vi.fn(),
            authorization: { isPending: false, isConfirming: false, isSuccess: false, isError: false },
            signRoot: hand("root"), signAndShare: hand("sub"),
            order: { step: "idle", error: null, payload: null },
        };
    },
}));
vi.mock("@/lib/checkout/cartStore", () => ({
    useCartStore: () => ({ items: [{ sellerId: "0x00000000000000000000000000000000000000aa", catalogItemId: "meal", name: "Meal", price: "5", quantity: 1 }] }),
}));
vi.mock("@/lib/checkout/dispatchRace", () => ({ useDispatchRace: () => ({ result: null }), postToAgentEndpoint: vi.fn() }));
vi.mock("@/lib/core/useTokenApproval", () => ({ default: () => ({ needsApproval: () => false, allowanceKnown: true }) }));
vi.mock("@/hooks/useApproveThenAct", () => ({
    useApproveThenAct: () => ({
        runWithApproval: (amount: bigint, act: () => void) => { H.approved.push(amount); act(); },
    }),
}));
vi.mock("@/hooks/useTokenSymbol", () => ({ useTokenSymbol: () => ({ data: "DNM" }) }));
vi.mock("@/lib/core/useTokenDecimals", async () => (await import("../support/tokenDecimalsMock")).tokenDecimalsMock(18));
vi.mock("@/lib/core/useTokenBalance", () => ({ default: () => ({ read: { status: "present", value: 10n ** 30n }, refetch: () => {} }) }));
vi.mock("@/hooks/useConnectInjected", () => ({ useConnectInjected: () => vi.fn() }));
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => ({ loaded: true, version: 0 }) }));
vi.mock("@/components/runtime/DispatchRacePanel", () => ({ DispatchRacePanel: () => null }));
vi.mock("@/components/runtime/SellerCatalogPicker", () => ({ SellerCatalogPicker: () => null }));
vi.mock("@/components/runtime/CommitmentSharePanel", () => ({ CommitmentSharePanel: () => null }));
vi.mock("@/app/(app)/s/checkout/_components/SwapFundingPanel", () => ({ SwapFundingPanel: () => null }));

import { CheckoutView } from "@/app/(app)/s/checkout/_components/CheckoutView";

const E18 = 10n ** 18n;

describe("CheckoutView — what the click signs and approves", () => {
    it("hands the signing call each order's token, payment, running total and checkoutHash, and approves the buyer's bonds to the Core", async () => {
        render(<CheckoutView sellerAddress={SELLER} />);
        fireEvent.click(await screen.findByTestId("btn-place-order"));
        await waitFor(() => expect(H.signed).toHaveLength(2));

        const root = H.signed.find((s) => s.as === "root")!;
        const sub = H.signed.find((s) => s.as === "sub")!;
        const rc = root.commitment as Commitment;
        const sc = sub.commitment as Commitment;
        expect(rc).toMatchObject({ buyer: BUYER, seller: SELLER, token: DENOM, payment: 5n * E18, runningTotal: 5n * E18 });
        expect(sc).toMatchObject({ buyer: BUYER, seller: COURIER, token: DENOM, payment: 2n * E18, runningTotal: 7n * E18 });
        // Each fingerprint signed is the one of the agreement handed with it,
        // and the two orders' agreements are two.
        expect(rc.checkoutHash).toBe(computeCheckoutHash(root.agreement as Agreement));
        expect(sc.checkoutHash).toBe(computeCheckoutHash(sub.agreement as Agreement));
        expect(rc.checkoutHash).not.toBe(sc.checkoutHash);
        // One deadline for the whole checkout: an hour past the chain's
        // clock, never the device's.
        expect(rc.commitDeadline).toBe(1_900_003_600n);
        expect(sc.commitDeadline).toBe(1_900_003_600n);

        // The buyer's bonds, twice each payment: 2 × 5 + 2 × 2 = 14, approved
        // once before the first signature, to the Core.
        expect(H.approved).toEqual([14n * E18]);
        expect(H.spenders.at(-1)).toBe(CORE);
    });
});
