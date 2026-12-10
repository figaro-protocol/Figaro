/**
 * CommitmentSharePanel — the checkout's Send of a signed order. Between the
 * click and the channel's answer the control says so and stays closed (beta r9:
 * a buyer read the wait as a frozen screen); the channel's answer, sent or
 * failed, replaces the pending line.
 *
 * Before anything leaves, the panel reads the counterparty's member profile
 * for its sealing key. The members registry's read and the pinned profile are
 * stood in: the profile publishes a key, publishes none, or cannot be read.
 * With a key every way out carries the order sealed; with none nothing leaves
 * until the counterparty publishes one, and the panel offers no other way; a
 * failed read is never taken for no key.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";
import { generateOrderKeypair } from "@figaro-protocol/sdk/handoff";

const BUYER = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8";
const SELLER = "0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc";
const SELLER_KEY = generateOrderKeypair();

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => BUYER }, {
    useWalletClient: () => ({ data: null }),
}));

// The order hash the panel keys the order by needs a core domain.
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { core: "0x00000000000000000000000000000000000000c0" }));

vi.mock("@/lib/data/runtimeServicesContext", () => ({
    useRuntimeServices: () => ({ handoffMessaging: {}, evidenceTransport: {} }),
}));

/** What the seller's profile read answers. */
let profile: "with-key" | "no-key" | "failed" = "with-key";
vi.mock("@/lib/registries/membersRegistryIndexer", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/membersRegistryIndexer")>()),
    getMemberMetadataURI: async () => {
        if (profile === "failed") throw new Error("the node did not answer");
        return "ipfs://bafyprofile";
    },
}));
vi.mock("@/lib/registries/profileFetcher", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/profileFetcher")>()),
    fetchMemberProfile: async () => ({
        name: "Seller A1",
        ...(profile === "with-key" ? { handoffSealingKey: await (await import("../support/signedSealingKey")).signedKeyFor(SELLER, SELLER_KEY.publicKeyHex) } : {}),
    }),
}));

/** The QR encoder: records what it encodes. */
const encoded: string[] = [];
vi.mock("qrcode", () => ({ toDataURL: async (text: string) => { encoded.push(text); return "data:image/png;base64,"; } }));

// A plain function, not a spy: the channel's answer is a promise the test
// settles by hand, and the calls are recorded for the double-click check.
let shareImpl: () => Promise<string> = () => new Promise(() => {});
const shareCalls: Array<Record<string, unknown>> = [];
vi.mock("@/lib/checkout/orderSignedAndShared", () => ({
    shareSignedOrder: (params: Record<string, unknown>) => {
        shareCalls.push(params);
        return shareImpl();
    },
}));
vi.mock("@/lib/checkout/signedUnsentOrders", () => ({ keepSentOrder: vi.fn() }));

import { CommitmentSharePanel } from "@/components/runtime/CommitmentSharePanel";
import { keepSentOrder } from "@/lib/checkout/signedUnsentOrders";
import { createNullChannel } from "@/lib/data/handoff/nullChannel";
import { sealedMessageFromText } from "@/lib/data/handoff/sealedOrders";

