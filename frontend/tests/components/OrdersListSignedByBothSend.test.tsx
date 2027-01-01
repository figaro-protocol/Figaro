/**
 * /orders — a kept copy of an order signed by both, and not yet on the
 * chain, offers "Send to the chain". `FigaroCore.commit` recovers both
 * signatures and asks nothing of the sender, so the party whose tab keeps the
 * copy may finish the commit itself, through the one commit path
 * (`commitOrder`).
 *
 * The joins under test: the tab's store (`keepSentOrder`) → the list's
 * signed-by-both row → the path read from the buyer's real signature under
 * the Core's domain (`usePayloadPath`) → the deadline against the chain's
 * latest block (`useBlock`, never the device clock) → the act, which hands
 * `commitOrder` the same payload, no relay on the direct path, and the
 * connected party's own bond approval → the refusal's text back on the row →
 * the copy forgotten once the chain read returns the commit.
 *
 * The stand-ins: the chain's order history, the latest block, the commit
 * flow (its own tests hold the broadcast) and the approval hook, which keeps
 * the owner the row handed it.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CHAIN_ID, CORE } from "../support/parties";
import { signCommitment } from "../support/signedOrder";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { privateKeyToAccount } from "viem/accounts";
import { computeOrderHash, type Commitment } from "@figaro-protocol/sdk";
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";
import { contractRevertMessage } from "@/lib/shared/errors";

const BUYER = privateKeyToAccount(ANVIL_KEYS[2]);
const SELLER = privateKeyToAccount(ANVIL_KEYS[1]);
const DEADLINE = 2_000_000_000n;

const m = vi.hoisted(() => ({
    address: "" as string,
    /** The latest block the chain answers; null while the read fails. */
    block: { timestamp: 1_000_000_000n } as { timestamp: bigint } | null,
    commitOrder: (async () => "0x01") as (payload: unknown, opts: unknown) => Promise<unknown>,
    calls: [] as Array<{ payload: unknown; opts: { beforeBroadcast?: () => Promise<void>; relay?: unknown } }>,
    approvalOwners: [] as Array<string | undefined>,
    /** The order relayed back to the connected wallet to submit, if any. */
    ready: null as unknown,
}));

vi.mock("wagmi", async () => (await import("../support/ordersListQuiet")).ordersListWagmiMock({ address: () => m.address }, {
    ...(await import("../support/chainTimeMock")).chainTimeMock(() => m.block),
}));
// Nothing is pending but the order a test hands the channel for submission,
// which stays pending while the chain read says it is not committed.
vi.mock("@/lib/checkout/orderPendingSellerSignature", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/checkout/orderPendingSellerSignature")>();
    const quiet = (await import("../support/ordersListQuiet")).nothingPendingMock(actual);
    return {
        ...quiet,
        usePendingSellerSignature: (awaits: unknown) => {
            const { isUncommitted } = actual.useIsUncommitted();
            const pending = awaits === actual.awaitsMyBroadcast && m.ready && isUncommitted(m.ready as CommitmentPayload) ? [m.ready] : [];
            return { pending, dismiss: () => { m.ready = null; } };
        },
    };
});
vi.mock("@/lib/checkout/orderCommitmentFlow", async () => (await import("../support/commitmentFlowMock")).idleCommitmentFlowMock({
    commitOrder: (payload: unknown, opts: { beforeBroadcast?: () => Promise<void>; relay?: unknown }) => {
        m.calls.push({ payload, opts });
        return m.commitOrder(payload, opts);
    },
}));
vi.mock("@/lib/core/useTokenApproval", async () => (await import("../support/tokenApprovalMock")).tokenApprovalMock(
    (args) => { m.approvalOwners.push(args.owner); },
    () => ({ approveCall: () => null }),
));
vi.mock("@/lib/data/runtimeServicesContext", () => ({ useRuntimeServices: () => ({ handoffMessaging: {}, evidenceTransport: {} }) }));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { core: CORE }));

import { notedOrder, ordersChain, sentCopiesOf } from "../support/ordersListPage";
import { OrdersList } from "@/app/(app)/orders/_components/OrdersList";
import { SIGNED_SENT_STORAGE_KEY, keepSentOrder } from "@/lib/checkout/signedUnsentOrders";
import { ANVIL_KEYS } from "../anvilAccounts";
import { DEADLINE_PASSED_TEXT } from "@/lib/checkout/commitDeadline";

const orderHashOf = (p: CommitmentPayload) => computeOrderHash(p.commitment, CHAIN_ID, CORE);
const sentCopies = () => sentCopiesOf(BUYER.address);

const { agreement: AGREEMENT, commitment: COMMITMENT } = notedOrder(BUYER.address, SELLER.address, 43n);

let payload: CommitmentPayload;
beforeAll(async () => {
    payload = {
        commitment: COMMITMENT, agreement: AGREEMENT,
        buyerSig: await signCommitment(BUYER, COMMITMENT, CORE), sellerSig: await signCommitment(SELLER, COMMITMENT, CORE),
    };
});

beforeEach(() => {
    cleanup();
    sessionStorage.removeItem(SIGNED_SENT_STORAGE_KEY);
    m.address = BUYER.address;
    ordersChain.committed = [];
    m.block = { timestamp: 1_000_000_000n };
    m.commitOrder = async () => "0x01";
    m.calls = [];
    m.approvalOwners = [];
    m.ready = null;
});

