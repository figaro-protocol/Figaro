/**
 * useHandoffMessageSigner — the one signer of a `HandoffMessage`, the
 * connected wallet's typed-data signature. It signs the reply key a party
 * seals into an order it sends (`signReplyKey`), and the counterparty that
 * opens the order finds that reply key accepted and answers to it; the answer
 * then opens with the sender's kept sealing key and reaches the order it
 * answers. With no wallet client it is null, and nothing is signed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { privateKeyToAccount } from "viem/accounts";
import { signedKeyRead } from "../support/signedSealingKey";
import { serializeCommitmentPayload, type CommitmentPayload } from "@figaro-protocol/sdk/agent";
import { generateOrderKeypair, signedSealingKey, verifyPublishedSealingKey } from "@figaro-protocol/sdk/handoff";

const BUYER = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const SELLER = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
const CHAIN_ID = 31337;

/** The wallet client wagmi answers: the buyer's local account, or none. */
const wallet = vi.hoisted(() => ({ connected: true, asked: 0 }));
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ chainId: 31337 }, {
    useWalletClient: () => ({
        data: wallet.connected
            ? {
                signTypedData: async (typedData: Parameters<typeof BUYER.signTypedData>[0]) => {
                    wallet.asked += 1;
                    return BUYER.signTypedData(typedData);
                },
            }
            : undefined,
    }),
}));
// The order's domain needs a core contract.
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { core: "0x00000000000000000000000000000000000000c0" }));

import { useHandoffMessageSigner, useSealingKeySigner } from "@/lib/data/handoff/useCeremonyChannel";
import {
    answerDestination,
    openInbound,
    prepareOrder,
    resetSealedOrderRoutes,
    signReplyKey,
    type SealingKeyReader,
} from "@/lib/data/handoff/sealedOrders";
import { heldSealingKey, keepSealingKey } from "@/lib/core/witnessContent";
import { commitmentOrderHash } from "@/lib/core/signedCommitment";

const DRAFT = {
    commitment: {
        processId: `0x${"00".repeat(32)}`,
        buyer: BUYER.address,
        seller: SELLER.address,
        token: "0x00000000000000000000000000000000000000c1",
        payment: 25n,
        runningTotal: 25n,
        checkoutHash: `0x${"22".repeat(32)}`,
        salt: 7n,
        commitDeadline: 1_893_456_000n,
    },
    agreement: { clauses: [{ id: "figaro-delivery", fields: { note: "AGREEMENT-TEXT-MARKER" } }] },
} as unknown as CommitmentPayload;

const buyerHolder = { address: BUYER.address, chainId: CHAIN_ID };
const sellerHolder = { address: SELLER.address, chainId: CHAIN_ID };
const sellerKey = generateOrderKeypair();
/** The seller's profile publishes its key; the buyer's publishes none. */
const readKey: SealingKeyReader = async (member) =>
    member.toLowerCase() === SELLER.address.toLowerCase()
        ? signedKeyRead(SELLER.address, sellerKey.publicKeyHex, CHAIN_ID)
        : { status: "absent" };

beforeEach(() => {
    localStorage.clear();
    resetSealedOrderRoutes();
    wallet.connected = true;
    wallet.asked = 0;
    keepSealingKey(sellerHolder, { publicKeyHex: sellerKey.publicKeyHex, privateKeyHex: sellerKey.privateKeyHex });
});
afterEach(() => localStorage.clear());

describe("useHandoffMessageSigner", () => {
    it("is null with no wallet client, so nothing can be signed", () => {
        wallet.connected = false;
        const { result } = renderHook(() => useHandoffMessageSigner());
        expect(result.current).toBeNull();
    });

    it("useHandoffMessageSigner signs the reply key once; the seller opens the order, answers to that key, and the answer opens under the order it answers", async () => {
        const { result } = renderHook(() => useHandoffMessageSigner());
        const signer = result.current!;
        const orderId = commitmentOrderHash(DRAFT.commitment, CHAIN_ID);

        // The buyer: one wallet signature over its reply key, which is the
        // sealing key this browser now keeps for it.
        const reply = await signReplyKey({ payload: DRAFT, holder: buyerHolder, recipientAddress: SELLER.address, signer });
        expect(wallet.asked).toBe(1);
        expect(reply.publicKeyHex).toBe(heldSealingKey(buyerHolder)!.publicKeyHex);
        const sent = await prepareOrder({
            payload: DRAFT, recipientAddress: SELLER.address, readKey, orderId, reply, awaitAnswer: true, senderAddress: BUYER.address, chainId: CHAIN_ID,
        });
        expect(sent.form).toBe("sealed");
        if (sent.form !== "sealed") return;
        expect(JSON.stringify(sent.message)).not.toContain("AGREEMENT-TEXT-MARKER");

        // The seller opens it with its kept key, and its answer goes to the
        // reply key the buyer signed, though the buyer publishes no key.
        const opened = await openInbound(sent.message, sellerHolder);
        expect(opened.status).toBe("opened");
        if (opened.status !== "opened") return;
        expect(opened.opened.replyTo).toBe(reply.publicKeyHex);
        expect(await answerDestination({ orderId, counterparty: BUYER.address, readKey, chainId: CHAIN_ID })).toBe("reply-key");
        const countersigned = { ...DRAFT, sellerSig: "0xabcdef" } as CommitmentPayload;
        const answer = await prepareOrder({ payload: countersigned, recipientAddress: BUYER.address, readKey, orderId, chainId: CHAIN_ID });
        expect(answer.form).toBe("sealed");
        if (answer.form !== "sealed") return;
        expect(answer.message.threadId).toBe(sent.message.threadId);
        expect(JSON.stringify(answer.message)).not.toContain("AGREEMENT-TEXT-MARKER");

        // The buyer opens the answer with its kept key, under the draft's order id.
        const back = await openInbound(answer.message, buyerHolder);
        expect(back.status).toBe("opened");
        if (back.status !== "opened") return;
        expect(back.orderId).toBe(orderId);
        expect(back.payload).toBe(serializeCommitmentPayload(countersigned));
    });
});

describe("useSealingKeySigner", () => {
    it("is null with no wallet client, so no key can be bound", () => {
        wallet.connected = false;
        const { result } = renderHook(() => useSealingKeySigner());
        expect(result.current).toBeNull();
    });

    it("useSealingKeySigner asks the wallet once, and the signed key holds for that wallet on that chain alone", async () => {
        const { result } = renderHook(() => useSealingKeySigner());
        const key = generateOrderKeypair();
        const field = await signedSealingKey({
            member: BUYER.address, chainId: CHAIN_ID, publicKeyHex: key.publicKeyHex, sign: result.current!,
        });
        expect(wallet.asked).toBe(1);
        expect((await verifyPublishedSealingKey(field, { member: BUYER.address, chainId: CHAIN_ID })).status).toBe("present");
        expect((await verifyPublishedSealingKey(field, { member: SELLER.address, chainId: CHAIN_ID })).status).not.toBe("present");
        expect((await verifyPublishedSealingKey(field, { member: BUYER.address, chainId: 1 })).status).not.toBe("present");
    });
});
