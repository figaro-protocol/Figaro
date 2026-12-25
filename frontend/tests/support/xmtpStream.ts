/**
 * A live XMTP message stream a test pushes into, for a fake client's
 * `conversations.streamAllMessages`: the real channel's pump reads it as it
 * reads the network's stream.
 */
import { vi } from "vitest";
import { WALLET_SIGNATURE } from "./wagmiMock";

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

/**
 * The stand-in for `@xmtp/browser-sdk`: a client whose one stream of all
 * messages is `stream()`, with nothing to sync, list or revoke. With
 * `ownInbox`, the client names its own inbox, `OWN_INBOX`, for a test that
 * tells its own echo apart. From an async factory, as Vitest hoists `vi.mock`:
 *
 *     vi.mock("@xmtp/browser-sdk", async () => (await import("../support/xmtpStream")).xmtpSdkMock(() => stream));
 */
/** The wallet a test opens its channel as, and the wallet that writes to it, each in mixed case. */
export const OWN_WALLET = "0xAaAa000000000000000000000000000000000001";
export const COUNTERPARTY = "0xBbBb000000000000000000000000000000000002";

/** The inbox of the client `xmtpSdkMock` creates with `ownInbox`. */
export const OWN_INBOX = "own-inbox";

export function xmtpSdkMock(stream: () => ReturnType<typeof controllableStream>, options: { ownInbox?: boolean } = {}) {
    return {
        IdentifierKind: { Ethereum: "Ethereum" },
        generateInboxId: vi.fn(),
        Client: {
            create: vi.fn(async () => ({
                ...(options.ownInbox ? { inboxId: OWN_INBOX } : {}),
                installationId: "inst",
                preferences: { inboxState: async () => ({ installations: [] }) },
                revokeInstallations: vi.fn(),
                close: vi.fn(),
                conversations: {
                    streamAllMessages: async () => stream().iterate(),
                    syncAll: async () => undefined,
                    list: async () => [],
                },
            })),
        },
    };
}

/** A wallet's `signMessage` that answers one fixed signature. */
export const signMessage = async () => WALLET_SIGNATURE;
