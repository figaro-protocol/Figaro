/**
 * The token's contract panel stands on each page where a party signs, before
 * its own signature is asked, and asks for none itself:
 *
 * - /s/checkout: before the buyer's place-order button, keyed on the token
 *   the checkout names, probed with the bond of the lead order;
 * - /sign: before the seller's authorization and counter-sign, and before
 *   the buyer's on an order the seller signed first, each probed with the
 *   signing party's own bond;
 * - the "Your turn" card of /orders: before the accept.
 *
 * The panel itself is real; only its chain read is stood in for, held in
 * flight, so the page's place for it is the loading line.
 */
import React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { buildOrderAgreement, computeCheckoutHash, type Commitment, type Hex } from "@figaro-protocol/sdk";
import { serializeCommitmentPayload, type CommitmentPayload } from "@figaro-protocol/sdk/agent";
import { sealedLinkSearch } from "../support/sealedLink";
import { keyOf, primeClauseSpecs } from "../lib/primeClauseSpecs";
import { specSource } from "@/lib/shared/clauseSpecSource";
import { present } from "@/lib/shared/networkRead";

const BUYER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as Hex;
const SELLER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" as Hex;
const CURRENCY = `0x${"ab".repeat(20)}` as Hex;
const DENOM = "0x00000000000000000000000000000000000000d2";
const LEAD = "0x00000000000000000000000000000000000000aa";

const m = vi.hoisted(() => ({
    address: undefined as string | undefined,
    search: "",
    client: { chain: { id: 31337 } },
    empty: { status: "present", value: [] as unknown[] },
    absent: { status: "absent" },
    calls: [] as { token: unknown; probe: unknown }[],
    signs: [] as string[],
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => m.address, client: () => m.client }));
vi.mock("@/lib/core/useTokenContractRead", () => ({
    useTokenContractRead: (token: unknown, probe: unknown) => {
        m.calls.push({ token, probe });
        return { status: "pending" };
    },
}));
vi.mock("@/lib/checkout/pathChoice", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/checkout/pathChoice")>()),
    usePayloadPath: () => ({ status: "present", value: "direct" }),
}));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { contracts: { core: "0x1111111111111111111111111111111111111111", batchVerifier: "" } }));
vi.mock("next/navigation", () => ({
    useSearchParams: () => new URLSearchParams(m.search),
    useRouter: () => ({ push: () => undefined, replace: () => undefined }),
}));
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => ({ loaded: true, version: 0 }) }));
vi.mock("@/hooks/useTokenSymbol", () => ({ useTokenSymbol: () => ({ data: "TKN" }) }));
vi.mock("@/lib/core/useTokenDecimals", async () => (await import("../support/tokenDecimalsMock")).tokenDecimalsMock(6));
vi.mock("@/lib/core/useTokenBalance", () => ({ default: () => ({ read: present(10n ** 30n), refetch: () => undefined }) }));
vi.mock("@/lib/core/useTokenApproval", () => ({
    default: () => ({
        needsApproval: () => false, allowanceKnown: true, isAllowanceRefetching: false,
        isApprovePending: false, isApproveConfirming: false, isApproveSuccess: false, isApproveError: false,
        allowance: undefined, approve: () => undefined,
    }),
}));
vi.mock("@/hooks/useApproveThenAct", () => ({ useApproveThenAct: () => ({ ensureApproval: vi.fn(), runWithApproval: vi.fn() }) }));
vi.mock("@/hooks/useProcessResolveCapacity", () => ({ default: () => null }));
vi.mock("@/lib/checkout/orderCommitmentFlow", () => ({
    useOrderCommitmentFlow: () => ({
        step: "idle", error: null,
        acceptOrder: () => { m.signs.push("accept"); },
        counterSignAndReturn: () => { m.signs.push("counter-sign"); },
        quoteAndReturn: () => { m.signs.push("quote"); },
        commitOrder: () => { m.signs.push("commit"); },
        reset: vi.fn(),
    }),
    readSigningInputs: async () => null,
    readFollowedOrders: async () => [],
    readSellerBinding: async () => ({ ok: true }),
}));
vi.mock("@/lib/checkout/orderPendingSellerSignature", () => ({
    useCommitmentPayloadInbox: () => ({ entries: [], status: "idle", error: null }),
    // The chain read of which orders are committed has answered: none is.
    useIsUncommitted: () => ({ isUncommitted: () => true, known: true }),
}));
vi.mock("@/lib/registries/useMembersRegistry", () => ({ useMemberProfile: () => ({ read: m.absent }) }));
vi.mock("@/lib/registries/profileFetcher", () => ({ fetchMemberProfile: async () => null }));
vi.mock("@/lib/registries/useMemberListings", () => ({ useMemberListings: () => ({ read: m.empty }) }));
vi.mock("@/components/runtime/AgreementReview", () => ({ AgreementReview: () => null, pricedLineItems: () => ({ lines: [], sum: null }) }));
vi.mock("@/components/runtime/TokenApprovalFlow", () => ({ TokenApprovalFlow: () => <div data-testid="token-approval-flow" /> }));

