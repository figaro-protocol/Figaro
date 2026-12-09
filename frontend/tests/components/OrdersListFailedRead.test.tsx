/**
 * /orders, its page file rendering OrdersList — a failed order read renders
 * no rows and no empty state, only the one line that says the network could
 * not be read: a seller is never told "You haven't placed or received any
 * orders yet" when the chain was not read. A read in flight shows the loading
 * line and nothing that stands for an order.
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const ADDRESS = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as const;
// One client object across renders, as wagmi returns: the readers key their effects on it.
const mocks = vi.hoisted(() => ({
    coreEvents: vi.fn(),
    client: { chain: { id: 31337 } },
    uncommittedKnown: true,
    /** The browser holds one wallet, at `window.ethereum`: the connect control shows. */
    wallets: [{ uid: "u-1", id: "injected", name: "Injected", type: "injected", getProvider: async () => ({}) }],
    /** Whether a wallet is connected. */
    connected: true,
    /** The address `?wallet=` names, when the page is read with no wallet. */
    walletParam: undefined as string | undefined,
}));
// The tab's signed, not-yet-sent orders, and its forget.
const unsent = vi.hoisted(() => ({
    entries: [] as unknown[],
    forget: vi.fn(),
    /** A channel that accepts a Send, when a case sets one; the links-only floor otherwise. */
    accepting: null as null | ((message: { recipientAddress: string; orderId: string; payload: string }) => Promise<void>),
}));

vi.mock("wagmi", () => ({
    useAccount: () => (mocks.connected ? { address: ADDRESS, isConnected: true } : { address: undefined, isConnected: false }),
    useChainId: () => 31337,
    usePublicClient: () => mocks.client,
    useWalletClient: () => ({ data: undefined }),
    // The token's decimals, which a row reads: unanswered here.
    useReadContract: () => ({ data: undefined, isLoading: false }),
    useWatchContractEvent: () => undefined,
    useDisconnect: () => ({ disconnect: () => undefined }),
    useConnectors: () => mocks.wallets,
    useConnect: () => ({ connect: () => undefined }),
}));
vi.mock("@/hooks/useConnectInjected", () => ({ useConnectInjected: () => () => undefined }));
vi.mock("@/lib/core/indexer", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/core/indexer")>()),
    getCoreEvents: (...a: unknown[]) => mocks.coreEvents(...a),
}));
vi.mock("@/lib/core/useWatchOrderEvents", () => ({ useWatchOrderEvents: () => ({ status: "pending" }) }));
vi.mock("@/lib/shared/useMounted", () => ({ useMounted: () => true }));
vi.mock("@/lib/shared/viewedWallet", () => ({ useViewedWallet: (a: string | undefined) => a ?? mocks.walletParam }));
vi.mock("@/lib/registries/useMemberListings", () => ({ useMemberListings: () => ({ read: { status: "absent" } }) }));
vi.mock("@/lib/checkout/orderPendingSellerSignature", () => ({
    usePendingSellerSignature: () => ({ pending: [], dismiss: () => undefined }),
    awaitsMyCounterSign: () => false,
    awaitsCounterpartySignature: () => false,
    awaitsMyBroadcast: () => false,
    useIsUncommitted: () => ({ isUncommitted: () => true, known: mocks.uncommittedKnown }),
}));
vi.mock("@/lib/checkout/orderCommitmentFlow", () => ({
    useOrderCommitmentFlow: () => ({ acceptOrder: vi.fn(), commitOrder: vi.fn(), error: null, reset: vi.fn(), step: "idle" }),
}));
vi.mock("@/lib/checkout/signedUnsentOrders", () => ({
    useSignedUnsentOrders: () => unsent.entries,
    forgetSignedUnsent: (...a: unknown[]) => unsent.forget(...a),
}));
// The channel behind a Send is the links-only floor; the agreement's public
// pin is not this test's subject.
vi.mock("@/lib/data/runtimeServicesContext", async () => {
    const { createNullChannel } = await import("@/lib/data/handoff/nullChannel");
    const floor = createNullChannel();
    return {
        useRuntimeServices: () => ({
            handoffMessaging: { sendCommitmentPayload: ({ recipientAddress, orderId, payload }: { recipientAddress: string; orderId: string; payload: string }) => (unsent.accepting ? unsent.accepting({ recipientAddress, orderId, payload }) : floor.sendCommitmentPayload({ recipientAddress, orderId, payload })) },
            evidenceTransport: {},
        }),
    };
});
// The order hash a Send keys the order by needs a core domain.
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { core: "0x00000000000000000000000000000000000000c0" }));
vi.mock("@/lib/data/agreementPublish", () => ({
    publishAgreement: async () => undefined,
}));
vi.mock("@/lib/shared/e2e", () => ({ isE2EMockSession: () => false }));

