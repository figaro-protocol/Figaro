/**
 * /orders — the deadline of an order is read against the chain once more
 * when the party confirms the send, before anything is asked of the wallet.
 *
 * The row offers "Send to the chain" while the chain's latest block is before
 * the order's deadline (`useCommitActReads`). The party opens the send and
 * reads the commit preview; the deadline can pass while it stands open. The
 * flow then reads the chain's time again right after the confirm
 * (`assertDeadlineStands`, `lib/checkout/commitDeadline.ts`) and stops: the
 * party's bond approval, which the act sends after the confirm and before
 * the commit, is never sent, so the party pays gas for nothing.
 *
 * Mounted whole: the list, the row's reads, the real commit flow
 * (`useOrderCommitmentFlow`) and the real approval hook (`useTokenApproval`,
 * `useApproveThenAct`). The stand-ins are the wallet (its approve send and
 * its signature prompt are spies), the chain's latest block (one clock for
 * the row's watch and for the flow's read), the confirm (the moment the
 * clock moves) and the broadcast.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import "../support/orderFlowQuiet";
import { CHAIN_ID, CORE } from "../support/parties";
import { oneItemOrder, signCommitment } from "../support/signedOrder";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { privateKeyToAccount } from "viem/accounts";
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";
import { primeClauseSpecs } from "../lib/primeClauseSpecs";

const BUYER = privateKeyToAccount(ANVIL_KEYS[2]);
const SELLER = privateKeyToAccount(ANVIL_KEYS[1]);
const DEADLINE = 2_000_000_000n;

const m = vi.hoisted(() => ({
    /** The chain's latest block, for the row's watch and the flow's read alike; null while the read fails. */
    block: { timestamp: 1_000_000_000n } as { timestamp: bigint } | null,
    /** Runs when the party confirms the commit preview. */
    onConfirm: (() => {}) as () => void,
    confirms: 0,
    /** The wallet's send of the bond approval. */
    approveSend: (() => {}) as (args: unknown) => void,
    /** Each typed-data prompt the wallet was shown. */
    prompts: [] as unknown[],
    /** Each broadcast the flow started. */
    broadcasts: [] as unknown[],
    /** The connected wallet, and the order relayed back to it to submit, if any. */
    address: undefined as string | undefined,
    ready: null as unknown,
}));

vi.mock("wagmi", async () => {
    const { chainTimeMock, chainTimeClient } = await import("../support/chainTimeMock");
    const { gasPricedClient } = await import("../support/gasClient");
    const { WALLET_SIGNATURE } = await import("../support/wagmiMock");
    const client = gasPricedClient({ gas: 46_000n, gasPrice: 1n, simulateContract: async () => ({}), ...chainTimeClient(() => m.block) });
    return (await import("../support/ordersListQuiet")).ordersListWagmiMock({ address: () => m.address ?? BUYER.address, client: () => client }, {
        ...chainTimeMock(() => m.block),
        useWriteContract: () => ({ writeContract: (args: unknown) => m.approveSend(args), data: undefined, isPending: false, isError: false }),
        useWaitForTransactionReceipt: () => ({ data: undefined, isLoading: false, isSuccess: false, isError: false }),
        useSignTypedData: () => ({ signTypedDataAsync: async (typedData: unknown) => { m.prompts.push(typedData); return WALLET_SIGNATURE; } }),
    });
});
vi.mock("@/lib/checkout/orderPendingSellerSignature", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/checkout/orderPendingSellerSignature")>();
    const quiet = (await import("../support/ordersListQuiet")).nothingPendingMock(actual);
    return {
        ...quiet,
        usePendingSellerSignature: (awaits: unknown) => (awaits === actual.awaitsMyBroadcast && m.ready
            ? { pending: [m.ready], dismiss: () => undefined }
            : quiet.usePendingSellerSignature()),
    };
});
vi.mock("@/lib/checkout/orderPreview", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/checkout/orderPreview")>()),
    requestCommitConfirmation: async () => { m.confirms += 1; m.onConfirm(); return true; },
}));
vi.mock("@/lib/core/orderCommitted", () => ({ commitSignedOrder: async (args: unknown) => { m.broadcasts.push(args); return `0x${"cc".repeat(32)}`; } }));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { core: CORE }));

import { ordersChain } from "../support/ordersListPage";
import { OrdersList } from "@/app/(app)/orders/_components/OrdersList";
import { SIGNED_SENT_STORAGE_KEY, keepSentOrder } from "@/lib/checkout/signedUnsentOrders";
import { CHAIN_TIME_UNREAD_TEXT, DEADLINE_PASSED_TEXT } from "@/lib/checkout/commitDeadline";
import { ANVIL_KEYS } from "../anvilAccounts";