// /s/checkout
const CATALOGS = vi.hoisted(() => ({
    read: {
        status: "present",
        value: [{
            address: "0x00000000000000000000000000000000000000aa",
            name: "Kitchen",
            defaultTokenAddress: "0x00000000000000000000000000000000000000d2",
            acceptedTokens: [{ address: "0x00000000000000000000000000000000000000d2", symbol: "DNM" }],
            items: [{ id: "meal", name: "Meal", price: "5", available: true }],
        }],
    },
}));
vi.mock("@/lib/registries/useRegisteredCatalogs", () => ({ useRegisteredCatalogs: () => CATALOGS }));
vi.mock("@/lib/registries/useMemberBoundAssemblies", () => ({
    useMemberBoundAssemblies: () => ({
        status: "present",
        value: [{ slug: "plain", name: "Plain", hydratedAssembly: { assembly: { agreements: [{ id: "agreement-0" }], assemblyClauses: {} } }, coSellerBindings: [] }],
    }),
    withBoundCoSellers: (a: unknown) => a,
}));
vi.mock("@figaro-protocol/sdk", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@figaro-protocol/sdk")>()),
    readUtilityTokenPin: () => "0x00000000000000000000000000000000000000d2",
    processDesignHashOf: () => `0x${"00".repeat(32)}`,
    agreementClauses: () => ({}),
    planSubOrderSellers: () => [],
}));
vi.mock("@/lib/checkout", () => ({
    useCommerce: () => ({ address: m.address }),
    useCheckout: () => ({
        decimals: 18, decimalsReady: true, balance: 10n ** 30n, needsAuthorization: () => false, authorize: vi.fn(),
        authorization: { isPending: false, isConfirming: false, isSuccess: false, isError: false },
        signRoot: () => { m.signs.push("sign-root"); },
        signAndShare: () => { m.signs.push("sign-and-share"); },
        order: { step: "idle", error: null, payload: null },
    }),
}));
const CART = { items: [{ sellerId: "0x00000000000000000000000000000000000000aa", catalogItemId: "meal", name: "Meal", price: "5", quantity: 1 }] };
vi.mock("@/lib/checkout/cartStore", () => ({ useCartStore: () => CART }));
vi.mock("@/lib/checkout/dispatchRace", () => ({ useDispatchRace: () => ({ result: null }), postToAgentEndpoint: vi.fn() }));
vi.mock("@/hooks/useConnectInjected", () => ({ useConnectInjected: () => vi.fn() }));
vi.mock("@/components/runtime/DispatchRacePanel", () => ({ DispatchRacePanel: () => null }));
vi.mock("@/components/runtime/SellerCatalogPicker", () => ({ SellerCatalogPicker: () => null }));
vi.mock("@/components/runtime/CommitmentSharePanel", () => ({ CommitmentSharePanel: () => null }));
vi.mock("@/app/(app)/s/checkout/_components/SwapFundingPanel", () => ({ SwapFundingPanel: () => null }));

import SignPage from "@/app/(app)/sign/page";
import { YourTurnCard } from "@/app/(app)/orders/_components/OrdersList";
import { CheckoutView } from "@/app/(app)/s/checkout/_components/CheckoutView";

/** An order of 1000 base units, running total 2000, carrying the signatures named. */
function payload(sigs: { buyer?: boolean; seller?: boolean }): CommitmentPayload {
    const { agreement } = buildOrderAgreement(BUYER, SELLER, {
        [keyOf("figaro-commerce")]: { lineItems: [{ itemId: "item-1", name: "Item", quantity: 1, unitPrice: "1000" }] },
    }, specSource());
    const commitment: Commitment = {
        processId: `0x${"00".repeat(32)}` as Hex, buyer: BUYER, seller: SELLER, token: CURRENCY,
        payment: 1000n, runningTotal: 2000n,
        checkoutHash: computeCheckoutHash(agreement),
        salt: 1n, commitDeadline: 9_999_999_999n,
    };
    return {
        commitment, agreement,
        ...(sigs.buyer ? { buyerSig: `0x${"22".repeat(65)}` as Hex } : {}),
        ...(sigs.seller ? { sellerSig: `0x${"33".repeat(65)}` as Hex } : {}),
    };
}

