/**
 * Message-layer authentication for the ECDH ceremony messages.
 *
 * The transport is UNTRUSTED — an XMTP inbox id, a localStorage bus, a
 * shared link: none of them proves who sent a message, and the ceremony's
 * confidentiality is only as good as knowing whom it is confidential TO.
 * So identity rides in the message itself: the sender's wallet signs
 * EIP-712 typed data (`HandoffMessage`) under the domain of the contract the
 * order lives in — FigaroCore's on the direct path, the batch verifier's on
 * the batch path, the domain both parties signed the order's commitment
 * under (`buildDomain`). The message names the kind, the ceremony, the
 * sender, the recipient, the sender's time and the hash of the body.
 *
 * The receiver checks, in order (`verifyHandoffMessage`): the ceremony is
 * the one it listens on; the claimed sender is the order's counterparty;
 * the time is a whole number of milliseconds later than the last message of
 * that kind it accepted from that sender on that ceremony; and the signature
 * recovers to the sender over typed data it rebuilds with ITS OWN address
 * as recipient and ITS OWN view of the order's chain and contract. A message
 * signed for another recipient, chain, contract, kind, time or body fails
 * the last check. A refused message is SKIPPED — listeners keep listening;
 * garbage cannot win a race or end the ceremony.
 */
import { keccak256, toBytes, verifyTypedData, type Address, type Hex } from "viem";
import { buildDomain } from "../commitments.js";
import type { EcdhPubkeyMessage, EcdhWrappedKeyMessage } from "./messages.js";

/** The two ECDH ceremony messages carry wallet authentication. */
export type AuthenticatedEcdhMessage = EcdhPubkeyMessage | EcdhWrappedKeyMessage;

/** The EIP-712 type a sender's wallet signs for each ceremony message. */
export const HANDOFF_MESSAGE_TYPES = {
    HandoffMessage: [
        { name: "kind", type: "string" },
        { name: "ceremony", type: "string" },
        { name: "sender", type: "address" },
        { name: "recipient", type: "address" },
        { name: "ts", type: "uint64" },
        { name: "bodyHash", type: "bytes32" },
    ],
} as const;

/** Where the order lives: the chain and the contract whose EIP-712 domain
 *  its commitment was signed under (FigaroCore, or the batch verifier). */
export interface HandoffDeployment {
    chainId: number;
    contract: Address;
}

/** What a ceremony message's signature covers, before hashing. */
export interface HandoffMessageFields {
    kind: AuthenticatedEcdhMessage["type"];
    /** The ceremony's correlation id — the wire's `orderId` field. */
    ceremony: string;
    sender: Address;
    recipient: Address;
    /** The sender's time in Unix milliseconds — the message's counter. */
    ts: number;
    /** The body: the public key hex for an offer, the blob for an answer. */
    body: string;
}

/** The typed data a sender passes to `signTypedData` for one message. */
export function handoffMessageTypedData(fields: HandoffMessageFields, deployment: HandoffDeployment) {
    return {
        domain: buildDomain(deployment.chainId, deployment.contract),
        types: HANDOFF_MESSAGE_TYPES,
        primaryType: "HandoffMessage" as const,
        message: {
            kind: fields.kind,
            ceremony: fields.ceremony,
            sender: fields.sender,
            recipient: fields.recipient,
            ts: BigInt(fields.ts),
            bodyHash: keccak256(toBytes(fields.body)),
        },
    };
}

/** The signature-bearing body of an ECDH message: the ephemeral public key
 *  for the offer, the encrypted blob for the answer. */
function ecdhMessageBody(msg: AuthenticatedEcdhMessage): string {
    return msg.type === "ECDH_PUBKEY" ? msg.pubKeyHex : msg.wrappedKeyB64;
}

/** What a receiver expects of a message before it accepts one. */
export interface HandoffExpectation {
    deployment: HandoffDeployment;
    /** The ceremony the receiver listens on. */
    ceremony: string;
    /** The order's counterparty: the one wallet whose messages are accepted. */
    sender: Address;
    /** The receiving wallet. */
    recipient: Address;
    /** The time of the last message of this kind already accepted from this
     *  sender on this ceremony; absent when none was. */
    after?: number;
}

export type HandoffRefusal = "wrong-ceremony" | "wrong-sender" | "bad-time" | "not-newer" | "bad-signature";

export type HandoffVerdict = { accepted: true } | { accepted: false; refusal: HandoffRefusal };

const MAX_UINT64 = 2n ** 64n - 1n;

/** Verify one ceremony message against what the receiver expects. Never
 *  throws: a malformed field is a refusal. */
export async function verifyHandoffMessage(
    msg: AuthenticatedEcdhMessage,
    expect: HandoffExpectation,
): Promise<HandoffVerdict> {
    const refuse = (refusal: HandoffRefusal): HandoffVerdict => ({ accepted: false, refusal });
    if (msg.orderId !== expect.ceremony) return refuse("wrong-ceremony");
    if (typeof msg.senderAddress !== "string" || msg.senderAddress.toLowerCase() !== expect.sender.toLowerCase()) {
        return refuse("wrong-sender");
    }
    if (!Number.isSafeInteger(msg.ts) || msg.ts < 0 || BigInt(msg.ts) > MAX_UINT64) return refuse("bad-time");
    if (expect.after !== undefined && msg.ts <= expect.after) return refuse("not-newer");
    try {
        const ok = await verifyTypedData({
            address: expect.sender,
            ...handoffMessageTypedData({
                kind: msg.type,
                ceremony: expect.ceremony,
                sender: expect.sender,
                recipient: expect.recipient,
                ts: msg.ts,
                body: ecdhMessageBody(msg),
            }, expect.deployment),
            signature: msg.sig as Hex,
        });
        return ok ? { accepted: true } : refuse("bad-signature");
    } catch {
        return refuse("bad-signature");
    }
}
