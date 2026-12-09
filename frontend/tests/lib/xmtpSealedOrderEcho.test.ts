/**
 * xmtpSealedOrderEcho.test.ts — the real XMTP channel's `onAnySealedOrder`
 * hands its subscriber the sealed orders that reached the wallet, never the
 * wallet's own sent ones. The pump delivers every message of the wallet's
 * conversations, its own included; a sealed order the wallet sent is sealed to
 * its counterparty, so no key this browser keeps opens it, and `/sign` would
 * list it as an order that reached the wallet and could not be opened. Drives
 * the real pump over a fake XMTP client (no live network).
 *
 * Mutation caught: removing the sender's-inbox check in `onAnySealedOrder`
 * (`frontend/lib/data/handoff/xmtpChannel.ts`) delivers the echo.
 */
import { describe, expect, it, vi } from "vitest";
import { generateOrderKeypair, sealOrder, type SealedCommitmentPayloadMessage } from "@figaro-protocol/sdk/handoff";

type WireMessage = { id: string; content: string; senderInboxId: string };

/** A live stream the test pushes into. */
function controllableStream() {
    const queue: WireMessage[] = [];
    let wake: (() => void) | null = null;
    return {
        push(msg: WireMessage) {
            queue.push(msg);
            wake?.();
        },
        async *iterate(): AsyncGenerator<WireMessage> {
            for (;;) {
                while (queue.length > 0) yield queue.shift()!;
                await new Promise<void>((r) => { wake = r; });
                wake = null;
            }
        },
    };
}

const stream = controllableStream();
const OWN_INBOX = "own-inbox";

vi.mock("@xmtp/browser-sdk", () => ({
    IdentifierKind: { Ethereum: "Ethereum" },
    generateInboxId: vi.fn(),
    Client: {
        create: vi.fn(async () => ({
            inboxId: OWN_INBOX,
            installationId: "inst",
            preferences: { inboxState: async () => ({ installations: [] }) },
            revokeInstallations: vi.fn(),
            close: vi.fn(),
            conversations: {
                streamAllMessages: async () => stream.iterate(),
                syncAll: async () => undefined,
                list: async () => [],
            },
        })),
    },
}));

import { createXmtpChannel } from "@/lib/data/handoff/xmtpChannel";

const signMessage = async () => `0x${"11".repeat(65)}` as `0x${string}`;
const WALLET = "0xAaAa000000000000000000000000000000000001";
const COUNTERPARTY = "0xBbBb000000000000000000000000000000000002";

async function sealedTo(recipient: string): Promise<SealedCommitmentPayloadMessage> {
    return sealOrder({ recipientAddress: recipient, recipientPublicKeyHex: generateOrderKeypair().publicKeyHex, payload: "{}" });
}

function envelope(id: string, message: SealedCommitmentPayloadMessage, senderInboxId: string): WireMessage {
    return { id, senderInboxId, content: JSON.stringify({ ...message, ts: Date.now() }) };
}

describe("xmtpChannel onAnySealedOrder", () => {
    it("skips the sealed order the wallet sent, and delivers the one its counterparty sent", async () => {
        const channel = await createXmtpChannel(WALLET, signMessage);
        const received: string[] = [];
        const unsubscribe = channel.onAnySealedOrder((message) => { received.push(message.threadId); });

        const sent = await sealedTo(COUNTERPARTY);
        const reached = await sealedTo(WALLET);
        stream.push(envelope("m1", sent, OWN_INBOX));
        stream.push(envelope("m2", reached, "counterparty-inbox"));

        await vi.waitFor(() => expect(received).toHaveLength(1));
        await new Promise((r) => setTimeout(r, 20));
        expect(received).toEqual([reached.threadId]);
        unsubscribe();
        channel.destroy();
    });
});
