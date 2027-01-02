/**
 * sealedOrders — the signed order travels sealed from this frontend, whoever
 * carries it.
 *
 * The order a party sends for signature holds the whole agreement, the private
 * sets and their blinding values among it. Every place this frontend hands an
 * order to a carrier prepares it here first (`prepareOrder`): the XMTP direct
 * message and the mock bus through `sendOrder`, the text a party copies and
 * the `/sign?payload=` link through `orderLinkText`, and a seller's agent
 * endpoint through `agentOfferSending`, which hands the SDK's `prepareOffer`
 * what it needs. Sealing is the SDK's (`prepareForCarrier`, `sealAnswer`), and
 * no order leaves unsealed; this module reads the key it seals to and keeps
 * what the answer needs:
 *
 *   1. The recipient's sealing key is read from its own member profile, found
 *      through the members registry's latest `MemberRegistered` or
 *      `MemberProfileUpdated` event for the wallet and checked against its
 *      content address (`readCheckedMemberProfile`, over the frontend's one
 *      profile read). A read that reaches no answer is `failed`: nothing is
 *      sent, and it is never taken for a profile that publishes no key. The
 *      profile's word is not taken for the key: `prepareForCarrier` seals to
 *      it only when its signature recovers to the recipient on this chain,
 *      and otherwise throws `UnboundSealingKeyError` with nothing sent.
 *   2. With a key, `prepareForCarrier` seals the order to it. An order that
 *      asks for an answer carries a reply key: the public half of the
 *      sender's current sealing key, which this browser keeps for the
 *      wallet (`heldSealingKey`; made on first need, `ensureSealingKey`),
 *      signed by the wallet for this order and this recipient
 *      (`signReplyKey`, a `HandoffMessage` that moves nothing). When the
 *      sender's profile publishes a key this browser keeps, current or not,
 *      the order carries no reply key and asks no signature: the answer is
 *      sealed to the published key, which that kept key opens.
 *   3. With none, `prepareForCarrier` throws `NoSealingKeyError`: nothing
 *      leaves the page, and the recipient must publish its key first. The
 *      party has no choice to send the order unsealed: the order carries the
 *      private sets and their blinding values, and whether a field is private
 *      is its clause spec's `disposition`, never an act at send time.
 *   4. An answer to an order that arrived sealed goes to the reply key its
 *      sender signed (`sealAnswer`), else through `prepareForCarrier` to the
 *      sender's published key; with neither it is held
 *      (`ReplyKeyRefusedError`). An answer to an order that arrived unsealed,
 *      from another builder's sender, goes to the sender's published key on
 *      a fresh random thread, else it is held (`NoSealingKeyError`).
 *
 * What arrives sealed is opened with the sealing keys the connected wallet
 * keeps in this browser, each tried in turn (`openInbound`). The kept keys
 * outlive the tab; the routes below (which thread an answer is awaited on, and
 * what an opened order is answered to) live in this tab's memory only.
 */
import {
    payloadOverLimit,
    serializeCommitmentPayload,
    type CommitmentPayload,
    type OfferSendOptions,
} from "@figaro-protocol/sdk/agent";
import {
    generateOrderKeypair,
    handoffMessageTypedData,
    newThreadId,
    NoSealingKeyError,
    openSealedOrder,
    parseSealedOrderMessage,
    prepareForCarrier,
    ReplyKeyRefusedError,
    sealAnswer,
    SealedOpenError,
    sealedReplyKeyTypedData,
    sealingKeyTypedData,
    serializeSealedOrderMessage,
    UnboundSealingKeyError,
    verifyPublishedSealingKey,
    type HandoffChannel,
    type HandoffDeployment,
    type OpenedOrder,
    type SealedCommitmentPayloadMessage,
    type SealedOpenRefusal,
    type SealedReplyKey,
} from "@figaro-protocol/sdk/handoff";
import { computeOrderHash, type MemberSealingKey, type MemberProfileMetadata } from "@figaro-protocol/sdk";
import type { PublicClient } from "viem";
import { profileReaderForChain } from "@/lib/registries/profileFetcher";
import { heldSealingKey, heldSealingKeyFor, heldSealingKeys, keepSealingKey, type HeldSealingKey } from "@/lib/core/witnessContent";
import type { WitnessHolder } from "@/lib/shared/holderStorage";
import { namedPathContract, pathContract } from "@/lib/core/signedCommitment";
import { hexEqual } from "@/lib/shared/evm";
import { ABSENT, FAILED, present, readNetworkDocument, type NetworkRead } from "@/lib/shared/networkRead";

