/**
 * The join from a sender's sealed hand-off to its receiver's ceremony: the
 * messages are the ones the ceremony's own send signs with a wallet key and
 * seals with a real key exchange, and `useCeremonyChannel` judges them with
 * the SDK's own signature check (`verifyHandoffMessage`), then opens the
 * blob with the key this wallet sent.
 *
 * Proves: the counterparty's two messages set its key and the opened text;
 * the same key message signed by a third wallet under the counterparty's
 * name, the counterparty's own message with its key replaced, its messages
 * signed for another recipient or under another deployment, set nothing;
 * an earlier answer delivered after a later one replaces nothing, in one
 * subscription, when both are judged at once and the earlier is judged last,
 * or after the subscription opens again for the signer. No
 * signature check and no key is a double here; the transport is
 * (`tests/support/recordingChannel.ts`).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { privateKeyToAccount } from "viem/accounts";
import type { AuthenticatedEcdhMessage, HandoffDeployment } from "@figaro-protocol/sdk/handoff";
import { TEST_DEPLOYMENT, asWireMessage, channelSigner, recordingChannel, type SentMessage } from "../support/recordingChannel";

type Listener = (msg: AuthenticatedEcdhMessage) => void;
const h = vi.hoisted(() => ({
    pubkey: [] as Listener[], wrapped: [] as Listener[], checks: 0, judged: 0,
    /** Hold back the verdict on a message signed at this time. */
    slowAt: undefined as number | undefined,
}));
const listening = {
    onEcdhPubkey: (_id: string, cb: Listener) => { h.pubkey.push(cb); return () => undefined; },
    onWrappedKey: (_id: string, cb: Listener) => { h.wrapped.push(cb); return () => undefined; },
};

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ client: () => ({}) }));
vi.mock("@/lib/data/handoff/channel", () => ({ getHandoffChannel: async () => listening }));
vi.mock("@/lib/data/handoff/handoffAnchorState", () => ({ attestationAnchorMatches: async () => true }));
// The SDK's own check, counted: a test waits until every delivered message
// has its verdict before it reads what the hook shows.
vi.mock("@figaro-protocol/sdk/handoff", async (importOriginal) => {
    const real = await importOriginal<typeof import("@figaro-protocol/sdk/handoff")>();
    return {
        ...real,
        verifyHandoffMessage: async (...args: Parameters<typeof real.verifyHandoffMessage>) => {
            h.checks += 1;
            try {
                const verdict = await real.verifyHandoffMessage(...args);
                if (args[0].ts === h.slowAt) await new Promise((r) => setTimeout(r, 200));
                return verdict;
            } finally {
                h.judged += 1;
            }
        },
    };
});

import { useCeremonyChannel } from "@/lib/data/handoff/useCeremonyChannel";
import { decryptCeremonyBlob, requestCeremonyKey, sendCeremonyBlob } from "@/lib/data/handoff/ceremony";
import { ANVIL_KEYS } from "../anvilAccounts";

const SELLER_ACCOUNT = privateKeyToAccount(ANVIL_KEYS[1]);
const BUYER_ACCOUNT = privateKeyToAccount(ANVIL_KEYS[2]);
const THIRD_ACCOUNT = privateKeyToAccount(ANVIL_KEYS[3]);
const SELLER = SELLER_ACCOUNT.address;
const BUYER = BUYER_ACCOUNT.address;
const CEREMONY = `0x${"cd".repeat(32)}`;
const PLAIN = "the gate code is 4417";

const decrypt = (args: { myAddress: `0x${string}`; blobB64: string }) =>
    decryptCeremonyBlob({ ...args, ceremonyId: CEREMONY });
const expectedAnchor = () => null;

/** The buyer asks and the seller answers, each through the ceremony's own
 *  send. Returns the key the buyer asked with and the seller's two recorded
 *  messages. */
async function sellerAnswers(
    plain = PLAIN,
    answer: { recipient?: `0x${string}`; deployment?: HandoffDeployment } = {},
): Promise<{ buyerPub: string; key: SentMessage; blob: SentMessage }> {
    const asked = recordingChannel();
    const buyerPub = await requestCeremonyKey(asked.channel, {
        myAddress: BUYER, recipientAddress: SELLER, ceremonyId: CEREMONY,
        signAuth: channelSigner(BUYER_ACCOUNT),
    });
    const answered = recordingChannel();
    await sendCeremonyBlob(answered.channel, {
        myAddress: SELLER, recipientAddress: answer.recipient ?? BUYER, ceremonyId: CEREMONY, recipientPubKeyHex: buyerPub, plain,
        signAuth: channelSigner(SELLER_ACCOUNT, answer.deployment),
    });
    return {
        buyerPub,
        key: answered.sent.find((m) => m.kind === "pubkey")!,
        blob: answered.sent.find((m) => m.kind === "blob")!,
    };
}

async function mountedAsBuyer() {
    const hook = renderHook(() => useCeremonyChannel<string>({
        address: BUYER, enabled: true, ceremonyId: CEREMONY, orderHash: CEREMONY, contract: TEST_DEPLOYMENT.contract,
        counterparty: SELLER, decrypt, expectedAnchor,
    }));
    await waitFor(() => expect(h.pubkey.length).toBe(1));
    return hook;
}

const deliver = (key: AuthenticatedEcdhMessage, blob: AuthenticatedEcdhMessage) => {
    for (const cb of h.pubkey) cb(key);
    for (const cb of h.wrapped) cb(blob);
};
/** Every delivered message judged, then time for an accepted one to be
 *  opened and shown. */
