/**
 * SignedUnsentRow — the `/orders` row for a commitment this wallet signed but
 * has not relayed. Either party may sign first, so the row names the other
 * party on the commitment, read from the connected wallet's side. Its Copy
 * carries the order sealed to the counterparty's published key, and nothing
 * when the counterparty publishes no key or its profile could not be read.
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";
import { generateOrderKeypair } from "@figaro-protocol/sdk/handoff";
import type { Listing } from "@/lib/registries/memberListing";
import type { SignedUnsentOrder } from "@/lib/checkout/signedUnsentOrders";
import { sealedMessageFromText, type SealingKeyReader } from "@/lib/data/handoff/sealedOrders";
import { PENDING } from "@/lib/shared/networkRead";
import { signedKeyRead } from "../support/signedSealingKey";

// The local chain: the row checks a published key's signature for the chain
// the wallet is on, and the keys below are signed for it.
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ chainId: 31337 }));
vi.mock("@/lib/core/useTokenDecimals",async () => (await import("../support/tokenDecimalsMock")).tokenDecimalsMock(6));

import { SignedUnsentRow, type UnsentHold } from "@/app/(app)/orders/_components/OrdersList";

const PAYLOAD = {
    commitment: {
        processId: `0x${"11".repeat(32)}`,
        buyer: "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266",
        seller: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8",
        token: "0x00000000000000000000000000000000000000c1",
        payment: 25_000_000n,
        runningTotal: 25_000_000n,
        checkoutHash: `0x${"22".repeat(32)}`,
        salt: 7n,
        commitDeadline: 1_893_456_000n,
    },
    agreement: { clauses: [{ id: "figaro-delivery", fields: { note: "AGREEMENT-TEXT-MARKER" } }] },
    buyerSig: "0xabcdef",
} as unknown as CommitmentPayload;

const LISTINGS = [
    { address: PAYLOAD.commitment.buyer, name: "Buyer B1" },
    { address: PAYLOAD.commitment.seller, name: "Seller A1" },
] as unknown as ReadonlyArray<Listing>;

const SELLER_KEY = generateOrderKeypair();
const keyPresent: SealingKeyReader = async (member) => signedKeyRead(member, SELLER_KEY.publicKeyHex);
const keyAbsent: SealingKeyReader = async () => ({ status: "absent" });
const keyFailed: SealingKeyReader = async () => ({ status: "failed" });
const keyPending: SealingKeyReader = async () => PENDING;

function renderRow(entry: SignedUnsentOrder, address: string | undefined, opts: {
    sending?: boolean;
    readKey?: SealingKeyReader;
    hold?: UnsentHold | null;
    onHold?: (hold: UnsentHold | null) => void;
    onSend?: () => void;
    onDiscard?: () => void;
} = {}) {
    render(
        <SignedUnsentRow
            entry={entry}
            address={address}
            listings={LISTINGS}
            onSend={opts.onSend ?? (() => {})}
            onDiscard={opts.onDiscard ?? (() => {})}
            sending={opts.sending ?? false}
            error={null}
            readKey={opts.readKey ?? keyPresent}
            hold={opts.hold ?? null}
            onHold={opts.onHold ?? (() => {})}
        />,
    );
}

function clipboard() {
    const writeText = vi.fn(async (_t: string) => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    return writeText;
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
        renderRow({ orderId: "o3", payload: PAYLOAD }, PAYLOAD.commitment.buyer, { sending: true });
        expect(screen.getByTestId("order-unsent-sending").textContent)
            .toBe("Sending the signed order to Seller A1. Waiting for the channel to accept it.");
        expect(screen.getByTestId("btn-send-unsent")).toBeDisabled();
        expect(screen.getByTestId("btn-send-unsent").textContent).toBe("Sending…");
        expect(screen.getByTestId("btn-discard-unsent")).toBeDisabled();
        expect(screen.getByTestId("order-unsent-row").textContent).not.toContain("has not received it");
    });

    it("with the seller's key published, Copy puts the sealed order on the clipboard, holding none of the agreement's text", async () => {
        const writeText = clipboard();
        renderRow({ orderId: "o5", payload: PAYLOAD }, PAYLOAD.commitment.buyer, { readKey: keyPresent });
        await act(async () => { fireEvent.click(screen.getByTestId("btn-copy-unsent")); });
        await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
        const copied = writeText.mock.calls[0]![0];
        expect(sealedMessageFromText(copied)).not.toBeNull();
        expect(copied).not.toContain("AGREEMENT-TEXT-MARKER");
        expect(copied).not.toContain(PAYLOAD.commitment.seller.slice(2));
        await waitFor(() => expect(screen.getByTestId("btn-copy-unsent").textContent).toBe("Copied!"));
    });

    it("with no key published, Copy copies nothing and holds the order", async () => {
        const writeText = clipboard();
        const onHold = vi.fn();
        renderRow({ orderId: "o6", payload: PAYLOAD }, PAYLOAD.commitment.buyer, { readKey: keyAbsent, onHold });
        await act(async () => { fireEvent.click(screen.getByTestId("btn-copy-unsent")); });
        await waitFor(() => expect(onHold).toHaveBeenCalledWith("no-key"));
        expect(writeText).not.toHaveBeenCalled();
    });

    it("with no key published, the held row says the counterparty must publish its key first, and offers no other way to send", () => {
        renderRow({ orderId: "o7", payload: PAYLOAD }, PAYLOAD.commitment.buyer, { hold: "no-key" });
        expect(screen.getByTestId("order-unsent-no-key").textContent).toBe(
            "Nothing was sent or copied: Seller A1 must publish its sealing key in its member profile first.",
        );
        expect(screen.queryAllByRole("button").map((b) => b.getAttribute("data-testid")).sort())
            .toEqual(["btn-copy-unsent", "btn-discard-unsent", "btn-send-unsent"]);
    });

    it("a failed profile read is never read as no key: Copy copies nothing, and the row says the read failed", async () => {
        const writeText = clipboard();
        const onHold = vi.fn();
        renderRow({ orderId: "o9", payload: PAYLOAD }, PAYLOAD.commitment.buyer, { readKey: keyFailed, onHold });
        await act(async () => { fireEvent.click(screen.getByTestId("btn-copy-unsent")); });
        await waitFor(() => expect(onHold).toHaveBeenCalledWith("read-failed"));
        expect(writeText).not.toHaveBeenCalled();
    });

    it("a read still in flight copies nothing either", async () => {
        const writeText = clipboard();
        const onHold = vi.fn();
        renderRow({ orderId: "o10", payload: PAYLOAD }, PAYLOAD.commitment.buyer, { readKey: keyPending, onHold });
        await act(async () => { fireEvent.click(screen.getByTestId("btn-copy-unsent")); });
        await waitFor(() => expect(onHold).toHaveBeenCalledWith("read-failed"));
        expect(writeText).not.toHaveBeenCalled();
    });

    it("the failed-read hold names the counterparty", () => {
        renderRow({ orderId: "o11", payload: PAYLOAD }, PAYLOAD.commitment.buyer, { hold: "read-failed" });
        expect(screen.getByTestId("order-unsent-key-read-failed").textContent).toContain(
            "Seller A1's member profile could not be read",
        );
    });

    it("at rest, offers Send with no sending line; Send and Discard each call their own handler once", () => {
        const onSend = vi.fn();
        const onDiscard = vi.fn();
        renderRow({ orderId: "o4", payload: PAYLOAD }, PAYLOAD.commitment.buyer, { sending: false, onSend, onDiscard });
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
