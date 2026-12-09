import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_HANDOFF_MESSAGING_SERVICE } from "@/lib/data/handoff/handoffMessagingService";
import { serializeCommitmentPayload, type CommitmentPayload } from "@figaro-protocol/sdk/agent";
import { generateOrderKeypair } from "@figaro-protocol/sdk/handoff";
import { prepareOrder } from "@/lib/data/handoff/sealedOrders";
import { keepSealingKey } from "@/lib/core/witnessContent";
import { commitmentOrderHash } from "@/lib/core/signedCommitment";
import { signedKeyRead } from "../support/signedSealingKey";

const onAnyCommitmentPayloadMock = vi.fn();
const onAnySealedOrderMock = vi.fn();
const getHandoffChannelMock = vi.fn();

// The order hash a sealed order is delivered under needs a core domain.
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { core: "0x00000000000000000000000000000000000000c0" }));
vi.mock("@/lib/data/handoff/channel", () => ({
    getHandoffChannel: (...args: unknown[]) => getHandoffChannelMock(...args),
}));

describe("handoffMessagingService", () => {
    beforeEach(() => {
        onAnyCommitmentPayloadMock.mockReset();
        onAnySealedOrderMock.mockReset();
        onAnySealedOrderMock.mockReturnValue(() => undefined);
        getHandoffChannelMock.mockReset();
        getHandoffChannelMock.mockResolvedValue({
            onAnyCommitmentPayload: (...args: unknown[]) => onAnyCommitmentPayloadMock(...args),
            onAnySealedOrder: (...args: unknown[]) => onAnySealedOrderMock(...args),
        });
    });

    it("bridges wallet signMessage into coordination channel resolution", async () => {
        const walletClient = {
            signMessage: vi.fn().mockResolvedValue("0xabc123"),
        };

        await DEFAULT_HANDOFF_MESSAGING_SERVICE.getChannel({
            address: "0x1234",
            walletClient,
        });

        expect(getHandoffChannelMock).toHaveBeenCalledTimes(1);
        const [, signMessage] = getHandoffChannelMock.mock.calls[0];
        expect(typeof signMessage).toBe("function");
        await expect(signMessage("hello")).resolves.toBe("0xabc123");
        expect(walletClient.signMessage).toHaveBeenCalledWith({ message: "hello" });
    });

    it("has no unsealed send: the one send it offers is the sealed order's", () => {
        expect("sendCommitmentPayload" in DEFAULT_HANDOFF_MESSAGING_SERVICE).toBe(false);
        expect(typeof DEFAULT_HANDOFF_MESSAGING_SERVICE.sendSealedOrder).toBe("function");
    });

    it("delegates any-commitment subscriptions, unsealed and sealed, and one handle unsubscribes both", async () => {
        const unsubscribe = vi.fn();
        const unsubscribeSealed = vi.fn();
        const callback = vi.fn();
        onAnyCommitmentPayloadMock.mockReturnValue(unsubscribe);
        onAnySealedOrderMock.mockReturnValue(unsubscribeSealed);

        const result = await DEFAULT_HANDOFF_MESSAGING_SERVICE.subscribeAnyCommitmentPayload({
            address: "0x1234",
            callback,
        });

        expect(onAnyCommitmentPayloadMock).toHaveBeenCalledWith(callback);
        expect(onAnySealedOrderMock).toHaveBeenCalledTimes(1);
        result();
        expect(unsubscribe).toHaveBeenCalledTimes(1);
        expect(unsubscribeSealed).toHaveBeenCalledTimes(1);
    });

    it("a sealed order is opened with the kept key and delivered under its order hash; one no kept key opens is reported unopened", async () => {
        const SELLER = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8";
        const key = generateOrderKeypair();
        const order = {
            commitment: {
                processId: `0x${"00".repeat(32)}`, buyer: "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266", seller: SELLER,
                token: "0x00000000000000000000000000000000000000c1", payment: 5n, runningTotal: 5n,
                checkoutHash: `0x${"22".repeat(32)}`, salt: 3n, commitDeadline: 1_893_456_000n,
            },
            agreement: { clauses: [] },
            buyerSig: "0xabcdef",
        } as unknown as CommitmentPayload;
        const sealed = await prepareOrder({
            payload: order, recipientAddress: SELLER, orderId: "o",
            readKey: async (member) => signedKeyRead(member, key.publicKeyHex), chainId: 31337,
        });
        if (sealed.form !== "sealed") throw new Error("expected a sealed order");
        let deliver: (m: unknown) => void = () => undefined;
        onAnySealedOrderMock.mockImplementation((cb: (m: unknown) => void) => { deliver = cb; return () => undefined; });
        onAnyCommitmentPayloadMock.mockReturnValue(() => undefined);
        const callback = vi.fn();
        const onSealedUnopened = vi.fn();
        localStorage.clear();
        await DEFAULT_HANDOFF_MESSAGING_SERVICE.subscribeAnyCommitmentPayload({
            address: SELLER, callback, onSealedUnopened, chainId: () => 31337,
        });

        // No key kept for the seller yet: reported, never read.
        deliver(sealed.message);
        await vi.waitFor(() => expect(onSealedUnopened).toHaveBeenCalledWith(sealed.message.threadId, "no-key"));
        expect(callback).not.toHaveBeenCalled();

        // With the key kept, the same message opens and reaches the inbox.
        keepSealingKey({ address: SELLER, chainId: 31337 }, { publicKeyHex: key.publicKeyHex, privateKeyHex: key.privateKeyHex });
        deliver(sealed.message);
        await vi.waitFor(() => expect(callback).toHaveBeenCalledTimes(1));
        expect(callback.mock.calls[0]![0]).toBe(serializeCommitmentPayload(order));
        expect(callback.mock.calls[0]![1]).toBe(commitmentOrderHash(order.commitment, 31337));

        // The same sealed bytes on another thread id are refused, and said so.
        deliver({ ...sealed.message, threadId: `0x${"9d".repeat(32)}` });
        await vi.waitFor(() => expect(onSealedUnopened).toHaveBeenCalledWith(`0x${"9d".repeat(32)}`, "refused"));
        expect(callback).toHaveBeenCalledTimes(1);
        localStorage.clear();
    });

    it("a sealed order that reaches a page with no chain id is reported, never dropped in silence", async () => {
        let deliver: (m: unknown) => void = () => undefined;
        onAnySealedOrderMock.mockImplementation((cb: (m: unknown) => void) => { deliver = cb; return () => undefined; });
        onAnyCommitmentPayloadMock.mockReturnValue(() => undefined);
        const onSealedUnopened = vi.fn();
        await DEFAULT_HANDOFF_MESSAGING_SERVICE.subscribeAnyCommitmentPayload({
            address: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8", callback: vi.fn(), onSealedUnopened, chainId: () => undefined,
        });
        const threadId = `0x${"ab".repeat(32)}`;
        deliver({ type: "SEALED_COMMITMENT_PAYLOAD", threadId, ephemeralPublicKeyHex: generateOrderKeypair().publicKeyHex, sealedB64: "AAAA" });
        expect(onSealedUnopened).toHaveBeenCalledWith(threadId, "no-chain");
    });

});