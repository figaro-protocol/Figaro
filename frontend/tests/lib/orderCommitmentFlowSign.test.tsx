/**
 * The sign step of `useOrderCommitmentFlow` — what the wallet is asked to
 * sign, what rides into the confirm, what is relayed, and the step the flow
 * stands at after each act.
 *
 * - `signCommitment` asks the wallet for the EIP-712 Commitment over the
 *   FigaroCore domain on the connected chain, the commitment's nine fields as
 *   the message, after the confirm; with a funding token it first quotes the
 *   buyer's bond leg (`quoteBondFundingLeg`: 2 × payment, the FigaroCore's
 *   buyer pull — on a sub-order runningTotal ≠ payment, so the
 *   argument order is load-bearing), shows that quote's swap summary in the
 *   SAME confirm (`swapDetails`: input token, denomination, maxInput), and
 *   then witness-signs exactly that quote.
 * - `signAndShare` relays the signed payload to the seller (with the race
 *   winner's countersignature when one is passed).
 * - `acceptOrder` quotes the seller's leg at 2 × runningTotal and
 *   broadcasts the funded order through the coordinator's `swapAndCommit`.
 * - Each act moves the step (signing → awaiting-seller, sharing →
 *   awaiting-seller, committing → done) and a failure records its message
 *   and stands at "error".
 * - Once the party has confirmed, and before anything is asked of the wallet,
 *   every act that signs or sends holds the order's deadline against the
 *   chain's latest block once more (`assertDeadlineStands`): past it, or with
 *   the chain's time unread, no signature and no bond approval is requested
 *   and nothing is sent.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { BaseError } from "viem";
import { CORE_ABI } from "@figaro-protocol/sdk";
import { revertOf } from "../support/contractRevert";
import { FIGARO_ERROR_MESSAGES } from "@/lib/shared/errors";
import {
    COMMITMENT_TYPES,
    buildDomain,
    hashCommitmentStruct,
    type Commitment,
    type Hex,
} from "@figaro-protocol/sdk";
import { deserializeCommitmentPayload, type CommitmentPayload } from "@figaro-protocol/sdk/agent";
import { generateOrderKeypair } from "@figaro-protocol/sdk/handoff";
import { keyOf, primeClauseSpecs } from "./primeClauseSpecs";
import { FEE_CONFIRMATION } from "../support/orderFeeMock";
import { createNullChannel } from "@/lib/data/handoff/nullChannel";
import { SIGNED_SENT_STORAGE_KEY, SIGNED_UNSENT_STORAGE_KEY, useSentOrders, useSignedUnsentOrders } from "@/lib/checkout/signedUnsentOrders";
import { commitmentOrderHash } from "@/lib/core/signedCommitment";
import type { FundingQuote } from "@/lib/composability/swapFunding";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";
import { acted as run } from "../support/readStates";
import { oneItemOrder, OTHER_SIGNATURE } from "../support/signedOrder";
import { chainTimeClient } from "../support/chainTimeMock";
import { CHAIN_TIME_UNREAD_TEXT, DEADLINE_PASSED_TEXT } from "@/lib/checkout/commitDeadline";
import { CORE } from "../support/parties";
import { WALLET_SIGNATURE } from "../support/wagmiMock";

const BUYER = ANVIL_ACCOUNTS[1] as Hex;
const SELLER = ANVIL_ACCOUNTS[2] as Hex;
const TOKEN = `0x${"ab".repeat(20)}` as Hex;
const INPUT_TOKEN = `0x${"1a".repeat(20)}` as Hex;
const SIG = WALLET_SIGNATURE;
const BUYER_SIG = OTHER_SIGNATURE;
/** A buyer's witness-signed leg relayed with the order. */
const BUYER_LEG = {
    enabled: true, inputToken: INPUT_TOKEN, maxInput: 211n, permitNonce: 5n, permitDeadline: 9_999_999_999n,
    permitSignature: `0x${"44".repeat(65)}` as Hex, swapData: "0xbeef" as Hex,
};

const s = vi.hoisted(() => ({
    address: "" as string,
    client: {} as unknown,
    acts: [] as string[],
    typedData: [] as Array<{ primaryType: string; domain: unknown; message: Record<string, unknown> }>,
    signFails: null as unknown,
    /** The chain's latest block, as the flow's client reads it; null is a read that fails. */
    block: { timestamp: 1_000_000_000n } as { timestamp: bigint } | null,
    /** Runs when the party confirms: what the chain does while the preview is open. */
    onConfirm: null as null | (() => void),
    /** The order ids the chain holds committed; null is a read that fails. */
    committed: [] as string[] | null,
}));
vi.mock("@/lib/core/indexer", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/core/indexer")>()),
    getCoreEvents: async () => {
        if (s.committed === null) throw new Error("the history could not be read");
        return { events: { orderCommitted: s.committed.map((orderHash) => ({ orderHash })) }, byPath: [] };
    },
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).signingWagmiMock<{ primaryType: string; domain: unknown; message: Record<string, unknown> }>({ address: () => s.address, client: () => s.client }, (typedData) => {
    if (s.signFails !== null) throw s.signFails;
    s.typedData.push(typedData);
    s.acts.push(`sign:${typedData.primaryType}`);
}));
// The buyer's member profile, read before a seller answers for where the
// answer goes: no profile (so no sealing key), a profile publishing `key`, or
// a read that fails.
const buyerProfile = vi.hoisted(() => ({ read: "absent" as "absent" | "with-key" | "failed", key: "" }));
vi.mock("@/lib/registries/membersRegistryIndexer", async (importOriginal) =>
    (await import("../support/signedSealingKey")).memberProfileUriMock(await importOriginal<typeof import("@/lib/registries/membersRegistryIndexer")>(), () => buyerProfile.read, "ipfs://buyer-profile"));
