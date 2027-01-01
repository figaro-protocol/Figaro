/**
 * CheckoutView — the path the order runs on, the buyer's pick among the
 * paths the seller's binding accepts (`ProcessDesignBindingRecord.paths`).
 *
 * The seller's binding, the relay its profile names and the relay's answers
 * are stood in for; the path derivation (`offeredPaths`), the relay discovery
 * and its check against the chain (`useCheckedRelay`, `checkRelay`,
 * `SequencerClient.status`) and the page are real.
 *
 * Proves: a seller whose binding accepts both paths gives the buyer the
 * choice once its relay passes the check and the buyer's wallet can pay the
 * relay's operator; a wallet that cannot, or a relay with no terms, leaves the
 * direct path alone; and the batch pick moves the bond
 * approval to the batch verifier; a seller whose binding declares none
 * gives the direct path alone, and no relay is read; a relay whose verifier
 * differs from the chain's leaves the direct path alone.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SELLER } from "../support/parties";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { QUOTE_DAO, payingWallet, quoteBody, statusBody, stubRelayFetch } from "../support/batchPaymentMock";

const m = vi.hoisted(() => ({
    paths: undefined as ("direct" | "batch")[] | undefined,
    // The designated co-seller, and its own binding's paths as its discovered
    // profile carries them; `undefined` coPaths: its profile is not among
    // those read.
    coSeller: null as string | null,
    coPaths: undefined as ("direct" | "batch")[] | undefined,
    /** The design's orders, and who its profile binds to sell each sub-order. */
    agreements: [{ id: "agreement-0" }],
    plan: [] as unknown[],
    relayVerifier: "0x2222222222222222222222222222222222222222",
    useCheckoutSpender: [] as string[],
    // Each member whose profile the page read for its relay, lowercased.
    profileReads: [] as string[],
    VERIFIER: "0x2222222222222222222222222222222222222222",
    CORE: "0x1111111111111111111111111111111111111111",
    VKEY: `0x${"5a".repeat(32)}`,
    // One client across renders, as wagmi's is.
    client: { chain: { id: 31337 }, readContract: async () => `0x${"5a".repeat(32)}`, getCode: async () => "0x6001" },
    // What wagmi answers for the wallet's client: one object across renders.
    walletClient: { data: undefined as unknown },
    /** The relay's `/quote` answer; null: it serves none. */
    quote: null as Record<string, unknown> | null,
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => "0x00000000000000000000000000000000000000bb", client: () => m.client }, {
    useWalletClient: () => m.walletClient,
}));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { contracts: { core: m.CORE, batchVerifier: m.VERIFIER }, batchVerifier: () => m.VERIFIER }));
// The seller's profile names its relay among its services.
vi.mock("@/lib/registries/profileFetcher", () => ({
    profileReaderForChain: () => async (member: string) => {
        m.profileReads.push(member.toLowerCase());
        return { name: "Kitchen", services: { relay: "http://relay.test" } };
    },
}));
vi.mock("@/lib/registries/useRegisteredCatalogs", async () => {
    const { catalogsMock, kitchen, MEAL } = await import("../support/checkoutPageMock");
    const alone = catalogsMock(kitchen({ items: [MEAL] })).useRegisteredCatalogs();
    return {
        useRegisteredCatalogs: () => (m.coSeller && m.coPaths
            ? {
                read: {
                    status: "present",
                    value: [...alone.read.value, {
                        address: m.coSeller, name: "Courier", items: [], acceptedTokens: [],
                        processDesignBindings: [{ bindingId: "b", subjectAddress: m.coSeller, processDesignHash: `0x${"00".repeat(32)}`, paths: m.coPaths }],
                    }],
                },
            }
            : alone),
    };
});
vi.mock("@/lib/registries/useMemberBoundProcessDesigns", async () => (await import("../support/checkoutPageMock")).designMock("plain", "Plain", () => m.agreements, () => ({
    coSellerBindings: m.coSeller ? [{ clauseKey: `0x${"0c".repeat(32)}`, addresses: [m.coSeller] }] : [],
    ...(m.paths ? { paths: m.paths } : {}),
})));
vi.mock("@figaro-protocol/sdk", async (importOriginal) =>
    (await import("../support/checkoutPageMock")).pinnedDesignSdkMock(await importOriginal<typeof import("@figaro-protocol/sdk")>(), { designHash: `0x${"00".repeat(32)}`, plan: () => m.plan }));
vi.mock("@/lib/checkout", async () => (await import("../support/checkoutPageMock")).checkoutMock(() => "0x00000000000000000000000000000000000000bb", (_token, spender) => {
    m.useCheckoutSpender.push(spender);
    return {};
}));
vi.mock("@/lib/checkout/cartStore", async () => (await import("../support/checkoutPageMock")).cartMock());

