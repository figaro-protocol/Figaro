/**
 * The join from a sender's sealed hand-off to its receiver's ceremony: the
 * messages are the ones the ceremony's own send signs with a wallet key and
 * seals with a real key exchange, and `useCeremonyChannel` judges them with
 * the SDK's own signature check (`verifyEcdhMessageAuth`), then opens the
 * blob with the key this wallet sent.
 *
 * Proves: the counterparty's two messages set its key and the opened text;
 * the same key message signed by a third wallet under the counterparty's
 * name, and the counterparty's own message with its key replaced, set
 * nothing. No signature check and no key is a double here; the transport is
 * (`tests/support/recordingChannel.ts`).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { privateKeyToAccount } from "viem/accounts";
import type { AuthenticatedEcdhMessage } from "@figaro-protocol/sdk/handoff";
import { asWireMessage, recordingChannel, type SentMessage } from "../support/recordingChannel";

type Listener = (msg: AuthenticatedEcdhMessage) => void;
const h = vi.hoisted(() => ({ pubkey: [] as Listener[], wrapped: [] as Listener[] }));
const listening = {
    onEcdhPubkey: (_id: string, cb: Listener) => { h.pubkey.push(cb); return () => undefined; },
    onWrappedKey: (_id: string, cb: Listener) => { h.wrapped.push(cb); return () => undefined; },
};

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ client: () => ({}) }));
vi.mock("@/lib/data/handoff/channel", () => ({ getHandoffChannel: async () => listening }));
vi.mock("@/lib/data/handoff/handoffAnchorState", () => ({ attestationAnchorMatches: async () => true }));

import { useCeremonyChannel } from "@/lib/data/handoff/useCeremonyChannel";
import { decryptCeremonyBlob, requestCeremonyKey, sendCeremonyBlob } from "@/lib/data/handoff/ceremony";

const SELLER_ACCOUNT = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const BUYER_ACCOUNT = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
const THIRD_ACCOUNT = privateKeyToAccount("0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6");
const SELLER = SELLER_ACCOUNT.address;
const BUYER = BUYER_ACCOUNT.address;
const CEREMONY = `0x${"cd".repeat(32)}`;
const PLAIN = "the gate code is 4417";

const decrypt = (args: { myAddress: `0x${string}`; senderPubKeyHex: string; blobB64: string }) =>
    decryptCeremonyBlob({ ...args, ceremonyId: CEREMONY });
const expectedAnchor = () => null;

/** The buyer asks and the seller answers, each through the ceremony's own
 *  send. Returns the seller's two recorded messages. */
async function sellerAnswers(): Promise<{ key: SentMessage; blob: SentMessage }> {
    const asked = recordingChannel();
    const buyerPub = await requestCeremonyKey(asked.channel, {
        myAddress: BUYER, recipientAddress: SELLER, ceremonyId: CEREMONY,
        signAuth: (message) => BUYER_ACCOUNT.signMessage({ message }),
    });
    const answered = recordingChannel();
    await sendCeremonyBlob(answered.channel, {
        myAddress: SELLER, recipientAddress: BUYER, ceremonyId: CEREMONY, recipientPubKeyHex: buyerPub, plain: PLAIN,
        signAuth: (message) => SELLER_ACCOUNT.signMessage({ message }),
    });
    return {
        key: answered.sent.find((m) => m.kind === "pubkey")!,
        blob: answered.sent.find((m) => m.kind === "blob")!,
    };
}

async function mountedAsBuyer() {
    const hook = renderHook(() => useCeremonyChannel<string>({
        address: BUYER, enabled: true, ceremonyId: CEREMONY, orderHash: CEREMONY, counterparty: SELLER, decrypt, expectedAnchor,
    }));
    await waitFor(() => expect(h.pubkey.length).toBe(1));
    return hook;
}

const deliver = (key: AuthenticatedEcdhMessage, blob: AuthenticatedEcdhMessage) => {
    for (const cb of h.pubkey) cb(key);
    for (const cb of h.wrapped) cb(blob);
};
const settled = () => new Promise((r) => setTimeout(r, 50));

describe("useCeremonyChannel over messages the ceremony's own send signed and sealed", () => {
    beforeEach(() => {
        h.pubkey.length = 0;
        h.wrapped.length = 0;
        window.sessionStorage.clear();
    });

    it("the counterparty's signed key and sealed blob set its key and the text it sealed", async () => {
        const { key, blob } = await sellerAnswers();
        expect(key.senderAddress).toBe(SELLER);
        const { result } = await mountedAsBuyer();
        deliver(asWireMessage(key), asWireMessage(blob));
        await waitFor(() => expect(result.current.received).toBe(PLAIN));
        expect(result.current.peerPubKey).toBe(key.value);
    });

    it("a key signed by a third wallet under the counterparty's name sets nothing", async () => {
        const { key, blob } = await sellerAnswers();
        // The third wallet signs its own send of the same key, then the message is relabeled.
        const forged = recordingChannel();
        await sendCeremonyBlob(forged.channel, {
            myAddress: THIRD_ACCOUNT.address, recipientAddress: BUYER, ceremonyId: CEREMONY, recipientPubKeyHex: key.value, plain: PLAIN,
            signAuth: (message) => THIRD_ACCOUNT.signMessage({ message }),
        });
        const thirdKey = forged.sent.find((m) => m.kind === "pubkey")!;
        const thirdBlob = forged.sent.find((m) => m.kind === "blob")!;
        const { result } = await mountedAsBuyer();
        deliver(
            asWireMessage({ ...thirdKey, senderAddress: SELLER }),
            asWireMessage({ ...thirdBlob, senderAddress: SELLER }),
        );
        await settled();
        expect(result.current.peerPubKey).toBeNull();
        expect(result.current.received).toBeNull();
        // The seller's real blob alone, without its key, opens nothing either.
        for (const cb of h.wrapped) cb(asWireMessage(blob));
        await settled();
        expect(result.current.received).toBeNull();
    });

    it("the counterparty's key message with the key replaced sets no key", async () => {
        const { key } = await sellerAnswers();
        const other = recordingChannel();
        const otherKey = await requestCeremonyKey(other.channel, {
            myAddress: THIRD_ACCOUNT.address, recipientAddress: BUYER, ceremonyId: CEREMONY,
            signAuth: (message) => THIRD_ACCOUNT.signMessage({ message }),
        });
        expect(otherKey).not.toBe(key.value);
        const { result } = await mountedAsBuyer();
        for (const cb of h.pubkey) cb(asWireMessage({ ...key, value: otherKey }));
        await settled();
        expect(result.current.peerPubKey).toBeNull();
    });
});