import OrdersListPage from "@/app/(app)/orders/page";
import { CONNECT_PROMPT } from "../lib/__fixtures__/noWallet";

const NO_EVENTS = { orderCommitted: [], orderResolved: [], processResolved: [] };
/** What `getCoreEvents` answers: the events, their raw rows, and the same history split by path. */
const history = (events: unknown) => ({ events, committedLogs: [], byPath: [{ path: "direct", events }] });

describe("OrdersList — a failed order read says so and shows no order", () => {
    it("the order scan fails: the one line, no row, and no 'You haven't placed or received any orders yet'", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        mocks.coreEvents.mockRejectedValue(new Error("fetch failed: RPC unreachable"));
        render(<OrdersListPage />);
        await waitFor(() => expect(mocks.coreEvents).toHaveBeenCalled());
        // The read has settled once its failure line stands; the absences are read after it.
        expect((await screen.findByTestId("orders-read-failed")).textContent)
            .toBe("The network could not be read for the orders of this address, so nothing is shown here.");
        expect(screen.queryByTestId("orders-empty")).toBeNull();
        expect(document.body.textContent).not.toMatch(/haven.t placed or received any orders/);
        expect(screen.queryByTestId("orders-active-empty")).toBeNull();
        expect(screen.queryByTestId("orders-active")).toBeNull();
        expect(screen.queryByTestId("orders-loading")).toBeNull();
    });

    it("the pending predicate's own read failed: the orders answered, the pending state did not, so no empty state either", async () => {
        mocks.uncommittedKnown = false;
        try {
            mocks.coreEvents.mockResolvedValue(history(NO_EVENTS));
            render(<OrdersListPage />);
            // The orders answered empty, so the list is settled; the pending state did not answer,
            // so the page shows its in-progress section and never the plain empty state.
            expect(await screen.findByTestId("orders-active-empty")).toBeInTheDocument();
            expect(screen.queryByTestId("orders-empty")).toBeNull();
            expect(document.body.textContent).not.toMatch(/haven.t placed or received any orders/);
        } finally {
            mocks.uncommittedKnown = true;
        }
    });

    it("the order scan in flight: the loading line, and no row, no empty state and no failure line", async () => {
        mocks.coreEvents.mockReturnValue(new Promise(() => undefined));
        render(<OrdersListPage />);
        await waitFor(() => expect(mocks.coreEvents).toHaveBeenCalled());
        expect(await screen.findByTestId("orders-loading")).toBeInTheDocument();
        expect(screen.queryByTestId("orders-read-failed")).toBeNull();
        expect(screen.queryByTestId("orders-empty")).toBeNull();
        expect(screen.queryByTestId("orders-active")).toBeNull();
    });

    it("a wallet with no orders the chain returned does get the plain empty state", async () => {
        mocks.coreEvents.mockResolvedValue(history(NO_EVENTS));
        render(<OrdersListPage />);
        expect(await screen.findByTestId("orders-empty")).toBeInTheDocument();
    });
});

describe("/orders?wallet= — no wallet, read present", () => {
    it("no wallet, read present: the named wallet's orders show, and no prompt to connect stands in for them", async () => {
        const PROCESS = `0x${"5e".repeat(32)}` as const;
        mocks.connected = false;
        mocks.walletParam = ADDRESS;
        try {
            mocks.coreEvents.mockResolvedValue(history({
                    orderCommitted: [{
                        orderHash: `0x${"0d".repeat(32)}`, processId: PROCESS, buyer: ADDRESS,
                        seller: "0x00000000000000000000000000000000000000a1", token: "0x00000000000000000000000000000000000000c1",
                        payment: 7n, runningTotal: 7n, checkoutHash: `0x${"cd".repeat(32)}`, salt: 1n, commitDeadline: 2_000_000_000n,
                        blockNumber: 4, transactionHash: null,
                    }],
                    orderResolved: [],
                    processResolved: [],
                }));
            const { container } = render(<OrdersListPage />);
            await screen.findByTestId(`order-row-${PROCESS}`);
            expect(screen.queryByTestId("wallet-gate")).toBeNull();
            expect(container.textContent).not.toMatch(CONNECT_PROMPT);
        } finally {
            mocks.connected = true;
            mocks.walletParam = undefined;
        }
    });
});

