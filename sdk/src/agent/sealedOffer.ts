/**
 * @figaro-protocol/sdk/agent — the offer sealed on every agent channel
 *
 * The offer an agent sends for counter-signature holds the whole agreement,
 * the private sets and their blinding values among it. Each channel of this
 * module's siblings (`HttpChannel`, `A2aChannel`, `BitchatChannel`, and their
 * responders) hands its carrier the string this module produces, and reads
 * the string its carrier returns through it, so the rule below is one rule
 * for every channel.
 *
 * The sender (`prepareOffer`), which is the offer's buyer:
 *   1. reads the seller's sealing key from the seller's own member profile,
 *      through the `readProfile` the caller hands it (`OfferSealing`). The
 *      SDK finds no profile and fetches none: the reader is the caller's, and
 *      it finds the profile through the members registry's latest
 *      `MemberRegistered` or `MemberProfileUpdated` event for the wallet and
 *      checks the bytes against the content address. The reader's word is
 *      not taken for the key: the key's signature must recover to the seller
 *      on the offer's chain (`profileSealingKey`), or nothing is sent
 *      (`UnboundSealingKeyError`). A reader that throws stops the offer, with
 *      nothing sent, and with no reader given nothing is sent either;
 *   2. with a key, seals the offer to it (`sealOrder`) under a random thread
 *      id. It draws a fresh reply keypair and has its wallet sign the reply
 *      key for this order and this seller (`signReplyKey`,
 *      `sealedReplyKeyTypedData`); when it cannot sign, the answer comes
 *      sealed to its own published sealing key, which it opens with
 *      `openingKeyHex`;
 *   3. with no key, sends nothing and throws `NoSealingKeyError`: the seller
 *      must publish its sealing key first. No option sends the offer
 *      unsealed.
 *
 * The responder (`answerOffer`), which is the offer's seller:
 *   1. refuses a message longer than `MAX_SEALED_ORDER_MESSAGE_BYTES` before
 *      it decodes or parses it, and opens a sealed offer with its own sealing
 *      key (`openSealedOrder`). It refuses a sealed offer whose commitment
 *      names another wallet as its seller (`not-a-party`);
 *   2. picks where its answer goes before it runs its handler, so it signs
 *      nothing it cannot deliver: the reply key the offer's buyer signed;
 *      else the buyer's own published sealing key, read through the
 *      responder's `readProfile` and taken only when its signature recovers
 *      to the buyer on the responder's chain. An answer never goes unsealed, whatever
 *      form the offer came in. With neither key the result is
 *      `no-answer-key`, and the handler is not run;
 *   3. runs its handler, which checks the offer as on every path, and seals
 *      the counter-signed offer to the key it picked, on the offer's thread id.
 *
 * What a carrier sees of a sealed exchange: the thread id, two temporary
 * public keys, the sealed bytes of each message and their size to within a
 * factor of two, and whatever the transport itself needs to deliver (an
 * endpoint URL, a peer ID). It never sees the agreement, the parties'
 * addresses or the order hash.
 */
import type { Hex } from "../types.js";
import type { CommitmentPayload, OfferHandler } from "./coordination.js";
import {
    deserializeCommitmentPayload,
    MAX_COMMITMENT_PAYLOAD_BYTES,
    serializeCommitmentPayload,
} from "./coordination.js";
import { computeOrderHash } from "../commitments.js";
import { profileSealingKey, type MemberProfileReader } from "../memberProfile.js";
import {
    generateOrderKeypair,
    NoSealingKeyError,
    SealedOpenError,
    UnboundSealingKeyError,
    type SealedOpenRefusal,
    type SealedReplyKey,
} from "../handoff/ecdh.js";
import {
    sealedReplyKeyTypedData,
    type HandoffDeployment,
    type HandoffRefusal,
    type PublishedSealingKey,
    type UnboundSealingKeyReason,
} from "../handoff/auth.js";
import {
    MAX_SEALED_ORDER_MESSAGE_BYTES,
    openSealedOrder,
    parseSealedOrderMessage,
    sealAnswer,
    sealOrder,
    serializeSealedOrderMessage,
    type OpenedOrder,
} from "../handoff/sealedOrder.js";
import type { SealedCommitmentPayloadMessage } from "../handoff/messages.js";