export { NoSealingKeyError, ReplyKeyRefusedError, UnboundSealingKeyError };

// ── The carrier ──────────────────────────────────────────────────────────────

/** A sealed order as this frontend's carriers send it: the SDK's message and
 *  the time the sender handed it over, which a carrier sees anyway and which
 *  each receiver dedups on with the thread id. Neither names the order: the
 *  thread id is random, or the one a sealed order came on (`prepareOrder`). */
export type SealedOrderWireMessage = SealedCommitmentPayloadMessage & { ts: number };

/** What a carrier of this frontend adds to the SDK's `HandoffChannel`: it
 *  carries a sealed order to a wallet, and hands every sealed order addressed
 *  to its owner to a subscriber, unopened; never one its owner sent, which is
 *  sealed to the counterparty and is no order that reached the owner. */
export interface SealedOrderCarrier {
    sendSealedOrder(params: { recipientAddress: string; message: SealedCommitmentPayloadMessage }): Promise<void>;
    onAnySealedOrder(callback: (message: SealedCommitmentPayloadMessage) => void): () => void;
}

/** The channel every transport of this frontend implements. */
export type FigaroHandoffChannel = HandoffChannel & SealedOrderCarrier;

/** The message's fields in their one spelling, or null: the size and the
 *  shape are checked by the SDK before anything reads it
 *  (`parseSealedOrderMessage`). */
export function checkedSealedMessage(value: unknown): SealedCommitmentPayloadMessage | null {
    if (!value || typeof value !== "object") return null;
    const m = value as Record<string, unknown>;
    return sealedMessageFromText(JSON.stringify({
        type: m.type,
        threadId: m.threadId,
        encapsulatedKeyHex: m.encapsulatedKeyHex,
        sealedB64: m.sealedB64,
    }));
}

/** A sealed order read from text a party pasted or a link carried; null when
 *  the text is not one (`parseSealedOrderMessage`). */
export function sealedMessageFromText(text: string): SealedCommitmentPayloadMessage | null {
    try {
        return parseSealedOrderMessage(text);
    } catch {
        return null;
    }
}

// ── Reading a member's sealing key ───────────────────────────────────────────

/**
 * A member's own profile, as this frontend reads it before it seals: the
 * frontend's one reader of a member's own profile (`profileReaderForChain`),
 * with its outcome told as a `NetworkRead`.
 * `absent` when the chain answers that the wallet has no live profile;
 * `failed` when there is no chain connection, a read throws, or the profile
 * the registry names cannot be taken (bytes that are not its content
 * address's, an `https://` URI, a shape the parser refuses). A profile that
 * could not be taken is never read as one that publishes no key.
 */
export async function readCheckedMemberProfile(
    client: PublicClient | undefined,
    chainId: number,
    member: string,
): Promise<NetworkRead<MemberProfileMetadata>> {
    if (!client) return FAILED;
    return readNetworkDocument("sealedOrders profile", () => profileReaderForChain(chainId)(member as `0x${string}`));
}

/** The sealing key field a profile read yields, as published: `present` with
 *  the field, `absent` when the member has no profile or its profile
 *  publishes none, `failed` and `pending` as the read. Whether the member's
 *  wallet signed the key is not decided here: the SDK checks it where the key
 *  is sealed to (`prepareForCarrier`), and a page asks `checkedSealingKey`. */
export function sealingKeyOf(read: NetworkRead<MemberProfileMetadata>): NetworkRead<MemberSealingKey> {
    if (read.status !== "present") return read;
    return read.value.handoffSealingKey ? present(read.value.handoffSealingKey) : ABSENT;
}