const settled = async () => {
    await waitFor(() => expect(h.judged).toBe(h.checks));
    await new Promise((r) => setTimeout(r, 100));
};

describe("useCeremonyChannel over messages the ceremony's own send signed and sealed", () => {
    beforeEach(() => {
        h.pubkey.length = 0;
        h.wrapped.length = 0;
        h.slowAt = undefined;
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
        const { buyerPub, blob } = await sellerAnswers();
        // The third wallet seals to the buyer's own key, so the buyer could
        // open its blob: the signature alone refuses it. Then both messages
        // are relabeled.
        const forged = recordingChannel();
        await sendCeremonyBlob(forged.channel, {
            myAddress: THIRD_ACCOUNT.address, recipientAddress: BUYER, ceremonyId: CEREMONY, recipientPubKeyHex: buyerPub, plain: PLAIN,
            signAuth: channelSigner(THIRD_ACCOUNT),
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
        // The seller's own blob opens without its key message: the blob is
        // signed, and carries all the buyer's key needs.
        for (const cb of h.wrapped) cb(asWireMessage(blob));
        await settled();
        expect(result.current.received).toBe(PLAIN);
        expect(result.current.peerPubKey).toBeNull();
    });

    it("the counterparty's messages signed for another recipient set nothing", async () => {
        const { key, blob } = await sellerAnswers(PLAIN, { recipient: THIRD_ACCOUNT.address });
        const { result } = await mountedAsBuyer();
        deliver(asWireMessage(key), asWireMessage(blob));
        await settled();
        expect(result.current.peerPubKey).toBeNull();
        expect(result.current.received).toBeNull();
    });

    it("the counterparty's messages signed under another deployment set nothing", async () => {
        const { key, blob } = await sellerAnswers(PLAIN, { deployment: { chainId: 1, contract: TEST_DEPLOYMENT.contract } });
        const { result } = await mountedAsBuyer();
        deliver(asWireMessage(key), asWireMessage(blob));
        await settled();
        expect(result.current.peerPubKey).toBeNull();
        expect(result.current.received).toBeNull();
    });

    it("an earlier answer delivered after a later one replaces nothing", async () => {
        const now = vi.spyOn(Date, "now");
        now.mockReturnValue(1_000);
        const first = await sellerAnswers(PLAIN);
        now.mockReturnValue(2_000);
        const corrected = await sellerAnswers("the gate code is 9902");
        now.mockRestore();
        const { result } = await mountedAsBuyer();
        deliver(asWireMessage(corrected.key), asWireMessage(corrected.blob));
        await waitFor(() => expect(result.current.received).toBe("the gate code is 9902"));
        deliver(asWireMessage(first.key), asWireMessage(first.blob));
        await settled();
        expect(result.current.received).toBe("the gate code is 9902");
    });

    it("an earlier answer judged after a later one, both delivered at once, replaces nothing", async () => {
        const now = vi.spyOn(Date, "now");
        now.mockReturnValue(1_000);
        const first = await sellerAnswers(PLAIN);
        now.mockReturnValue(2_000);
        const corrected = await sellerAnswers("the gate code is 9902");
        now.mockRestore();
        const { result } = await mountedAsBuyer();
        h.slowAt = 1_000;
        deliver(asWireMessage(corrected.key), asWireMessage(corrected.blob));
        deliver(asWireMessage(first.key), asWireMessage(first.blob));
        await settled();
        expect(result.current.received).toBe("the gate code is 9902");
    });

    it("an earlier answer delivered after the subscription opens again for the signer replaces nothing", async () => {
        const now = vi.spyOn(Date, "now");
        now.mockReturnValue(1_000);
        const first = await sellerAnswers(PLAIN);
        now.mockReturnValue(2_000);
        const corrected = await sellerAnswers("the gate code is 9902");
        now.mockRestore();
        const signMessage = async () => "0x" as `0x${string}`;
        const { result, rerender } = renderHook(
            ({ signer }: { signer?: (message: string) => Promise<`0x${string}`> }) => useCeremonyChannel<string>({
                address: BUYER, enabled: true, ceremonyId: CEREMONY, orderHash: CEREMONY, contract: TEST_DEPLOYMENT.contract,
                counterparty: SELLER, decrypt, expectedAnchor, signMessage: signer,
            }),
            { initialProps: {} as { signer?: (message: string) => Promise<`0x${string}`> } },
        );
        await waitFor(() => expect(h.pubkey.length).toBe(1));
        deliver(asWireMessage(corrected.key), asWireMessage(corrected.blob));
        await waitFor(() => expect(result.current.received).toBe("the gate code is 9902"));
        // The wallet's signer arrives: the subscription opens again, and the
        // transport hands over the earlier answer.
        rerender({ signer: signMessage });
        await waitFor(() => expect(h.pubkey.length).toBe(2));
        deliver(asWireMessage(first.key), asWireMessage(first.blob));
        await settled();
        expect(result.current.received).toBe("the gate code is 9902");
        expect(result.current.peerPubKey).toBe(corrected.key.value);
    });

    it("the counterparty's key message with the key replaced sets no key", async () => {
        const { key } = await sellerAnswers();
        const other = recordingChannel();
        const otherKey = await requestCeremonyKey(other.channel, {
            myAddress: THIRD_ACCOUNT.address, recipientAddress: BUYER, ceremonyId: CEREMONY,
            signAuth: channelSigner(THIRD_ACCOUNT),
        });
        expect(otherKey).not.toBe(key.value);
        const { result } = await mountedAsBuyer();
        for (const cb of h.pubkey) cb(asWireMessage({ ...key, value: otherKey }));
        await settled();
        expect(result.current.peerPubKey).toBeNull();
    });
});
