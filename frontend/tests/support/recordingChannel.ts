/**
 * The one handoff-channel stub the unit tests share: it records every send,
 * with the sender and the signature the production channel passes, so a test
 * can rebuild each wire message and verify its authentication. The transport
 * is not under test where it is used; the crypto, the auth and the ceremony
 * scoping are.
 */
import { vi } from "vitest";
import { CHAIN_ID, CORE } from "./parties";
import type { PrivateKeyAccount } from "viem/accounts";
import {
    handoffMessageTypedData,
    type AuthenticatedEcdhMessage,
    type HandoffChannel,
    type HandoffDeployment,
} from "@figaro-protocol/sdk/handoff";
import type { SignChannelAuth } from "@/lib/data/handoff/ceremony";

/** The deployment the unit tests' orders live in: the chain `wagmiMock`
 *  answers and a stand-in FigaroCore address. */
export const TEST_DEPLOYMENT: HandoffDeployment = {
    chainId: CHAIN_ID,
    contract: CORE,
};

/** A wallet key's `signAuth`: the typed data of each message, signed under
 *  `deployment`. */
export function channelSigner(account: PrivateKeyAccount, deployment: HandoffDeployment = TEST_DEPLOYMENT): SignChannelAuth {
    return (fields) => account.signTypedData(handoffMessageTypedData(fields, deployment));
}

export interface SentMessage {
    kind: "pubkey" | "blob";
    orderId: string;
    value: string;
    senderAddress: string;
    sig: string;
    ts: number;
}

export function recordingChannel(): { channel: HandoffChannel; sent: SentMessage[] } {
    const sent: SentMessage[] = [];
    const channel = {
        sendEcdhPubkey: vi.fn(async ({ orderId, pubKeyHex, senderAddress, sig, ts }) => {
            sent.push({ kind: "pubkey", orderId, value: pubKeyHex, senderAddress, sig, ts });
        }),
        sendWrappedKey: vi.fn(async ({ orderId, wrappedKeyB64, senderAddress, sig, ts }) => {
            sent.push({ kind: "blob", orderId, value: wrappedKeyB64, senderAddress, sig, ts });
        }),
    } as unknown as HandoffChannel;
    return { channel, sent };
}

/** The wire message a recorded send represents, with the time its sender
 *  signed. */
export function asWireMessage(m: SentMessage): AuthenticatedEcdhMessage {
    return m.kind === "pubkey"
        ? { type: "ECDH_PUBKEY", orderId: m.orderId, pubKeyHex: m.value, senderAddress: m.senderAddress, sig: m.sig, ts: m.ts }
        : { type: "ECDH_WRAPPED_KEY", orderId: m.orderId, wrappedKeyB64: m.value, senderAddress: m.senderAddress, sig: m.sig, ts: m.ts };
}

/** The wallet a page under test is connected with: `account`'s address and its two signing acts. */
export function connectedWallet(account: PrivateKeyAccount) {
    return {
        address: account.address as string,
        signMessage: ({ message }: { message: string }) => account.signMessage({ message }),
        signTypedData: (typed: unknown) => account.signTypedData(typed as Parameters<typeof account.signTypedData>[0]),
    };
}