/** The longest string an offer or an answer takes on a carrier: a sealed
 *  order message, which is longer than any unsealed offer the cap admits
 *  from another builder's sender. */
export const MAX_OFFER_WIRE_BYTES = Math.max(MAX_SEALED_ORDER_MESSAGE_BYTES, MAX_COMMITMENT_PAYLOAD_BYTES);

/** The typed data a sender's wallet signs to bind its reply key to the offer. */
export type ReplyKeyTypedData = ReturnType<typeof sealedReplyKeyTypedData>;

/** What a sender needs to seal its offers. */
export interface OfferSealing {
    /** Reads a member's own profile (`MemberProfileReader`): the caller's
     *  reader, which finds the profile through the members registry's latest
     *  `MemberRegistered` or `MemberProfileUpdated` event for the wallet and
     *  checks the fetched bytes against the profile's content address. The
     *  channel reads the seller's sealing key through it and fetches nothing
     *  itself. A reader that returns null, or a profile with no key, means
     *  the seller publishes none, and nothing is sent; a reader that throws
     *  stops the offer, and nothing is sent. */
    readProfile: MemberProfileReader;
    /** The chain and the contract the offer's commitment is signed under. */
    deployment: HandoffDeployment;
    /** Signs the reply key's typed data with the buyer's wallet
     *  (`sealedReplyKeyTypedData`), for a sealed answer to a key drawn for
     *  this offer alone. Absent, or throwing (an agent behind the policy
     *  signer, whose gate refuses `HandoffMessage`), the answer comes sealed
     *  to the buyer's own published key, which needs `openingKeyHex`. */
    signReplyKey?: (typedData: ReplyKeyTypedData) => Promise<Hex>;
    /** The private half of the sealing key the buyer's own profile
     *  publishes, as raw hex: it opens an answer sealed to that key. */
    openingKeyHex?: string;
    /** Clock for the reply key's signed time, in Unix milliseconds. */
    now?: () => number;
}

/** How a sender's channel treats an offer before any carrier holds it. */
export interface OfferSendOptions {
    /** Seal to the seller's published key. Absent, nothing is sent: whether
     *  the seller publishes a key is read through `sealing.readProfile`. A
     *  seller with no key is sent nothing (`NoSealingKeyError`). */
    sealing?: OfferSealing;
}

/** An offer ready for a carrier, and how to read the answer to it. */
export interface PreparedOffer {
    form: "sealed";
    /** The string the carrier takes. */
    wire: string;
    /** Read the answer the carrier returned: a sealed answer is opened with
     *  the reply key or the opening key and must come from the seller the
     *  offer went to, on the offer's thread id; an unsealed answer is
     *  refused (`malformed`). A sealed answer's thread id is
     *  sealed inside it, so sealed bytes moved onto another thread are
     *  refused (`wrong-thread`), and an answer on a thread that is not the
     *  offer's is refused (`malformed`): an old answer from the same seller
     *  is never read as this one. The caller still checks that the answer is
     *  the offer it sent (`verifyRaceReply`). Throws `SealedOpenError` on a
     *  refusal. */
    readAnswer(wire: string | Uint8Array): Promise<CommitmentPayload>;
}

/** A message as a carrier delivers it: a sealed order, or an unsealed one,
 *  which another builder's sender may produce and this module never does. */
type Inbound =
    | { form: "sealed"; message: SealedCommitmentPayloadMessage }
    | { form: "readable"; payload: CommitmentPayload };

/** Read a carrier's string as a sealed or an unsealed order. The size is
 *  checked before any byte is decoded or parsed. Throws `SealedOpenError`:
 *  `too-large`, or `malformed` when it is neither form. */
function readInbound(wire: string | Uint8Array): Inbound {
    try {
        return { form: "sealed", message: parseSealedOrderMessage(wire) };
    } catch (e) {
        if (!(e instanceof SealedOpenError) || e.refusal !== "malformed") throw e;
    }
    let text: string;
    try {
        text = typeof wire === "string" ? wire : new TextDecoder("utf-8", { fatal: true }).decode(wire);
    } catch {
        throw new SealedOpenError("malformed");
    }
    if (new TextEncoder().encode(text).byteLength > MAX_COMMITMENT_PAYLOAD_BYTES) throw new SealedOpenError("too-large");
    try {
        const payload = deserializeCommitmentPayload(text);
        if (typeof payload !== "object" || payload === null || typeof payload.commitment !== "object") throw new Error();
        return { form: "readable", payload };
    } catch {
        throw new SealedOpenError("malformed");
    }
}

