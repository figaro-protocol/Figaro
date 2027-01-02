/**
 * Mock HandoffChannel for e2e tests.
 *
 * Messages are persisted in same-origin localStorage so separate pages in the
 * same browser context can exchange keys and sealed orders without a real
 * XMTP network. It sends no unsealed order, and receives one already in the
 * store as another builder's sender would have left it.
 */

import type { EcdhPubkeyMessage, EcdhWrappedKeyMessage, CommitmentSignatureMessage } from "@figaro-protocol/sdk/handoff";
import { readStorage, writeJsonStorage } from "@/lib/shared/storage";
import { ecdhPubkeyMessage, ecdhWrappedKeyMessage } from "./ecdhMessages";
import { checkedSealedMessage, type FigaroHandoffChannel, type SealedOrderWireMessage } from "./sealedOrders";

type StoredEcdhPubkeyMessage = EcdhPubkeyMessage & { senderIdentity: string };
type StoredEcdhWrappedKeyMessage = EcdhWrappedKeyMessage & { senderIdentity: string };
type StoredCommitmentSignatureMessage = CommitmentSignatureMessage & { senderIdentity: string };
/** A sealed order on the bus, with the wallet it is addressed to: the bus is
 *  its carrier, and a carrier knows whom it delivers to, as an XMTP direct
 *  message does. */
type StoredSealedOrderMessage = SealedOrderWireMessage & { senderIdentity: string; recipientIdentity: string };

type StoredMockMessage = (
    StoredEcdhPubkeyMessage
    | StoredEcdhWrappedKeyMessage
    | StoredCommitmentSignatureMessage
    | StoredSealedOrderMessage
);

/** Where the mock coordination bus keeps every message it carries. */
export const MOCK_BUS_STORAGE_KEY = "__FIGARO_COORDINATION_MOCK_MESSAGES__";
const MOCK_BROADCAST_KEY = "__FIGARO_COORDINATION_MOCK_LAST_MESSAGE__";
const MAX_STORED_MESSAGES = 200;

declare global {
    interface Window {
        __FIGARO_COORDINATION_MOCK__?: {
            messages: StoredMockMessage[];
            listeners: Array<{
                orderId?: string;
                type: string;
                callback: (...args: unknown[]) => void;
            }>;
            storageBridgeAttached?: boolean;
        };
    }
}

function parseStoredMessages(raw: string | null): StoredMockMessage[] {
    if (!raw) {
        return [];
    }

    try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed as StoredMockMessage[] : [];
    } catch {
        return [];
    }
}

function isStoredEcdhPubkeyMessage(message: StoredMockMessage): message is StoredEcdhPubkeyMessage {
    return message.type === "ECDH_PUBKEY";
}

function isStoredEcdhWrappedKeyMessage(message: StoredMockMessage): message is StoredEcdhWrappedKeyMessage {
    return message.type === "ECDH_WRAPPED_KEY";
}

function isStoredCommitmentSignatureMessage(message: StoredMockMessage): message is StoredCommitmentSignatureMessage {
    return message.type === "COMMITMENT_PAYLOAD";
}

function isStoredSealedOrderMessage(message: StoredMockMessage): message is StoredSealedOrderMessage {
    return message.type === "SEALED_COMMITMENT_PAYLOAD";
}

function readPersistedMessages(): StoredMockMessage[] {
    return parseStoredMessages(readStorage(MOCK_BUS_STORAGE_KEY));
}

function persistMessage(message: StoredMockMessage) {
    // Storage can fail in restricted contexts. Tests can still use same-page delivery.
    const next = [...readPersistedMessages(), message].slice(-MAX_STORED_MESSAGES);
    if (!writeJsonStorage(MOCK_BUS_STORAGE_KEY, next)) return;
    writeJsonStorage(MOCK_BROADCAST_KEY, message);
}

function notifyMessage(
    store: NonNullable<Window["__FIGARO_COORDINATION_MOCK__"]>,
    message: StoredMockMessage,
) {
    const notify = (type: string, orderId: string, ...args: unknown[]) => {
        for (const listener of store.listeners) {
            if (listener.type === type && (listener.orderId === undefined || listener.orderId === orderId)) {
                try {
                    listener.callback(...args);
                } catch {
                    // Test harness listeners should not crash message delivery.
                }
            }
        }
    };

    switch (message.type) {
        case "ECDH_PUBKEY":
            notify("ECDH_PUBKEY", message.orderId, message, message.senderIdentity);
            return;
        case "ECDH_WRAPPED_KEY":
            notify("ECDH_WRAPPED_KEY", message.orderId, message, message.senderIdentity);
            return;
        case "COMMITMENT_PAYLOAD":
            notify("COMMITMENT_PAYLOAD", message.orderId, message.payload, message.senderIdentity, message.orderId);
            return;
        case "SEALED_COMMITMENT_PAYLOAD":
            notify("SEALED_COMMITMENT_PAYLOAD", message.threadId, message);
            return;
    }
}

