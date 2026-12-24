/**
 * /sign and the /orders accept card when one wallet is both the buyer and
 * the seller of an order. The Core and the SDK admit such an order. This
 * frontend's accept takes the role by address, buyer first, so on a
 * buyer-signed order it would look for the seller's signature it was meant
 * to add, and refuse. Both pages say so in one line in place of that act,
 * before any wallet prompt. What the page can still do stays: a self-order
 * the seller signed first is counter-signed as buyer.
 */
import React from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import type { Hex } from "@figaro-protocol/sdk";
import { type CommitmentPayload } from "@figaro-protocol/sdk/agent";
import { sealedLinkSearch } from "../support/sealedLink";
import { primeClauseSpecs } from "../lib/primeClauseSpecs";

const ONE = ANVIL_ACCOUNTS[1] as Hex;
const OTHER = ANVIL_ACCOUNTS[2] as Hex;

const m = vi.hoisted(() => ({
    address: undefined as string | undefined,
    search: "",
    // One object per read for every render, as the hooks keep them.
    client: { chain: { id: 31337 } },
    empty: { status: "present", value: [] as unknown[] },
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => m.address, client: () => m.client }, (await import("../support/chainTimeMock")).chainTimeMock()));
vi.mock("next/navigation", async () => (await import("../support/navigationMock")).navigationMock("/sign", () => new URLSearchParams(m.search)));
vi.mock("@/lib/registries/useRegisteredCatalogs", () => ({ useRegisteredCatalogs: () => ({ read: m.empty }) }));
vi.mock("@/hooks/useApproveThenAct", () => ({ useApproveThenAct: () => ({ ensureApproval: vi.fn() }) }));
vi.mock("@/lib/checkout/orderCommitmentFlow", () => ({
    useOrderCommitmentFlow: () => ({
        step: "idle", error: null, acceptOrder: vi.fn(), reset: vi.fn(),
        counterSignAndReturn: vi.fn(), quoteAndReturn: vi.fn(), commitOrder: vi.fn(),
    }),
    readSigningInputs: async () => null,
    readFollowedOrders: async () => [],
    readSellerBinding: async () => ({ ok: true }),
}));

import "../support/signPageIdle";
import SignPage from "@/app/(app)/sign/page";
import { YourTurnCard } from "@/app/(app)/orders/_components/OrdersList";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";
import { signedOrder } from "../support/signedOrder";

const LINE = "This frontend does not place an order whose buyer and seller are one wallet; the SDK and the Core do.";

async function renderSign(p: CommitmentPayload) {
    // A link carries an order sealed to the connected wallet.
    m.search = await sealedLinkSearch(p, m.address!);
    render(<SignPage />);
    for (let i = 0; i < 3; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.getByTestId("sign-payment")).toBeTruthy();
}

beforeAll(async () => { await primeClauseSpecs(["figaro-commerce"]); });
beforeEach(() => { m.address = ONE; });

describe("/sign — one wallet on both sides", () => {
    it("a buyer-signed order: the line shows, and no authorization or counter-sign is offered", async () => {
        await renderSign(signedOrder(ONE, ONE, { buyer: true }));
        expect(screen.getByTestId("sign-one-wallet-both-sides").textContent).toBe(LINE);
        expect(screen.queryByTestId("token-approval-flow")).toBeNull();
        expect(screen.queryByTestId("btn-counter-sign")).toBeNull();
    });

    it("a seller-signed order: no line, and the buyer's authorization is offered", async () => {
        await renderSign(signedOrder(ONE, ONE, { seller: true }));
        expect(screen.queryByTestId("sign-one-wallet-both-sides")).toBeNull();
        expect(screen.getByTestId("token-approval-flow")).toBeTruthy();
    });

    it("another wallet's order: no line, and the seller's authorization is offered", async () => {
        await renderSign(signedOrder(OTHER, ONE, { buyer: true }));
        expect(screen.queryByTestId("sign-one-wallet-both-sides")).toBeNull();
        expect(screen.getByTestId("token-approval-flow")).toBeTruthy();
    });
});

describe("/orders — the accept card, one wallet on both sides", () => {
    const card = (p: CommitmentPayload) => render(
        <YourTurnCard act="accept" payload={p} onAct={vi.fn()} onDismiss={vi.fn()} isActing={false} listings={[]} />,
    );

    it("a buyer-signed order: the line shows in place of the accept button; dismiss stays", () => {
        card(signedOrder(ONE, ONE, { buyer: true }));
        expect(screen.getByTestId("orders-one-wallet-both-sides").textContent).toBe(LINE);
        expect(screen.queryByTestId("btn-accept-order")).toBeNull();
        expect(screen.getByTestId("btn-dismiss-order")).toBeTruthy();
    });

    it("a seller-signed order: no line, and the accept button", () => {
        card(signedOrder(ONE, ONE, { seller: true }));
        expect(screen.queryByTestId("orders-one-wallet-both-sides")).toBeNull();
        expect(screen.getByTestId("btn-accept-order")).toBeTruthy();
    });

    it("another wallet's order: no line, and the accept button", () => {
        card(signedOrder(OTHER, ONE, { buyer: true }));
        expect(screen.queryByTestId("orders-one-wallet-both-sides")).toBeNull();
        expect(screen.getByTestId("btn-accept-order")).toBeTruthy();
    });
});