/** Reads a member's published sealing key field. */
export type SealingKeyReader = (member: string) => Promise<NetworkRead<MemberSealingKey>>;

/** A key read, checked against the member's own signature on `chainId`
 *  (`verifyPublishedSealingKey`): `present` with the key only when the
 *  signature recovers to `member`; a key its wallet did not sign is
 *  `unbound`; a key under another scheme or spelling is `absent`. */
export async function checkedSealingKey(
    read: NetworkRead<MemberSealingKey>,
    member: string,
    chainId: number,
): Promise<NetworkRead<string> | { status: "unbound" }> {
    if (read.status !== "present") return read;
    const key = await verifyPublishedSealingKey(read.value, { member, chainId });
    if (key.status === "present") return present(key.publicKeyHex);
    return key.status === "unbound" ? { status: "unbound" } : ABSENT;
}

/** The reader every sender takes, over `readCheckedMemberProfile`. */
export function sealingKeyReaderFor(client: PublicClient | undefined, chainId: number): SealingKeyReader {
    return async (member) => sealingKeyOf(await readCheckedMemberProfile(client, chainId, member));
}

/** Thrown when the recipient's profile could not be read: nothing was sent. */
export class SealingKeyReadFailedError extends Error {
    readonly recipientAddress: string;
    constructor(recipientAddress: string) {
        super(`The member profile of ${recipientAddress} could not be read, so it is not known whether it publishes a sealing key. Nothing was sent.`);
        this.name = "SealingKeyReadFailedError";
        this.recipientAddress = recipientAddress;
    }
}

/** The chain and contract an order is opened and its reply key signed under:
 *  FigaroCore's domain, the path every draft this frontend relays is drafted
 *  on and the one a reply key is checked under (`openSealedOrder`). */
export function sealingDeployment(chainId: number): HandoffDeployment {
    return { chainId, contract: pathContract("direct") };
}

/** `sealingDeployment`, or undefined where the page names no FigaroCore
 *  contract, where it would throw. */
function namedSealingDeployment(chainId: number): HandoffDeployment | undefined {
    return namedPathContract("direct") ? sealingDeployment(chainId) : undefined;
}

// ── The wallet's own sealing key ─────────────────────────────────────────────

/** The current sealing key this browser keeps for `holder`, made, kept and
 *  marked current now when none is current. The keys kept before stay kept.
 *  A key made and kept whose current mark the browser refused is returned
 *  too: it is kept, so it opens the answer sealed to it. Null when no wallet
 *  is connected or the browser refuses to keep the key. */
export function ensureSealingKey(holder: WitnessHolder): HeldSealingKey | null {
    const held = heldSealingKey(holder);
    if (held) return held;
    const keypair = generateOrderKeypair();
    const made = { publicKeyHex: keypair.publicKeyHex, privateKeyHex: keypair.privateKeyHex };
    return keepSealingKey(holder, made) === "not-kept" ? null : made;
}

/** What signs a `HandoffMessage` (`useHandoffMessageSigner` in
 *  `./useCeremonyChannel`, the one such signer). */
// lint-allow-duplicate-symbol: the type of what the hook useHandoffMessageSigner returns; the hook is the one signer
export interface HandoffMessageSigner {
    /** The wallet's typed-data signature over one `HandoffMessage`. */
    sign: (typedData: ReturnType<typeof handoffMessageTypedData> | ReturnType<typeof sealingKeyTypedData>) => Promise<`0x${string}`>;
}

/** The kept key that opens an answer sealed to the wallet's published key: the
 *  key its profile publishes under its wallet's signature, when this browser
 *  keeps it, current or not. Null when it publishes none this browser keeps,
 *  or the read gave none. */
async function publishedHeldKey(holder: WitnessHolder, own: NetworkRead<MemberSealingKey>): Promise<HeldSealingKey | null> {
    const key = await checkedSealingKey(own, holder.address, holder.chainId);
    return key.status === "present" ? heldSealingKeyFor(holder, key.value) : null;
}