function ensureStore() {
    if (typeof window === "undefined") return undefined;
    if (!window.__FIGARO_COORDINATION_MOCK__) {
        window.__FIGARO_COORDINATION_MOCK__ = {
            messages: readPersistedMessages(),
            listeners: [],
        };
    }

    if (!window.__FIGARO_COORDINATION_MOCK__.storageBridgeAttached) {
        window.addEventListener("storage", (event) => {
            if (event.key !== MOCK_BROADCAST_KEY || !event.newValue) {
                return;
            }

            const [message] = parseStoredMessages(`[${event.newValue}]`);
            if (!message) {
                return;
            }

            const store = window.__FIGARO_COORDINATION_MOCK__;
            if (!store) {
                return;
            }

            store.messages.push(message);
            notifyMessage(store, message);
        });
        window.__FIGARO_COORDINATION_MOCK__.storageBridgeAttached = true;
    }

    return window.__FIGARO_COORDINATION_MOCK__;
}

export function createMockChannel(ownerAddress: string): FigaroHandoffChannel {
    const store = ensureStore();

    if (!store) {
        throw new Error("Mock coordination channel requires a browser window");
    }

    const channelStore = store;

    function deliver(message: StoredMockMessage) {
        channelStore.messages.push(message);
        persistMessage(message);
        notifyMessage(channelStore, message);
    }

    function subscribe(type: string, callback: (...args: unknown[]) => void, orderId?: string): () => void {
        const entry = { orderId, type, callback };
        channelStore.listeners.push(entry);
        return () => {
            const idx = channelStore.listeners.indexOf(entry);
            if (idx >= 0) channelStore.listeners.splice(idx, 1);
        };
    }

    /** Hand `callback` every persisted key message of one order, then each
     *  that arrives. Both parties send one on the same order id, so replaying
     *  only the first would starve a late subscriber of the counterparty's,
     *  as XMTP's whole history of a conversation does not. The whole message
     *  goes out: the consumer verifies the wallet's signature and skips
     *  failures. */
    function listenReplayed<T extends StoredEcdhPubkeyMessage | StoredEcdhWrappedKeyMessage>(
        isKind: (message: StoredMockMessage) => message is T,
        type: T["type"],
        orderId: string,
        callback: (message: T, senderIdentity: string) => void,
    ): () => void {
        for (const message of readPersistedMessages().filter(isKind).filter((m) => m.orderId === orderId)) {
            queueMicrotask(() => callback(message, message.senderIdentity));
        }
        return subscribe(type, (m, s) => callback(m as T, s as string), orderId);
    }

    return {
        // ── ECDH pubkey exchange ──

        async sendEcdhPubkey(params) {
            deliver({ ...ecdhPubkeyMessage(params), senderIdentity: ownerAddress });
        },

        onEcdhPubkey(orderId, callback) {
            return listenReplayed(isStoredEcdhPubkeyMessage, "ECDH_PUBKEY", orderId, callback);
        },

        // ── ECDH wrapped key ──

        async sendWrappedKey(params) {
            deliver({ ...ecdhWrappedKeyMessage(params), senderIdentity: ownerAddress });
        },

        onWrappedKey(orderId, callback) {
            return listenReplayed(isStoredEcdhWrappedKeyMessage, "ECDH_WRAPPED_KEY", orderId, callback);
        },

        // ── Unsealed commitment payloads, received only ──

        onCommitmentPayload(orderId, callback) {
            const existing = readPersistedMessages().find(
                (message): message is StoredCommitmentSignatureMessage => isStoredCommitmentSignatureMessage(message) && message.orderId === orderId,
            );
            if (existing) {
                queueMicrotask(() => callback(existing.payload, existing.senderIdentity));
            }
            return subscribe("COMMITMENT_PAYLOAD", (pc, s) => callback(pc as string, s as string), orderId);
        },

        onAnyCommitmentPayload(callback) {
            const existing = readPersistedMessages().filter(
                isStoredCommitmentSignatureMessage,
            );
            for (const message of existing) {
                queueMicrotask(() => callback(message.payload, message.orderId));
            }

            return subscribe(
                "COMMITMENT_PAYLOAD",
                (payload, _senderIdentity, orderId) => callback(payload as string, orderId as string),
            );
        },

        // ── Sealed order exchange ──

        async sendSealedOrder({ recipientAddress, message }) {
            deliver({ ...message, ts: Date.now(), senderIdentity: ownerAddress, recipientIdentity: recipientAddress.toLowerCase() });
        },

        onAnySealedOrder(callback) {
            const mine = (message: StoredSealedOrderMessage) => message.recipientIdentity === ownerAddress.toLowerCase();
            const hand = (message: StoredSealedOrderMessage) => {
                const checked = checkedSealedMessage(message);
                if (checked) callback(checked);
            };
            for (const message of readPersistedMessages().filter(isStoredSealedOrderMessage).filter(mine)) {
                queueMicrotask(() => hand(message));
            }
            return subscribe("SEALED_COMMITMENT_PAYLOAD", (m) => {
                const message = m as StoredSealedOrderMessage;
                if (mine(message)) hand(message);
            });
        },

        destroy() {
            // Nothing to tear down for the mock.
        },
    };
}
