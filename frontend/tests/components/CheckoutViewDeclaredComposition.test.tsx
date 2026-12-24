/**
 * CheckoutView — a clause that declares a composition with composition
 * fields. The fields are presentation (`block.checkout`): nothing commits
 * them and no step of this frontend performs the interface they feed. So the
 * page asks for none of them, holds the order on none of them, and says in
 * one line that this frontend does not perform the interface. The clause is a
 * stranger's, built here: an id, an interface and field names the repository
 * has never seen. It holds alike in the root order, a bound sub-order and an
 * unbound sub-order. A clause that declares a composition with no
 * composition field gets no line, in each of the three.
 */
import React from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import type { Hex } from "@figaro-protocol/sdk";
import { loadClauseSpec, setClauseSpecFetcher } from "@/lib/shared/clauseSpecSource";
import { pinSpec } from "../lib/primeClauseSpecs";
import { CO_SELLER, DENOM, SELLER } from "../support/checkoutPageMock";

const BUYER = "0x00000000000000000000000000000000000000bb";

const m = vi.hoisted(() => ({
    // nodeId → the clause map the node's agreement composes.
    clausesByNode: {} as Record<string, Record<string, unknown>>,
    agreements: [] as { id: string }[],
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock());
vi.mock("@/lib/registries/useRegisteredCatalogs", async () => (await import("../support/checkoutPageMock")).mealAndRideCatalogsMock());
vi.mock("@/lib/registries/useMemberBoundAssemblies", async () => (await import("../support/checkoutPageMock")).designMock("stranger", "Stranger", () => m.agreements));
vi.mock("@figaro-protocol/sdk", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@figaro-protocol/sdk")>()),
    readUtilityTokenPin: () => DENOM,
    // The design here carries no agreement hashes; the picker it feeds is a stub.
    processDesignHashOf: () => `0x${"00".repeat(32)}`,
    agreementClauses: (_h: unknown, order: { id: string }) => m.clausesByNode[order.id] ?? {},
    // agreement-1 is bound to the courier's ride; agreement-2 is left to the buyer.
    planSubOrderSellers: () => m.agreements.length <= 1 ? [] : [
        { node: { nodeId: "agreement-1", clauses: {} }, seller: CO_SELLER, itemId: "ride" },
        { node: { nodeId: "agreement-2", clauses: {} }, seller: null, itemId: null },
    ],
}));
vi.mock("@/lib/checkout", async () => (await import("../support/checkoutPageMock")).checkoutMock(() => BUYER));
vi.mock("@/lib/checkout/cartStore", async () => (await import("../support/checkoutPageMock")).cartMock());
vi.mock("@/hooks/useTokenSymbol", () => ({ useTokenSymbol: () => ({ data: "DNM" }) }));
vi.mock("@/lib/core/useTokenBalance", () => ({ default: () => ({ read: { status: "present", value: 10n ** 30n }, refetch: () => {} }) }));

import "../support/checkoutPageIdle";
import { bridgeEscrowClause } from "../support/bridgeEscrowClause";
import { CheckoutView } from "@/app/(app)/s/checkout/_components/CheckoutView";

// A stranger's clause: it declares a composition under an interface no one
// in the repository has named, and two composition fields, one required.
const STRANGER = bridgeEscrowClause({ label: "Bridge target" });

// A stranger's clause that declares a composition and no composition field:
// a forum linked after the commit, performed elsewhere.
const NO_FIELDS = pinSpec({
    clauseId: "zq-forum-link-3",
    version: 1,
    title: "Forum link",
    description: "A clause from outside the repository that names a forum and asks for nothing at checkout.",
    fields: [],
    block: {
        design: { article: "zq-article", scope: "agreement", nestsUnder: null, fills: [], composes: { interface: "zq-forum", forumUrl: "https://forum.zq.example" } },
        checkout: { catalogueFills: [], profileFills: [], compositionFields: [] },
        runtime: { interaction: null },
    },
});

const LINE = 'Bridge escrow declares the zq-bridge-escrow interface, which this frontend does not perform; the order is placed without it.';

beforeAll(async () => {
    setClauseSpecFetcher(async (uri) => (uri === "mem://no-fields" ? NO_FIELDS.bytes : STRANGER.bytes));
    await loadClauseSpec(STRANGER.clauseKey as Hex, "mem://stranger");
    await loadClauseSpec(NO_FIELDS.clauseKey as Hex, "mem://no-fields");
});

async function renderWith(node: "agreement-0" | "agreement-1" | "agreement-2", clauseKey: string = STRANGER.clauseKey) {
    m.agreements = node === "agreement-0"
        ? [{ id: "agreement-0" }]
        : [{ id: "agreement-0" }, { id: "agreement-1" }, { id: "agreement-2" }];
    m.clausesByNode = { [node]: { [clauseKey]: {} } };
    const view = render(<CheckoutView sellerAddress={SELLER} />);
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    return view;
}

describe("CheckoutView — a clause that declares a composition with composition fields", () => {
    it.each([
        ["the root order", "agreement-0"],
        ["a bound sub-order", "agreement-1"],
        ["an unbound sub-order", "agreement-2"],
    ] as const)("in %s: the line renders and no composition field is asked for", async (_where, node) => {
        const { container } = await renderWith(node);
        const lines = screen.getAllByTestId("checkout-composition-not-performed");
        expect(lines).toHaveLength(1);
        expect(lines[0]!.textContent).toBe(LINE);
        expect(container.querySelector('[data-testid^="composition-"]')).toBeNull();
        expect(container.textContent).not.toMatch(/Bridge target/);
    });

    it.each([
        ["the root order", "agreement-0"],
        ["a bound sub-order", "agreement-1"],
        ["an unbound sub-order", "agreement-2"],
    ] as const)("in %s: a composition with no fields shows no line", async (_where, node) => {
        const { container } = await renderWith(node, NO_FIELDS.clauseKey);
        expect(screen.queryByTestId("checkout-composition-not-performed")).toBeNull();
        expect(container.textContent).not.toMatch(/Forum link declares/);
        expect(screen.getByTestId("btn-place-order")).toBeInTheDocument();
    });

    it("in the root order: the order can be placed with the required composition field never filled", async () => {
        await renderWith("agreement-0");
        const button = screen.getByTestId("btn-place-order");
        expect(button.textContent).toBe("Place order");
        expect(button).not.toBeDisabled();
    });
});