import "../support/checkoutPageIdle";
import "../support/checkoutDnmHeld";
import { CheckoutView } from "@/app/(app)/s/checkout/_components/CheckoutView";

const CO = "0x00000000000000000000000000000000000000cc";

let statusReads = 0;
beforeEach(() => {
    statusReads = 0;
    process.env.NEXT_PUBLIC_DAO_TREASURY = QUOTE_DAO;
    m.walletClient = { data: payingWallet().wallet };
    m.quote = quoteBody();
    const status = () => statusBody({ batch_verifier: m.relayVerifier, program_vkey: m.VKEY });
    stubRelayFetch({
        status,
        // The terms at `/quote`; any other request is answered as `/status` is.
        other: (url) => {
            if (url.endsWith("/quote")) {
                return m.quote ? new Response(JSON.stringify(m.quote), { status: 200 }) : new Response("{}", { status: 503 });
            }
            return new Response(JSON.stringify(status()), { status: 200 });
        },
        sent: (url) => { if (url.endsWith("/status")) statusReads++; },
    });
});

afterEach(() => {
    m.paths = undefined;
    m.relayVerifier = m.VERIFIER;
    m.useCheckoutSpender = [];
    m.profileReads = [];
    m.coSeller = null;
    m.coPaths = undefined;
    m.agreements = [{ id: "agreement-0" }];
    m.plan = [];
    vi.unstubAllGlobals();
});

async function renderCheckout() {
    render(<CheckoutView sellerAddress={SELLER} />);
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
}

describe("CheckoutView — the paths are the intersection of every named seller's", () => {
    it("a lead accepting the direct path alone beside a co-seller accepting the batch path alone: the final refusal, and no order", async () => {
        m.coSeller = CO;
        m.coPaths = ["batch"];
        await renderCheckout();
        await screen.findByTestId("checkout-path-none");
        expect(screen.queryByTestId("checkout-path-option-direct")).toBeNull();
        expect((screen.getByTestId("btn-place-order") as HTMLButtonElement).disabled).toBe(true);
        expect(m.useCheckoutSpender.at(-1)).toBeUndefined();
    });

    it("a co-seller whose binding is not read yet: a loading line, no refusal, no act, no spender", async () => {
        m.paths = ["direct", "batch"];
        m.coSeller = CO;
        await renderCheckout();
        expect(screen.getByTestId("checkout-path-reading")).toBeTruthy();
        expect(screen.queryByTestId("checkout-path-none")).toBeNull();
        expect(screen.queryByTestId("checkout-path-direct")).toBeNull();
        expect((screen.getByTestId("btn-place-order") as HTMLButtonElement).disabled).toBe(true);
        expect(m.useCheckoutSpender.every((s) => s === undefined)).toBe(true);
        expect(statusReads).toBe(0);
    });

    it("a lead accepting both beside a co-seller accepting both: both offered, the relays read from both profiles", async () => {
        m.paths = ["direct", "batch"];
        m.coSeller = CO;
        m.coPaths = ["direct", "batch"];
        await renderCheckout();
        await screen.findByTestId("checkout-path-option-batch");
        expect(screen.getByTestId("checkout-path-option-direct")).toBeTruthy();
        expect(screen.queryByTestId("checkout-path-none")).toBeNull();
        // The relays are read from both profiles: the lead's and the co-seller's.
        expect([...new Set(m.profileReads)].sort()).toEqual([SELLER, CO].map((a) => a.toLowerCase()).sort());
        expect(statusReads).toBeGreaterThan(0);
    });
});