/** Whether a sealed order this wallet sends carries a reply key its wallet
 *  signs, given the read of its own published key: false when its profile
 *  publishes, under its wallet's signature, a key this browser keeps for it,
 *  current or not (the answer is sealed to that key, and nothing is signed),
 *  true otherwise. A failed read of its own profile is true, and so is a
 *  published key its wallet did not sign, which no counterparty seals to: a
 *  signed reply key seals the answer whatever the profile holds. The race
 *  counts its signatures by it; `agentOfferSending` signs by the same key. */
export async function signsReplyKey(holder: WitnessHolder, own: NetworkRead<MemberSealingKey>): Promise<boolean> {
    return (await publishedHeldKey(holder, own)) === null;
}

/**
 * The wallet's signature over its reply key for one order and one recipient:
 * the public half of the current sealing key this browser keeps for it (made
 * now if none is current), as `sealedReplyKeyTypedData` under FigaroCore's
 * domain (`sealingDeployment`). One signature per order and recipient; it
 * moves no token.
 */
export async function signReplyKey(params: {
    payload: CommitmentPayload;
    holder: WitnessHolder;
    recipientAddress: string;
    signer: HandoffMessageSigner;
}): Promise<SealedReplyKey> {
    const key = ensureSealingKey(params.holder);
    if (!key) throw new Error("This browser could not keep a sealing key for this wallet, so no answer could be opened. Nothing was sent.");
    const deployment = sealingDeployment(params.holder.chainId);
    const ts = Date.now();
    const sig = await params.signer.sign(sealedReplyKeyTypedData({
        orderHash: computeOrderHash(params.payload.commitment, deployment.chainId, deployment.contract),
        sender: params.holder.address as `0x${string}`,
        recipient: params.recipientAddress as `0x${string}`,
        ts,
        replyPublicKeyHex: key.publicKeyHex,
    }, deployment));
    return { publicKeyHex: key.publicKeyHex, senderAddress: params.holder.address, ts, sig };
}

// ── The routes of this tab: answers awaited, answers owed ────────────────────

/** A thread this tab sent on and awaits an answer on: the order id the
 *  sender's listener waits under, and the counterparty the answer must come
 *  from. */
interface AwaitedThread {
    orderId: string;
    counterparty: string;
    /** The wallet that sent the order and awaits the answer, when known:
     *  only that wallet's opening is the answer. */
    sender?: string;
}
const awaitedThreads = new Map<string, AwaitedThread>();
/** Orders this tab opened from a sealed message, by order hash: what an
 *  answer to each is sealed to (`sealAnswer`). */
const answerRoutes = new Map<string, OpenedOrder>();
/** One opening per message: the same message reaches every subscriber. */
const openings = new Map<string, Promise<InboundOpening>>();

/** Forget every route this tab holds. For tests. @internal */
export function resetSealedOrderRoutes(): void {
    awaitedThreads.clear();
    answerRoutes.clear();
    openings.clear();
}

/** What became of a sealed order that reached this wallet. */
export type InboundOpening =
    | { status: "opened"; orderId: string; payload: string; opened: OpenedOrder }
    /** The sealing key this browser keeps for the wallet does not open it,
     *  or it keeps none. */
    | { status: "no-key" }
    | { status: "refused"; refusal: SealedOpenRefusal }
    /** The page names no FigaroCore contract for the chain, so no order can
     *  be opened: an opened order's hash and its reply key are read under
     *  FigaroCore's domain. */
    | { status: "no-deployment" };

/** The kept key that opens `message`, tried one after another, the current
 *  key first: the sealed format names the recipient's key only inside the
 *  seal. Null when none opens it; the refusal of the first key that opens it
 *  and refuses what it holds. */
async function openWithKeptKeys(
    message: SealedCommitmentPayloadMessage,
    holder: WitnessHolder,
    deployment: HandoffDeployment,
): Promise<OpenedOrder | { refusal: SealedOpenRefusal } | null> {
    for (const key of heldSealingKeys(holder).keys) {
        try {
            return await openSealedOrder({ message, recipientAddress: holder.address, recipientPrivateKeyHex: key.privateKeyHex, deployment });
        } catch (e) {
            if (e instanceof SealedOpenError && (e.refusal === "cannot-open" || e.refusal === "wrong-key")) continue;
            return { refusal: e instanceof SealedOpenError ? e.refusal : "cannot-open" };
        }
    }
    return null;
}

