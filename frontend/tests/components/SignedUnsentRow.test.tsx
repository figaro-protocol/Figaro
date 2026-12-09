/**
 * SignedUnsentRow — the `/orders` row for a commitment this wallet signed but
 * has not relayed. Either party may sign first, so the row names the other
 * party on the commitment, read from the connected wallet's side.
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { serializeCommitmentPayload, type CommitmentPayload } from "@figaro-protocol/sdk/agent";
import type { Listing } from "@/lib/registries/memberListing";
import type { SignedUnsentOrder } from "@/lib/checkout/signedUnsentOrders";

vi.mock("@/lib/core/useTokenDecimals", async () => (await import("../support/tokenDecimalsMock")).tokenDecimalsMock(6));

import { SignedUnsentRow } from "@/app/(app)/orders/_components/OrdersList";

const PAYLOAD = {
    commitment: {
        processId: `0x${"11".repeat(32)}`,
        buyer: "0x00000000000000000000000000000000000000b1",
        seller: "0x00000000000000000000000000000000000000a1",
        token: "0x00000000000000000000000000000000000000c1",
        payment: 25_000_000n,
        runningTotal: 25_000_000n,
        checkoutHash: `0x${"22".repeat(32)}`,
        salt: 7n,
        commitDeadline: 1_893_456_000n,
    },
    agreement: { clauses: [] },
    buyerSig: "0xabcdef",
} as unknown as CommitmentPayload;

const LISTINGS = [
    { address: PAYLOAD.commitment.buyer, name: "Buyer B1" },
    { address: PAYLOAD.commitment.seller, name: "Seller A1" },
] as unknown as ReadonlyArray<Listing>;

function renderRow(
    entry: SignedUnsentOrder,
    address: string | undefined,
    sending = false,
    handlers: { onSend?: () => void; onDiscard?: () => void } = {},
) {
    render(
        <SignedUnsentRow
            entry={entry}
            address={address}
            listings={LISTINGS}
            onSend={handlers.onSend ?? (() => {})}
            onDiscard={handlers.onDiscard ?? (() => {})}
            sending={sending}
            error={null}
        />,
    );
}

describe("SignedUnsentRow", () => {
    it("names the seller when the connected wallet is the buyer", () => {
        renderRow({ orderId: "o1", payload: PAYLOAD }, PAYLOAD.commitment.buyer);
        const row = screen.getByTestId("order-unsent-row").textContent ?? "";
        expect(row).toContain("You signed this order; Seller A1 has not received it.");
        expect(row).not.toContain("Buyer B1");
    });

    it("names the buyer when the connected wallet is the seller that signed first", () => {
        const sellerFirst = { ...PAYLOAD, buyerSig: undefined, sellerSig: "0xabcdef" } as unknown as CommitmentPayload;
        renderRow({ orderId: "o2", payload: sellerFirst }, PAYLOAD.commitment.seller.toUpperCase().replace("0X", "0x"));
        const row = screen.getByTestId("order-unsent-row").textContent ?? "";
        expect(row).toContain("You signed this order; Buyer B1 has not received it.");
        expect(row).not.toContain("Seller A1");
    });

    it("while the channel holds the send, says so and closes both controls", () => {
        renderRow({ orderId: "o3", payload: PAYLOAD }, PAYLOAD.commitment.buyer, true);
        expect(screen.getByTestId("order-unsent-sending").textContent)
            .toBe("Sending the signed order to Seller A1. Waiting for the channel to accept it.");
        expect(screen.getByTestId("btn-send-unsent")).toBeDisabled();
        expect(screen.getByTestId("btn-send-unsent").textContent).toBe("Sending…");
        expect(screen.getByTestId("btn-discard-unsent")).toBeDisabled();
        expect(screen.getByTestId("order-unsent-row").textContent).not.toContain("has not received it");
    });

    it("Copy puts the signed order, as the /sign page reads it, on the clipboard", async () => {
        const writeText = vi.fn(async (_t: string) => {});
        Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
        renderRow({ orderId: "o5", payload: PAYLOAD }, PAYLOAD.commitment.buyer);
        await act(async () => { fireEvent.click(screen.getByTestId("btn-copy-unsent")); });
        expect(writeText).toHaveBeenCalledWith(serializeCommitmentPayload(PAYLOAD));
        expect(screen.getByTestId("btn-copy-unsent").textContent).toBe("Copied!");
    });

    it("at rest, offers Send with no sending line; Send and Discard each call their own handler once", () => {
        const onSend = vi.fn();
        const onDiscard = vi.fn();
        renderRow({ orderId: "o4", payload: PAYLOAD }, PAYLOAD.commitment.buyer, false, { onSend, onDiscard });
        expect(screen.queryByTestId("order-unsent-sending")).toBeNull();
        expect(screen.getByTestId("btn-send-unsent")).toBeEnabled();
        expect(screen.getByTestId("btn-send-unsent").textContent).toBe("Send");
        fireEvent.click(screen.getByTestId("btn-send-unsent"));
        expect(onSend).toHaveBeenCalledTimes(1);
        expect(onDiscard).not.toHaveBeenCalled();
        fireEvent.click(screen.getByTestId("btn-discard-unsent"));
        expect(onDiscard).toHaveBeenCalledTimes(1);
        expect(onSend).toHaveBeenCalledTimes(1);
    });
});
