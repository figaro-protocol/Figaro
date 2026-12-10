/**
 * A signed order between SIGN and SEND, carried whole: the payload the buyer
 * signed is kept in the tab's store the way the checkout keeps it
 * (`rememberSignedUnsent`), /orders lists it from that store under "Signed,
 * not yet sent", and Send hands the channel that same payload sealed to its
 * seller's published sealing key, then moves the tab's copy to the sent
 * collection. The seller, opening it with its key, reads the order under the
 * same on-chain hash. The sealed order never comes back to the buyer, which
 * sees it as awaiting acceptance from its sent copy until it dismisses it,
 * the chain holds the order, or the seller's answer arrives. The
 * payload is real: an agreement, the commitment over its root, and the
 * buyer's EIP-712 signature under the Core's domain. Only the channel, the
 * chain's order history, the seller's profile read and the agreement's public
 * pin are stood in for.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { privateKeyToAccount } from "viem/accounts";
import { recoverTypedDataAddress } from "viem";
import {
    COMMITMENT_TYPES,
    buildDomain,
    computeCheckoutHash,
    computeOrderHash,
    type Agreement,
    type Commitment,
} from "@figaro-protocol/sdk";
import { deserializeCommitmentPayload, type CommitmentPayload } from "@figaro-protocol/sdk/agent";
import { generateOrderKeypair, openSealedOrder, type SealedCommitmentPayloadMessage } from "@figaro-protocol/sdk/handoff";

const BUYER = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
const SELLER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" as const;
const CORE = "0x00000000000000000000000000000000000000c0" as const;
const CHAIN_ID = 31337;

const m = vi.hoisted(() => ({
    address: "" as string,
    client: { chain: { id: 31337 } },
    sent: [] as Array<{ recipientAddress: string; message: SealedCommitmentPayloadMessage }>,
    sellerKey: "",
    committed: [] as string[],
    inbox: [] as Array<{ payload: unknown; json: string; orderId: string; witnessed: boolean }>,
}));
// The seller's member profile publishes its sealing key.
vi.mock("@/lib/registries/membersRegistryIndexer", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/membersRegistryIndexer")>()),
    getMemberMetadataURI: async () => "ipfs://bafyprofile",
}));
vi.mock("@/lib/registries/profileFetcher", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/profileFetcher")>()),
    fetchMemberProfile: async () => ({ name: "Seller", handoffSealingKey: await (await import("../support/signedSealingKey")).signedKeyFor("0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC", m.sellerKey) }),
}));

vi.mock("wagmi", () => ({
    useAccount: () => ({ address: m.address, isConnected: true }),
    useChainId: () => 31337,
    usePublicClient: () => m.client,
    useWalletClient: () => ({ data: undefined }),
    useReadContract: () => ({ data: undefined, isLoading: false }),
    useWatchContractEvent: () => undefined,
    useDisconnect: () => ({ disconnect: () => undefined }),
    // The row of an order signed by both reads the chain's latest block for
    // its deadline, and the bond allowance of the connected party.
    useBlock: () => ({ data: { timestamp: 1_000_000_000n }, isError: false }),
    useWriteContract: () => ({ writeContract: () => undefined, data: undefined, isPending: false, isError: false }),
    useWaitForTransactionReceipt: () => ({ data: undefined, isLoading: false, isSuccess: false, isError: false }),
}));
vi.mock("@/hooks/useConnectInjected", () => ({ useConnectInjected: () => () => undefined }));
// The chain holds no order yet: the signed one was never relayed.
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
// The pending predicates and the chain read are the real ones; the channel
// hands this wallet nothing back of what it sent, and the inbox holds what a
// test puts in it.
vi.mock("@/lib/checkout/orderPendingSellerSignature", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/checkout/orderPendingSellerSignature")>()),
    usePendingSellerSignature: () => ({ pending: [], dismiss: () => undefined }),
    useCommitmentPayloadInbox: () => ({ entries: m.inbox, status: "listening", error: null, unopenedSealed: [] }),
}));
vi.mock("@/lib/checkout/orderCommitmentFlow", () => ({
    useOrderCommitmentFlow: () => ({ acceptOrder: vi.fn(), commitOrder: vi.fn(), error: null, reset: vi.fn(), step: "idle" }),
    commitBroadcastCall: () => null,
}));
// The channel accepts and records what it is handed.
vi.mock("@/lib/data/runtimeServicesContext", () => ({
    useRuntimeServices: () => ({
        handoffMessaging: {
            sendSealedOrder: async ({ recipientAddress, message }: { recipientAddress: string; message: SealedCommitmentPayloadMessage }) => {
                m.sent.push({ recipientAddress, message });
            },
        },
        evidenceTransport: {},
    }),
}));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { core: "0x00000000000000000000000000000000000000c0" }));
vi.mock("@/lib/data/agreementPublish", () => ({ publishAgreement: async () => undefined }));
vi.mock("@/lib/shared/e2e", () => ({ isE2EMockSession: () => false }));

import { OrdersList } from "@/app/(app)/orders/_components/OrdersList";
import {
    SIGNED_SENT_STORAGE_KEY,
    SIGNED_UNSENT_STORAGE_KEY,
    keepSentOrder,
    rememberSignedUnsent,
} from "@/lib/checkout/signedUnsentOrders";

/** The tab's sent copies for the buyer on this chain, as stored. */
const sentCopies = (): Record<string, string> =>
    (JSON.parse(sessionStorage.getItem(SIGNED_SENT_STORAGE_KEY) ?? "{}") as Record<string, Record<string, string>>)[`${CHAIN_ID}:${BUYER.address.toLowerCase()}`] ?? {};

