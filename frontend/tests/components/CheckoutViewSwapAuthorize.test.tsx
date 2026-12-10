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
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ERC20_ABI } from "@/lib/core/contracts";
import { activeChain } from "@/lib/shared/chains";
import { parseEther } from "viem";

const SELLER = "0x00000000000000000000000000000000000000aa";
const FUNDING_TOKEN = "0x00000000000000000000000000000000000000f1";

const H = vi.hoisted(() => ({
    /** The funding request each sign of each attempt received. */
    attempts: [] as unknown[][],
    /** Each request `quoteBuyerFunding` returned, and how many orders it quoted. */
    quoted: [] as Array<{ request: Record<string, unknown>; orders: number }>,
    /** The bonds the funding panel was asked about, per render. */
    marginAsked: [] as unknown[],
    /** Whether no push channel is open for the buyer's wallet. */
    floor: false,
    /** Whether the bond's allowance is short of the locked total. */
    bondApprovalOwed: false,
}));

const W = vi.hoisted(() => ({
    writeContract: (() => {}) as (args: unknown) => void,
    /** The allowance the buyer already gave each spender on the funding token. */
    allowanceFor: ((spender: string) => (spender.toLowerCase() === "0x00000000000000000000000000000000000000a2" ? 100n : 0n)) as (spender: string) => bigint,
}));
// The client also answers the two reads a gas cost takes: 46,000 gas at
// 3 gwei for any call, each call it was asked to estimate recorded.
const CLIENT = vi.hoisted(() => ({
    chain: { id: 31337 },
    simulateContract: async () => ({}),
    estimated: [] as Array<{ address: string; functionName: string; args: readonly unknown[] }>,
    async estimateContractGas(config: { address: string; functionName: string; args: readonly unknown[] }) {
        CLIENT.estimated.push(config);
        return 46_000n;
    },
    getGasPrice: async () => 3_000_000_000n,
}));
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ client: () => CLIENT }, {
    useReadContract: (config: { args?: readonly string[]; query?: { enabled?: boolean } }) => ({
        data: config.query?.enabled === false || !config.args ? undefined : W.allowanceFor(config.args[1]),
        isFetched: config.query?.enabled !== false, isRefetching: false, refetch: () => undefined,
    }),
    useWriteContract: () => ({ writeContract: W.writeContract, data: undefined, isPending: false, isError: false }),
    useWaitForTransactionReceipt: () => ({ data: undefined, isLoading: false, isSuccess: false, isError: false }),
}));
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
const CATALOG_LIST = vi.hoisted(() => [
    {
        address: "0x00000000000000000000000000000000000000aa",
        name: "Kitchen",
        defaultTokenAddress: "0x00000000000000000000000000000000000000d2",
        acceptedTokens: [
            { address: "0x00000000000000000000000000000000000000d2", symbol: "DNM" },
            { address: "0x00000000000000000000000000000000000000f1", symbol: "FND" },
        ],
        items: [],
    },
]);
const CATALOGS = { read: { status: "present", value: CATALOG_LIST } };
vi.mock("@/lib/registries/useRegisteredCatalogs", () => ({ useRegisteredCatalogs: () => CATALOGS }));
const BOUND_LIST = vi.hoisted(() => [{
    slug: "two",
    name: "Two",
    hydratedAssembly: { assembly: { agreements: [{ id: "agreement-0" }, { id: "agreement-1" }], assemblyClauses: {} } },
    coSellerBindings: [],
}]);
const BOUND = { status: "present", value: BOUND_LIST };
vi.mock("@/lib/registries/useMemberBoundAssemblies", () => ({
    useMemberBoundAssemblies: () => BOUND,
    withBoundCoSellers: (a: unknown) => a,
}));
vi.mock("@figaro-protocol/sdk", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@figaro-protocol/sdk")>()),
    readUtilityTokenPin: () => "0x00000000000000000000000000000000000000d2",
    agreementClauses: () => ({}),
    processDesignHashOf: () => `0x${"ab".repeat(32)}`,
    planSubOrderSellers: () => [{ node: { nodeId: "agreement-1", clauses: {} }, seller: undefined, itemId: undefined }],
}));
const signRoot = vi.fn(async (_p: unknown, funding: unknown) => { H.attempts[H.attempts.length - 1].push(funding); return {}; });
// With `H.floor` set, each sub-order's share meets the links-only floor: the
// flow keeps it for the tab and tells `onNotSent` (`signAndShare`).
const signAndShare = vi.fn(async (_p: unknown, funding: unknown, opts?: { onNotSent?: (p: unknown, reason: string) => void }) => {
    H.attempts[H.attempts.length - 1].push(funding);
    if (H.floor) opts?.onNotSent?.({}, "no-push-channel");
    return {};
});
vi.mock("@/lib/checkout", () => ({
    useCommerce: () => ({ address: "0x00000000000000000000000000000000000000b1" }),
    useCheckout: () => ({
        decimals: 18, decimalsReady: true, balance: 1n, needsAuthorization: () => H.bondApprovalOwed, authorize: vi.fn(),
        // The bond's approval as `useTokenApproval` names it, for the amount asked.
        authorizationCall: (amount: bigint) => ({
            address: "0x00000000000000000000000000000000000000d2", abi: ERC20_ABI, functionName: "approve",
            args: ["0x00000000000000000000000000000000000000e1", amount], account: "0x00000000000000000000000000000000000000b1",
        }),
        authorization: { isPending: false, isConfirming: false, isSuccess: false, isError: false },
        signRoot, signAndShare,
        quoteBuyerFunding: async (previews: unknown[], funding: Record<string, unknown>) => {
            const request = { ...funding, legs: new Map() };
            H.quoted.push({ request, orders: previews.length });
            return request;
        },
        order: { step: "idle", error: null, payload: null },
    }),
}));
const CART = { items: [{ sellerId: SELLER, catalogItemId: "meal", name: "Meal", price: "5", quantity: 1 }] };
vi.mock("@/lib/checkout/assemblyCheckout", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/checkout/assemblyCheckout")>()),
    checkoutMeasureRefusals: () => [],
    // The walk builds three orders, prepares their signatures, signs two
    // sub-orders, then the root, and the attempt fails so the buyer can
    // place again.
    executeAssemblyCheckout: async (_params: unknown, deps: {
        prepareSignatures?: (previews: unknown[]) => Promise<void>;
        signRoot: (p: unknown) => Promise<unknown>;
        signAndShare: (p: unknown) => Promise<unknown>;
    }) => {
        H.attempts.push([]);
        await deps.prepareSignatures?.([{}, {}, {}]);
        await deps.signAndShare({});
        await deps.signAndShare({});
        await deps.signRoot({});
        throw new Error("the relay refused");
    },
}));
vi.mock("@/lib/checkout/cartStore", () => ({ useCartStore: () => CART }));
vi.mock("@/lib/checkout/dispatchRace", () => ({
    useDispatchRace: () => ({
        result: {
            nodeId: "agreement-1",
            blinding: {},
            selection: { seller: "0x00000000000000000000000000000000000000cc", price: "2", item: { id: "ride", name: "Ride" } },
            salt: () => 1n,
            deadline: 9_999_999_999n,
            race: {},
        },
        start: async () => undefined,
        reset: () => undefined,
    }),
    postToAgentEndpoint: vi.fn(),
}));
vi.mock("@/lib/composability/useFundingMargin", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/composability/useFundingMargin")>()),
    useFundingMargin: () => ({
        marginFor: (bonds: unknown) => {
            H.marginAsked.push(bonds);
            return { text: "1", bps: 100, quotedInput: 900n, maxInput: 909n, refusal: null, venue: "uniswap-v3", decimals: 18, symbol: "FND", onChange: () => undefined };
        },
    }),
}));
vi.mock("@/hooks/useApproveThenAct", () => ({ useApproveThenAct: () => ({ runWithApproval: (_amount: unknown, act: () => void) => act() }) }));
vi.mock("@/hooks/useTokenSymbol", () => ({ useTokenSymbol: () => ({ data: undefined }) }));
vi.mock("@/lib/core/useTokenDecimals", async () => (await import("../support/tokenDecimalsMock")).tokenDecimalsMock(18));
vi.mock("@/lib/core/useTokenBalance", () => ({ default: () => ({ read: { status: "present", value: 10n ** 30n }, refetch: () => {} }) }));
vi.mock("@/hooks/useConnectInjected", () => ({ useConnectInjected: () => vi.fn() }));
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => ({ loaded: true, version: 0 }) }));
vi.mock("@/components/runtime/DispatchRacePanel", () => ({ DispatchRacePanel: () => null }));
vi.mock("@/components/runtime/SellerCatalogPicker", () => ({ SellerCatalogPicker: () => null }));
vi.mock("@/components/runtime/CommitmentSharePanel", () => ({ CommitmentSharePanel: () => null }));
// The quote of the payment, stood in by what it was asked to quote.
vi.mock("@/app/(app)/s/checkout/_components/PaymentQuoteLine", () => ({
    PaymentQuoteLine: ({ token, amount, router }: { token?: string | null; amount: bigint | null; router?: string | null }) => (
        <p data-testid="payment-quote-asked">{`${token}|${String(amount)}|${router}`}</p>
    ),
}));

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
