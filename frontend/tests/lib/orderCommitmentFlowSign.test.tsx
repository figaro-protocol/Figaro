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
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import {
    COMMITMENT_TYPES,
    buildDomain,
    buildOrderAgreement,
    computeCheckoutHash,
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
import { specSource } from "@/lib/shared/clauseSpecSource";
import type { FundingQuote } from "@/lib/composability/swapFunding";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";

const BUYER = ANVIL_ACCOUNTS[1] as Hex;
const SELLER = ANVIL_ACCOUNTS[2] as Hex;
const CURRENCY = `0x${"ab".repeat(20)}` as Hex;
const INPUT_TOKEN = `0x${"1a".repeat(20)}` as Hex;
const CORE = "0x00000000000000000000000000000000000000c0" as Hex;
const SIG = `0x${"11".repeat(65)}` as Hex;
const BUYER_SIG = `0x${"22".repeat(65)}` as Hex;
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
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => s.address, client: () => s.client }, {
    useWalletClient: () => ({ data: null }),
    useSignTypedData: () => ({
        signTypedDataAsync: async (typedData: { primaryType: string; domain: unknown; message: Record<string, unknown> }) => {
            if (s.signFails !== null) throw s.signFails;
            s.typedData.push(typedData);
            s.acts.push(`sign:${typedData.primaryType}`);
            return `0x${"11".repeat(65)}`;
        },
    }),
}));
// The buyer's member profile, read before a seller answers for where the
// answer goes: no profile (so no sealing key), a profile publishing `key`, or
// a read that fails.
const buyerProfile = vi.hoisted(() => ({ read: "absent" as "absent" | "with-key" | "failed", key: "" }));
vi.mock("@/lib/registries/membersRegistryIndexer", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/membersRegistryIndexer")>()),
    getMemberMetadataURI: async () => {
        if (buyerProfile.read === "failed") throw new Error("the node did not answer");
        return buyerProfile.read === "with-key" ? "ipfs://buyer-profile" : null;
    },
}));
vi.mock("@/lib/registries/profileFetcher", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/profileFetcher")>()),
    fetchMemberProfile: async () => ({ name: "Buyer", handoffSealingKey: await (await import("../support/signedSealingKey")).signedKeyFor("0x70997970C51812dc3A010C7d01b50e0d17dc79C8", buyerProfile.key) }),
}));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { core: "0x00000000000000000000000000000000000000c0" }));
// The counterparty's signature and the seller's binding are each pinned by
// their own tests (sellerBoundAssembly, signGateDesignRead); here they pass.
vi.mock("@figaro-protocol/sdk", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@figaro-protocol/sdk")>()),
    verifyCommitmentSignature: async () => true,
    checkSellerBindsProcess: async () => ({ ok: true }),
}));
// The draft gate is pinned by its own tests; here a draft passes it.
vi.mock("@figaro-protocol/sdk/agent", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@figaro-protocol/sdk/agent")>()),
    validateDraft: async () => ({ ok: true }),
}));
const confirm = vi.fn(async (..._args: unknown[]) => { s.acts.push("confirm"); return true; });
const commitConfirm = vi.fn(async (..._args: unknown[]) => { s.acts.push("confirm-commit"); return true; });
vi.mock("@/lib/checkout/orderPreview", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/checkout/orderPreview")>()),
    requestSignConfirmation: (...args: unknown[]) => confirm(...args),
    requestCommitConfirmation: (...args: unknown[]) => commitConfirm(...args),
}));
const quoteFundingLeg = vi.fn(async (args: { inputToken: Hex; currency: Hex; bondAmount: bigint; deadline: bigint; chainId: number; slippageBps?: number }): Promise<FundingQuote> => {
    s.acts.push("quote");
    return {
        inputToken: args.inputToken, currency: args.currency, router: `0x${"d0".repeat(20)}`,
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
    const { agreement } = buildOrderAgreement(BUYER, SELLER, {
        [keyOf("figaro-commerce")]: {
            lineItems: [{ itemId: "item-1", name: "Item", quantity: 1, unitPrice: payment.toString() }],
        },
    }, specSource());
    const checkoutHash = computeCheckoutHash(agreement);
    const commitment: Commitment = {
        processId: `0x${"0f".repeat(32)}` as Hex,
        buyer: BUYER, seller: SELLER, token: CURRENCY,
        payment, runningTotal, checkoutHash, salt: 9n, commitDeadline: 9_999_999_999n,
    };
    return { agreement, checkoutHash, commitment };
}

async function run<T>(act_: () => Promise<T>): Promise<{ value?: T; caught?: unknown }> {
    let out: { value?: T; caught?: unknown } = {};
    await act(async () => {
        try { out = { value: await act_() }; } catch (e) { out = { caught: e }; }
    });
    return out;
}

beforeAll(async () => { await primeClauseSpecs(["figaro-commerce"]); });
beforeEach(() => {
    sessionStorage.clear();
    s.address = BUYER;
    s.client = { chain: { id: 31337 } };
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
                processId: p.commitment.processId, buyer: BUYER, seller: SELLER, token: CURRENCY,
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
            publicClient: s.client, chainId: 31337, inputToken: INPUT_TOKEN, currency: CURRENCY,
            bondAmount: 200n, deadline: 9_999_999_999n, slippageBps: 300,
        });
        // The confirm's swap summary is the quote's figures and the signing party, nothing else.
        expect(confirm).toHaveBeenCalledWith(p.commitment, p.agreement, { inputToken: INPUT_TOKEN, currency: CURRENCY, maxInput: 207n, slippageBps: 300, party: BUYER }, [], null);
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
        s.address = SELLER;
        const handoff = services.handoffMessaging as Record<string, unknown>;
        handoff.sendSealedOrder = (message: Parameters<ReturnType<typeof createNullChannel>["sendSealedOrder"]>[0]) =>
            createNullChannel().sendSealedOrder(message);
        // The buyer publishes a sealing key: the answer goes sealed, to the floor.
        buyerProfile.read = "with-key";
        buyerProfile.key = generateOrderKeypair().publicKeyHex;
        try {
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
        } finally {
            delete handoff.sendSealedOrder;
            buyerProfile.read = "absent";
        }
    });
});

