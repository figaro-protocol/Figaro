/**
 * An order sealed to the recipient's published sealing key, on any carrier.
 *
 * The sender seals the serialized `CommitmentPayload` with `sealToKey`
 * (`./ecdh.js`) and hands the carrier a `SealedCommitmentPayloadMessage`
 * (`./messages.js`): a random thread id, what the recipient derives the
 * secret from and the sealed bytes. The thread id is also sealed inside, so the recipient refuses
 * sealed bytes moved onto another thread (`wrong-thread`): an old answer
 * from the same sender cannot be replayed as the answer to a new order. The recipient checks the message's size before it parses or
 * decrypts anything, opens it, and reads the order inside.
 *
 * A sender that wants the answer sealed puts a reply key inside, signed by
 * its own wallet (`sealedReplyKeyTypedData` in `./auth.js`): a `HandoffMessage`
 * of kind `SEALED_REPLY_KEY` whose ceremony is the order hash, whose recipient
 * is the wallet asked to answer, and whose body is the reply key. The
 * recipient answers to that key only when the signature recovers to the
 * order's other party, as the commitment names it (`openSealedOrder`,
 * `sealAnswer`). So a party that holds a copy of a signed order and seals it
 * again with a reply key of its own draws no answer: it cannot sign for the
 * order's party.
 *
 * What the recipient still checks itself, after opening: the commitment's
 * signatures and the agreement against its `checkoutHash`. Opening proves only
 * that the message is sealed to this wallet's key and that the reply key, if
 * any is answered to, is the counterparty's.
 */
import { assertOrderWithinLimit, deserializeCommitmentPayload, payloadOverLimit, type CommitmentPayload } from "../agent/coordination.js";
import { computeOrderHash, random32Bytes } from "../commitments.js";
import { isPlainRecord, isAddressHex, type Address } from "../types.js";
import {
    isBase64Url,
    isEncapsulatedKey,
    normalizeAddress,
    openSealed,
    SealedOpenError,
    sealToKey,
    type SealedMessage,
    type SealedReplyKey,
} from "./ecdh.js";
import { verifySealedReplyKey, type HandoffDeployment, type HandoffRefusal } from "./auth.js";
import type { SealedCommitmentPayloadMessage } from "./messages.js";

/** The longest padded plaintext a sealed order reaches: a serialized order of
 *  at most `MAX_COMMITMENT_PAYLOAD_BYTES` at most doubles when the sealed
 *  format escapes it as a JSON string, since it holds no raw control
 *  character; the format's other fields add under 8 KiB, two X-Wing keys
 *  among them; padding rounds up to a power of two. 2 × 256 KiB + 8 KiB rounds
 *  to 1 MiB. */
const MAX_SEALED_PLAINTEXT_BYTES = 1024 * 1024;

/**
 * The most bytes a `SEALED_COMMITMENT_PAYLOAD` message takes as serialized
 * JSON: the base64url of a 12-byte IV, the longest padded plaintext and the
 * 16-byte tag, and 4 KiB for the envelope's other fields, an X-Wing ciphertext
 * among them. A receiver refuses a
 * longer message before it parses, decodes or decrypts it
 * (`parseSealedOrderMessage`); `sealOrder` refuses to produce one.
 */
export const MAX_SEALED_ORDER_MESSAGE_BYTES =
    Math.ceil(((12 + MAX_SEALED_PLAINTEXT_BYTES + 16) * 4) / 3) + 4096;

const THREAD_ID_RE = /^0x[0-9a-f]{64}$/;

/** 32 random bytes as `0x` and 64 lowercase hex characters. */
export function newThreadId(): string {
    return random32Bytes();
}

/** The message's fields in their one spelling, or a `malformed` or
 *  `too-large` refusal. Reads no byte of the sealed content. */
function checkShape(value: unknown): SealedCommitmentPayloadMessage {
    if (!isPlainRecord(value)) throw new SealedOpenError("malformed");
    const m = value as Record<string, unknown>;
    if (m.type !== "SEALED_COMMITMENT_PAYLOAD") throw new SealedOpenError("malformed");
    if (typeof m.sealedB64 !== "string") throw new SealedOpenError("malformed");
    if (m.sealedB64.length > MAX_SEALED_ORDER_MESSAGE_BYTES) throw new SealedOpenError("too-large");
    if (m.sealedB64 === "" || !isBase64Url(m.sealedB64)) throw new SealedOpenError("malformed");
    if (typeof m.threadId !== "string" || !THREAD_ID_RE.test(m.threadId)) throw new SealedOpenError("malformed");
    if (!isEncapsulatedKey(m.encapsulatedKeyHex)) throw new SealedOpenError("malformed");
    return sealedOrderMessage(m.threadId, { encapsulatedKeyHex: m.encapsulatedKeyHex, sealedB64: m.sealedB64 });
}

