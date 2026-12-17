/**
 * A live XMTP message stream a test pushes into, for a fake client's
 * `conversations.streamAllMessages`: the real channel's pump reads it as it
 * reads the network's stream.
 */
export type XmtpWireMessage = { id: string; content: string; senderInboxId: string };

export function controllableStream() {
    const queue: XmtpWireMessage[] = [];
    let wake: (() => void) | null = null;
    return {
        push(msg: XmtpWireMessage) {
            queue.push(msg);
            wake?.();
        },
        async *iterate(): AsyncGenerator<XmtpWireMessage> {
            for (;;) {
                while (queue.length > 0) yield queue.shift()!;
                await new Promise<void>((r) => { wake = r; });
                wake = null;
            }
        },
    };
}