const AGREEMENT: Agreement = {
    version: "a1",
    buyer: BUYER.address,
    seller: SELLER,
    clauses: [{ clause: `0x${"0a".repeat(32)}`, data: { note: "deliver by noon" } }],
};
const COMMITMENT: Commitment = {
    processId: `0x${"00".repeat(32)}`,
    buyer: BUYER.address,
    seller: SELLER,
    token: "0x00000000000000000000000000000000000000c1",
    payment: 7n,
    runningTotal: 7n,
    checkoutHash: computeCheckoutHash(AGREEMENT),
    salt: 41n,
    commitDeadline: 2_000_000_000n,
};

async function signedPayload(): Promise<CommitmentPayload> {
    const buyerSig = await BUYER.signTypedData({
        domain: buildDomain(CHAIN_ID, CORE), types: COMMITMENT_TYPES, primaryType: "Commitment", message: COMMITMENT,
    });
    return { commitment: COMMITMENT, agreement: AGREEMENT, buyerSig };
}

const SELLER_SEALING = generateOrderKeypair();

beforeEach(() => {
    sessionStorage.removeItem(SIGNED_UNSENT_STORAGE_KEY);
    sessionStorage.removeItem(SIGNED_SENT_STORAGE_KEY);
    m.committed = [];
    m.inbox = [];
    m.sellerKey = SELLER_SEALING.publicKeyHex;
    m.address = BUYER.address;
    m.sent = [];
});