/** The member's published sealing key, checked against the member's own
 *  signature on `chainId` (`profileSealingKey`): `absent` when the reader
 *  returns no profile or a profile with none, `unbound` when the key's
 *  signature does not recover to `member`. The reader's word is not taken for
 *  the key. A reader that throws throws here. */
async function readSealingKey(reader: MemberProfileReader, member: Hex, chainId: number): Promise<PublishedSealingKey> {
    const profile = await reader(member);
    return profile ? profileSealingKey(profile, { member, chainId }) : { status: "absent" };
}

/**
 * Prepare an offer for `seller` before any carrier holds it, sealed to the
 * sealing key the seller's profile publishes. A seller whose profile was read
 * and publishes none is sent nothing: this throws `NoSealingKeyError`, and
 * the seller must publish its key first. Throws, with nothing sent: when
 * `seller` is not the seller the offer's commitment names; when no profile
 * reader is given (`sealing`); when the profile reader throws; and when
 * sealing would leave the buyer no key to open the answer with: no reply key
 * signed, and no `openingKeyHex`.
 */
export async function prepareOffer(
    seller: Hex,
    offer: CommitmentPayload,
    opts: OfferSendOptions = {},
): Promise<PreparedOffer> {
    const payload = serializeCommitmentPayload(offer);
    if (new TextEncoder().encode(payload).byteLength > MAX_COMMITMENT_PAYLOAD_BYTES) {
        throw new Error(`The offer is longer than MAX_COMMITMENT_PAYLOAD_BYTES (${MAX_COMMITMENT_PAYLOAD_BYTES}).`);
    }
    if (typeof offer.commitment.seller !== "string" || offer.commitment.seller.toLowerCase() !== seller.toLowerCase()) {
        throw new Error(`The offer's commitment names another seller than ${seller}.`);
    }
    const sealing = opts.sealing;
    if (!sealing) {
        throw new Error(
            `No profile reader is given (sealing.readProfile), so whether ${seller} publishes a sealing key cannot be read. ` +
                "Nothing was sent.",
        );
    }
    const buyer = offer.commitment.buyer;
    const sellerRead = await readSealingKey(sealing.readProfile, seller, sealing.deployment.chainId);

    // No key its wallet signed, no send: the offer carries the whole
    // agreement, its private sets and their blinding values among it.
    if (sellerRead.status === "absent") throw new NoSealingKeyError(seller);
    if (sellerRead.status === "unbound") throw new UnboundSealingKeyError(seller, sellerRead.reason);
    const sellerKey = sellerRead.publicKeyHex;

    let reply: SealedReplyKey | undefined;
    let replyPrivateKeyHex: string | null = null;
    if (sealing.signReplyKey) {
        const keypair = generateOrderKeypair();
        const ts = (sealing.now ?? Date.now)();
        const orderHash = computeOrderHash(offer.commitment, sealing.deployment.chainId, sealing.deployment.contract);
        try {
            const sig = await sealing.signReplyKey(sealedReplyKeyTypedData({
                orderHash,
                sender: buyer,
                recipient: seller,
                ts,
                replyPublicKeyHex: keypair.publicKeyHex,
            }, sealing.deployment));
            reply = { publicKeyHex: keypair.publicKeyHex, senderAddress: buyer, ts, sig };
            replyPrivateKeyHex = keypair.privateKeyHex;
        } catch (e) {
            // The buyer cannot sign a reply key: the answer comes sealed to
            // its own published key, or no answer can be opened at all.
            if (!sealing.openingKeyHex) throw e;
        }
    }
    if (!reply && !sealing.openingKeyHex) {
        throw new Error(
            "A sealed offer needs a way to open its answer: a reply key the buyer's wallet signs (signReplyKey) " +
                "or the private half of the buyer's own published sealing key (openingKeyHex).",
        );
    }
    const message = await sealOrder({ recipientAddress: seller, recipientPublicKeyHex: sellerKey, payload, reply });
    return {
        form: "sealed",
        wire: serializeSealedOrderMessage(message),
        readAnswer: (wire) => readAnswer(wire, { buyer, seller, sealing, threadId: message.threadId, replyPrivateKeyHex }),
    };
}