const sendButton = () => screen.queryByTestId("btn-send-signed-both") as HTMLButtonElement | null;

describe("/orders — an order signed by both, sent to the chain from its row", () => {
    it("is offered before the deadline, says the wallet signs nothing new, and hands commitOrder the same payload with the party's own approval", async () => {
        keepSentOrder({ address: BUYER.address, chainId: CHAIN_ID, payload });
        render(<OrdersList />);
        await screen.findByTestId("order-signed-both-row");
        await waitFor(() => expect(sendButton()?.disabled).toBe(false), { timeout: 5000 });
        expect(screen.getByTestId("order-signed-both-send-note").textContent).toMatch(/Your wallet signs nothing new: it sends the order you both signed to the chain/);
        expect(screen.getByTestId("order-signed-both-dismiss-note").textContent).toMatch(/revokes no signature/);
        // The approval reads the connected party's own allowance.
        expect(m.approvalOwners.at(-1)).toBe(BUYER.address);

        fireEvent.click(sendButton()!);
        await waitFor(() => expect(m.calls).toHaveLength(1));
        const [{ payload: sentPayload, opts }] = m.calls;
        expect(sentPayload).toEqual(payload);
        expect(opts.relay).toBeNull();
        await expect(opts.beforeBroadcast!()).resolves.toBeUndefined();
        await screen.findByTestId("order-signed-both-sent");
        // Sent, not yet read on the chain: the copy stays.
        expect(Object.keys(sentCopies())).toHaveLength(1);
    });

    it("is not offered past the deadline by the chain's time, and the row says it can no longer be sent", async () => {
        m.block = { timestamp: DEADLINE + 1n };
        keepSentOrder({ address: BUYER.address, chainId: CHAIN_ID, payload });
        render(<OrdersList />);
        const expired = await screen.findByTestId("order-signed-both-expired");
        expect(expired.textContent).toBe(DEADLINE_PASSED_TEXT);
        expect(sendButton()).toBeNull();
    });

    it("is not offered while the chain's time cannot be read", async () => {
        m.block = null;
        keepSentOrder({ address: BUYER.address, chainId: CHAIN_ID, payload });
        render(<OrdersList />);
        await screen.findByTestId("order-signed-both-time-unread");
        expect(sendButton()).toBeNull();
    });

    it("shows the Core's refusal as the revert table's text", async () => {
        const refusal = contractRevertMessage("RunningTotalMismatch")!;
        m.commitOrder = async () => { throw new Error(refusal); };
        keepSentOrder({ address: BUYER.address, chainId: CHAIN_ID, payload });
        render(<OrdersList />);
        await waitFor(() => expect(sendButton()?.disabled).toBe(false), { timeout: 5000 });
        fireEvent.click(sendButton()!);
        const error = await screen.findByTestId("order-signed-both-error");
        expect(error.textContent).toBe(refusal);
        expect(refusal).toMatch(/running total/);
        expect(screen.queryByTestId("order-signed-both-sent")).toBeNull();
    });

    it("goes, with its copy, once the chain read returns the commit", async () => {
        const id = keepSentOrder({ address: BUYER.address, chainId: CHAIN_ID, payload });
        const first = render(<OrdersList />);
        await waitFor(() => expect(sendButton()?.disabled).toBe(false), { timeout: 5000 });
        fireEvent.click(sendButton()!);
        await screen.findByTestId("order-signed-both-sent");
        first.unmount();

        ordersChain.committed = [id];
        render(<OrdersList />);
        await waitFor(() => expect(sentCopies()).toEqual({}));
        expect(screen.queryByTestId("order-signed-both-row")).toBeNull();
        expect(screen.queryByTestId("order-signed-both-send-note")).toBeNull();
    });
});

describe("/orders — an order handed to a relay from its Your turn card", () => {
    it("keeps the card, which says the relay holds the order, until the chain read returns the commit", async () => {
        m.address = SELLER.address;
        m.ready = payload;
        m.commitOrder = async () => ({ orderId: "held by the relay" });
        const first = render(<OrdersList />);
        const button = await screen.findByTestId("btn-submit-ready-order") as HTMLButtonElement;
        await waitFor(() => expect(button.disabled).toBe(false), { timeout: 5000 });
        fireEvent.click(button);
        const note = await screen.findByTestId("orders-relayed");
        expect(note.textContent).toMatch(/The relay holds the order\. It is not on the chain until a batch carries it/);
        expect(screen.getByTestId("order-ready-to-submit-card")).toBeTruthy();
        expect(screen.queryByTestId("btn-submit-ready-order")).toBeNull();

        // Leaving the page and coming back does not offer the act again.
        first.unmount();
        const second = render(<OrdersList />);
        await screen.findByTestId("orders-relayed");
        expect(screen.queryByTestId("btn-submit-ready-order")).toBeNull();
        second.unmount();

        // Once the chain read returns the commit, the card is gone. The tab's
        // copy of the same order is forgotten by that read, which says it has
        // answered.
        keepSentOrder({ address: SELLER.address, chainId: CHAIN_ID, payload });
        ordersChain.committed = [orderHashOf(payload)];
        render(<OrdersList />);
        await waitFor(() => expect(sentCopiesOf(SELLER.address)).toEqual({}));
        expect(screen.queryByTestId("order-ready-to-submit-card")).toBeNull();
        expect(screen.queryByTestId("orders-relayed")).toBeNull();
    });
});