async function tryOpen(message: SealedCommitmentPayloadMessage, holder: WitnessHolder): Promise<InboundOpening> {
    const deployment = namedSealingDeployment(holder.chainId);
    if (!deployment) return { status: "no-deployment" };
    const result = await openWithKeptKeys(message, holder, deployment);
    if (result === null) return { status: "no-key" };
    if ("refusal" in result) return { status: "refused", refusal: result.refusal };
    const opened = result;
    const awaitedAny = awaitedThreads.get(message.threadId);
    const awaited = awaitedAny && (!awaitedAny.sender || hexEqual(awaitedAny.sender, holder.address)) ? awaitedAny : undefined;
    if (awaited) {
        // The answer to an order this tab sent: from the party it went to,
        // delivered under the order id its listener waits on.
        if (!hexEqual(opened.counterparty, awaited.counterparty)) return { status: "refused", refusal: "not-a-party" };
        return { status: "opened", orderId: awaited.orderId, payload: opened.payload, opened };
    }
    const orderId = computeOrderHash(opened.order.commitment, deployment.chainId, deployment.contract);
    answerRoutes.set(orderId.toLowerCase(), opened);
    return { status: "opened", orderId, payload: opened.payload, opened };
}

/**
 * Open a sealed order that reached `holder`'s wallet with the sealing keys
 * this browser keeps for it. An order that is not an answer this tab awaits is
 * delivered under its own order hash, and the way to answer it is kept for
 * `prepareOrder`. Each message is opened once; a `no-key` result is tried
 * again next time, since the holder may import its key meanwhile.
 */
export function openInbound(message: SealedCommitmentPayloadMessage, holder: WitnessHolder): Promise<InboundOpening> {
    const cacheKey = `${holder.chainId}:${holder.address.toLowerCase()}:${message.threadId}:${message.encapsulatedKeyHex}`;
    const cached = openings.get(cacheKey);
    if (cached) return cached;
    const opening = tryOpen(message, holder);
    openings.set(cacheKey, opening);
    void opening.then((r) => { if (r.status === "no-key") openings.delete(cacheKey); });
    return opening;
}

/** What `/sign` makes of text a party pasted or a link carried. */
export type OrderTextOpening =
    /** Not a sealed message: the text is read as the readable order. */
    | { status: "readable"; text: string }
    /** A sealed message, opened with a key this browser keeps. */
    | { status: "opened"; text: string }
    /** A sealed message, and no wallet is connected to open it with. */
    | { status: "needs-wallet" }
    /** A sealed message no key this browser keeps opens for the wallet. */
    | { status: "no-key" }
    | { status: "refused"; refusal: SealedOpenRefusal }
    /** No FigaroCore contract is named for the chain. */
    | { status: "no-deployment" };

/**
 * Read text as an order: a sealed message is opened for `holder` with its
 * kept sealing key (`openInbound`, which also keeps the way to answer it);
 * any other text is handed back to be read as the readable order.
 */
export async function openOrderText(text: string, holder: WitnessHolder | null): Promise<OrderTextOpening> {
    const message = sealedMessageFromText(text);
    if (!message) return { status: "readable", text };
    if (!holder) return { status: "needs-wallet" };
    const opening = await openInbound(message, holder);
    if (opening.status === "opened") return { status: "opened", text: opening.payload };
    return opening;
}

/** Why a sealed order that reached the wallet was not opened, in the order
 *  `/sign` states the reasons: no kept key
 *  opens it (`no-key`); it opened and was refused (`refused`: malformed, too
 *  large, of another version, moved onto another thread, or naming another
 *  wallet); the page names no FigaroCore contract for the chain
 *  (`no-deployment`); the page knows no chain id (`no-chain`); or the opening
 *  threw (`failed`). */
export const SEALED_UNOPENED_REASONS = ["no-key", "refused", "no-deployment", "no-chain", "failed"] as const;
export type SealedUnopenedReason = (typeof SEALED_UNOPENED_REASONS)[number];