async function readAnswer(
    wire: string | Uint8Array,
    ctx: {
        buyer: Hex;
        seller: Hex;
        sealing: OfferSealing;
        threadId: string;
        replyPrivateKeyHex: string | null;
    },
): Promise<CommitmentPayload> {
    const inbound = readInbound(wire);
    // A sealed offer draws no unsealed answer.
    if (inbound.form === "readable") throw new SealedOpenError("malformed");
    const keys = [ctx.replyPrivateKeyHex, ctx.sealing.openingKeyHex].filter((k): k is string => !!k);
    for (const key of keys) {
        let opened: OpenedOrder;
        try {
            opened = await openSealedOrder({
                message: inbound.message,
                recipientAddress: ctx.buyer,
                recipientPrivateKeyHex: key,
                deployment: ctx.sealing.deployment,
            });
        } catch (e) {
            if (e instanceof SealedOpenError && (e.refusal === "cannot-open" || e.refusal === "wrong-key")) continue;
            throw e;
        }
        if (opened.threadId !== ctx.threadId) throw new SealedOpenError("malformed");
        if (opened.counterparty.toLowerCase() !== ctx.seller.toLowerCase()) throw new SealedOpenError("not-a-party");
        return opened.order;
    }
    throw new SealedOpenError("cannot-open");
}

/** What a responder needs to open sealed offers and to answer them. */
export interface OfferResponderOptions {
    /** The responder's own sealing key: the wallet the offers are sealed to,
     *  the private half of the key its profile publishes, as raw hex, and the
     *  chain and contract its orders are signed under. Absent, a sealed offer
     *  is refused (`cannot-open`). */
    sealing?: { address: Hex; sealingPrivateKeyHex: string; deployment: HandoffDeployment };
    /** Reads the offer's buyer's own profile, for the buyer's sealing key
     *  when the offer carries no reply key the buyer signed: the caller's
     *  `MemberProfileReader`, as on the sender's side. */
    readProfile?: MemberProfileReader;
}

/** Why a responder did not take the buyer's published key: the reader threw
 *  (`failed`); no reader was given (`no-reader`); no chain was named to check
 *  the key's signature on (`no-chain`, the responder has no `sealing`); or the
 *  key carries no signature (`unsigned`) or one that does not recover to the
 *  buyer (`bad-signature`). */
export type BuyerProfileRefusal = "failed" | "no-reader" | "no-chain" | UnboundSealingKeyReason;

/** Where a responder's answer went. */
export type AnswerKey = "reply-key" | "profile-key";

/** A responder's result for one message. */
export type OfferAnswer =
    /** The message was not read: too large, malformed, or a sealed offer
     *  this responder could not open or whose seller it is not. */
    | { outcome: "refused"; refusal: SealedOpenRefusal }
    /** No key to seal the answer to, so no answer goes;
     *  `replyRefusal` says why the reply key was not used, and
     *  `buyerProfile`, when present, why the buyer's published key was not
     *  taken (`BuyerProfileRefusal`). The handler was not run. */
    | { outcome: "no-answer-key"; replyRefusal: HandoffRefusal | "absent"; buyerProfile?: BuyerProfileRefusal }
    /** The handler threw: the offer was refused as tampered or forged. */
    | { outcome: "rejected"; inbound: "sealed" | "readable"; reason: string }
    /** The handler declined a clean offer. */
    | { outcome: "declined" }
    /** The handler counter-signed; `wire` is the answer for the carrier. */
    | { outcome: "signed"; answeredAs: AnswerKey; wire: string };

/**
 * Answer one message a carrier delivered: open it, pick where the answer goes,
 * run `handler`, and seal its counter-signed offer. Never throws.
 */
