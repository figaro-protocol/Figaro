/**
 * CheckoutView — a failed catalog read shows the one line that says the
 * network could not be read, and no seller: never "Member not
 * found / No member page for 0x…".
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { SELLER } from "../support/checkoutPageMock";

const NOTICE = "The network could not be read for the seller and its process designs, so nothing is shown here.";

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock());
// Each case fails one read and leaves the other present, so each read's own
// refusal is what keeps the page empty.
// The hook's own shape: `{ read: NetworkRead<MemberCatalog[]> }`.
const CATALOGS: { read: { status: string; value?: never[] } } = { read: { status: "absent" } };
vi.mock("@/lib/registries/useRegisteredCatalogs", () => ({ useRegisteredCatalogs: () => CATALOGS }));
const BOUND: { status: string; value?: never[] } = { status: "absent" };
vi.mock("@/lib/registries/useMemberBoundAssemblies", () => ({
    useMemberBoundAssemblies: () => BOUND,
    withBoundCoSellers: (a: unknown) => a,
}));
vi.mock("@/lib/checkout", async () => (await import("../support/checkoutPageMock")).checkoutMock());
vi.mock("@/lib/checkout/cartStore", () => ({ useCartStore: () => ({ items: [] }) }));
vi.mock("@/lib/checkout/dispatchRace", () => ({ useDispatchRace: () => ({}), postToAgentEndpoint: vi.fn() }));
vi.mock("@/lib/core/useTokenApproval", () => ({ default: () => ({ needsApproval: () => false }) }));
vi.mock("@/hooks/useApproveThenAct", () => ({ useApproveThenAct: () => ({ runWithApproval: vi.fn() }) }));
vi.mock("@/hooks/useTokenSymbol", () => ({ useTokenSymbol: () => ({ data: undefined }) }));
// The funding margin reads the funding token's balance; no token is chosen here.
vi.mock("@/lib/core/useTokenBalance", () => ({ default: () => ({ read: { status: "pending" }, refetch: () => {} }) }));

import "../support/checkoutPageQuiet";
import { CheckoutView } from "@/app/(app)/s/checkout/_components/CheckoutView";

describe("CheckoutView — a failed read says so and shows no seller", () => {
    const renderWith = (catalogs: "failed" | "absent" | "present", bound: "failed" | "absent" | "present") => {
        CATALOGS.read = catalogs === "present" ? { status: "present", value: [] } : { status: catalogs };
        BOUND.status = bound;
        BOUND.value = bound === "present" ? [] : undefined;
        return render(<CheckoutView sellerAddress={SELLER} />).container;
    };

    it("the catalogs' read failed and the bound process designs' read answered: the one line, no 'Member not found'", () => {
        const container = renderWith("failed", "present");
        expect(container.textContent ?? "").not.toMatch(/Member not found|No member page/);
        expect(container.textContent).toBe(NOTICE);
        expect(container.querySelector("button")).toBeNull();
    });

    it("the bound process designs' read failed and the catalogs' read answered: the one line, no 'Member not found'", () => {
        const container = renderWith("present", "failed");
        expect(container.textContent ?? "").not.toMatch(/Member not found|No member page/);
        expect(container.textContent).toBe(NOTICE);
        expect(container.querySelector("button")).toBeNull();
    });

    it("a read that is absent (no network to read it from), the other answered: nothing is rendered, whichever is absent", () => {
        expect(renderWith("absent", "present").textContent).toBe("");
        expect(renderWith("present", "absent").textContent).toBe("");
    });

    it("both reads answered and the member has no catalog: the page says so", () => {
        expect(renderWith("present", "present").textContent ?? "").toMatch(/Member not found/);
    });
});
