/**
 * CheckoutView over the registries' own data.
 *
 * The join under test: the members registry's logs, the list of keys' logs
 * and bindings, and the documents pinned behind them → the real
 * `useRegisteredCatalogs` and the real `useMemberBoundProcessDesigns` → the real
 * `CheckoutView`. Neither hook is doubled. The only stand-ins are the node's
 * log read, the node's `bindings` read and the IPFS transport, each answering
 * with what the network would hold: encoded logs, the list's binding row, and
 * documents served under the CID of their own bytes.
 *
 * The values that differ on a network differ here: the seller is not the
 * designer, the process design's key is not an agreement's key, and the
 * seller's profile, its catalog and the process design are three documents.
 */
import React from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import "../support/registryNetReads";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { PROCESS_DESIGN_KIND, canonicalize, type Hex } from "@figaro-protocol/sdk";
import { primeClauseSpecs, referenceProcessDesign } from "../lib/primeClauseSpecs";
import { present } from "@/lib/shared/networkRead";

const SELLER = ANVIL_ACCOUNTS[2] as Hex;

vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/registryNet")).registryContracts(await importOriginal<typeof import("@/lib/core/contracts")>()));

const page = vi.hoisted(() => ({ client: { chain: { id: 31337 } }, cart: [] as unknown[] }));

// No wallet client: the order flow's HandoffMessage signer is then null.
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ client: () => page.client }));
vi.mock("@/lib/core/eventCache", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/core/eventCache")>()),
    ...(await import("../support/registryNet")).logReads(),
}));

// The rest of the page's reads, as `CheckoutSignReadStates.test.tsx` stands them in.
vi.mock("@/hooks/useTokenSymbol", () => ({ useTokenSymbol: () => ({ data: "DNM" }) }));
vi.mock("@/lib/core/useTokenBalance", () => ({ default: () => ({ read: present(10n ** 30n), refetch: () => undefined }) }));
vi.mock("@/lib/checkout", async () => (await import("../support/checkoutPageMock")).checkoutMock());
vi.mock("@/lib/checkout/cartStore", () => ({ useCartStore: () => ({ items: page.cart }) }));

import "../support/checkoutPageQuiet";
import "../support/checkoutNoRace";
import "../support/checkoutNoApproval";
import { CheckoutView } from "@/app/(app)/s/checkout/_components/CheckoutView";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";
import { clearNet, keyWithdrawn, net, registerKitchen } from "../support/registryNet";
import { registerReferenceDesign } from "../support/registeredReferenceDesign";
import { cartLine } from "../support/checkoutPageMock";

const CART_LINE = cartLine({ sellerId: SELLER.toLowerCase() });

describe("CheckoutView — the seller's catalog and bound process design, read from the registries", () => {
    let designHash: Hex;

    beforeAll(async () => {
        await primeClauseSpecs();
    });

    beforeEach(() => {
        cleanup();
        clearNet();
        page.cart = [CART_LINE];

        // The designer's registrations: each agreement, then the process design over them.
        designHash = registerReferenceDesign("pos.json");

        // The seller's registration: a profile that binds the design and names a catalog.
        registerKitchen(SELLER, designHash, 18);
    });

    it("names the seller from its profile and offers the process design its profile binds", async () => {
        render(<CheckoutView sellerAddress={SELLER} />);
        const method = await waitFor(() => screen.getByTestId("method-static"), { timeout: 5000 });
        expect(screen.getByTestId("checkout-view").textContent).toMatch(/Order from Kitchen/);
        // The page labels the method by the slug of the process design's own key.
        expect(method.getAttribute("data-method")).toBe(`process-design-${designHash.slice(2, 18)}`);
        expect(screen.getByTestId("checkout-agreement-terms")).toBeTruthy();
    });

    it("offers no method once the designer has withdrawn the process design's stake; the member, whose own stake is live, is still found", async () => {
        keyWithdrawn(PROCESS_DESIGN_KIND, designHash, 90n);
        const { container } = render(<CheckoutView sellerAddress={SELLER} />);
        await waitFor(() => expect(screen.getByTestId("checkout-view")).toBeTruthy(), { timeout: 5000 });
        expect(screen.queryByTestId("method-static")).toBeNull();
        expect(container.textContent ?? "").not.toMatch(/No member page for/);
    });

    it("renders nothing when the process design's pinned document is not the one its key names", async () => {
        const { processDesign } = referenceProcessDesign("pos.json");
        const uri = net.bindings.get(`${PROCESS_DESIGN_KIND.toLowerCase()}:${designHash.toLowerCase()}`)![3];
        net.served.set(uri.slice("ipfs://".length), canonicalize({ ...processDesign, agreements: [] }));
        render(<CheckoutView sellerAddress={SELLER} />);
        await waitFor(() => expect(screen.getByTestId("checkout-view")).toBeTruthy(), { timeout: 5000 });
        expect(screen.queryByTestId("method-static")).toBeNull();
        expect(screen.queryByTestId("checkout-agreement-terms")).toBeNull();
    });

    // A clause key stands at one level of a process design. A registrant can
    // still pin a design that composes one key for the whole design and in an
    // agreement; the SDK refuses it (`ProcessDesignRefusedError`), and that is
    // an answer about the design, not a read that failed.
    it("a bound process design the SDK refuses: the page says it is refused and why, offers no method, and does not call it unread", async () => {
        const { processDesign, agreements } = referenceProcessDesign("pos.json");
        const first = processDesign.agreements[0];
        const twice = Object.keys(agreements[first.agreementHash.toLowerCase() as Hex].clauses)[0];
        clearNet();
        const refused = registerReferenceDesign("pos.json", (design) => ({ ...design, processDesignClauses: { ...design.processDesignClauses, [twice]: {} } }));
        expect(refused).not.toBe(designHash);
        registerKitchen(SELLER, refused, 18);
        const { container } = render(<CheckoutView sellerAddress={SELLER} />);
        const line = await screen.findByTestId("checkout-design-refused", undefined, { timeout: 5000 });
        expect(line.textContent).toBe(
            `The process design ${refused} is refused: clause ${twice} is composed for the whole process design and also in agreement ${first.id} (${first.agreementHash}): a clause key stands at one level only. `
            + "Reading it again changes nothing, and no order is placed or signed under it.",
        );
        expect(screen.queryByTestId("method-static")).toBeNull();
        expect(screen.queryByTestId("checkout-agreement-terms")).toBeNull();
        expect(screen.queryByTestId("checkout-read-failed")).toBeNull();
        // The token's own panel says its read failed (this file answers none of its calls), and when
        // that line lands is a matter of timing: the page is read without it.
        const page = container.cloneNode(true) as HTMLElement;
        page.querySelector('[data-testid="checkout-token-contract"]')?.remove();
        expect(page.textContent ?? "").not.toMatch(/could not be read/);
        expect(screen.queryByTestId("btn-place-order")).toBeNull();
    });
});