describe("counterSignAndReturn — a countersignature that leaves", () => {
    it("keeps the seller's own copy as sent, since the sealed answer never comes back to it", async () => {
        s.address = SELLER;
        const sent: unknown[] = [];
        const handoff = services.handoffMessaging as Record<string, unknown>;
        handoff.sendSealedOrder = async (message: unknown) => { sent.push(message); };
        buyerProfile.read = "with-key";
        buyerProfile.key = generateOrderKeypair().publicKeyHex;
        try {
            const p = preview();
            const draft: CommitmentPayload = { commitment: p.commitment, agreement: p.agreement };
            const { result } = renderHook(() => useOrderCommitmentFlow());
            const { value } = await run(() => result.current.counterSignAndReturn(draft));
            expect(sent).toHaveLength(1);
            expect(result.current.step).toBe("awaiting-buyer");
            expect(Object.values(sentOrders(SELLER)).map(deserializeCommitmentPayload)).toEqual([value]);
        } finally {
            delete handoff.sendSealedOrder;
            buyerProfile.read = "absent";
        }
    });
});

describe("quoteAndReturn — a quote that leaves", () => {
    it("keeps the seller's own copy of the quoted order as sent, in the tab's store, since the sealed answer never comes back to it", async () => {
        s.address = SELLER;
        const sent: unknown[] = [];
        const handoff = services.handoffMessaging as Record<string, unknown>;
        handoff.sendSealedOrder = async (message: unknown) => { sent.push(message); };
        buyerProfile.read = "with-key";
        buyerProfile.key = generateOrderKeypair().publicKeyHex;
        try {
            const p = preview(500n, 500n);
            const request: CommitmentPayload = {
                commitment: p.commitment, agreement: p.agreement,
                quoteRequest: { pricedFields: [{ clause: keyOf("figaro-commerce"), path: "lineItems.0.unitPrice" }] },
            };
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
        } finally {
            delete handoff.sendSealedOrder;
            buyerProfile.read = "absent";
        }
    });

    it("the kept quote reads back for the seller under the quoted order's hash, never the request's, and for no other wallet", async () => {
        s.address = SELLER;
        const handoff = services.handoffMessaging as Record<string, unknown>;
        handoff.sendSealedOrder = async () => undefined;
        buyerProfile.read = "with-key";
        buyerProfile.key = generateOrderKeypair().publicKeyHex;
        try {
            const p = preview(500n, 500n);
            const request: CommitmentPayload = {
                commitment: p.commitment, agreement: p.agreement,
                quoteRequest: { pricedFields: [{ clause: keyOf("figaro-commerce"), path: "lineItems.0.unitPrice" }] },
            };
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
        } finally {
            delete handoff.sendSealedOrder;
            buyerProfile.read = "absent";
        }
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
        expect(quoteFundingLeg.mock.calls[0][0]).toMatchObject({ inputToken: INPUT_TOKEN, currency: CURRENCY, bondAmount: 600n, slippageBps: 50 });
        expect(confirm).toHaveBeenCalledWith(p.commitment, p.agreement, { inputToken: INPUT_TOKEN, currency: CURRENCY, maxInput: 607n, slippageBps: 50, party: SELLER }, [], FEE_CONFIRMATION);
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
            { inputToken: INPUT_TOKEN, currency: CURRENCY, maxInput: 211n, party: BUYER },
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
            { inputToken: INPUT_TOKEN, currency: CURRENCY, maxInput: 607n, slippageBps: 50, party: SELLER },
            [{ inputToken: INPUT_TOKEN, currency: CURRENCY, maxInput: 211n, party: BUYER }],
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
            { inputToken: INPUT_TOKEN, currency: CURRENCY, maxInput: 211n, party: BUYER },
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