const PAYLOAD = {
    commitment: {
        processId: `0x${"00".repeat(32)}`,
        buyer: BUYER,
        seller: SELLER,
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

function deferred() {
    let resolve!: (v: string) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<string>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

function renderPanel() {
    render(<CommitmentSharePanel payload={PAYLOAD} step="awaiting-seller" tokenDecimals={6} />);
}

/** Render and wait until the seller's key is read and the sealed form made. */
async function renderSealed() {
    renderPanel();
    await screen.findByTestId("commitment-sealing-sealed");
    await waitFor(() => expect(screen.getByTestId("copy-commitment-link")).toBeEnabled());
}

function clipboard() {
    const writeText = vi.fn(async (_t: string) => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    return writeText;
}

beforeEach(() => {
    shareCalls.length = 0;
    encoded.length = 0;
    profile = "with-key";
    vi.mocked(keepSentOrder).mockClear();
});

describe("CommitmentSharePanel — Send while the channel holds it", () => {
    it("at rest, offers Send with no pending line", async () => {
        await renderSealed();
        expect(screen.getByTestId("send-commitment-sealed")).toBeEnabled();
        expect(screen.getByTestId("send-commitment-sealed").textContent).toBe("Send to their wallet");
        expect(screen.queryByTestId("commitment-send-pending")).toBeNull();
    });

    it("between the click and the channel's answer, names the recipient and closes Send; the answer replaces the line", async () => {
        const relay = deferred();
        shareImpl = () => relay.promise;
        await renderSealed();

        await act(async () => { fireEvent.click(screen.getByTestId("send-commitment-sealed")); });
        const send = screen.getByTestId("send-commitment-sealed");
        expect(send).toBeDisabled();
        expect(send.textContent).toBe("Sending…");
        expect(screen.getByTestId("commitment-send-pending").textContent)
            .toBe("Sending the signed order to 0x3c44…93bc. Waiting for the channel to accept it.");
        // A second click while the channel holds the send relays nothing more.
        fireEvent.click(send);
        expect(shareCalls).toHaveLength(1);
        expect(shareCalls[0]).toMatchObject({ recipientAddress: SELLER, senderAddress: BUYER });
        // The send carries no option that could change how the order travels.
        expect(Object.keys(shareCalls[0]!)).not.toContain("whenNoKey");
        expect(typeof shareCalls[0]!.readKey).toBe("function");

        // Nothing is kept as sent while the channel holds the send.
        expect(keepSentOrder).not.toHaveBeenCalled();
        await act(async () => { relay.resolve(`0x${"33".repeat(32)}`); });
        // Relayed: the tab keeps the payload it sent, for this wallet on this
        // chain, since the sealed order never comes back to its sender.
        expect(vi.mocked(keepSentOrder).mock.calls).toEqual([
            [{ address: BUYER, chainId: shareCalls[0]!.chainId, payload: PAYLOAD }],
        ]);
        expect(typeof shareCalls[0]!.chainId).toBe("number");
        expect(screen.queryByTestId("commitment-send-pending")).toBeNull();
        expect(screen.getByTestId("commitment-send-status").textContent)
            .toBe("The order was sent sealed to 0x3c44…93bc's wallet over the channel open between your wallets.");
        expect(screen.getByTestId("send-commitment-sealed")).toBeEnabled();
    });

    it("a failed send drops the pending line, states the failure and reopens Send", async () => {
        const relay = deferred();
        shareImpl = () => relay.promise;
        await renderSealed();

        await act(async () => { fireEvent.click(screen.getByTestId("send-commitment-sealed")); });
        expect(screen.getByTestId("commitment-send-pending")).toBeInTheDocument();
        await act(async () => { relay.reject(new Error("channel unreachable")); });
        expect(screen.queryByTestId("commitment-send-pending")).toBeNull();
        expect(screen.getByTestId("commitment-send-status").textContent).toContain("channel unreachable");
        // Not relayed: the unsent copy stays, so the order can be sent again.
        expect(keepSentOrder).not.toHaveBeenCalled();
        expect(screen.getByTestId("send-commitment-sealed")).toBeEnabled();
    });

    it("a send the links-only floor refuses says no channel is open and the order goes as a link, never that it was sent, and keeps the tab's copy", async () => {
        // The share's last step is the channel's send; here it is the floor's.
        shareImpl = async () => {
            await createNullChannel().sendSealedOrder({ recipientAddress: SELLER, message: {} as never });
            return `0x${"33".repeat(32)}`;
        };
        await renderSealed();
        await act(async () => { fireEvent.click(screen.getByTestId("send-commitment-sealed")); });
        const status = screen.getByTestId("commitment-send-status").textContent ?? "";
        expect(status).toBe("No message channel is open between your wallet and 0x3c44…93bc, so nothing was sent. Copy the order and give it to them as a link.");
        expect(status).not.toMatch(/was sent sealed/);
        expect(keepSentOrder).not.toHaveBeenCalled();
        // The order stays offered for copying.
        expect(screen.getByTestId("copy-commitment-link")).toBeEnabled();
    });
});

describe("CommitmentSharePanel — no carrier is named", () => {
    it("at rest, sending and sent, the panel's text names no transport: the factory picks the carrier, and the panel says what happens", async () => {
        const relay = deferred();
        shareImpl = () => relay.promise;
        const { container } = render(<CommitmentSharePanel payload={PAYLOAD} step="awaiting-seller" tokenDecimals={6} />);
        await screen.findByTestId("commitment-sealing-sealed");
        await waitFor(() => expect(screen.getByTestId("copy-commitment-link")).toBeEnabled());
        expect(container.textContent).toContain("Send it sealed to their wallet over a message channel open between your two wallets, or copy the order as a link");
        expect(container.textContent).not.toMatch(/xmtp/i);
        await act(async () => { fireEvent.click(screen.getByTestId("send-commitment-sealed")); });
        expect(container.textContent).not.toMatch(/xmtp/i);
        await act(async () => { relay.resolve(`0x${"33".repeat(32)}`); });
        expect(container.textContent).not.toMatch(/xmtp/i);
    });
});

describe("CommitmentSharePanel — the counterparty's sealing key", () => {
    it("with a key published: the copied text and the QR code carry the sealed order, holding none of the agreement's text", async () => {
        const writeText = clipboard();
        await renderSealed();
        expect(screen.getByTestId("commitment-sealing-sealed").textContent).toBe(
            "The order is sealed to 0x3c44…93bc's published key. Whoever carries it, or holds the copied text, reads none of its terms.",
        );
        await act(async () => { fireEvent.click(screen.getByTestId("copy-commitment-link")); });
        expect(writeText).toHaveBeenCalledTimes(1);
        const copied = writeText.mock.calls[0]![0];
        expect(sealedMessageFromText(copied)).not.toBeNull();
        expect(copied).not.toContain("AGREEMENT-TEXT-MARKER");
        expect(copied).not.toContain(SELLER.slice(2));
        // Whatever the QR code encoded is the same sealed text, never the order.
        for (const text of encoded) expect(text).not.toContain("AGREEMENT-TEXT-MARKER");
    });

    it("with no key published: the order is not sent, the seller must publish its key first, nothing can be sent or copied, and a retry reads again", async () => {
        profile = "no-key";
        renderPanel();
        const absent = await screen.findByTestId("commitment-sealing-absent");
        expect(absent.textContent).toContain("This order is not sent: 0x3c44…93bc must publish its sealing key in its member profile first.");
        expect(screen.getByTestId("send-commitment-sealed")).toBeDisabled();
        expect(screen.getByTestId("copy-commitment-link")).toBeDisabled();
        expect(screen.queryByRole("checkbox")).toBeNull();
        expect(encoded).toEqual([]);
        expect(shareCalls).toHaveLength(0);
        profile = "with-key";
        fireEvent.click(screen.getByTestId("commitment-sealing-retry"));
        await screen.findByTestId("commitment-sealing-sealed");
        await waitFor(() => expect(screen.getByTestId("send-commitment-sealed")).toBeEnabled());
    });

    it("a failed read of the profile is never no key: nothing sent or copied, and a retry reads again", async () => {
        profile = "failed";
        renderPanel();
        const failed = await screen.findByTestId("commitment-sealing-failed");
        expect(failed.textContent).toContain("0x3c44…93bc's member profile could not be read");
        expect(screen.getByTestId("send-commitment-sealed")).toBeDisabled();
        expect(screen.getByTestId("copy-commitment-link")).toBeDisabled();
        profile = "with-key";
        fireEvent.click(screen.getByTestId("commitment-sealing-retry"));
        await screen.findByTestId("commitment-sealing-sealed");
    });
});
