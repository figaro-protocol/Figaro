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
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { privateKeyToAccount } from "viem/accounts";
import { COMMITMENT_TYPES, buildDomain, computeCheckoutHash, type Agreement, type Commitment } from "@figaro-protocol/sdk";
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";
import { contractRevertMessage } from "@/lib/shared/errors";

const BUYER = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
const SELLER = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const CORE = "0x00000000000000000000000000000000000000c0" as const;
const CHAIN_ID = 31337;
const DEADLINE = 2_000_000_000n;

const m = vi.hoisted(() => ({
    address: "" as string,
    committed: [] as string[],
    /** The latest block the chain answers; null while the read fails. */
    block: { timestamp: 1_000_000_000n } as { timestamp: bigint } | null,
    commitOrder: (async () => "0x01") as (payload: unknown, opts: unknown) => Promise<unknown>,
    calls: [] as Array<{ payload: unknown; opts: { beforeBroadcast?: () => Promise<void>; relay?: unknown } }>,
    approvalOwners: [] as Array<string | undefined>,
}));

vi.mock("wagmi", () => ({
    useAccount: () => ({ address: m.address, isConnected: true }),
    useChainId: () => 31337,
    usePublicClient: () => ({ chain: { id: 31337 } }),
    useWalletClient: () => ({ data: undefined }),
    useReadContract: () => ({ data: undefined, isLoading: false }),
    useWatchContractEvent: () => undefined,
    useDisconnect: () => ({ disconnect: () => undefined }),
    useBlock: () => (m.block ? { data: m.block, isError: false } : { data: undefined, isError: true }),
}));
vi.mock("@/hooks/useConnectInjected", () => ({ useConnectInjected: () => () => undefined }));
vi.mock("@/lib/core/indexer", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/core/indexer")>()),
    getCoreEvents: async () => {
        const events = { orderCommitted: m.committed.map((orderHash) => ({ orderHash })), orderResolved: [], processResolved: [] };
        return { events, committedLogs: [], byPath: [{ path: "direct", events }] };
    },
}));
vi.mock("@/lib/core/useWatchOrderEvents", () => ({ useWatchOrderEvents: () => ({ status: "pending" }) }));
vi.mock("@/lib/shared/useMounted", () => ({ useMounted: () => true }));
vi.mock("@/lib/shared/viewedWallet", () => ({ useViewedWallet: (a: string | undefined) => a }));
vi.mock("@/lib/registries/useMemberListings", () => ({ useMemberListings: () => ({ read: { status: "absent" } }) }));
vi.mock("@/lib/checkout/orderPendingSellerSignature", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/checkout/orderPendingSellerSignature")>()),
    usePendingSellerSignature: () => ({ pending: [], dismiss: () => undefined }),
    useCommitmentPayloadInbox: () => ({ entries: [], status: "listening", error: null, unopenedSealed: [] }),
}));
vi.mock("@/lib/checkout/orderCommitmentFlow", () => ({
    useOrderCommitmentFlow: () => ({
        acceptOrder: vi.fn(),
        commitOrder: (payload: unknown, opts: { beforeBroadcast?: () => Promise<void>; relay?: unknown }) => {
            m.calls.push({ payload, opts });
            return m.commitOrder(payload, opts);
        },
        error: null,
        reset: () => undefined,
        step: "idle",
    }),
    commitBroadcastCall: () => null,
}));
vi.mock("@/lib/core/useTokenApproval", () => ({
    default: (args: { owner?: string }) => (m.approvalOwners.push(args.owner), {
        needsApproval: () => false,
        approve: vi.fn(),
        approveCall: () => null,
        isApprovePending: false,
        isApproveConfirming: false,
        isApproveSuccess: false,
        isApproveError: false,
    }),
}));
vi.mock("@/lib/data/runtimeServicesContext", () => ({ useRuntimeServices: () => ({ handoffMessaging: {}, evidenceTransport: {} }) }));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { core: "0x00000000000000000000000000000000000000c0" }));
vi.mock("@/lib/shared/e2e", () => ({ isE2EMockSession: () => false }));

import { OrdersList } from "@/app/(app)/orders/_components/OrdersList";
import { SIGNED_SENT_STORAGE_KEY, keepSentOrder } from "@/lib/checkout/signedUnsentOrders";

const sentCopies = (): Record<string, string> =>
    (JSON.parse(sessionStorage.getItem(SIGNED_SENT_STORAGE_KEY) ?? "{}") as Record<string, Record<string, string>>)[`${CHAIN_ID}:${BUYER.address.toLowerCase()}`] ?? {};

const AGREEMENT: Agreement = {
    version: "a1",
    buyer: BUYER.address,
    seller: SELLER.address,
    clauses: [{ clause: `0x${"0a".repeat(32)}`, data: { note: "deliver by noon" } }],
};
const COMMITMENT: Commitment = {
    processId: `0x${"00".repeat(32)}`,
    buyer: BUYER.address,
    seller: SELLER.address,
    token: "0x00000000000000000000000000000000000000c1",
    payment: 7n,
    runningTotal: 7n,
    checkoutHash: computeCheckoutHash(AGREEMENT),
    salt: 43n,
    commitDeadline: DEADLINE,
};

let payload: CommitmentPayload;
beforeAll(async () => {
    const sign = (account: typeof BUYER) => account.signTypedData({
        domain: buildDomain(CHAIN_ID, CORE), types: COMMITMENT_TYPES, primaryType: "Commitment", message: COMMITMENT,
    });
    payload = { commitment: COMMITMENT, agreement: AGREEMENT, buyerSig: await sign(BUYER), sellerSig: await sign(SELLER) };
});

beforeEach(() => {
    cleanup();
    sessionStorage.removeItem(SIGNED_SENT_STORAGE_KEY);
    m.address = BUYER.address;
    m.committed = [];
    m.block = { timestamp: 1_000_000_000n };
    m.commitOrder = async () => "0x01";
    m.calls = [];
    m.approvalOwners = [];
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
        expect(expired.textContent).toBe("Its deadline has passed on the chain, so this order can no longer be sent.");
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

        m.committed = [id];
        render(<OrdersList />);
        await waitFor(() => expect(sentCopies()).toEqual({}));
        expect(screen.queryByTestId("order-signed-both-row")).toBeNull();
        expect(screen.queryByTestId("order-signed-both-send-note")).toBeNull();
    });
});