/** The message that carries `sealed` on the thread sealed inside it. */
export function sealedOrderMessage(threadId: string, sealed: SealedMessage): SealedCommitmentPayloadMessage {
    return {
        type: "SEALED_COMMITMENT_PAYLOAD",
        threadId,
        encapsulatedKeyHex: sealed.encapsulatedKeyHex,
        sealedB64: sealed.sealedB64,
    };
}

/** The message as a carrier takes it: compact JSON. */
export function serializeSealedOrderMessage(message: SealedCommitmentPayloadMessage): string {
    return JSON.stringify(message);
}

/**
 * Read a message as a transport hands it in, as text or as bytes. Throws
 * `SealedOpenError`: `too-large` when it is longer than
 * `MAX_SEALED_ORDER_MESSAGE_BYTES` (checked before the bytes are decoded or
 * parsed), `malformed` when it is not the message's shape in its one
 * spelling.
 */
export function parseSealedOrderMessage(wire: string | Uint8Array): SealedCommitmentPayloadMessage {
    let text: string;
    if (typeof wire === "string") {
        // Each UTF-16 unit is at least one UTF-8 byte, so a longer string is
        // refused before it is encoded.
        if (wire.length > MAX_SEALED_ORDER_MESSAGE_BYTES) throw new SealedOpenError("too-large");
        if (new TextEncoder().encode(wire).byteLength > MAX_SEALED_ORDER_MESSAGE_BYTES) {
            throw new SealedOpenError("too-large");
        }
        text = wire;
    } else {
        if (wire.byteLength > MAX_SEALED_ORDER_MESSAGE_BYTES) throw new SealedOpenError("too-large");
        try {
            text = new TextDecoder("utf-8", { fatal: true }).decode(wire);
        } catch {
            throw new SealedOpenError("malformed");
        }
    }
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        throw new SealedOpenError("malformed");
    }
    return checkShape(value);
}

/**
 * Seal a serialized order to the recipient's published sealing key. Throws
 * when the order is longer than `MAX_COMMITMENT_PAYLOAD_BYTES`, when the
 * message would be longer than `MAX_SEALED_ORDER_MESSAGE_BYTES`, and when a
 * given thread id is not 32 bytes of lowercase hex. With no thread id, it
 * draws a new one.
 */
export async function sealOrder(params: {
    recipientAddress: string;
    recipientPublicKeyHex: string;
    payload: string;
    /** The sender's signed reply key (`sealedReplyKeyTypedData`). */
    reply?: SealedReplyKey;
    /** The exchange's thread id; an answer passes the order's. */
    threadId?: string;
}): Promise<SealedCommitmentPayloadMessage> {
    assertOrderWithinLimit(params.payload);
    const threadId = params.threadId ?? newThreadId();
    if (!THREAD_ID_RE.test(threadId)) throw new Error("A thread id is 0x and 64 lowercase hex characters.");
    const message = sealedOrderMessage(threadId, await sealToKey({
        recipientAddress: params.recipientAddress,
        recipientPublicKeyHex: params.recipientPublicKeyHex,
        payload: params.payload,
        threadId,
        reply: params.reply,
    }));
    if (new TextEncoder().encode(serializeSealedOrderMessage(message)).byteLength > MAX_SEALED_ORDER_MESSAGE_BYTES) {
        throw new Error(`The sealed order is longer than MAX_SEALED_ORDER_MESSAGE_BYTES (${MAX_SEALED_ORDER_MESSAGE_BYTES}).`);
    }
    return message;
}

/** An order the recipient opened. */
export interface OpenedOrder {
    threadId: string;
    /** The serialized order, as sealed. */
    payload: string;
    order: CommitmentPayload;
    /** The order's other party, as its commitment names it. */
    counterparty: Address;
    /** The reply key the recipient may answer to: the one the counterparty
     *  signed for this order and this recipient. Null when there is none. */
    replyTo: string | null;
    /** Why `replyTo` is null: `absent` when no reply key is sealed inside, or the
     *  refusal of its signature. Null when `replyTo` is set. */
    replyRefusal: HandoffRefusal | "absent" | null;
}

