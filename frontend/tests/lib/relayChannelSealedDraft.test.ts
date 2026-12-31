/**
 * The relay adapter sends a draft sealed, and to a seller that publishes no
 * sealing key it sends nothing. It reads only a sealed answer, opened by
 * `handoffMessagingService` and handed over under `SEALED_SENDER_IDENTITY`,
 * as the SDK's `readAnswer` does: an unsealed answer is never taken as the
 * seller's reply.
 *
 * Mutation caught: removing the sender-identity check in the subscription
 * callback of `createRelayCoordinationChannel`
 * (`frontend/lib/data/handoff/relayChannel.ts`) settles the sealed draft with
 * the unsealed answer.
 */
import { describe, expect, it, vi } from "vitest";
import { serializeCommitmentPayload, type CommitmentPayload } from "@figaro-protocol/sdk/agent";
import { generateOrderKeypair } from "@figaro-protocol/sdk/handoff";
import { signedKeyRead } from "../support/signedSealingKey";
import { createRelayCoordinationChannel } from "@/lib/data/handoff/relayChannel";
import { SEALED_SENDER_IDENTITY } from "@/lib/data/handoff/handoffMessagingService";
import { resetSealedOrderRoutes, type SealingKeyReader } from "@/lib/data/handoff/sealedOrders";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";
import { madeUpCommitment } from "../support/madeUpCommitment";
import { SELLER_SIGNATURE } from "../support/signedOrder";

// The order hash the adapter keys a draft by needs a core domain.
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { core: "0x00000000000000000000000000000000000000c0" }));

const SELLER = ANVIL_ACCOUNTS[2];
const BUYER = ANVIL_ACCOUNTS[1];
const CHAIN_ID = 11155111;

const DRAFT = {
    commitment: madeUpCommitment({
        buyer: BUYER, seller: SELLER, token: `0x${"ab".repeat(20)}`, checkoutHash: `0x${"22".repeat(32)}`, commitDeadline: 9_999_999_999n,
    }),
    agreement: { clauses: [] },
} as unknown as CommitmentPayload;
const ANSWER = { ...DRAFT, sellerSig: SELLER_SIGNATURE } as unknown as CommitmentPayload;

/** A carrier that records what went out and lets the test deliver answers. */
function recordingWire() {
    const sent: string[] = [];
    let deliver: ((payload: string, senderIdentity: string) => void) | null = null;
    return {
        sent,
        deliver: (payload: string, senderIdentity: string) => deliver?.(payload, senderIdentity),
        handoffMessaging: {
            sendSealedOrder: async () => { sent.push("sealed"); },
            subscribeCommitmentPayload: async ({ callback }: { callback: (payload: string, senderIdentity: string) => void }) => {
                deliver = callback;
                return () => { deliver = null; };
            },
        },
    };
}

const sellerKey = generateOrderKeypair();
const KEY_PUBLISHED: SealingKeyReader = async (member) => signedKeyRead(member, sellerKey.publicKeyHex, CHAIN_ID);
const NO_KEY: SealingKeyReader = async () => ({ status: "absent" });

function channel(wire: ReturnType<typeof recordingWire>, readKey: SealingKeyReader) {
    return createRelayCoordinationChannel({
        handoffMessaging: wire.handoffMessaging,
        senderAddress: BUYER,
        chainId: CHAIN_ID,
        readKey,
    });
}

/** A new channel over a new wire, with no sealed route kept from an earlier one. */
function freshChannel(readKey: SealingKeyReader) {
    resetSealedOrderRoutes();
    const wire = recordingWire();
    return { wire, relay: channel(wire, readKey) };
}

describe("the relay adapter's answer to a draft", () => {
    it("for a sealed draft, never takes an unsealed answer", async () => {
        const { wire, relay } = freshChannel(KEY_PUBLISHED);
        const reply = relay.sendOffer(SELLER, DRAFT);
        await vi.waitFor(() => expect(wire.sent).toEqual(["sealed"]));
        wire.deliver(serializeCommitmentPayload(ANSWER), "seller-inbox");
        relay.close();
        await expect(reply).resolves.toBeNull();
    });

    it("for a sealed draft, takes the sealed answer", async () => {
        const { wire, relay } = freshChannel(KEY_PUBLISHED);
        const reply = relay.sendOffer(SELLER, DRAFT);
        await vi.waitFor(() => expect(wire.sent).toEqual(["sealed"]));
        wire.deliver(serializeCommitmentPayload(ANSWER), SEALED_SENDER_IDENTITY);
        await expect(reply).resolves.toMatchObject({ sellerSig: ANSWER.sellerSig });
        relay.close();
    });

    it("to a seller that publishes no sealing key, sends nothing and records why", async () => {
        const { wire, relay } = freshChannel(NO_KEY);
        await expect(relay.sendOffer(SELLER, DRAFT)).resolves.toBeNull();
        expect(wire.sent).toEqual([]);
        expect(relay.notSent().noSealingKey).toBe(1);
        expect(relay.notSent().unboundKey).toBe(0);
        relay.close();
    });

    it("to a seller whose published key its wallet did not sign, sends nothing and records that case", async () => {
        resetSealedOrderRoutes();
        const wire = recordingWire();
        // Another wallet's signature over the key: it does not recover to the seller.
        const relay = channel(wire, async () => signedKeyRead(BUYER, sellerKey.publicKeyHex, CHAIN_ID));
        await expect(relay.sendOffer(SELLER, DRAFT)).resolves.toBeNull();
        expect(wire.sent).toEqual([]);
        expect(relay.notSent()).toMatchObject({ noSealingKey: 0, unboundKey: 1 });
        relay.close();
    });
});
