/**
 * xmtpReplayFlood.test.ts — a flood from another inbox does not push the
 * counterparty's message out of the history a panel opened later replays.
 * Order hashes are public, so any inbox can send this wallet many messages
 * on an order; the real channel's replay history is bounded per sending
 * inbox, so the flood fills only its own share. Drives the real pump and
 * listener over a fake XMTP client (no live network).
 *
 * Mutation caught: one shared replay history of 200 messages in
 * `createXmtpChannel` (`frontend/lib/data/handoff/xmtpChannel.ts`) lets the
 * flood evict the counterparty's message, and the later listener never hears it.
 */
import { describe, expect, it, vi } from "vitest";
import type { EcdhPubkeyMessage } from "@figaro-protocol/sdk/handoff";
import { controllableStream, type XmtpWireMessage } from "../support/xmtpStream";

const stream = controllableStream();

vi.mock("@xmtp/browser-sdk", () => ({
    IdentifierKind: { Ethereum: "Ethereum" },
    generateInboxId: vi.fn(),
    Client: {
        create: vi.fn(async () => ({
            inboxId: "own-inbox",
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
const ORDER = `0x${"0d".repeat(32)}`;
/** More messages than the channel keeps for one inbox. */
const FLOOD = 250;

function pubkeyFrom(id: string, senderInboxId: string, senderAddress: string, ts: number): XmtpWireMessage {
    const message: EcdhPubkeyMessage = {
        type: "ECDH_PUBKEY", orderId: ORDER, pubKeyHex: `0x04${"ab".repeat(64)}`, senderAddress, sig: `0x${"22".repeat(65)}`, ts,
    };
    return { id, senderInboxId, content: JSON.stringify(message) };
}

describe("xmtpChannel replay history under a flood", () => {
    it("a listener opened after another inbox sent more than the history holds still hears the counterparty", async () => {
        const channel = await createXmtpChannel(WALLET, signMessage);
        // A listener open throughout, so the test knows when the pump has delivered every message.
        let delivered = 0;
        const live = channel.onEcdhPubkey(ORDER, () => { delivered += 1; });

        stream.push(pubkeyFrom("counterparty-1", "counterparty-inbox", COUNTERPARTY, 1));
        for (let i = 0; i < FLOOD; i += 1) {
            stream.push(pubkeyFrom(`flood-${i}`, "hostile-inbox", "0xCcCc000000000000000000000000000000000003", 2 + i));
        }
        await vi.waitFor(() => expect(delivered).toBe(FLOOD + 1));

        // The panel opened later: it replays the history.
        const replayed: Array<{ sender: string; ts: number }> = [];
        const late = channel.onEcdhPubkey(ORDER, (msg) => { replayed.push({ sender: msg.senderAddress, ts: msg.ts }); });

        expect(replayed.filter((m) => m.sender === COUNTERPARTY)).toEqual([{ sender: COUNTERPARTY, ts: 1 }]);
        // The replay keeps the order the pump delivered: the counterparty's first, then the flood's latest.
        expect(replayed[0]).toEqual({ sender: COUNTERPARTY, ts: 1 });
        expect(replayed.map((m) => m.ts).slice(1)).toEqual(Array.from({ length: 200 }, (_, i) => FLOOD - 200 + 2 + i));
        late();
        live();
        channel.destroy();
    });
});