/** Why no sealed order is opened on a page that names no FigaroCore contract. */
const NO_SIGNING_DOMAIN = "this page names no FigaroCore contract for the connected chain, and a sealed order is read under FigaroCore's signing domain.";

/** The line `/sign` shows for the sealed orders of one reason that reached
 *  the wallet over its channel and were not opened. */
export function unopenedSealedLine(reason: SealedUnopenedReason, count: number): string {
    const orders = count === 1 ? "1 sealed order" : `${count} sealed orders`;
    const them = count === 1 ? "it" : "them";
    switch (reason) {
        case "no-key":
            return `${orders} reached this wallet that no sealing key kept in this browser opens. Import the keys you exported from your member profile's Agents page to open ${them}.`;
        case "refused":
            return `${orders} reached this wallet and ${count === 1 ? "was" : "were"} refused: malformed, too large, of another version, moved onto another thread, or not naming this wallet as a party.`;
        case "no-deployment":
            return `${orders} reached this wallet and could not be opened: ${NO_SIGNING_DOMAIN}`;
        case "no-chain":
            return `${orders} reached this wallet and could not be opened: the page does not know which chain the wallet is on.`;
        case "failed":
            return `${orders} reached this wallet and could not be opened: an error stopped the opening. Reload the page to try again.`;
    }
}

/** The line `/sign` shows for a sealed order it could not open. */
export function sealedOpeningLine(opening: Exclude<OrderTextOpening, { status: "readable" } | { status: "opened" }>, wallet: string | undefined): string {
    switch (opening.status) {
        case "needs-wallet":
            return "This order is sealed to a member's sealing key. Connect the wallet it is sealed to, in the browser that keeps that key, to open it.";
        case "no-key":
            return `This browser keeps no sealing key that opens this order for ${wallet ?? "the connected wallet"}. Import the keys you exported from your member profile's Agents page, or connect the wallet the order is sealed to.`;
        case "refused":
            if (opening.refusal === "not-a-party" || opening.refusal === "wrong-recipient") {
                return "This sealed order does not name the connected wallet as a party, so it is not opened.";
            }
            if (opening.refusal === "wrong-thread") {
                return "This sealed order was moved onto another thread than the one it was sealed for, so it is not opened.";
            }
            return "This sealed order could not be read: it is malformed, too large, or of another version.";
        case "no-deployment":
            return `This sealed order could not be opened: ${NO_SIGNING_DOMAIN}`;
    }
}

// ── Where an answer goes ─────────────────────────────────────────────────────

/** Where an answer to an order would go, read before the party signs it: the
 *  reply key its sender signed, the sender's published key, no key (the
 *  answer is held until the sender publishes one), a reply key whose
 *  signature was refused (no answer can go), a published key its wallet did
 *  not sign (`unbound-key`: nothing goes), or a failed read of the sender's
 *  profile (nothing goes). No destination is unsealed. */
export type AnswerDestination = "reply-key" | "profile-key" | "no-key" | "unbound-key" | "reply-refused" | "failed";

export async function answerDestination(params: {
    orderId: string;
    counterparty: string;
    readKey: SealingKeyReader;
    /** The chain the published key's signature is checked on. */
    chainId: number;
}): Promise<AnswerDestination> {
    return (await routeTo(params)).to;
}

/** Where an order to `counterparty` goes, with what sealing it there takes.
 *  `route` is the sealed order this tab opened from that counterparty under
 *  `orderId`, when it did: a route kept for another wallet says nothing of
 *  this one. */
type OrderRoute =
    | { to: "reply-key"; route: OpenedOrder }
    | { to: "profile-key" | "unbound-key"; published: MemberSealingKey; route: OpenedOrder | null }
    | { to: "reply-refused" | "no-key"; route: OpenedOrder | null }
    | { to: "failed" };

/** The one decision of where an order goes: the page reads it before the party
 *  signs an answer (`answerDestination`), and `prepareOrder` seals by it. */
