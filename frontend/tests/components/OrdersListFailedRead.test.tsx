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
// The tab's signed, not-yet-sent orders, and the move of a sent one to the
// tab's sent copies.
const unsent = vi.hoisted(() => ({
    entries: [] as unknown[],
    kept: vi.fn(),
    /** Whether the channel refuses a Send, as the links-only floor does. */
    refusing: false,
    /** The sealed orders the channel was handed. */
    sealed: [] as Array<{ recipientAddress: string; message: unknown }>,
    /** What the seller's member profile read answers: no profile (so no
     *  sealing key), a profile publishing `sealingKey`, or a failure. */
    profile: "absent" as "absent" | "with-key" | "failed",
    sealingKey: "",
}));
// The seller's member profile, read for its sealing key before a Send.
vi.mock("@/lib/registries/membersRegistryIndexer", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/membersRegistryIndexer")>()),
    getMemberMetadataURI: async () => {
        if (unsent.profile === "failed") throw new Error("the node did not answer");
        return unsent.profile === "with-key" ? "ipfs://bafyprofile" : null;
    },
}));
vi.mock("@/lib/registries/profileFetcher", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/profileFetcher")>()),
    fetchMemberProfile: async () => ({
        name: "Seller",
        handoffSealingKey: await (await import("../support/signedSealingKey")).signedKeyFor("0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC", unsent.sealingKey),
    }),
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
    useCommitmentPayloadInbox: () => ({ entries: [], status: "listening", error: null, unopenedSealed: [] }),
}));
vi.mock("@/lib/checkout/orderCommitmentFlow", () => ({
    useOrderCommitmentFlow: () => ({ acceptOrder: vi.fn(), commitOrder: vi.fn(), error: null, reset: vi.fn(), step: "idle" }),
}));
vi.mock("@/lib/checkout/signedUnsentOrders", () => ({
    useSignedUnsentOrders: () => unsent.entries,
    forgetSignedUnsent: vi.fn(),
    useSentOrders: () => [],
    keepSentOrder: (...a: unknown[]) => unsent.kept(...a),
    forgetSentOrder: vi.fn(),
}));
// The channel behind a Send records each sealed order, or refuses it as the
// links-only floor does; it has no other send. The agreement's public pin is
// not this test's subject.
vi.mock("@/lib/data/runtimeServicesContext", async () => {
    const { createNullChannel } = await import("@/lib/data/handoff/nullChannel");
    const floor = createNullChannel();
    return {
        useRuntimeServices: () => ({
            handoffMessaging: {
                sendSealedOrder: async ({ recipientAddress, message }: { recipientAddress: string; message: unknown }) => {
                    if (unsent.refusing) return floor.sendSealedOrder({ recipientAddress, message: message as never });
                    unsent.sealed.push({ recipientAddress, message });
                },
            },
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
import { OrdersList } from "@/app/(app)/orders/_components/OrdersList";
import { generateOrderKeypair } from "@figaro-protocol/sdk/handoff";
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
                        seller: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC", token: "0x00000000000000000000000000000000000000c1",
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
                    processId: `0x${"00".repeat(32)}`, buyer: ADDRESS, seller: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
                    token: "0x00000000000000000000000000000000000000c1", payment: 7n, runningTotal: 7n,
                    checkoutHash: `0x${"cd".repeat(32)}`, salt: 1n, commitDeadline: 2_000_000_000n,
                },
                agreement: { clauses: [] },
                buyerSig: "0xabcdef",
            },
        }];
        unsent.kept.mockClear();
        unsent.profile = "with-key";
        unsent.sealingKey = generateOrderKeypair().publicKeyHex;
        unsent.refusing = true;
        mocks.coreEvents.mockResolvedValue(history(NO_EVENTS));
        try {
            render(<OrdersListPage />);
            // The seller publishes a sealing key: the order goes sealed to the floor, which refuses.
            fireEvent.click(await screen.findByTestId("btn-send-unsent"));
            // The send reads the seller's profile and checks its key's signature first.
            expect((await screen.findByTestId("order-unsent-error", {}, { timeout: 10000 })).textContent).toBe(
                "No push channel is open between this wallet and the counterparty (no transport this site carries serves both, or the wallet has not been asked to sign yet), so nothing was sent.",
            );
            expect(unsent.kept).not.toHaveBeenCalled();
            expect(screen.getByTestId("order-unsent-row")).toBeInTheDocument();
        } finally {
            unsent.entries = [];
            unsent.profile = "absent";
            unsent.refusing = false;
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

describe("/orders — Send of a signed order to a seller that publishes no sealing key", () => {
    it("sends nothing, keeps the tab's copy, says the seller must publish its key first, and offers no other way to send", async () => {
        const SELLER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
        const commitment = {
            processId: `0x${"00".repeat(32)}`, buyer: ADDRESS, seller: SELLER,
            token: "0x00000000000000000000000000000000000000c1", payment: 7n, runningTotal: 7n,
            checkoutHash: `0x${"cd".repeat(32)}`, salt: 1n, commitDeadline: 2_000_000_000n,
        };
        unsent.entries = [{ orderId: `0x${"0e".repeat(32)}`, payload: { commitment, agreement: { clauses: [] }, buyerSig: "0xabcdef" } }];
        unsent.kept.mockClear();
        unsent.sealed = [];
        unsent.profile = "absent";
        mocks.coreEvents.mockResolvedValue(history(NO_EVENTS));
        try {
            render(<OrdersListPage />);
            fireEvent.click(await screen.findByTestId("btn-send-unsent"));
            expect((await screen.findByTestId("order-unsent-no-key")).textContent).toContain("must publish its sealing key in its member profile first.");
            expect(unsent.sealed).toHaveLength(0);
            expect(unsent.kept).not.toHaveBeenCalled();
            expect(screen.getByTestId("order-unsent-row")).toBeInTheDocument();
        } finally {
            unsent.entries = [];
        }
    });
});

describe("/orders — Send of a signed order to a seller that publishes a sealing key", () => {
    const SELLER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
    const entry = () => ({
        orderId: `0x${"0e".repeat(32)}`,
        payload: {
            commitment: {
                processId: `0x${"00".repeat(32)}`, buyer: ADDRESS, seller: SELLER,
                token: "0x00000000000000000000000000000000000000c1", payment: 7n, runningTotal: 7n,
                checkoutHash: `0x${"cd".repeat(32)}`, salt: 1n, commitDeadline: 2_000_000_000n,
            },
            agreement: { clauses: [{ id: "figaro-delivery", fields: { note: "AGREEMENT-TEXT-MARKER" } }] },
            buyerSig: "0xabcdef",
        },
    });

    it("hands the channel the order sealed to that key, holding none of the agreement's text", async () => {
        unsent.entries = [entry()];
        unsent.kept.mockClear();
        unsent.sealed = [];
        unsent.profile = "with-key";
        unsent.sealingKey = generateOrderKeypair().publicKeyHex;
        mocks.coreEvents.mockResolvedValue({ events: { orderCommitted: [], orderResolved: [], processResolved: [] }, committedLogs: [] });
        try {
            render(<OrdersList />);
            fireEvent.click(await screen.findByTestId("btn-send-unsent"));
            await waitFor(() => expect(unsent.kept).toHaveBeenCalledTimes(1));
            expect(unsent.sealed).toHaveLength(1);
            expect(unsent.sealed[0]!.recipientAddress).toBe(SELLER);
            const wire = JSON.stringify(unsent.sealed[0]!.message);
            expect(wire).toContain("SEALED_COMMITMENT_PAYLOAD");
            expect(wire).not.toContain("AGREEMENT-TEXT-MARKER");
            expect(wire).not.toContain(`0x${"cd".repeat(32)}`);
        } finally {
            unsent.entries = [];
            unsent.profile = "absent";
        }
    });

    it("a failed read of the seller's profile sends nothing and says the read failed", async () => {
        unsent.entries = [entry()];
        unsent.kept.mockClear();
        unsent.sealed = [];
        unsent.profile = "failed";
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        mocks.coreEvents.mockResolvedValue({ events: { orderCommitted: [], orderResolved: [], processResolved: [] }, committedLogs: [] });
        try {
            render(<OrdersList />);
            fireEvent.click(await screen.findByTestId("btn-send-unsent"));
            await screen.findByTestId("order-unsent-key-read-failed");
            expect(unsent.sealed).toHaveLength(0);
            expect(unsent.kept).not.toHaveBeenCalled();
        } finally {
            unsent.entries = [];
            unsent.profile = "absent";
        }
    });
});
