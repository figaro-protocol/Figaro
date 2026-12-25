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
import { act, waitFor } from "@testing-library/react";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { handoffMessageTypedData, type AuthenticatedEcdhMessage } from "@figaro-protocol/sdk/handoff";
import { TEST_DEPLOYMENT } from "../support/recordingChannel";

const h = vi.hoisted(() => ({
    verdicts: [] as { accepted: boolean; refusal?: string }[],
}));

vi.mock("@/lib/data/handoff/ecdh", () => ({ getOrderEcdhKeypair: () => null }));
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

import { deliver, mountedCeremony, resetListeners } from "../support/ceremonyChannelHarness";
import { ANVIL_KEYS } from "../anvilAccounts";

const ME_ACCOUNT = privateKeyToAccount(ANVIL_KEYS[1]);
const PEER_ACCOUNT = privateKeyToAccount(ANVIL_KEYS[2]);
const THIRD_ACCOUNT = privateKeyToAccount(ANVIL_KEYS[3]);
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
    deliver(offer, answer);
}

const mounted = () => mountedCeremony({ address: ME, ceremonyId: CEREMONY, counterparty: PEER, decrypt, expectedAnchor });

/** The refusals of the offer and the answer, once both are judged. */
async function refusals(): Promise<(string | undefined)[]> {
    await waitFor(() => expect(h.verdicts).toHaveLength(2));
    // Let the hook act on the verdicts it was handed.
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    return h.verdicts.map((v) => v.refusal);
}

describe("useCeremonyChannel accepts the counterparty's signed messages only", () => {
    beforeEach(() => {
        resetListeners();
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