async function flush() {
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
}

/** Whether `a` comes before `b` in the page. */
function precedes(a: Element, b: Element): boolean {
    return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

beforeAll(async () => { await primeClauseSpecs(["figaro-commerce"]); });
afterEach(() => {
    m.address = undefined;
    m.calls = [];
    m.signs = [];
});

describe("/sign — before this party's own signature", () => {
    it("the seller of a buyer-signed order: the panel stands before the authorization and the counter-sign, probed with the seller's bond", async () => {
        m.address = SELLER;
        m.search = await sealedLinkSearch(payload({ buyer: true }), SELLER);
        render(<SignPage />);
        await flush();
        await flush();
        await flush();
        const panel = screen.getByTestId("sign-token-contract");
        expect(screen.getByTestId("sign-token-contract-loading").textContent).toBe("Reading this token's contract…");
        expect(precedes(panel, screen.getByTestId("token-approval-flow"))).toBe(true);
        expect(m.calls.at(-1)).toEqual({ token: CURRENCY, probe: { holder: SELLER, amount: 4000n } });
        expect(m.signs).toEqual([]);
    });

    it("the buyer of a seller-signed order: the panel stands before the buyer's authorization, probed with twice the payment", async () => {
        m.address = BUYER;
        m.search = await sealedLinkSearch(payload({ seller: true }), BUYER);
        render(<SignPage />);
        await flush();
        await flush();
        await flush();
        expect(precedes(screen.getByTestId("sign-token-contract"), screen.getByTestId("token-approval-flow"))).toBe(true);
        expect(m.calls.at(-1)).toEqual({ token: CURRENCY, probe: { holder: BUYER, amount: 2000n } });
        expect(m.signs).toEqual([]);
    });

    it("no wallet: the panel still reads the token, with no probe", async () => {
        // A sealed link opens only for the wallet it is sealed to, so with no
        // wallet the order is pasted.
        m.search = "";
        render(<SignPage />);
        await flush();
        fireEvent.change(screen.getByTestId("input-commitment-payload"), {
            target: { value: serializeCommitmentPayload(payload({ buyer: true })) },
        });
        fireEvent.click(screen.getByTestId("btn-parse-payload"));
        await flush();
        await flush();
        expect(screen.getByTestId("sign-token-contract")).toBeTruthy();
        expect(m.calls.at(-1)).toEqual({ token: CURRENCY, probe: undefined });
    });
});

describe("/orders — the Your turn card, before the accept", () => {
    it("the panel stands before the accept button, probed with the acting party's bond, and nothing is signed", async () => {
        m.address = SELLER;
        render(<YourTurnCard act="accept" payload={payload({ buyer: true })} onAct={vi.fn()} onDismiss={vi.fn()} isActing={false} listings={[]} />);
        await flush();
        expect(precedes(screen.getByTestId("orders-token-contract"), screen.getByTestId("btn-accept-order"))).toBe(true);
        expect(m.calls.at(-1)).toEqual({ token: CURRENCY, probe: { holder: SELLER, amount: 4000n } });
        expect(m.signs).toEqual([]);
    });
});

describe("/s/checkout — before the buyer's signature", () => {
    it("the panel stands before the place-order button, keyed on the checkout's token, probed with the lead order's bond", async () => {
        m.address = BUYER;
        render(<CheckoutView sellerAddress={LEAD} />);
        await flush();
        const button = screen.getByTestId("btn-place-order");
        expect(precedes(screen.getByTestId("checkout-token-contract"), button)).toBe(true);
        // 5 at 18 decimals paid, so the buyer's bond on the lead order is 10.
        expect(m.calls.at(-1)).toEqual({ token: DENOM, probe: { holder: BUYER, amount: 10n * 10n ** 18n } });
        expect(m.signs).toEqual([]);
    });

    it("no wallet: the panel stands, with no probe", async () => {
        render(<CheckoutView sellerAddress={LEAD} />);
        await flush();
        expect(screen.getByTestId("checkout-token-contract")).toBeTruthy();
        expect(m.calls.at(-1)).toEqual({ token: DENOM, probe: undefined });
    });
});