async function routeTo(params: Parameters<typeof answerDestination>[0]): Promise<OrderRoute> {
    const owed = answerRoutes.get(params.orderId.toLowerCase());
    const route = owed && hexEqual(owed.counterparty, params.counterparty) ? owed : null;
    if (route?.replyTo) return { to: "reply-key", route };
    const published = await params.readKey(params.counterparty);
    const key = await checkedSealingKey(published, params.counterparty, params.chainId);
    if (published.status === "present" && (key.status === "present" || key.status === "unbound")) {
        return { to: key.status === "present" ? "profile-key" : "unbound-key", published: published.value, route };
    }
    if (key.status !== "absent") return { to: "failed" };
    const refused = route !== null && route.replyRefusal !== null && route.replyRefusal !== "absent";
    return { to: refused ? "reply-refused" : "no-key", route };
}

// ── Preparing and sending ────────────────────────────────────────────────────

/** The form an order takes on its carrier: sealed, and no other. */
export type OrderForm = { form: "sealed"; message: SealedCommitmentPayloadMessage };

export interface PrepareOrderParams {
    payload: CommitmentPayload;
    recipientAddress: string;
    readKey: SealingKeyReader;
    /** The chain the recipient's published key's signature is checked on. */
    chainId: number;
    /** The order id an answer's listener waits on, and an answer's route is
     *  found under: the order's hash, or a quote request's. */
    orderId: string;
    /** The order asks for an answer: its thread is awaited. */
    awaitAnswer?: boolean;
    /** The wallet sending the order: an awaited answer is that wallet's. */
    senderAddress?: string;
    /** The sender's signed reply key (`signReplyKey`), sealed in. */
    reply?: SealedReplyKey;
}

/**
 * The form an order takes before any carrier holds it, by the rule of this
 * module's header. Throws `SealingKeyReadFailedError` when the recipient's
 * profile could not be read, `NoSealingKeyError` when it publishes no key,
 * `UnboundSealingKeyError` when it publishes a key its wallet did not sign
 * (the SDK's check, `prepareForCarrier`), and `ReplyKeyRefusedError` for an
 * answer to an order that came sealed when there is no key to seal it to;
 * nothing is prepared then, and nothing is ever prepared unsealed.
 *
 * The thread id is the one the order came on when it came sealed, and
 * otherwise a fresh random one (`newThreadId`), as every sealed order's is:
 * an answer to an order that came unsealed never travels on that order's
 * hash, which a carrier could link to the order's public events.
 */
export async function prepareOrder(params: PrepareOrderParams): Promise<OrderForm> {
    const serialized = serializeCommitmentPayload(params.payload);
    if (payloadOverLimit(serialized)) {
        throw new Error("The order is too large to send: large content belongs behind a content-handoff clause, not inline in the agreement.");
    }
    const destination = await routeTo({ ...params, counterparty: params.recipientAddress });
    if (destination.to === "failed") throw new SealingKeyReadFailedError(params.recipientAddress);
    if (destination.to === "reply-key") {
        return { form: "sealed", message: await sealAnswer({ opened: destination.route, payload: serialized }) };
    }
    const { route } = destination;
    if (!("published" in destination)) {
        // No key: nothing leaves. An answer to an order that came sealed says
        // why its reply key was not used.
        throw route ? new ReplyKeyRefusedError(route.replyRefusal ?? "absent") : new NoSealingKeyError(params.recipientAddress);
    }
    // The thread id is chosen before sealing: it is sealed inside the
    // message, and the recipient refuses the bytes on any other thread.
    const threadId = route?.threadId ?? newThreadId();
    const form = await prepareForCarrier({
        recipientAddress: params.recipientAddress,
        recipientKey: destination.published,
        chainId: params.chainId,
        payload: serialized,
        threadId,
        ...(params.reply ? { reply: params.reply } : {}),
    });
    const message: SealedCommitmentPayloadMessage = {
        type: "SEALED_COMMITMENT_PAYLOAD",
        threadId,
        encapsulatedKeyHex: form.sealed.encapsulatedKeyHex,
        sealedB64: form.sealed.sealedB64,
    };
    // The bound a receiver checks first; a message past it is never sent.
    parseSealedOrderMessage(serializeSealedOrderMessage(message));
    if (params.awaitAnswer) {
        awaitedThreads.set(message.threadId, {
            orderId: params.orderId,
            counterparty: params.recipientAddress,
            ...(params.senderAddress ? { sender: params.senderAddress } : {}),
        });
    }
    return { form: "sealed", message };
}