export async function answerOffer(
    wire: string | Uint8Array,
    handler: OfferHandler,
    opts: OfferResponderOptions = {},
): Promise<OfferAnswer> {
    let inbound: Inbound;
    try {
        inbound = readInbound(wire);
    } catch (e) {
        return { outcome: "refused", refusal: e instanceof SealedOpenError ? e.refusal : "malformed" };
    }

    let offer: CommitmentPayload;
    let opened: OpenedOrder | null = null;
    if (inbound.form === "sealed") {
        if (!opts.sealing) return { outcome: "refused", refusal: "cannot-open" };
        try {
            opened = await openSealedOrder({
                message: inbound.message,
                recipientAddress: opts.sealing.address,
                recipientPrivateKeyHex: opts.sealing.sealingPrivateKeyHex,
                deployment: opts.sealing.deployment,
            });
        } catch (e) {
            return { outcome: "refused", refusal: e instanceof SealedOpenError ? e.refusal : "cannot-open" };
        }
        if (opened.order.commitment.seller.toLowerCase() !== opts.sealing.address.toLowerCase()) {
            return { outcome: "refused", refusal: "not-a-party" };
        }
        offer = opened.order;
    } else {
        offer = inbound.payload;
    }
    // The offer's sender is its buyer, on every offer path.
    const buyer = opened ? opened.counterparty : offer.commitment.buyer;
    const replyRefusal = opened ? opened.replyRefusal : "absent";

    let answeredAs: AnswerKey;
    let profileKey: string | null = null;
    // Why the buyer's key was not read or not taken; null when it was taken
    // or the buyer publishes none.
    let unread: BuyerProfileRefusal | null = null;
    if (!opened?.replyTo) {
        if (!opts.readProfile) {
            unread = "no-reader";
        } else if (!opts.sealing) {
            // The key's signature is checked on the responder's chain, which
            // only `sealing` names.
            unread = "no-chain";
        } else {
            try {
                const read = await readSealingKey(opts.readProfile, buyer, opts.sealing.deployment.chainId);
                if (read.status === "present") profileKey = read.publicKeyHex;
                else if (read.status === "unbound") unread = read.reason;
            } catch {
                unread = "failed";
            }
        }
    }
    if (opened?.replyTo) {
        answeredAs = "reply-key";
    } else if (profileKey !== null) {
        answeredAs = "profile-key";
    } else {
        return { outcome: "no-answer-key", replyRefusal: replyRefusal ?? "absent", ...(unread ? { buyerProfile: unread } : {}) };
    }

    let signed: CommitmentPayload | null;
    try {
        signed = await handler(offer);
    } catch (e) {
        return { outcome: "rejected", inbound: inbound.form, reason: e instanceof Error ? e.message : "offer rejected" };
    }
    if (!signed) return { outcome: "declined" };

    const payload = serializeCommitmentPayload(signed);
    try {
        if (answeredAs === "reply-key") {
            return { outcome: "signed", answeredAs, wire: serializeSealedOrderMessage(await sealAnswer({ opened: opened!, payload })) };
        }
        const message = await sealOrder({
            recipientAddress: buyer,
            recipientPublicKeyHex: profileKey!,
            payload,
            threadId: opened?.threadId,
        });
        return { outcome: "signed", answeredAs, wire: serializeSealedOrderMessage(message) };
    } catch (e) {
        return { outcome: "rejected", inbound: inbound.form, reason: e instanceof Error ? e.message : "the answer could not be sealed" };
    }
}

/** The text a responder hands the carrier for a result it does not seal. It
 *  names no value: a rejection's reason stays with the responder, whatever
 *  form the offer came in, since a handler's reason may name a term or an
 *  amount the carrier must not read (`OfferAnswer`'s `reason`). */
export function answerRefusalText(answer: Exclude<OfferAnswer, { outcome: "signed" } | { outcome: "declined" }>): string {
    switch (answer.outcome) {
        case "refused":
            return answer.refusal === "malformed" ? "malformed offer envelope" : `offer refused: ${answer.refusal}`;
        case "no-answer-key":
            if (answer.buyerProfile === "failed") return "no key to seal the answer to: the buyer signed no reply key, and its member profile could not be read";
            if (answer.buyerProfile === "no-reader") return "no key to seal the answer to: the buyer signed no reply key, and this responder reads no member profile";
            if (answer.buyerProfile === "no-chain") return "no key to seal the answer to: the buyer signed no reply key, and this responder names no chain to check the buyer's published key on";
            if (answer.buyerProfile === "unsigned" || answer.buyerProfile === "bad-signature") {
                return "no key to seal the answer to: the buyer signed no reply key, and its published sealing key is not signed by its wallet";
            }
            return "no key to seal the answer to: the buyer signed no reply key and publishes no sealing key";
        case "rejected":
            return "offer rejected";
    }
}