/**
 * Open a sealed order with the recipient's sealing key. Throws
 * `SealedOpenError`: the refusals of `openSealed` (`wrong-thread` when the
 * message's thread id is not the one sealed inside), `too-large` when the
 * message or the opened order passes its bound, `not-an-order` when the
 * payload is not a serialized order, and `not-a-party` when the order names
 * the recipient as neither its buyer nor its seller.
 *
 * A reply key sealed inside is checked against the order's other party under
 * `deployment`, the chain and contract the recipient reads the order on
 * (`verifySealedReplyKey`); `replyTo` is set only when it passes.
 */
export async function openSealedOrder(params: {
    message: SealedCommitmentPayloadMessage;
    recipientAddress: string;
    recipientPrivateKeyHex: string;
    deployment: HandoffDeployment;
}): Promise<OpenedOrder> {
    const message = checkShape(params.message);
    const me = normalizeAddress(params.recipientAddress);
    const contents = await openSealed({
        sealed: message,
        recipientAddress: params.recipientAddress,
        recipientPrivateKeyHex: params.recipientPrivateKeyHex,
        threadId: message.threadId,
    });
    if (payloadOverLimit(contents.payload)) {
        throw new SealedOpenError("too-large");
    }

    let order: CommitmentPayload;
    let orderHash: `0x${string}`;
    try {
        order = deserializeCommitmentPayload(contents.payload);
        const c = order.commitment;
        if (!isAddressHex(c.buyer)) throw new Error();
        if (!isAddressHex(c.seller)) throw new Error();
        orderHash = computeOrderHash(c, params.deployment.chainId, params.deployment.contract);
    } catch {
        throw new SealedOpenError("not-an-order");
    }

    const buyer = order.commitment.buyer.toLowerCase();
    const seller = order.commitment.seller.toLowerCase();
    if (me !== buyer && me !== seller) throw new SealedOpenError("not-a-party");
    const counterparty = (me === buyer ? order.commitment.seller : order.commitment.buyer) as Address;

    let replyTo: string | null = null;
    let replyRefusal: OpenedOrder["replyRefusal"] = "absent";
    if (contents.reply) {
        const verdict = await verifySealedReplyKey(contents.reply, {
            deployment: params.deployment,
            orderHash,
            sender: counterparty,
            recipient: params.recipientAddress as Address,
        });
        if (verdict.accepted) {
            replyTo = contents.reply.publicKeyHex;
            replyRefusal = null;
        } else {
            replyRefusal = verdict.refusal;
        }
    }
    return { threadId: message.threadId, payload: contents.payload, order, counterparty, replyTo, replyRefusal };
}

/**
 * Open a sealed order with whichever of the recipient's private keys it was
 * sealed to, each tried in the order given: the message names the recipient's
 * key only inside the seal. Null when none of them opens it. Every other
 * refusal of `openSealedOrder` is thrown, by the key that opened the message.
 */
export async function openSealedOrderWithAnyKey(params: {
    message: SealedCommitmentPayloadMessage;
    recipientAddress: string;
    recipientPrivateKeysHex: readonly string[];
    deployment: HandoffDeployment;
}): Promise<OpenedOrder | null> {
    const { recipientPrivateKeysHex, ...rest } = params;
    for (const recipientPrivateKeyHex of recipientPrivateKeysHex) {
        try {
            return await openSealedOrder({ ...rest, recipientPrivateKeyHex });
        } catch (e) {
            if (!(e instanceof SealedOpenError) || (e.refusal !== "cannot-open" && e.refusal !== "wrong-key")) throw e;
        }
    }
    return null;
}

/** Thrown by `sealAnswer` when the opened order carries no reply key its
 *  counterparty signed. */
export class ReplyKeyRefusedError extends Error {
    readonly refusal: HandoffRefusal | "absent";
    constructor(refusal: HandoffRefusal | "absent") {
        super(`No answer is sealed: the order carries no reply key its counterparty signed (${refusal}).`);
        this.name = "ReplyKeyRefusedError";
        this.refusal = refusal;
    }
}

/**
 * Seal the answer to an opened order: to the reply key the counterparty
 * signed, addressed to the counterparty, on the order's thread id. Throws
 * `ReplyKeyRefusedError` when the order carries no such key; nothing is
 * sealed then.
 */
export async function sealAnswer(params: { opened: OpenedOrder; payload: string }): Promise<SealedCommitmentPayloadMessage> {
    const { opened } = params;
    if (opened.replyTo === null) throw new ReplyKeyRefusedError(opened.replyRefusal ?? "absent");
    return sealOrder({
        recipientAddress: opened.counterparty,
        recipientPublicKeyHex: opened.replyTo,
        payload: params.payload,
        threadId: opened.threadId,
    });
}
