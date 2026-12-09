/**
 * useCeremonyChannel takes a key or a sealed blob from the order's
 * counterparty alone: the message must name the counterparty as its sender
 * and its wallet signature must verify (`verifyHandoffMessage`). Anyone can
 * write to the channel; only those messages reach the ceremony.
 *
 * The messages are signed by real wallet keys under the order's deployment,
 * and the SDK's own verifier judges them.
 *
 * Proves: a third wallet's message, signed by its own key and naming itself,
 * sets nothing; the counterparty's signed message sets the peer key and the
 * blob. A message naming the counterparty but signed by another key, and one
 * signed for another recipient or deployment, are held by
 * `ceremonySignedMessages.test.tsx`. Does not prove: the secrecy of the
 * sealing itself, which is the SDK's (`sdk/tests/handoff.test.ts`, golden
 * vectors).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { handoffMessageTypedData, type AuthenticatedEcdhMessage } from "@figaro-protocol/sdk/handoff";
import { TEST_DEPLOYMENT } from "../support/recordingChannel";

type Listener = (msg: AuthenticatedEcdhMessage) => void;
const h = vi.hoisted(() => ({
    pubkey: [] as ((msg: unknown) => void)[],
    wrapped: [] as ((msg: unknown) => void)[],
    verdicts: [] as { accepted: boolean; refusal?: string }[],
}));
const channel = {
    onEcdhPubkey: (_id: string, cb: Listener) => { h.pubkey.push(cb as (m: unknown) => void); return () => undefined; },
    onWrappedKey: (_id: string, cb: Listener) => { h.wrapped.push(cb as (m: unknown) => void); return () => undefined; },
};

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ client: () => ({}) }));
vi.mock("@/lib/data/handoff/channel", () => ({ getHandoffChannel: async () => channel }));
vi.mock("@/lib/data/handoff/ecdh", () => ({ getOrderEcdhKeypair: () => null }));
vi.mock("@/lib/data/handoff/handoffAnchorState", () => ({ attestationAnchorMatches: async () => true }));
// The SDK's verifier itself, with each verdict recorded so a test waits
// until every message has been judged.
vi.mock("@figaro-protocol/sdk/handoff", async (importOriginal) => {
    const sdk = await importOriginal<typeof import("@figaro-protocol/sdk/handoff")>();
    return {
        ...sdk,
        verifyHandoffMessage: async (...args: Parameters<typeof sdk.verifyHandoffMessage>) => {
            const verdict = await sdk.verifyHandoffMessage(...args);
            h.verdicts.push(verdict);
            return verdict;
        },
    };
});

import { useCeremonyChannel } from "@/lib/data/handoff/useCeremonyChannel";

const ME_ACCOUNT = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const PEER_ACCOUNT = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
const THIRD_ACCOUNT = privateKeyToAccount("0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6");
const ME = ME_ACCOUNT.address;
const PEER = PEER_ACCOUNT.address;
const CEREMONY = "order-1";
const decrypt = async ({ blobB64 }: { blobB64: string }) => `decrypted:${blobB64}`;
const expectedAnchor = () => null;

/** One offer and one answer: `signer`'s signature over the fields that name
 *  `sender` and `recipient`, as a wallet signs them under the order's
 *  deployment. */
async function emit(signer: PrivateKeyAccount, sender: `0x${string}`, tag: string, recipient: `0x${string}` = ME) {
    const ts = Date.now();
    const sign = (kind: AuthenticatedEcdhMessage["type"], body: string) => signer.signTypedData(
        handoffMessageTypedData({ kind, ceremony: CEREMONY, sender, recipient, ts, body }, TEST_DEPLOYMENT),
    );
    const pubKeyHex = `0x${tag}`;
    const wrappedKeyB64 = `blob-${tag}`;
    const offer: AuthenticatedEcdhMessage = { type: "ECDH_PUBKEY", orderId: CEREMONY, pubKeyHex, senderAddress: sender, sig: await sign("ECDH_PUBKEY", pubKeyHex), ts };
    const answer: AuthenticatedEcdhMessage = { type: "ECDH_WRAPPED_KEY", orderId: CEREMONY, wrappedKeyB64, senderAddress: sender, sig: await sign("ECDH_WRAPPED_KEY", wrappedKeyB64), ts };
    for (const cb of h.pubkey) cb(offer);
    for (const cb of h.wrapped) cb(answer);
}

async function mounted() {
    const hook = renderHook(() => useCeremonyChannel<string>({
        address: ME, enabled: true, ceremonyId: CEREMONY, orderHash: CEREMONY, contract: TEST_DEPLOYMENT.contract, counterparty: PEER, decrypt, expectedAnchor,
    }));
    await waitFor(() => expect(h.pubkey.length).toBe(1));
    return hook;
}

/** The refusals of the offer and the answer, once both are judged. */
async function refusals(): Promise<(string | undefined)[]> {
    await waitFor(() => expect(h.verdicts).toHaveLength(2));
    // Let the hook act on the verdicts it was handed.
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    return h.verdicts.map((v) => v.refusal);
}

describe("useCeremonyChannel accepts the counterparty's signed messages only", () => {
    beforeEach(() => {
        h.pubkey.length = 0;
        h.wrapped.length = 0;
        h.verdicts.length = 0;
    });

    it("a third wallet's message, though its own signature verifies, sets nothing", async () => {
        const { result } = await mounted();
        await emit(THIRD_ACCOUNT, THIRD_ACCOUNT.address, "third");
        expect(await refusals()).toEqual(["wrong-sender", "wrong-sender"]);
        expect(result.current.peerPubKey).toBeNull();
        expect(result.current.received).toBeNull();
    });

    it("the counterparty's signed message sets the peer key and the blob", async () => {
        const { result } = await mounted();
        await emit(PEER_ACCOUNT, PEER, "peer");
        await waitFor(() => expect(result.current.received).toBe("decrypted:blob-peer"));
        expect(result.current.peerPubKey).toBe("0xpeer");
    });
});
