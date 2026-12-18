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
 *
 * The same typed data, of kind `SEALED_REPLY_KEY`, binds a reply key to an
 * order (`sealedReplyKeyTypedData`): its ceremony is the order hash, its
 * recipient the wallet asked to answer, and its body the reply key. A
 * recipient answers to a reply key only when `verifySealedReplyKey` finds it
 * signed by the order's counterparty, so a copy of a signed order sealed again
 * with another party's reply key draws no answer.
 *
 * The same struct, of kind `SEALING_KEY`, binds a published sealing key to
 * its member's wallet (`sealingKeyTypedData`, `verifyPublishedSealingKey`).
 */
import { keccak256, toBytes, verifyTypedData, type Address, type Hex } from "viem";
import { buildDomain } from "../commitments.js";
import { isAddressHex } from "../types.js";
import type { EcdhPubkeyMessage, EcdhWrappedKeyMessage } from "./messages.js";
import type { SealedReplyKey } from "./ecdh.js";
import { isCanonicalPublicKey, SEALING_KEY_SCHEME } from "./sealingKey.js";

/** The two ECDH ceremony messages carry wallet authentication. */
export type AuthenticatedEcdhMessage = EcdhPubkeyMessage | EcdhWrappedKeyMessage;

/** The kinds a `HandoffMessage` signature names: the two ceremony messages,
 *  and a reply key sealed inside an order. */
export type HandoffMessageKind = AuthenticatedEcdhMessage["type"] | "SEALED_REPLY_KEY" | "SEALING_KEY";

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
    kind: HandoffMessageKind;
    /** The ceremony's correlation id — the wire's `orderId` field. */
    ceremony: string;
    sender: Address;
    recipient: Address;
    /** The sender's time in Unix milliseconds — the message's counter. */
    ts: number;
    /** The body: the public key hex for an offer or a reply key, the blob
     *  for an answer. */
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
    // Only the two ceremony kinds are verified here. A message whose type
    // names another kind, such as a reply key's signature handed in as a
    // ceremony message, is refused before any check of its signature.
    if (msg.type !== "ECDH_PUBKEY" && msg.type !== "ECDH_WRAPPED_KEY") {
        return { accepted: false, refusal: "bad-signature" };
    }
    return verifySigned({
        kind: msg.type,
        ceremony: msg.orderId,
        senderAddress: msg.senderAddress,
        ts: msg.ts,
        sig: msg.sig,
        body: ecdhMessageBody(msg),
    }, expect);
}

/** The checks of `verifyHandoffMessage`, in its order, on any signed kind. */
async function verifySigned(
    msg: { kind: HandoffMessageKind; ceremony: string; senderAddress: unknown; ts: number; sig: string; body: string },
    expect: HandoffExpectation,
): Promise<HandoffVerdict> {
    const refuse = (refusal: HandoffRefusal): HandoffVerdict => ({ accepted: false, refusal });
    if (msg.ceremony !== expect.ceremony) return refuse("wrong-ceremony");
    if (typeof msg.senderAddress !== "string" || msg.senderAddress.toLowerCase() !== expect.sender.toLowerCase()) {
        return refuse("wrong-sender");
    }
    if (!Number.isSafeInteger(msg.ts) || msg.ts < 0 || BigInt(msg.ts) > MAX_UINT64) return refuse("bad-time");
    if (expect.after !== undefined && msg.ts <= expect.after) return refuse("not-newer");
    // The typed data takes each address in lowercase: the 20 bytes signed are
    // the same in any spelling, and a mixed-case spelling whose checksum is
    // off would otherwise throw inside the typed-data encoder.
    const sender = expect.sender.toLowerCase() as Address;
    const recipient = expect.recipient.toLowerCase() as Address;
    try {
        const ok = await verifyTypedData({
            address: sender,
            ...handoffMessageTypedData({
                kind: msg.kind,
                ceremony: expect.ceremony,
                sender,
                recipient,
                ts: msg.ts,
                body: msg.body,
            }, expect.deployment),
            signature: msg.sig as Hex,
        });
        return ok ? { accepted: true } : refuse("bad-signature");
    } catch {
        return refuse("bad-signature");
    }
}