/** The carrier capability `sendOrder` uses: the sealed send.
 *  `HandoffMessagingService` satisfies it. */
export interface OrderCarrier<W> {
    sendSealedOrder(params: { address: string; walletClient?: W; recipientAddress: string; message: SealedCommitmentPayloadMessage }): Promise<void>;
}

/**
 * Send an order over the party's carrier in the form `prepareOrder` gives.
 * Returns the order id and the form it went in. Throws what `prepareOrder`
 * throws, with nothing sent, and what the carrier throws.
 */
export async function sendOrder<W>(params: PrepareOrderParams & {
    carrier: OrderCarrier<W>;
    senderAddress: string;
    walletClient?: W;
    /** Runs once the form is decided and before the carrier takes it. */
    beforeSend?: () => Promise<void>;
}): Promise<{ orderId: string; form: OrderForm["form"] }> {
    const form = await prepareOrder(params);
    await params.beforeSend?.();
    await params.carrier.sendSealedOrder({
        address: params.senderAddress, walletClient: params.walletClient, recipientAddress: params.recipientAddress, message: form.message,
    });
    return { orderId: params.orderId, form: form.form };
}

/** The text a party copies, and `/sign?payload=` carries: the sealed
 *  message. */
export function orderLinkText(form: OrderForm): string {
    return serializeSealedOrderMessage(form.message);
}

// ── A seller's agent endpoint ────────────────────────────────────────────────

/** What a buyer's page hands `postToAgentEndpoint` so the offer goes sealed. */
export interface AgentOfferSending {
    readProfile: (member: string) => Promise<NetworkRead<MemberProfileMetadata>>;
    holder: WitnessHolder;
    /** Signs the reply key the SDK draws for the offer; unused when the
     *  buyer's profile publishes a key this browser keeps, which then opens
     *  the answer and nothing is signed. */
    signer: HandoffMessageSigner | null;
    /** Runs right before the wallet is asked to sign the reply key, so the
     *  page states the prompt before it appears. */
    beforeReplyKeySignature?: () => Promise<void>;
}

/**
 * The SDK's `OfferSendOptions` for an offer to `seller` (`prepareOffer` makes
 * the decision). The seller's profile is read once here, so a failed read is
 * never the SDK's "no key": it throws `SealingKeyReadFailedError` with
 * nothing sent. The kept key that the buyer's profile publishes, current or
 * not, opens an answer sealed to that key; a reply key is signed only when
 * its profile publishes no key this browser keeps (`publishedHeldKey`).
 */
export async function agentOfferSending(seller: string, sending: AgentOfferSending): Promise<OfferSendOptions> {
    const [sellerRead, buyerRead] = await Promise.all([sending.readProfile(seller), sending.readProfile(sending.holder.address)]);
    if (sellerRead.status !== "present" && sellerRead.status !== "absent") throw new SealingKeyReadFailedError(seller);
    const sellerProfile = sellerRead.status === "present" ? sellerRead.value : null;
    const held = await publishedHeldKey(sending.holder, sealingKeyOf(buyerRead));
    const signer = sending.signer;
    const before = sending.beforeReplyKeySignature;
    return {
        sealing: {
            // The seller's profile was read above; no other member's is read
            // here, and an unread profile is never a member with none.
            readProfile: async (member) => {
                if (hexEqual(member, seller)) return sellerProfile;
                throw new Error(`The member profile of ${member} is not read for this offer.`);
            },
            deployment: sealingDeployment(sending.holder.chainId),
            ...(held === null && signer
                ? { signReplyKey: async (typedData) => { await before?.(); return signer.sign(typedData); } }
                : {}),
            ...(held ? { openingKeyHex: held.privateKeyHex } : {}),
        },
    };
}