describe("CheckoutView — the buyer picks the path among those the seller accepts", () => {
    it("a seller that accepts both paths, with a relay that passes the check, gives the buyer the choice; the batch pick approves the bond to the verifier", async () => {
        m.paths = ["direct", "batch"];
        await renderCheckout();
        await screen.findByTestId("checkout-path-option-batch");
        expect(screen.getByTestId("checkout-path-option-direct")).toBeTruthy();
        expect(screen.getByTestId("checkout-path-direct").textContent).toMatch(/signed for FigaroCore at 0x1111/);
        expect(screen.getByTestId("checkout-relay-in-use").textContent).toContain("http://relay.test");
        expect(screen.getByTestId("checkout-relay-setting-input")).toBeTruthy();
        // The buyer reads what the batch path rests on before picking it.
        expect(screen.getByTestId("checkout-batch-risk").textContent).toMatch(/BN254.*insecure.*The direct path does not use this curve/);
        expect(m.useCheckoutSpender.at(-1)).toBe(m.CORE);
        fireEvent.click(screen.getByTestId("checkout-path-option-batch"));
        expect((await screen.findByTestId("checkout-path-batch")).textContent).toContain(m.VERIFIER);
        expect(screen.getByTestId("checkout-relay-in-use").textContent).toContain("http://relay.test");
        expect(m.useCheckoutSpender.at(-1)).toBe(m.VERIFIER);
    });

    it("a seller whose binding declares no path gives the direct path alone, and no relay is read", async () => {
        await renderCheckout();
        expect(screen.getByTestId("checkout-path-direct")).toBeTruthy();
        expect(screen.queryByTestId("checkout-path-option-batch")).toBeNull();
        expect(screen.queryByTestId("checkout-path-option-direct")).toBeNull();
        expect(statusReads).toBe(0);
        expect(m.useCheckoutSpender.at(-1)).toBe(m.CORE);
    });

    it("while the relays are checked, no path is offered and no spender is named", async () => {
        m.paths = ["direct", "batch"];
        let release: () => void = () => {};
        const held = new Promise<void>((r) => { release = r; });
        vi.stubGlobal("fetch", vi.fn(async () => {
            await held;
            return new Response("{}", { status: 500 });
        }));
        render(<CheckoutView sellerAddress={SELLER} />);
        await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
        expect(screen.getByTestId("checkout-path-reading")).toBeTruthy();
        expect(screen.getByTestId("checkout-relay-checking")).toBeTruthy();
        expect(m.useCheckoutSpender.every((s) => s === undefined)).toBe(true);
        expect((screen.getByTestId("btn-place-order") as HTMLButtonElement).disabled).toBe(true);
        await act(async () => { release(); await new Promise((r) => setTimeout(r, 50)); });
        // The relay failed: the direct path alone, its reason stated.
        expect(screen.getByTestId("checkout-path-direct")).toBeTruthy();
        expect(screen.getByTestId("checkout-relay-failed-checks")).toBeTruthy();
    });

    it("a wallet that cannot grant the operator's allowance is given the direct path alone, and told why", async () => {
        m.paths = ["direct", "batch"];
        m.walletClient = { data: payingWallet({ grants: false }).wallet };
        await renderCheckout();
        expect((await screen.findByTestId("checkout-path-batch-unpayable")).textContent).toMatch(/wallet does not offer the ETH allowance/);
        expect(screen.queryByTestId("checkout-path-option-batch")).toBeNull();
        expect(screen.getByTestId("checkout-path-direct")).toBeTruthy();
        expect(m.useCheckoutSpender.at(-1)).toBe(m.CORE);
    });

    it("a relay run by the order's seller is offered to a wallet that grants no allowance: that operator pays for its own order", async () => {
        m.paths = ["direct", "batch"];
        m.walletClient = { data: payingWallet({ grants: false }).wallet };
        m.quote = quoteBody({ operator: SELLER });
        await renderCheckout();
        expect(await screen.findByTestId("checkout-path-option-batch")).toBeTruthy();
        expect(screen.queryByTestId("checkout-path-batch-unpayable")).toBeNull();
    });

    it.each([
        ["another co-seller sells", CO],
        ["no seller is named for yet", null],
    ])("a relay run by the lead seller is not offered to that wallet when the design holds an order %s", async (_which, seller) => {
        m.paths = ["direct", "batch"];
        m.coSeller = seller;
        m.coPaths = ["direct", "batch"];
        m.agreements = [{ id: "agreement-0" }, { id: "agreement-1" }];
        m.plan = [{ node: { nodeId: "agreement-1" }, seller, itemId: null }];
        m.walletClient = { data: payingWallet({ grants: false }).wallet };
        m.quote = quoteBody({ operator: SELLER });
        await renderCheckout();
        expect(await screen.findByTestId("checkout-path-batch-unpayable")).toBeTruthy();
        expect(screen.queryByTestId("checkout-path-option-batch")).toBeNull();
    });

    it("a relay that serves no terms leaves the direct path alone", async () => {
        m.paths = ["direct", "batch"];
        m.quote = null;
        await renderCheckout();
        expect((await screen.findByTestId("checkout-path-batch-unpayable")).textContent).toMatch(/gave no terms/);
        expect(screen.queryByTestId("checkout-path-option-batch")).toBeNull();
        expect(screen.getByTestId("checkout-path-direct")).toBeTruthy();
    });

    it("a relay that settles to another verifier is not offered: the direct path alone", async () => {
        m.paths = ["direct", "batch"];
        m.relayVerifier = "0x4444444444444444444444444444444444444444";
        await renderCheckout();
        await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
        expect(statusReads).toBeGreaterThan(0);
        expect(screen.queryByTestId("checkout-path-option-batch")).toBeNull();
        expect(screen.getByTestId("checkout-path-direct")).toBeTruthy();
    });
});