let payload: CommitmentPayload;
beforeAll(async () => {
    await primeClauseSpecs(["figaro-commerce"]);
    const { agreement, commitment } = oneItemOrder(BUYER.address, SELLER.address, { salt: 47n, commitDeadline: DEADLINE });
    payload = {
        commitment, agreement,
        buyerSig: await signCommitment(BUYER, commitment, CORE), sellerSig: await signCommitment(SELLER, commitment, CORE),
    };
});

beforeEach(() => {
    cleanup();
    sessionStorage.removeItem(SIGNED_SENT_STORAGE_KEY);
    ordersChain.committed = [];
    m.block = { timestamp: 1_000_000_000n };
    m.onConfirm = () => {};
    m.confirms = 0;
    m.approveSend = vi.fn();
    m.prompts = [];
    m.broadcasts = [];
    m.address = undefined;
    m.ready = null;
    keepSentOrder({ address: BUYER.address, chainId: CHAIN_ID, payload });
});

const sendButton = () => screen.queryByTestId("btn-send-signed-both") as HTMLButtonElement | null;

/** The row offers the send while the deadline stands, and the party opens it. */
async function openTheSend() {
    render(<OrdersList />);
    await waitFor(() => expect(sendButton()?.disabled).toBe(false), { timeout: 5000 });
    fireEvent.click(sendButton()!);
}

describe("/orders — the deadline is read against the chain again when the party confirms the send", () => {
    it("while the deadline stands at the confirm, the party's bond approval is the first thing asked of the wallet", async () => {
        await openTheSend();
        await waitFor(() => expect(m.approveSend).toHaveBeenCalledTimes(1), { timeout: 5000 });
        expect(m.confirms).toBe(1);
        expect(screen.queryByTestId("order-signed-both-error")).toBeNull();
        expect(screen.queryByTestId("order-signed-both-expired")).toBeNull();
    });

    it("the deadline passes while the preview is open: no approval and no signature is requested, nothing is broadcast, and the row says the deadline has passed", async () => {
        m.onConfirm = () => { m.block = { timestamp: DEADLINE + 1n }; };
        await openTheSend();
        const held = await screen.findByTestId("order-signed-both-expired", undefined, { timeout: 5000 });
        expect(held.textContent).toBe(DEADLINE_PASSED_TEXT);
        expect(m.confirms).toBe(1);
        expect(m.approveSend).not.toHaveBeenCalled();
        expect(m.prompts).toEqual([]);
        expect(m.broadcasts).toEqual([]);
        expect(sendButton()).toBeNull();
    });

    it("the chain's time cannot be read at the confirm: nothing is requested or broadcast, and the row says the time is unread", async () => {
        m.onConfirm = () => { m.block = null; };
        await openTheSend();
        const held = await screen.findByTestId("order-signed-both-time-unread", undefined, { timeout: 5000 });
        expect(held.textContent).toBe(CHAIN_TIME_UNREAD_TEXT);
        // Once: the row's hold says it, and the row's failure line does not repeat it.
        await waitFor(() => expect(screen.getAllByText(CHAIN_TIME_UNREAD_TEXT)).toHaveLength(1));
        expect(m.confirms).toBe(1);
        expect(m.approveSend).not.toHaveBeenCalled();
        expect(m.prompts).toEqual([]);
        expect(m.broadcasts).toEqual([]);
        expect(sendButton()).toBeNull();
    });

    it.each([
        ["the deadline passes", { timestamp: DEADLINE + 1n }, DEADLINE_PASSED_TEXT],
        ["the chain's time cannot be read", null, CHAIN_TIME_UNREAD_TEXT],
    ] as const)("Ready to submit, %s at the confirm: the card says it once and the section adds no second line", async (_case, atConfirm, text) => {
        sessionStorage.removeItem(SIGNED_SENT_STORAGE_KEY);
        m.address = SELLER.address;
        m.ready = payload;
        m.onConfirm = () => { m.block = atConfirm; };
        render(<OrdersList />);
        const submit = () => screen.getByTestId("btn-submit-ready-order") as HTMLButtonElement;
        await waitFor(() => expect(submit().disabled).toBe(false), { timeout: 5000 });
        fireEvent.click(submit());
        await waitFor(() => expect(m.confirms).toBe(1), { timeout: 5000 });
        await waitFor(() => expect(screen.queryByTestId("btn-submit-ready-order")).toBeNull(), { timeout: 5000 });
        await new Promise((r) => setTimeout(r, 200));
        expect(screen.getAllByText(text)).toHaveLength(1);
        expect(screen.queryByTestId("orders-ready-error")).toBeNull();
        expect(m.approveSend).not.toHaveBeenCalled();
    });
});