describe("/orders — a signed order from the tab's store to the channel", () => {
    it("lists the order the checkout kept, sends that same signed payload sealed to its seller, and forgets it", async () => {
        const payload = await signedPayload();
        const kept = rememberSignedUnsent({ address: BUYER.address, chainId: CHAIN_ID, payload });
        expect(kept).toBe(computeOrderHash(COMMITMENT, CHAIN_ID, CORE));

        render(<OrdersList />);
        const row = await screen.findByTestId("order-unsent-row");
        expect(row).toBeInTheDocument();
        fireEvent.click(screen.getByTestId("btn-send-unsent"));

        await waitFor(() => expect(m.sent).toHaveLength(1));
        const [message] = m.sent;
        expect(message.recipientAddress).toBe(SELLER);
        expect(JSON.stringify(message.message)).not.toContain("deliver by noon");
        // What the seller opens is the payload the buyer signed, under the order hash the tab kept it by,
        // and its signature still recovers the buyer.
        const opened = await openSealedOrder({
            message: message.message, recipientAddress: SELLER, recipientPrivateKeyHex: SELLER_SEALING.privateKeyHex,
            deployment: { chainId: CHAIN_ID, contract: CORE },
        });
        const received = deserializeCommitmentPayload(opened.payload);
        expect(computeOrderHash(received.commitment, CHAIN_ID, CORE)).toBe(kept);
        expect(received.commitment).toEqual(COMMITMENT);
        expect(received.agreement).toEqual(AGREEMENT);
        expect(received.buyerSig).toBe(payload.buyerSig);
        const signer = await recoverTypedDataAddress({
            domain: buildDomain(CHAIN_ID, CORE), types: COMMITMENT_TYPES, primaryType: "Commitment",
            message: received.commitment, signature: received.buyerSig!,
        });
        expect(signer).toBe(BUYER.address);

        // Sent: the unsent copy is gone, from the list and from the store.
        await waitFor(() => expect(screen.queryByTestId("order-unsent-row")).toBeNull());
        expect(JSON.parse(sessionStorage.getItem(SIGNED_UNSENT_STORAGE_KEY) ?? "{}")).toEqual({});

        // The sealed order never comes back to its sender (the channel here
        // hands the buyer nothing), and the buyer still sees it, from the
        // tab's own sent copy, as awaiting the seller.
        const pending = await screen.findByTestId("order-pending-row");
        expect(pending).toHaveTextContent("Awaiting acceptance");
        expect(Object.keys(sentCopies())).toEqual([kept]);

        // Dismiss clears the row and the tab's copy.
        fireEvent.click(screen.getByTestId("btn-dismiss-pending"));
        await waitFor(() => expect(screen.queryByTestId("order-pending-row")).toBeNull());
        expect(sentCopies()).toEqual({});
    });

    it("drops the sent order once the chain holds it, and forgets the copy", async () => {
        const payload = await signedPayload();
        const id = keepSentOrder({ address: BUYER.address, chainId: CHAIN_ID, payload });
        m.committed = [id];
        render(<OrdersList />);
        await waitFor(() => expect(sentCopies()).toEqual({}));
        expect(screen.queryByTestId("order-pending-row")).toBeNull();
    });

    it("drops the sent order once the seller's answer reaches the inbox", async () => {
        const payload = await signedPayload();
        keepSentOrder({ address: BUYER.address, chainId: CHAIN_ID, payload });
        m.inbox = [{ payload: { ...payload, sellerSig: `0x${"11".repeat(65)}` }, json: "", orderId: "x", witnessed: true }];
        render(<OrdersList />);
        await waitFor(() => expect(sentCopies()).toEqual({}));
        expect(screen.queryByTestId("order-pending-row")).toBeNull();
    });

    it("a sent copy that carries both signatures shows as signed by both until the chain read returns its commit, then goes", async () => {
        const winnerSig = `0x${"33".repeat(65)}` as const;
        const payload = { ...(await signedPayload()), sellerSig: winnerSig };
        const id = keepSentOrder({ address: BUYER.address, chainId: CHAIN_ID, payload });
        // The race winner's countersigned draft is in the inbox under the same
        // order hash: an answer to a copy that awaits none, so it stays.
        m.inbox = [{ payload: { commitment: COMMITMENT, agreement: AGREEMENT, sellerSig: winnerSig }, json: "", orderId: "x", witnessed: true }];

        const first = render(<OrdersList />);
        const row = await screen.findByTestId("order-signed-both-row");
        expect(row).toHaveTextContent("Signed by both");
        expect(row).toHaveTextContent("not yet seen on the chain");
        expect(screen.queryByTestId("order-pending-row")).toBeNull();
        expect(screen.queryByTestId("orders-empty")).toBeNull();
        expect(Object.keys(sentCopies())).toEqual([id]);
        first.unmount();

        // The chain read now returns the commit: the row and the copy go.
        m.committed = [id];
        render(<OrdersList />);
        await waitFor(() => expect(sentCopies()).toEqual({}));
        expect(screen.queryByTestId("order-signed-both-row")).toBeNull();
    });

    it("a seller's kept quote shows as awaiting the buyer, and goes when the buyer's signature of the quoted order reaches the inbox", async () => {
        // What `quoteAndReturn` keeps: the quoted struct, at the seller's
        // price, with the seller's signature alone. The request it answers
        // is another struct, under another order hash.
        const quoted: CommitmentPayload = {
            commitment: { ...COMMITMENT, payment: 5n, runningTotal: 5n },
            agreement: AGREEMENT,
            sellerSig: `0x${"11".repeat(65)}`,
        };
        m.address = SELLER;
        const sellerCopies = (): Record<string, string> =>
            (JSON.parse(sessionStorage.getItem(SIGNED_SENT_STORAGE_KEY) ?? "{}") as Record<string, Record<string, string>>)[`${CHAIN_ID}:${SELLER.toLowerCase()}`] ?? {};
        const id = keepSentOrder({ address: SELLER, chainId: CHAIN_ID, payload: quoted });
        // A buyer's signature of the request is no answer to the quote.
        m.inbox = [{ payload: { commitment: COMMITMENT, agreement: AGREEMENT, buyerSig: `0x${"22".repeat(65)}` }, json: "", orderId: "x", witnessed: true }];

        const first = render(<OrdersList />);
        const row = await screen.findByTestId("order-pending-row");
        expect(row).toHaveTextContent("Awaiting acceptance");
        expect(screen.queryByTestId("order-signed-both-row")).toBeNull();
        expect(Object.keys(sellerCopies())).toEqual([id]);
        first.unmount();

        // The buyer signs the quoted order: the answer forgets the copy.
        m.inbox = [{ payload: { ...quoted, buyerSig: `0x${"22".repeat(65)}` }, json: "", orderId: "x", witnessed: true }];
        render(<OrdersList />);
        await waitFor(() => expect(sellerCopies()).toEqual({}));
        expect(screen.queryByTestId("order-pending-row")).toBeNull();
    });

    it("another wallet in the same tab sees none of the buyer's signed orders", async () => {
        rememberSignedUnsent({ address: BUYER.address, chainId: CHAIN_ID, payload: await signedPayload() });
        m.address = "0x0000000000000000000000000000000000000b02";
        render(<OrdersList />);
        await screen.findByTestId("orders-empty");
        expect(screen.queryByTestId("order-unsent-row")).toBeNull();
    });
});