vi.mock("@/lib/registries/profileFetcher", async (importOriginal) =>
    (await import("../support/signedSealingKey")).memberProfileMock(await importOriginal<typeof import("@/lib/registries/profileFetcher")>(),
        () => ({ member: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", name: "Buyer", key: buyerProfile.key })));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { core: (await import("../support/parties")).CORE }));
// The counterparty's signature and the seller's binding are each pinned by
// their own tests (sellerBoundProcessDesign, signGateDesignRead); here they pass.
vi.mock("@figaro-protocol/sdk", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@figaro-protocol/sdk")>()),
    verifyCommitmentSignature: async () => true,
    checkSellerBindsProcessDesign: async () => ({ ok: true }),
}));
// The draft gate is pinned by its own tests; here a draft passes it.
vi.mock("@figaro-protocol/sdk/agent", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@figaro-protocol/sdk/agent")>()),
    validateDraft: async () => ({ ok: true }),
}));
const confirm = vi.fn(async (..._args: unknown[]) => { s.acts.push("confirm"); s.onConfirm?.(); return true; });
const commitConfirm = vi.fn(async (..._args: unknown[]) => { s.acts.push("confirm-commit"); s.onConfirm?.(); return true; });
vi.mock("@/lib/checkout/orderPreview", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/checkout/orderPreview")>()),
    requestSignConfirmation: (...args: unknown[]) => confirm(...args),
    requestCommitConfirmation: (...args: unknown[]) => commitConfirm(...args),
}));
const quoteFundingLeg = vi.fn(async (args: { inputToken: Hex; token: Hex; bondAmount: bigint; deadline: bigint; chainId: number; slippageBps?: number }): Promise<FundingQuote> => {
    s.acts.push("quote");
    return {
        inputToken: args.inputToken, token: args.token, router: `0x${"d0".repeat(20)}`,
        slippageBps: args.slippageBps ?? 0,
        maxInput: args.bondAmount + 7n, nonce: 42n, deadline: args.deadline, chainId: args.chainId,
        permit2: `0x${"a2".repeat(20)}`, coordinator: `0x${"c0".repeat(20)}`, swapData: "0xdead",
    };
});
// The check of a relayed leg against this browser's coordinator is pinned by
// its own tests (swapFundingQuoteSign); here it passes unless a test sets a refusal.
const legCheck = vi.hoisted(() => ({ refusal: null as string | null, calls: [] as unknown[][] }));
vi.mock("@/lib/composability/swapFunding", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/composability/swapFunding")>()),
    quoteFundingLeg: (args: Parameters<typeof quoteFundingLeg>[0]) => quoteFundingLeg(args),
    carriedLegRefusal: async (...args: unknown[]) => { legCheck.calls.push(args); return legCheck.refusal; },
}));
const shareSignedOrder = vi.fn(async (..._args: unknown[]) => { s.acts.push("share"); return "ipfs://shared"; });
vi.mock("@/lib/checkout/orderSignedAndShared", () => ({ shareSignedOrder: (...args: unknown[]) => shareSignedOrder(...args) }));
const commitSignedOrder = vi.fn(async (_args: { payload: CommitmentPayload; commit: (c: Commitment, b: Hex, sl: Hex) => Promise<Hex> }) => `0x${"cc".repeat(32)}` as Hex);
vi.mock("@/lib/core/orderCommitted", () => ({ commitSignedOrder: (args: Parameters<typeof commitSignedOrder>[0]) => commitSignedOrder(args) }));
const commit = vi.fn(async () => `0x${"c1".repeat(32)}` as Hex);
const swapAndCommit = vi.fn(async () => `0x${"c2".repeat(32)}` as Hex);
vi.mock("@/lib/fee/orderFee", async () => (await import("../support/orderFeeMock")).orderFeeMock());
vi.mock("@/lib/core/useFigaroActions", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/core/useFigaroActions")>()), useFigaroActions: () => ({ commit }) }));
vi.mock("@/lib/composability/useSwapAndCommitActions", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/composability/useSwapAndCommitActions")>()), useSwapAndCommitActions: () => ({ swapAndCommit }) }));
const services = { handoffMessaging: { tag: "handoff" }, evidenceTransport: { tag: "evidence" } };
vi.mock("@/lib/data/runtimeServicesContext", () => ({ useRuntimeServices: () => services }));

const { useOrderCommitmentFlow } = await import("@/lib/checkout/orderCommitmentFlow");

/** A sub-order's preview: runningTotal (300) ≠ payment (100), so a
 *  bond computed from the wrong one of the two is a different figure. */
function preview(payment = 100n, runningTotal = 300n) {
    const { agreement, commitment } = oneItemOrder(BUYER, SELLER, {
        processId: `0x${"0f".repeat(32)}` as Hex, token: TOKEN, payment, runningTotal, salt: 9n,
    });
    return { agreement, checkoutHash: commitment.checkoutHash, commitment };
}

beforeAll(async () => { await primeClauseSpecs(["figaro-commerce"]); });
beforeEach(() => {
    sessionStorage.clear();
    s.address = BUYER;
    s.block = { timestamp: 1_000_000_000n };
    s.onConfirm = null;
    s.committed = [];
    s.client = { chain: { id: 31337 }, ...chainTimeClient(() => s.block) };
    s.acts = [];
    s.typedData = [];
    s.signFails = null;
    confirm.mockClear();
    commitConfirm.mockClear();
    quoteFundingLeg.mockClear();
    shareSignedOrder.mockClear();
    commitSignedOrder.mockClear();
    commit.mockClear();
    swapAndCommit.mockClear();
    legCheck.refusal = null;
    legCheck.calls = [];
});

/**
 * Runs `body` as the seller, with `send` as the channel's sealed send and a
 * buyer who has published a sealing key; the channel and the buyer's profile
 * are as they were once it ends.
 */
async function sellerSendingSealed(send: unknown, body: () => Promise<void>) {
    s.address = SELLER;
    const handoff = services.handoffMessaging as Record<string, unknown>;
    handoff.sendSealedOrder = send;
    buyerProfile.read = "with-key";
    buyerProfile.key = generateOrderKeypair().publicKeyHex;
    try {
        await body();
    } finally {
        delete handoff.sendSealedOrder;
        buyerProfile.read = "absent";
    }
}

/** A request for the seller's price on the one line of an order drafted at 500. */
function quoteRequestAt500(): CommitmentPayload {
    const p = preview(500n, 500n);
    return {
        commitment: p.commitment, agreement: p.agreement,
        quoteRequest: { pricedFields: [{ clause: keyOf("figaro-commerce"), path: "lineItems.0.unitPrice" }] },
    };
}

describe("signCommitment — the buyer's signature", () => {
    it("asks the wallet for the Commitment over the FigaroCore domain, after the confirm, and stands awaiting the seller", async () => {
        const p = preview();
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const { value } = await run(() => result.current.signCommitment(p));
        expect(confirm).toHaveBeenCalledWith(p.commitment, p.agreement, null, [], null);
        expect(s.typedData).toEqual([{
            domain: buildDomain(31337, CORE),
            types: COMMITMENT_TYPES,
            primaryType: "Commitment",
            message: {
                processId: p.commitment.processId, buyer: BUYER, seller: SELLER, token: TOKEN,
                payment: 100n, runningTotal: 300n, checkoutHash: p.checkoutHash, salt: 9n, commitDeadline: 9_999_999_999n,
            },
        }]);
        expect(s.acts).toEqual(["confirm", "sign:Commitment"]);
        expect(quoteFundingLeg).not.toHaveBeenCalled();
        expect(value).toEqual({ commitment: p.commitment, agreement: p.agreement, buyerSig: SIG });
        expect(result.current.step).toBe("awaiting-seller");
        expect(result.current.error).toBeNull();
    });

    it("with a funding token, quotes the buyer's bond (2 × payment), shows its swap summary in the same confirm, then witness-signs that quote", async () => {
        const p = preview();
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const { value } = await run(() => result.current.signCommitment(p, { inputToken: INPUT_TOKEN, slippageBps: 300 }));
        expect(quoteFundingLeg).toHaveBeenCalledTimes(1);
        // The margin the buyer set in the chooser is the one the quote's cap is built from.
        expect(quoteFundingLeg.mock.calls[0][0]).toEqual({
            publicClient: s.client, chainId: 31337, inputToken: INPUT_TOKEN, token: TOKEN,
            bondAmount: 200n, deadline: 9_999_999_999n, slippageBps: 300,
        });
        // The confirm's swap summary is the quote's figures and the signing party, nothing else.
        expect(confirm).toHaveBeenCalledWith(p.commitment, p.agreement, { inputToken: INPUT_TOKEN, token: TOKEN, maxInput: 207n, slippageBps: 300, party: BUYER }, [], null);
        expect(s.acts).toEqual(["quote", "confirm", "sign:Commitment", `sign:${s.typedData[1].primaryType}`]);
        // The witness the wallet signs carries the maxInput the confirm showed.
        expect((s.typedData[1].message as { permitted: { token: Hex; amount: bigint } }).permitted).toEqual({ token: INPUT_TOKEN, amount: 207n });
        // And binds the one commitment it funds, in the buyer's place.
        expect((s.typedData[1].message as { witness: { commitmentHash: Hex; role: number } }).witness).toMatchObject({
            commitmentHash: hashCommitmentStruct(p.commitment), role: 0,
        });
        expect(value?.buyerFunding).toMatchObject({ enabled: true, inputToken: INPUT_TOKEN, maxInput: 207n, permitNonce: 42n, swapData: "0xdead" });
        expect(result.current.step).toBe("awaiting-seller");
    });

    it("refuses, before any wallet prompt, a quote whose cap is above what the party authorized Permit2 to pull", async () => {
        const p = preview();
        const { result } = renderHook(() => useOrderCommitmentFlow());
        // The quote's cap is 207; an allowance of 206 does not cover it.
        const { caught } = await run(() => result.current.signCommitment(p, { inputToken: INPUT_TOKEN, slippageBps: 300, approvedInput: 206n }));
        expect((caught as Error).message).toMatch(/above what you authorized/);
        expect(confirm).not.toHaveBeenCalled();
        expect(s.typedData).toEqual([]);
        expect(result.current.step).toBe("error");
    });

    it("signs when the authorized allowance equals the quote's cap", async () => {
        const p = preview();
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const { value } = await run(() => result.current.signCommitment(p, { inputToken: INPUT_TOKEN, slippageBps: 300, approvedInput: 207n }));
        expect(value?.buyerFunding).toMatchObject({ maxInput: 207n });
    });

    it("quoteBuyerFunding: two swap-funded orders in one token are quoted together before any signature, and a sum of caps above the allowance is refused", async () => {
        // Each leg's cap is bond + 7: 207 and 407. The coordinator pulls each
        // leg's whole cap through Permit2, one commit after another, against
        // the one allowance: the two legs need 614.
        const a = preview(100n, 100n);
        const b = preview(200n, 300n);
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const short = await run(() => result.current.quoteBuyerFunding([a, b], { inputToken: INPUT_TOKEN, slippageBps: 300, approvedInput: 613n }));
        expect((short.caught as Error).message).toMatch(/together may pull 614 .* above the 613 you authorized/);
        expect(confirm).not.toHaveBeenCalled();
        expect(s.typedData).toEqual([]);

        const enough = await run(() => result.current.quoteBuyerFunding([a, b], { inputToken: INPUT_TOKEN, slippageBps: 300, approvedInput: 614n }));
        const legs = enough.value!.legs!;
        expect([...legs.values()].map((q) => q.maxInput)).toEqual([207n, 407n]);
        expect(confirm).not.toHaveBeenCalled();
        expect(s.typedData).toEqual([]);
    });

    it("a sign with the checkout's quoted legs takes its order's quote and quotes nothing again; an order missing from them is refused before any wallet prompt", async () => {
        const a = preview(100n, 100n);
        const b = preview(200n, 300n);
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const quoted = await run(() => result.current.quoteBuyerFunding([a], { inputToken: INPUT_TOKEN, slippageBps: 300, approvedInput: 614n }));
        quoteFundingLeg.mockClear();
        const signed = await run(() => result.current.signCommitment(a, quoted.value!));
        expect(quoteFundingLeg).not.toHaveBeenCalled();
        expect(signed.value?.buyerFunding).toMatchObject({ maxInput: 207n });

        confirm.mockClear();
        s.typedData = [];
        const missing = await run(() => result.current.signCommitment(b, quoted.value!));
        expect((missing.caught as Error).message).toMatch(/not quoted with the checkout's other orders/);
        expect(quoteFundingLeg).not.toHaveBeenCalled();
        expect(confirm).not.toHaveBeenCalled();
        expect(s.typedData).toEqual([]);
    });

    it("with a funding token and no chain connection, signs nothing, records the reason and stands at error", async () => {
        s.client = undefined;
        const p = preview();
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const { caught } = await run(() => result.current.signCommitment(p, { inputToken: INPUT_TOKEN }));
        expect((caught as Error).message).toBe("No chain connection — cannot quote the funding swap.");
        expect(s.typedData).toEqual([]);
        expect(confirm).not.toHaveBeenCalled();
        expect(result.current.step).toBe("error");
        expect(result.current.error).toBe("No chain connection — cannot quote the funding swap.");
    });

    it("a refusal that carries no message records the act's own fallback", async () => {
        s.signFails = {};
        const { result } = renderHook(() => useOrderCommitmentFlow());
        await run(() => result.current.signCommitment(preview()));
        expect(result.current.step).toBe("error");
        expect(result.current.error).toBe("Order failed");
    });
});

/** The tab's sent orders for `wallet` on this chain. */
const sentOrders = (wallet: string): Record<string, string> =>
    (JSON.parse(sessionStorage.getItem(SIGNED_SENT_STORAGE_KEY) ?? "{}") as Record<string, Record<string, string>>)[`31337:${wallet.toLowerCase()}`] ?? {};

/** The tab's signed, not-yet-sent orders for `wallet` on this chain, as /orders reads them. */
const unsentOrdersOf = (wallet: string) =>
    renderHook(() => useSignedUnsentOrders(wallet, 31337)).result.current;

describe("signAndShare — the signed order relayed to the seller", () => {
    it("relays the signed payload to the seller, after the signature, and stands awaiting the seller", async () => {
        const p = preview();
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const { value } = await run(() => result.current.signAndShare(p));
        expect(shareSignedOrder).toHaveBeenCalledTimes(1);
        expect(shareSignedOrder).toHaveBeenCalledWith({
            payload: { commitment: p.commitment, agreement: p.agreement, buyerSig: SIG },
            recipientAddress: SELLER,
            senderAddress: BUYER,
            walletClient: null,
            chainId: 31337,
            handoffMessaging: services.handoffMessaging,
            evidenceTransport: services.evidenceTransport,
            // The seller's sealing key is read when the order is shared.
            readKey: expect.any(Function),
        });
        expect(s.acts).toEqual(["confirm", "sign:Commitment", "share"]);
        expect(value).toEqual({ commitment: p.commitment, agreement: p.agreement, buyerSig: SIG });
        expect(result.current.step).toBe("awaiting-seller");
        // Sent sealed, it never comes back to the buyer: the tab keeps the
        // buyer's own copy as sent, and nothing as unsent.
        expect(Object.values(sentOrders(BUYER)).map(deserializeCommitmentPayload)).toEqual([value]);
        expect(keptOrders()).toEqual({});
    });

    it("a race winner's countersignature rides in the relayed payload beside the buyer's", async () => {
        const p = preview();
        const winner = `0x${"33".repeat(65)}` as Hex;
        const { result } = renderHook(() => useOrderCommitmentFlow());
        await run(() => result.current.signAndShare(p, undefined, { sellerSig: winner }));
        expect((shareSignedOrder.mock.calls[0][0] as { payload: CommitmentPayload }).payload).toEqual({
            commitment: p.commitment, agreement: p.agreement, buyerSig: SIG, sellerSig: winner,
        });
    });

    it("a race winner's order that leaves is kept as sent with both signatures, which /orders reads as signed by both", async () => {
        const p = preview();
        const winner = `0x${"33".repeat(65)}` as Hex;
        const { result } = renderHook(() => useOrderCommitmentFlow());
        await run(() => result.current.signAndShare(p, undefined, { sellerSig: winner }));
        const both = { commitment: p.commitment, agreement: p.agreement, buyerSig: SIG, sellerSig: winner };
        const read = renderHook(() => useSentOrders(BUYER, 31337)).result.current;
        expect(read).toEqual([{ orderId: commitmentOrderHash(p.commitment, 31337), payload: both }]);
        expect(unsentOrdersOf(BUYER)).toEqual([]);
    });

    it("a race winner's order whose share fails is kept as unsent with both signatures, so /orders offers to send it", async () => {
        shareSignedOrder.mockRejectedValueOnce(new Error("relay unreachable"));
        const p = preview();
        const winner = `0x${"33".repeat(65)}` as Hex;
        const { result } = renderHook(() => useOrderCommitmentFlow());
        await run(() => result.current.signAndShare(p, undefined, { sellerSig: winner }));
        expect(unsentOrdersOf(BUYER)).toEqual([{
            orderId: commitmentOrderHash(p.commitment, 31337),
            payload: { commitment: p.commitment, agreement: p.agreement, buyerSig: SIG, sellerSig: winner },
        }]);
        expect(renderHook(() => useSentOrders(BUYER, 31337)).result.current).toEqual([]);
    });

    it("a relay that fails records its message and stands at error", async () => {
        shareSignedOrder.mockRejectedValueOnce(new Error("relay unreachable"));
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const { caught } = await run(() => result.current.signAndShare(preview()));
        expect((caught as Error).message).toBe("relay unreachable");
        expect(result.current.step).toBe("error");
        expect(result.current.error).toBe("relay unreachable");
    });

    /** The tab's signed, not-yet-sent orders for the buyer on this chain. */
    const keptOrders = (): Record<string, string> =>
        (JSON.parse(sessionStorage.getItem(SIGNED_UNSENT_STORAGE_KEY) ?? "{}") as Record<string, Record<string, string>>)[`31337:${BUYER.toLowerCase()}`] ?? {};

    it("any share failure keeps the signed sub-order for the tab before the error propagates", async () => {
        sessionStorage.clear();
        shareSignedOrder.mockRejectedValueOnce(new Error("relay unreachable"));
        const p = preview();
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const { caught } = await run(() => result.current.signAndShare(p));
        expect((caught as Error).message).toBe("relay unreachable");
        const kept = Object.values(keptOrders());
        expect(kept).toHaveLength(1);
        expect(deserializeCommitmentPayload(kept[0])).toEqual({ commitment: p.commitment, agreement: p.agreement, buyerSig: SIG });
    });

    it("a share the links-only floor refuses keeps the signed sub-order, tells onNotSent, and lets the walk go on", async () => {
        sessionStorage.clear();
        // The floor's own send, behind the real share's last step.
        shareSignedOrder.mockImplementationOnce(async () => {
            await createNullChannel().sendSealedOrder({ recipientAddress: SELLER, message: {} as never });
            return "ipfs://shared";
        });
        const p = preview();
        const onNotSent = vi.fn();
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const { value, caught } = await run(() => (result.current.signAndShare as (...a: unknown[]) => Promise<CommitmentPayload>)(p, undefined, { onNotSent }));
        expect(caught).toBeUndefined();
        expect(value).toEqual({ commitment: p.commitment, agreement: p.agreement, buyerSig: SIG });
        expect(onNotSent).toHaveBeenCalledWith(value, "no-push-channel");
        expect(Object.keys(keptOrders())).toHaveLength(1);
        expect(result.current.error).toBeNull();
    });

    it("a share held for a seller with no sealing key keeps the sub-order and tells onNotSent why", async () => {
        sessionStorage.clear();
        const { NoSealingKeyError } = await import("@/lib/data/handoff/sealedOrders");
        shareSignedOrder.mockImplementationOnce(async () => { throw new NoSealingKeyError(SELLER); });
        const p = preview();
        const onNotSent = vi.fn();
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const { value, caught } = await run(() => (result.current.signAndShare as (...a: unknown[]) => Promise<CommitmentPayload>)(p, undefined, { onNotSent }));
        expect(caught).toBeUndefined();
        expect(onNotSent).toHaveBeenCalledWith(value, "no-sealing-key");
        expect(Object.keys(keptOrders())).toHaveLength(1);
    });
});

describe("counterSignAndReturn — a countersigned offer the channel refuses", () => {
    it("stands at error with the refusal and never at awaiting-buyer", async () => {
        // The buyer publishes a sealing key: the answer goes sealed, to the floor.
        await sellerSendingSealed((message: Parameters<ReturnType<typeof createNullChannel>["sendSealedOrder"]>[0]) => createNullChannel().sendSealedOrder(message), async () => {
            const p = preview();
            const draft: CommitmentPayload = { commitment: p.commitment, agreement: p.agreement };
            const steps: string[] = [];
            const { result } = renderHook(() => { const f = useOrderCommitmentFlow(); steps.push(f.step); return f; });
            const { caught } = await run(() => result.current.counterSignAndReturn(draft));
            expect(caught).toBeInstanceOf(Error);
            expect(s.acts).toEqual(["confirm", "sign:Commitment"]);
            expect(result.current.step).toBe("error");
            expect(result.current.error).toBe("No push channel is open between this wallet and the counterparty (no transport this site carries serves both, or the wallet has not been asked to sign yet), so nothing was sent.");
            expect(steps).not.toContain("awaiting-buyer");
        });
    });
});

describe("counterSignAndReturn — a countersignature that leaves", () => {
    it("keeps the seller's own copy as sent, since the sealed answer never comes back to it", async () => {
        const sent: unknown[] = [];
        await sellerSendingSealed(async (message: unknown) => { sent.push(message); }, async () => {
            const p = preview();
            const draft: CommitmentPayload = { commitment: p.commitment, agreement: p.agreement };
            const { result } = renderHook(() => useOrderCommitmentFlow());
            const { value } = await run(() => result.current.counterSignAndReturn(draft));
            expect(sent).toHaveLength(1);
            expect(result.current.step).toBe("awaiting-buyer");
            expect(Object.values(sentOrders(SELLER)).map(deserializeCommitmentPayload)).toEqual([value]);
        });
    });
});

describe("quoteAndReturn — a quote that leaves", () => {
    it("keeps the seller's own copy of the quoted order as sent, in the tab's store, since the sealed answer never comes back to it", async () => {
        const sent: unknown[] = [];
        await sellerSendingSealed(async (message: unknown) => { sent.push(message); }, async () => {
            const request = quoteRequestAt500();
            const { result } = renderHook(() => useOrderCommitmentFlow());
            const { value, caught } = await run(() => result.current.quoteAndReturn(request, 300n));
            expect(caught).toBeUndefined();
            expect(sent).toHaveLength(1);
            expect(result.current.step).toBe("awaiting-buyer");
            // The kept copy is the quoted order, at the seller's price, with its signature.
            const kept = Object.values(sentOrders(SELLER)).map(deserializeCommitmentPayload);
            expect(kept).toEqual([value]);
            expect(kept[0].commitment.payment).toBe(300n);
            expect(kept[0].sellerSig).toBe(SIG);
        });
    });

    it("the kept quote reads back for the seller under the quoted order's hash, never the request's, and for no other wallet", async () => {
        await sellerSendingSealed(async () => undefined, async () => {
            const request = quoteRequestAt500();
            const { result } = renderHook(() => useOrderCommitmentFlow());
            const { value } = await run(() => result.current.quoteAndReturn(request, 300n));
            const quoted = value as CommitmentPayload;
            const read = renderHook(() => useSentOrders(SELLER, 31337)).result.current;
            // One copy, keyed by the hash of the struct the seller signed: the
            // buyer's signed answer of that struct is what forgets it on /orders.
            expect(read).toEqual([{ orderId: commitmentOrderHash(quoted.commitment, 31337), payload: quoted }]);
            expect(read[0].orderId).not.toBe(commitmentOrderHash(request.commitment, 31337));
            // It carries no quote request, so /orders reads it as an order
            // awaiting the buyer, and the buyer's own wallet holds no copy of it.
            expect(read[0].payload.quoteRequest).toBeUndefined();
            expect(renderHook(() => useSentOrders(BUYER, 31337)).result.current).toEqual([]);
            expect(unsentOrdersOf(SELLER)).toEqual([]);
        });
    });
});

describe("counterSignAndReturn — where the answer goes is known before the signature", () => {
    it("the buyer publishes no sealing key: nothing is signed or sent, and the flow offers no other way", async () => {
        s.address = SELLER;
        const p = preview();
        const draft: CommitmentPayload = { commitment: p.commitment, agreement: p.agreement };
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const { caught } = await run(() => result.current.counterSignAndReturn(draft));
        expect((caught as Error).name).toBe("NoSealingKeyError");
        expect(s.acts).toEqual([]);
        expect(result.current.step).toBe("error");
    });

    it("the buyer's profile cannot be read: never taken for no key; nothing is signed or sent", async () => {
        s.address = SELLER;
        buyerProfile.read = "failed";
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        try {
            const p = preview();
            const draft: CommitmentPayload = { commitment: p.commitment, agreement: p.agreement };
            const { result } = renderHook(() => useOrderCommitmentFlow());
            const { caught } = await run(() => result.current.counterSignAndReturn(draft));
            expect((caught as Error).name).toBe("SealingKeyReadFailedError");
            expect(s.acts).toEqual([]);
        } finally {
            buyerProfile.read = "absent";
        }
    });
});

describe("acceptOrder — the seller's funded counter-signature", () => {
    it("quotes the seller's bond (2 × runningTotal), confirms its swap summary, and broadcasts through swapAndCommit with the seller's leg", async () => {
        s.address = SELLER;
        const p = preview();
        const incoming: CommitmentPayload = { commitment: p.commitment, agreement: p.agreement, buyerSig: BUYER_SIG };
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const { value } = await run(() => result.current.acceptOrder(incoming, { inputToken: INPUT_TOKEN, slippageBps: 50 }));
        expect(value).toBe(`0x${"cc".repeat(32)}`);
        expect(quoteFundingLeg.mock.calls[0][0]).toMatchObject({ inputToken: INPUT_TOKEN, token: TOKEN, bondAmount: 600n, slippageBps: 50 });
        expect(confirm).toHaveBeenCalledWith(p.commitment, p.agreement, { inputToken: INPUT_TOKEN, token: TOKEN, maxInput: 607n, slippageBps: 50, party: SELLER }, [], FEE_CONFIRMATION);
        // The seller's witness binds this commitment, in the seller's place.
        expect((s.typedData[1].message as { witness: { commitmentHash: Hex; role: number } }).witness).toMatchObject({
            commitmentHash: hashCommitmentStruct(p.commitment), role: 1,
        });
        // The broadcast the flow hands to commitSignedOrder routes the funded
        // order through the coordinator, with the seller's witness-signed leg.
        const { payload, commit: broadcast } = commitSignedOrder.mock.calls[0][0];
        expect(payload).toEqual({ ...incoming, sellerSig: SIG });
        await broadcast(p.commitment, BUYER_SIG, SIG);
        expect(commit).not.toHaveBeenCalled();
        expect(swapAndCommit).toHaveBeenCalledWith(p.commitment, BUYER_SIG, SIG, p.agreement, undefined, expect.objectContaining({ enabled: true, inputToken: INPUT_TOKEN, maxInput: 607n }));
        expect(result.current.step).toBe("done");
    });

    it("with no funding token, quotes nothing and broadcasts through FigaroCore's commit", async () => {
        s.address = SELLER;
        const p = preview();
        const { result } = renderHook(() => useOrderCommitmentFlow());
        await run(() => result.current.acceptOrder({ commitment: p.commitment, agreement: p.agreement, buyerSig: BUYER_SIG }));
        expect(quoteFundingLeg).not.toHaveBeenCalled();
        expect(confirm).toHaveBeenCalledWith(p.commitment, p.agreement, null, [], FEE_CONFIRMATION);
        await commitSignedOrder.mock.calls[0][0].commit(p.commitment, BUYER_SIG, SIG);
        expect(commit).toHaveBeenCalledWith(p.commitment, BUYER_SIG, SIG, p.agreement);
    });

    it("shows the buyer's relayed leg in the seller's confirm, and the broadcast carries exactly that leg", async () => {
        s.address = SELLER;
        const p = preview();
        const incoming: CommitmentPayload = { commitment: p.commitment, agreement: p.agreement, buyerSig: BUYER_SIG, buyerFunding: BUYER_LEG };
        const { result } = renderHook(() => useOrderCommitmentFlow());
        await run(() => result.current.acceptOrder(incoming));
        expect(confirm).toHaveBeenCalledWith(p.commitment, p.agreement, null, [
            { inputToken: INPUT_TOKEN, token: TOKEN, maxInput: 211n, party: BUYER },
        ], FEE_CONFIRMATION);
        const { commit: broadcast } = commitSignedOrder.mock.calls[0][0];
        await broadcast(p.commitment, BUYER_SIG, SIG);
        expect(swapAndCommit).toHaveBeenCalledWith(p.commitment, BUYER_SIG, SIG, p.agreement, BUYER_LEG, undefined);
    });

    it("with its own leg and the buyer's, shows both in the one confirm and broadcasts both", async () => {
        s.address = SELLER;
        const p = preview();
        const incoming: CommitmentPayload = { commitment: p.commitment, agreement: p.agreement, buyerSig: BUYER_SIG, buyerFunding: BUYER_LEG };
        const { result } = renderHook(() => useOrderCommitmentFlow());
        await run(() => result.current.acceptOrder(incoming, { inputToken: INPUT_TOKEN, slippageBps: 50 }));
        expect(confirm).toHaveBeenCalledWith(
            p.commitment, p.agreement,
            { inputToken: INPUT_TOKEN, token: TOKEN, maxInput: 607n, slippageBps: 50, party: SELLER },
            [{ inputToken: INPUT_TOKEN, token: TOKEN, maxInput: 211n, party: BUYER }],
            FEE_CONFIRMATION,
        );
        const { commit: broadcast } = commitSignedOrder.mock.calls[0][0];
        await broadcast(p.commitment, BUYER_SIG, SIG);
        expect(swapAndCommit).toHaveBeenCalledWith(p.commitment, BUYER_SIG, SIG, p.agreement, BUYER_LEG, expect.objectContaining({ maxInput: 607n }));
    });
});

describe("a relayed buyer leg signed for another swap coordinator than this browser's", () => {
    const REFUSAL = "The buyer's swap leg was not signed for the swap coordinator this browser names.";

    it("acceptOrder checks the buyer's leg against this browser's coordinator, and on a refusal signs and sends nothing and says why", async () => {
        s.address = SELLER;
        legCheck.refusal = REFUSAL;
        const p = preview();
        const incoming: CommitmentPayload = { commitment: p.commitment, agreement: p.agreement, buyerSig: BUYER_SIG, buyerFunding: BUYER_LEG };
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const { caught } = await run(() => result.current.acceptOrder(incoming));
        expect((caught as Error).message).toBe(REFUSAL);
        expect(legCheck.calls).toEqual([[s.client, 31337, p.commitment, BUYER_LEG, "buyer"]]);
        expect(confirm).not.toHaveBeenCalled();
        expect(s.typedData).toEqual([]);
        expect(swapAndCommit).not.toHaveBeenCalled();
        expect(result.current.error).toBe(REFUSAL);
    });

    it("commitOrder refuses before the confirm, and broadcasts nothing", async () => {
        legCheck.refusal = REFUSAL;
        const p = preview();
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const { caught } = await run(() => result.current.commitOrder({ commitment: p.commitment, agreement: p.agreement, buyerSig: BUYER_SIG, sellerSig: SIG, buyerFunding: BUYER_LEG }));
        expect((caught as Error).message).toBe(REFUSAL);
        expect(commitConfirm).not.toHaveBeenCalled();
        expect(commitSignedOrder).not.toHaveBeenCalled();
    });
});

describe("commitOrder — the broadcast of a fully-signed order", () => {
    it("shows the relayed buyer leg in the commit confirm, and the broadcast carries exactly that leg", async () => {
        const p = preview();
        const payload: CommitmentPayload = { commitment: p.commitment, agreement: p.agreement, buyerSig: BUYER_SIG, sellerSig: SIG, buyerFunding: BUYER_LEG };
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const { caught } = await run(() => result.current.commitOrder(payload));
        expect(caught).toBeUndefined();
        expect(commitConfirm).toHaveBeenCalledWith(p.commitment, p.agreement, [
            { inputToken: INPUT_TOKEN, token: TOKEN, maxInput: 211n, party: BUYER },
        ], FEE_CONFIRMATION);
        const { commit: broadcast } = commitSignedOrder.mock.calls[0][0];
        await broadcast(p.commitment, BUYER_SIG, SIG);
        expect(swapAndCommit).toHaveBeenCalledWith(p.commitment, BUYER_SIG, SIG, p.agreement, BUYER_LEG, undefined);
    });

    it("with no leg, shows none and broadcasts through FigaroCore's commit", async () => {
        const p = preview();
        const { result } = renderHook(() => useOrderCommitmentFlow());
        await run(() => result.current.commitOrder({ commitment: p.commitment, agreement: p.agreement, buyerSig: BUYER_SIG, sellerSig: SIG }));
        expect(commitConfirm).toHaveBeenCalledWith(p.commitment, p.agreement, [], FEE_CONFIRMATION);
        await commitSignedOrder.mock.calls[0][0].commit(p.commitment, BUYER_SIG, SIG);
        expect(commit).toHaveBeenCalledWith(p.commitment, BUYER_SIG, SIG, p.agreement);
    });

    it("a declined confirm broadcasts nothing", async () => {
        commitConfirm.mockResolvedValueOnce(false);
        const p = preview();
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const { caught } = await run(() => result.current.commitOrder({ commitment: p.commitment, agreement: p.agreement, buyerSig: BUYER_SIG, sellerSig: SIG, buyerFunding: BUYER_LEG }));
        expect((caught as Error).message).toBe("Commit canceled by user.");
        expect(commitSignedOrder).not.toHaveBeenCalled();
    });

    it("waits for no second receipt: the broadcaster verifies its own, and a second wait on the same hash never resolves in the browser", async () => {
        s.address = SELLER;
        const p = preview();
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const { value } = await run(() => result.current.acceptOrder({ commitment: p.commitment, agreement: p.agreement, buyerSig: BUYER_SIG }));
        expect(commitSignedOrder.mock.calls[0][0]).toMatchObject({ waitForReceipt: false });
        expect(value).toBe(`0x${"cc".repeat(32)}`);
        expect(result.current.step).toBe("done");
    });
});

// The deadline is held against the chain's latest block before an act is
// offered (`useCommitActReads`). It can pass while the agreement preview
// stands open, so the flow reads the chain's time again once the party has
// confirmed, and before anything is asked of the wallet.
describe("the order's deadline, read against the chain once the party has confirmed", () => {
    /** The deadline of every order `preview` builds (`oneItemOrder`). */
    const DEADLINE = 9_999_999_999n;
    /** The seller's bond approval, as an act card hands it to the flow (`beforeBroadcast`). */
    const approveBond = vi.fn(async (beforeApproval: () => Promise<void>) => { await beforeApproval(); s.acts.push("approve"); });
    beforeEach(() => { approveBond.mockClear(); });

    type Flow = ReturnType<typeof useOrderCommitmentFlow>;
    /** Each act of the flow that asks the wallet for something after a confirm, and the confirm it opens. */
    const ACTS: ReadonlyArray<readonly [string, string, string, (flow: Flow) => Promise<unknown>]> = [
        ["the seller's accept (acceptOrder)", SELLER, "confirm", (flow) => {
            const p = preview();
            return flow.acceptOrder({ commitment: p.commitment, agreement: p.agreement, buyerSig: BUYER_SIG }, undefined, { beforeBroadcast: approveBond });
        }],
        ["the send of an order signed by both (commitOrder)", SELLER, "confirm-commit", (flow) => {
            const p = preview();
            return flow.commitOrder({ commitment: p.commitment, agreement: p.agreement, buyerSig: BUYER_SIG, sellerSig: SIG }, { beforeBroadcast: approveBond });
        }],
        ["the counter-signature of a draft (counterSignAndReturn)", SELLER, "confirm", (flow) => {
            const p = preview();
            return flow.counterSignAndReturn({ commitment: p.commitment, agreement: p.agreement });
        }],
        ["the quote of a quote request (quoteAndReturn)", SELLER, "confirm", (flow) => flow.quoteAndReturn(quoteRequestAt500(), 300n)],
        ["the buyer's signature (signAndShare)", BUYER, "confirm", (flow) => flow.signAndShare(preview())],
    ];

    describe.each(ACTS)("%s", (_name, wallet, confirmAct, act) => {
        it.each([
            ["the deadline passes while the preview is open", { timestamp: DEADLINE + 1n }, DEADLINE_PASSED_TEXT],
            ["the chain's time cannot be read at the confirm", null, CHAIN_TIME_UNREAD_TEXT],
        ] as const)("%s: no signature and no bond approval is requested, nothing is sent, and the flow says why", async (_case, atConfirm, text) => {
            const sent: unknown[] = [];
            await sellerSendingSealed(async (message: unknown) => { sent.push(message); }, async () => {
                s.address = wallet;
                // Offered while the deadline stands; the chain moves with the preview open.
                s.onConfirm = () => { s.block = atConfirm; };
                const { result } = renderHook(() => useOrderCommitmentFlow());
                const { caught } = await run(() => act(result.current));
                expect((caught as Error).message).toBe(text);
                // The confirm was the last thing that happened: the wallet was asked for nothing.
                expect(s.acts).toEqual([confirmAct]);
                expect(s.typedData).toEqual([]);
                expect(approveBond).not.toHaveBeenCalled();
                expect(commitSignedOrder).not.toHaveBeenCalled();
                expect(shareSignedOrder).not.toHaveBeenCalled();
                expect(sent).toEqual([]);
                expect(result.current.error).toBe(text);
                expect(result.current.step).toBe("error");
            });
        });
    });

    it("at the deadline's own second the accept goes on: the signature, then the bond approval, then the commit", async () => {
        s.address = SELLER;
        s.onConfirm = () => { s.block = { timestamp: DEADLINE }; };
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const { caught } = await run(() => ACTS[0][3](result.current));
        expect(caught).toBeUndefined();
        expect(s.acts).toEqual(["confirm", "sign:Commitment", "approve"]);
        expect(commitSignedOrder).toHaveBeenCalledTimes(1);
        expect(result.current.step).toBe("done");
    });

    it.each(ACTS.slice(0, 2))("%s: an order the chain already holds committed sends no bond approval and no commit", async (_name, wallet, _confirm, act) => {
        s.address = wallet;
        s.committed = [commitmentOrderHash(preview().commitment, 31337)];
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const { caught } = await run(() => act(result.current));
        expect((caught as Error).message).toBe("This order is already committed on the chain, so there is nothing to sign or submit.");
        expect(s.acts).not.toContain("approve");
        expect(commitSignedOrder).not.toHaveBeenCalled();
    });

    it("with the bond already authorized, a committed order goes on to the simulation, and the page shows the Core's refusal", async () => {
        s.address = SELLER;
        s.committed = [commitmentOrderHash(preview().commitment, 31337)];
        // What an act card hands the flow when the allowance covers the bond: no approval, so nothing is asked first.
        const covered = vi.fn(async () => undefined);
        commit.mockRejectedValueOnce(new BaseError("reverted", { cause: revertOf(CORE_ABI, "ProcessAlreadyExists") }));
        commitSignedOrder.mockImplementationOnce(async ({ payload, commit: broadcast }) =>
            broadcast(payload.commitment, payload.buyerSig as Hex, payload.sellerSig as Hex));
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const p = preview();
        await run(() => result.current.commitOrder({ commitment: p.commitment, agreement: p.agreement, buyerSig: BUYER_SIG, sellerSig: SIG }, { beforeBroadcast: covered }));
        expect(commit).toHaveBeenCalledTimes(1);
        expect(result.current.error).toBe(FIGARO_ERROR_MESSAGES.ProcessAlreadyExists);
    });

    it("a commit history that cannot be read decides nothing: the send goes on, and the Core judges", async () => {
        s.address = SELLER;
        s.committed = null;
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const { caught } = await run(() => ACTS[1][3](result.current));
        expect(caught).toBeUndefined();
        expect(commitSignedOrder).toHaveBeenCalledTimes(1);
    });

    it("the two refusals are the words the act cards hold an order with", () => {
        expect(DEADLINE_PASSED_TEXT).toBe("Its deadline has passed on the chain, so this order can no longer be sent.");
        expect(CHAIN_TIME_UNREAD_TEXT).toBe("The chain\u2019s time could not be read, so it is not known whether the deadline has passed; nothing is offered until it is read.");
    });

    it("a share held for a seller whose key its wallet did not sign tells onNotSent that case, not a missing key", async () => {
        sessionStorage.clear();
        const { UnboundSealingKeyError } = await import("@/lib/data/handoff/sealedOrders");
        shareSignedOrder.mockImplementationOnce(async () => { throw new UnboundSealingKeyError(SELLER, "unsigned"); });
        const onNotSent = vi.fn();
        const { result } = renderHook(() => useOrderCommitmentFlow());
        const { value } = await run(() => (result.current.signAndShare as (...a: unknown[]) => Promise<CommitmentPayload>)(preview(), undefined, { onNotSent }));
        expect(onNotSent).toHaveBeenCalledWith(value, "unbound-sealing-key");
    });
});
