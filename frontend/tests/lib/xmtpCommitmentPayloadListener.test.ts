/**
 * xmtpCommitmentPayloadListener.test.ts — the real XMTP channel's
 * `onCommitmentPayload` listener delivers EVERY matching envelope. The sender's
 * own relayed draft echoes on the same order key ahead of the counterparty's
 * counter-signed reply; a listener that stopped at the first match would drop
 * the reply. Drives the real pump and listener over a fake XMTP client (no
 * live network).
 */
import { describe, expect, it, vi } from "vitest";
import { controllableStream, signMessage, type XmtpWireMessage as WireMessage } from "../support/xmtpStream";

const stream = controllableStream();

vi.mock("@xmtp/browser-sdk", async () => (await import("../support/xmtpStream")).xmtpSdkMock(() => stream));

import { createXmtpChannel } from "@/lib/data/handoff/xmtpChannel";
import { flushReads } from "../support/readStates";


function envelope(id: string, orderId: string, payload: string, senderInboxId: string): WireMessage {
    return {
        id,
        senderInboxId,
        content: JSON.stringify({ type: "COMMITMENT_PAYLOAD", orderId, payload, ts: Date.now() }),
    };
}

describe("xmtpChannel onCommitmentPayload", () => {
    it("delivers the counterparty's reply that follows the sender's own echo on the same key", async () => {
        const channel = await createXmtpChannel("0xAaAa000000000000000000000000000000000001", signMessage);
        const received: Array<{ payload: string; sender: string }> = [];
        const unsubscribe = channel.onCommitmentPayload("0xorder", (payload, sender) => {
            received.push({ payload, sender });
        });

        stream.push(envelope("m1", "0xorder", "draft-echo", "buyer-inbox"));
        stream.push(envelope("m2", "0xother", "unrelated", "someone"));
        stream.push(envelope("m3", "0xorder", "countersigned-reply", "seller-inbox"));

        await vi.waitFor(() => expect(received).toHaveLength(2));
        expect(received).toEqual([
            { payload: "draft-echo", sender: "buyer-inbox" },
            { payload: "countersigned-reply", sender: "seller-inbox" },
        ]);

        // Unsubscribing stops delivery.
        unsubscribe();
        stream.push(envelope("m4", "0xorder", "late", "seller-inbox"));
        await flushReads(20);
        expect(received).toHaveLength(2);
        channel.destroy();
    });
});