// ── A reply key bound to an order ──────────────────────────────

/** What a sender's wallet signs to ask for an answer sealed to `replyPublicKeyHex`. */
export interface SealedReplyKeyFields {
    /** The order the answer is about: `computeOrderHash` of its commitment
     *  under the deployment. */
    orderHash: Hex;
    /** The signing wallet: the order's party that sends it. */
    sender: Address;
    /** The wallet asked to answer: the order's other party. */
    recipient: Address;
    /** Unix milliseconds. */
    ts: number;
    /** Compressed, unprefixed lowercase hex; any other spelling throws. */
    replyPublicKeyHex: string;
}

/** The typed data a sender passes to `signTypedData` to bind a reply key to
 *  an order: a `HandoffMessage` of kind `SEALED_REPLY_KEY` under the order's
 *  domain, with the order hash as ceremony and the reply key as body. */
export function sealedReplyKeyTypedData(fields: SealedReplyKeyFields, deployment: HandoffDeployment) {
    if (!isCanonicalPublicKey(fields.replyPublicKeyHex)) {
        throw new Error("The reply key must be compressed, unprefixed lowercase hex: a point of secp256k1.");
    }
    return handoffMessageTypedData({
        kind: "SEALED_REPLY_KEY",
        ceremony: fields.orderHash.toLowerCase(),
        sender: fields.sender,
        recipient: fields.recipient,
        ts: fields.ts,
        body: fields.replyPublicKeyHex,
    }, deployment);
}

/**
 * Is `reply` signed by the order's counterparty, for this order and for this
 * recipient? `expect.sender` is the order's other party as the commitment
 * names it, and `expect.recipient` the answering wallet. Never throws.
 */
export async function verifySealedReplyKey(
    reply: SealedReplyKey,
    expect: { deployment: HandoffDeployment; orderHash: Hex; sender: Address; recipient: Address },
): Promise<HandoffVerdict> {
    const ceremony = expect.orderHash.toLowerCase();
    return verifySigned({
        kind: "SEALED_REPLY_KEY",
        ceremony,
        senderAddress: reply.senderAddress,
        ts: reply.ts,
        sig: reply.sig,
        body: reply.publicKeyHex,
    }, { deployment: expect.deployment, ceremony, sender: expect.sender, recipient: expect.recipient });
}

// ── A published sealing key bound to its wallet ─────────────────────────────

/**
 * The EIP-712 domain a published sealing key is signed under: the chain
 * alone. A key serves the member's orders on either path, so its signature
 * names no verifying contract; the chain id keeps a signature made for one
 * chain from standing on another.
 */
export function sealingKeyDomain(chainId: number) {
    return { name: "Figaro sealing key", version: "1", chainId } as const;
}

/** What a member's wallet signs to publish `publicKeyHex` as its sealing key. */
export interface SealingKeyFields {
    /** The member: the wallet whose profile publishes the key. */
    member: Address;
    chainId: number;
    /** Compressed, unprefixed lowercase hex; any other spelling throws. */
    publicKeyHex: string;
}

/**
 * The typed data a member's wallet signs to bind a sealing key to itself: a
 * `HandoffMessage`, the struct a reply key is signed as, of kind
 * `SEALING_KEY`, whose ceremony is the key's scheme, whose sender and
 * recipient are both the member, whose time is zero (the binding has no
 * time), and whose body is the key, under `sealingKeyDomain`. It moves no
 * token.
 */
export function sealingKeyTypedData(fields: SealingKeyFields) {
    if (!isCanonicalPublicKey(fields.publicKeyHex)) {
        throw new Error("The sealing key must be compressed, unprefixed lowercase hex: a point of secp256k1.");
    }
    const member = fields.member.toLowerCase() as Address;
    return {
        domain: sealingKeyDomain(fields.chainId),
        types: HANDOFF_MESSAGE_TYPES,
        primaryType: "HandoffMessage" as const,
        message: {
            kind: "SEALING_KEY",
            ceremony: SEALING_KEY_SCHEME,
            sender: member,
            recipient: member,
            ts: 0n,
            bodyHash: keccak256(toBytes(fields.publicKeyHex)),
        },
    };
}