describe("/orders — Send of a signed order the channel refuses", () => {
    it("keeps the tab's copy and shows the refusal, never as sent", async () => {
        const orderId = `0x${"0e".repeat(32)}`;
        unsent.entries = [{
            orderId,
            payload: {
                commitment: {
                    processId: `0x${"00".repeat(32)}`, buyer: ADDRESS, seller: "0x00000000000000000000000000000000000000a1",
                    token: "0x00000000000000000000000000000000000000c1", payment: 7n, runningTotal: 7n,
                    checkoutHash: `0x${"cd".repeat(32)}`, salt: 1n, commitDeadline: 2_000_000_000n,
                },
                agreement: { clauses: [] },
                buyerSig: "0xabcdef",
            },
        }];
        unsent.forget.mockClear();
        mocks.coreEvents.mockResolvedValue(history(NO_EVENTS));
        try {
            render(<OrdersListPage />);
            fireEvent.click(await screen.findByTestId("btn-send-unsent"));
            expect((await screen.findByTestId("order-unsent-error")).textContent).toBe(
                "No push channel is open for this wallet (it has no XMTP inbox, or the wallet has not been asked to sign yet), so nothing was sent.",
            );
            expect(unsent.forget).not.toHaveBeenCalled();
            expect(screen.getByTestId("order-unsent-row")).toBeInTheDocument();
        } finally {
            unsent.entries = [];
        }
    });
});

describe("/orders — no wallet and no ?wallet=", () => {
    it("one line says the list is one address's orders and none is named, with the connect control beside it; no gate, no read", async () => {
        mocks.connected = false;
        mocks.walletParam = undefined;
        mocks.coreEvents.mockClear();
        try {
            const { container } = render(<OrdersListPage />);
            const line = screen.getByTestId("orders-no-address");
            expect(line.textContent).toMatch(/These are the orders of one address, and this page names none: connect a wallet, or add \?wallet=0x… to the address\./);
            expect(line.querySelector('[data-testid="connect-wallet"]')).not.toBeNull();
            expect(screen.queryByTestId("wallet-gate")).toBeNull();
            expect(container.textContent).not.toMatch(/There is no account to create/);
            await new Promise((r) => setTimeout(r, 30));
            expect(mocks.coreEvents).not.toHaveBeenCalled();
            expect(screen.queryByTestId("orders-empty")).toBeNull();
        } finally {
            mocks.connected = true;
        }
    });
});

describe("/orders — Send of a signed order the channel accepts", () => {
    it("hands the channel the order for its seller, then forgets the tab's copy of that same order", async () => {
        const SELLER = "0x00000000000000000000000000000000000000a1";
        const commitment = {
            processId: `0x${"00".repeat(32)}`, buyer: ADDRESS, seller: SELLER,
            token: "0x00000000000000000000000000000000000000c1", payment: 7n, runningTotal: 7n,
            checkoutHash: `0x${"cd".repeat(32)}`, salt: 1n, commitDeadline: 2_000_000_000n,
        };
        unsent.entries = [{ orderId: `0x${"0e".repeat(32)}`, payload: { commitment, agreement: { clauses: [] }, buyerSig: "0xabcdef" } }];
        unsent.forget.mockClear();
        const sent: Array<{ recipientAddress: string; orderId: string; payload: string }> = [];
        unsent.accepting = async (message) => { sent.push(message); };
        mocks.coreEvents.mockResolvedValue(history(NO_EVENTS));
        try {
            render(<OrdersListPage />);
            fireEvent.click(await screen.findByTestId("btn-send-unsent"));
            await waitFor(() => expect(unsent.forget).toHaveBeenCalledTimes(1));
            expect(sent).toHaveLength(1);
            expect(sent[0]!.recipientAddress).toBe(SELLER);
            // The channel carries the commitment the buyer signed, with its signature.
            expect(sent[0]!.payload).toContain(commitment.checkoutHash);
            expect(sent[0]!.payload).toContain("0xabcdef");
            // The copy the tab forgets is the order the channel was handed, for this wallet on this chain.
            expect(unsent.forget.mock.calls[0]).toEqual([{ address: ADDRESS, chainId: 31337, orderId: sent[0]!.orderId }]);
            expect(screen.queryByTestId("order-unsent-error")).toBeNull();
        } finally {
            unsent.entries = [];
            unsent.accepting = null;
        }
    });
});