/** A sealing key as a member profile publishes it (`MemberSealingKey`). */
export interface PublishedSealingKeyField {
    scheme: string;
    publicKeyHex: string;
    /** The member's EIP-712 signature over `sealingKeyTypedData`. */
    signature?: string;
}

/**
 * The profile field that publishes `publicKeyHex` as `member`'s sealing key:
 * `sign` is the member wallet's typed-data signer, asked once over
 * `sealingKeyTypedData`. The signature is checked here before the field is
 * returned, so a signer that signs for another wallet yields no field.
 *
 * The SDK's policy signer refuses this struct (`evaluateTypedData` in
 * `../signer/gate.js`: its domain names no allowlisted contract, and
 * `HandoffMessage` is no type it signs). A binding never expires and is never
 * revoked, so a prompt-driven agent that could get one signed could bind a key
 * of anyone's choosing for good. The principal signs it once with the wallet's
 * key held outside the agent (`keyCustody(...).signTypedData`), and the agent
 * publishes the field in its profile.
 */
export async function signedSealingKey(params: SealingKeyFields & {
    sign: (typedData: ReturnType<typeof sealingKeyTypedData>) => Promise<Hex>;
}): Promise<PublishedSealingKeyField & { signature: string }> {
    const field = {
        scheme: SEALING_KEY_SCHEME,
        publicKeyHex: params.publicKeyHex,
        signature: await params.sign(sealingKeyTypedData(params)),
    };
    const verdict = await verifyPublishedSealingKey(field, { member: params.member, chainId: params.chainId });
    if (verdict.status !== "present") {
        throw new Error(`The signature over the sealing key does not recover to ${params.member} on chain ${params.chainId}.`);
    }
    return field;
}

/** Why a published key is not taken: it carries no signature, or its
 *  signature does not recover to the member on this chain. */
export type UnboundSealingKeyReason = "unsigned" | "bad-signature";

/** What a sender may seal to: the key (`present`); nothing published
 *  (`absent`: no key, a key under another scheme, or one in a spelling not the
 *  canonical one); or a key its member's wallet did not sign (`unbound`). */
export type PublishedSealingKey =
    | { status: "present"; publicKeyHex: string }
    | { status: "absent" }
    | { status: "unbound"; reason: UnboundSealingKeyReason };

const SIGNATURE_65_RE = /^0x[0-9a-fA-F]{130}$/;

/**
 * Is `key` the sealing key `expect.member` published on `expect.chainId`? Its
 * signature must recover to the member over `sealingKeyTypedData`. The check
 * reads nothing but its arguments, so it holds whatever source handed the
 * profile over: a profile served by a lying endpoint, or found through a
 * poisoned event cache, names a key its member never signed. Recovery is
 * ECDSA alone, so a wallet that holds no key (a contract account) cannot bind
 * a key, and every key its profile names is `unbound`. Never throws.
 */
export async function verifyPublishedSealingKey(
    key: PublishedSealingKeyField | null | undefined,
    expect: { member: string; chainId: number },
): Promise<PublishedSealingKey> {
    if (!key || key.scheme !== SEALING_KEY_SCHEME || !isCanonicalPublicKey(key.publicKeyHex)) return { status: "absent" };
    if (key.signature === undefined) return { status: "unbound", reason: "unsigned" };
    if (typeof key.signature !== "string" || !SIGNATURE_65_RE.test(key.signature) || !isAddressHex(expect.member)) {
        return { status: "unbound", reason: "bad-signature" };
    }
    try {
        const member = expect.member.toLowerCase() as Address;
        const ok = await verifyTypedData({
            address: member,
            ...sealingKeyTypedData({ member, chainId: expect.chainId, publicKeyHex: key.publicKeyHex }),
            signature: key.signature as Hex,
        });
        return ok ? { status: "present", publicKeyHex: key.publicKeyHex } : { status: "unbound", reason: "bad-signature" };
    } catch {
        return { status: "unbound", reason: "bad-signature" };
    }
}
