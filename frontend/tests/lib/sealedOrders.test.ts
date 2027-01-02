/**
 * sealedOrders — the one place this frontend decides the form an order takes
 * before a carrier holds it. The design's test: what leaves the page holds
 * none of the agreement's text, its private sets or their blinding values. A
 * recipient that publishes no key is sent nothing, and no option of any call
 * sends an order unsealed. A failed read of the recipient's profile is never
 * read as "no key": nothing leaves.
 *
 * The members registry's read and the pinned profile are stood in.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { serializeCommitmentPayload, type CommitmentPayload } from "@figaro-protocol/sdk/agent";
import { generateOrderKeypair, sealOrder, SEALING_KEY_SCHEME, sealingKeyTypedData, type SealedReplyKey } from "@figaro-protocol/sdk/handoff";
import type { MemberSealingKey } from "@figaro-protocol/sdk";
import type { PublicClient } from "viem";

const reads = vi.hoisted(() => ({
    uri: "ipfs://bafyprofile" as string | null | Error,
    profile: null as object | null,
}));
vi.mock("@/lib/registries/membersRegistryIndexer", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/membersRegistryIndexer")>()),
    getMemberMetadataURI: async () => {
        if (reads.uri instanceof Error) throw reads.uri;
        return reads.uri;
    },
}));
vi.mock("@/lib/registries/profileFetcher", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/profileFetcher")>()),
    profileReaderForChain: (await import("../support/signedSealingKey")).profileReaderOver(async () => {
        if (reads.profile === null) throw new Error("the profile could not be taken");
        return reads.profile;
    }),
}));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { core: "0x00000000000000000000000000000000000000c0" }));

import {
    agentOfferSending,
    answerDestination,
    checkedSealedMessage,
    NoSealingKeyError,
    openInbound,
    openOrderText,
    orderLinkText,
    prepareOrder,
    readCheckedMemberProfile,
    sendOrder,
    ReplyKeyRefusedError,
    resetSealedOrderRoutes,
    UnboundSealingKeyError,
    SealingKeyReadFailedError,
    sealedOpeningLine,
    sealingKeyReaderFor,
    signsReplyKey,
    unopenedSealedLine,
    type SealingKeyReader,
} from "@/lib/data/handoff/sealedOrders";
import { CONTRACTS } from "@/lib/core/contracts";
import { ANVIL_ACCOUNTS, MEMBER_ACCOUNTS, signedKeyFor, signedKeyRead } from "../support/signedSealingKey";
import { keepSealingKey } from "@/lib/core/witnessContent";
import { markedOrder } from "../support/signedOrder";
import { WALLET_SIGNATURE } from "../support/wagmiMock";

/** Anvil accounts: each signs the sealing key its profile publishes. */
const BUYER = ANVIL_ACCOUNTS[0]!.toLowerCase();
const SELLER = ANVIL_ACCOUNTS[1]!.toLowerCase();
const CLIENT = {} as PublicClient;
const MARKER = "AGREEMENT-TEXT-MARKER";
/** The marked order of 25 base units, its agreement carrying a blinding value beside the marked text. */
const ORDER = {
    ...markedOrder({ processId: `0x${"00".repeat(32)}`, buyer: BUYER, seller: SELLER }, { payment: 25n, runningTotal: 25n }),
    agreement: { clauses: [{ id: "figaro-delivery", fields: { note: MARKER, blinding: `0x${"c7".repeat(32)}` } }] },
} as unknown as CommitmentPayload;
const sellerKey = generateOrderKeypair();
const keyReader = (status: "present" | "absent" | "failed" | "pending"): SealingKeyReader => async () =>
    status === "present" ? signedKeyRead(SELLER, sellerKey.publicKeyHex) : { status } as Awaited<ReturnType<SealingKeyReader>>;
const prepare = (status: Parameters<typeof keyReader>[0]) =>
    prepareOrder({ payload: ORDER, recipientAddress: SELLER, orderId: "o", chainId: 31337, readKey: keyReader(status) });
/** The buyer's order to the seller, sealed and awaiting the seller's answer. */
const sendAwaited = (orderId: string) => prepareOrder({
    payload: ORDER, recipientAddress: SELLER, orderId, chainId: 31337, readKey: keyReader("present"),
    awaitAnswer: true, senderAddress: BUYER,
});

/** A carrier that records every method any code calls on it, by name, with
 *  what it was handed: a send by any name is seen. */
function recordingCarrier() {
    const calls: Array<{ method: string; args: unknown[] }> = [];
    const carrier = new Proxy({}, {
        get: (_t, method) => async (...args: unknown[]) => { calls.push({ method: String(method), args }); },
    }) as Parameters<typeof sendOrder>[0]["carrier"];
    return { carrier, calls };
}

beforeEach(() => {
    localStorage.clear();
    resetSealedOrderRoutes();
    reads.uri = "ipfs://bafyprofile";
    reads.profile = null;
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("what leaves the page", () => {
    it("with the recipient's key published: sealed, holding none of the agreement's text, its blinding values or its parties", async () => {
        const text = orderLinkText(await prepare("present"));
        expect(text).not.toContain(MARKER);
        expect(text).not.toContain("c7".repeat(32));
        expect(text).not.toContain(SELLER.slice(2));
        expect(text).not.toContain(ORDER.commitment.checkoutHash);
        expect(JSON.parse(text).type).toBe("SEALED_COMMITMENT_PAYLOAD");
    });

    it("with no key published: nothing, and the reason", async () => {
        await expect(prepare("absent")).rejects.toBeInstanceOf(NoSealingKeyError);
    });

    // Mutation caught: in `sendOrder`, catching `NoSealingKeyError` and handing
    // the carrier the serialized order by another send.
    it("with no key known, no option of any call hands a carrier anything: no private field, no blinding value, goes unsealed", async () => {
        // An option an older caller passed, to send unsealed, is no option.
        const asked = { whenNoKey: "send-readable", whenNoAnswerKey: "answer-readable" } as never;
        for (const status of ["absent", "failed", "pending"] as const) {
            const { carrier, calls } = recordingCarrier();
            await expect(sendOrder({
                payload: ORDER, recipientAddress: SELLER, orderId: "o", chainId: 31337, readKey: keyReader(status),
                carrier, senderAddress: BUYER, ...(asked as object),
            })).rejects.toBeInstanceOf(status === "absent" ? NoSealingKeyError : SealingKeyReadFailedError);
            expect(calls).toEqual([]);
        }
        // With a key, the one call the carrier gets is the sealed send, and it holds no term.
        const { carrier, calls } = recordingCarrier();
        await sendOrder({ payload: ORDER, recipientAddress: SELLER, orderId: "o", chainId: 31337, readKey: keyReader("present"), carrier, senderAddress: BUYER, ...(asked as object) });
        expect(calls.map((c) => c.method)).toEqual(["sendSealedOrder"]);
        const wire = JSON.stringify(calls[0]!.args);
        expect(wire).not.toContain(MARKER);
        expect(wire).not.toContain("c7".repeat(32));
    });

    it("a failed or unfinished read is never no key: nothing", async () => {
        await expect(prepare("failed")).rejects.toBeInstanceOf(SealingKeyReadFailedError);
        await expect(prepare("pending")).rejects.toBeInstanceOf(SealingKeyReadFailedError);
    });

    it("the sealed text opens on /sign for the wallet it is sealed to, with the key it keeps, and for no other", async () => {
        const text = orderLinkText(await prepare("present"));
        expect(await openOrderText(text, null)).toEqual({ status: "needs-wallet" });
        expect(await openOrderText(text, { address: SELLER, chainId: 31337 })).toEqual({ status: "no-key" });
        keepSealingKey({ address: SELLER, chainId: 31337 }, { publicKeyHex: sellerKey.publicKeyHex, privateKeyHex: sellerKey.privateKeyHex });
        expect(await openOrderText(text, { address: SELLER, chainId: 31337 })).toEqual({ status: "opened", text: serializeCommitmentPayload(ORDER) });
        // Unsealed text another builder's sender carried is handed back as it is.
        expect(await openOrderText("{}", null)).toEqual({ status: "readable", text: "{}" });
    });

    it("an order this tab sent and awaits an answer on opens as an order for the wallet it was sent to, never as that answer", async () => {
        // The buyer sends from this tab, then the seller's wallet connects in it.
        const sent = await sendAwaited("awaited-order");
        keepSealingKey({ address: SELLER, chainId: 31337 }, { publicKeyHex: sellerKey.publicKeyHex, privateKeyHex: sellerKey.privateKeyHex });
        expect(await openOrderText(orderLinkText(sent), { address: SELLER, chainId: 31337 }))
            .toEqual({ status: "opened", text: serializeCommitmentPayload(ORDER) });
    });

    it("an answer on an awaited thread is taken only from the party the order went to", async () => {
        const buyerKey = generateOrderKeypair();
        const buyer = { address: BUYER, chainId: 31337 };
        keepSealingKey(buyer, { publicKeyHex: buyerKey.publicKeyHex, privateKeyHex: buyerKey.privateKeyHex });
        const sent = await sendAwaited("awaited-order");
        if (sent.form !== "sealed") throw new Error("expected sealed");
        const answerFrom = async (seller: string) => sealOrder({
            recipientAddress: BUYER,
            recipientPublicKeyHex: buyerKey.publicKeyHex,
            payload: serializeCommitmentPayload({ ...ORDER, commitment: { ...ORDER.commitment, seller }, sellerSig: "0x01" } as CommitmentPayload),
            threadId: sent.message.threadId,
        });
        const OTHER = "0x00000000000000000000000000000000000000a2";
        expect(await openInbound(await answerFrom(OTHER), buyer)).toEqual({ status: "refused", refusal: "not-a-party" });
        const answered = await openInbound(await answerFrom(SELLER), buyer);
        expect(answered.status === "opened" ? answered.orderId : answered.status).toBe("awaited-order");
    });

    it("an old sealed answer moved onto a newly awaited thread is refused, never taken as the awaited answer", async () => {
        const buyerKey = generateOrderKeypair();
        const buyer = { address: BUYER, chainId: 31337 };
        keepSealingKey(buyer, { publicKeyHex: buyerKey.publicKeyHex, privateKeyHex: buyerKey.privateKeyHex });
        // An answer the seller sealed to the buyer's key on an earlier thread.
        const old = await sealOrder({
            recipientAddress: BUYER,
            recipientPublicKeyHex: buyerKey.publicKeyHex,
            payload: serializeCommitmentPayload({ ...ORDER, sellerSig: "0x01" } as CommitmentPayload),
            threadId: `0x${"5e".repeat(32)}`,
        });
        // A new order to the same seller, awaited on a new thread.
        const sent = await sendAwaited("new-order");
        if (sent.form !== "sealed") throw new Error("expected sealed");
        const replayed = { ...old, threadId: sent.message.threadId };
        expect(await openInbound(replayed, buyer)).toEqual({ status: "refused", refusal: "wrong-thread" });
    });

    it("an order sealed to an older key this browser still keeps opens, after a newer key became current", async () => {
        const seller = { address: SELLER, chainId: 31337 };
        keepSealingKey(seller, { publicKeyHex: sellerKey.publicKeyHex, privateKeyHex: sellerKey.privateKeyHex });
        const text = orderLinkText(await prepare("present"));
        const newer = generateOrderKeypair();
        keepSealingKey(seller, { publicKeyHex: newer.publicKeyHex, privateKeyHex: newer.privateKeyHex });
        expect(await openOrderText(text, seller)).toEqual({ status: "opened", text: serializeCommitmentPayload(ORDER) });
    });

    it("a carried message is checked field by field: anything beside its four fields is dropped", async () => {
        const sealed = await prepare("present");
        if (sealed.form !== "sealed") throw new Error("expected sealed");
        const carried = { ...sealed.message, ts: 1, extra: MARKER };
        expect(checkedSealedMessage(carried)).toEqual(sealed.message);
        expect(checkedSealedMessage({ type: "COMMITMENT_PAYLOAD" })).toBeNull();
    });
});

describe("an answer to an order that came sealed", () => {
    /** The seller opens a sealed order that carries no reply key, as one
     *  whose buyer's profile publishes a key this browser keeps does. */
    async function openedBySeller(reply?: SealedReplyKey): Promise<string> {
        const seller = { address: SELLER, chainId: 31337 };
        keepSealingKey(seller, { publicKeyHex: sellerKey.publicKeyHex, privateKeyHex: sellerKey.privateKeyHex });
        const sent = await prepareOrder({ payload: ORDER, recipientAddress: SELLER, orderId: "o", chainId: 31337, readKey: keyReader("present"), reply });
        const opened = await openInbound(sent.message, seller);
        if (opened.status !== "opened") throw new Error(`expected opened, got ${opened.status}`);
        return opened.orderId;
    }
    const answer = { ...ORDER, sellerSig: "0x01" } as CommitmentPayload;

    it("is not sent when the buyer publishes no key, whatever option the seller's call passes", async () => {
        const orderId = await openedBySeller();
        // The buyer withdrew its profile, or saved one without the key.
        const { carrier, calls } = recordingCarrier();
        await expect(sendOrder({
            payload: answer, recipientAddress: BUYER, orderId, chainId: 31337,
            readKey: keyReader("absent"), carrier, senderAddress: SELLER, ...({ whenNoKey: "send-readable" } as object),
        })).rejects.toBeInstanceOf(ReplyKeyRefusedError);
        expect(calls).toEqual([]);
    });

    it("is held, and the page is told the buyer has no key", async () => {
        const orderId = await openedBySeller();
        expect(await answerDestination({ orderId, counterparty: BUYER, readKey: keyReader("absent"), chainId: 31337 })).toBe("no-key");
        expect(await answerDestination({ orderId: `0x${"99".repeat(32)}`, counterparty: BUYER, readKey: keyReader("absent"), chainId: 31337 })).toBe("no-key");
    });

    it("is refused for the party whose reply key failed its check, and for no other party the same order id is asked about", async () => {
        const forged = { publicKeyHex: generateOrderKeypair().publicKeyHex, senderAddress: BUYER, ts: 1, sig: WALLET_SIGNATURE };
        const orderId = await openedBySeller(forged);
        const destination = (counterparty: string) => answerDestination({ orderId, counterparty, readKey: keyReader("absent"), chainId: 31337 });
        expect(await destination(BUYER)).toBe("reply-refused");
        // The kept route is the buyer's: it says nothing of another wallet.
        expect(await destination(ANVIL_ACCOUNTS[2]!)).toBe("no-key");
        const send = (recipientAddress: string) => prepareOrder({ payload: answer, recipientAddress, orderId, chainId: 31337, readKey: keyReader("absent") });
        await expect(send(BUYER)).rejects.toBeInstanceOf(ReplyKeyRefusedError);
        await expect(send(ANVIL_ACCOUNTS[2]!)).rejects.toBeInstanceOf(NoSealingKeyError);
    });

    it("goes sealed to the buyer's published key when it publishes one", async () => {
        const orderId = await openedBySeller();
        const buyerKey = generateOrderKeypair();
        const sent = await prepareOrder({
            payload: answer, recipientAddress: BUYER, orderId, chainId: 31337,
            readKey: async () => signedKeyRead(BUYER, buyerKey.publicKeyHex),
        });
        expect(sent.form).toBe("sealed");
    });
});

describe("reading a member's sealing key from its own profile", () => {
    it("no chain client is a failed read, never no key", async () => {
        expect(await readCheckedMemberProfile(undefined, 31337, SELLER)).toEqual({ status: "failed" });
    });

    it("a registry read that throws is a failed read", async () => {
        reads.uri = new Error("the node did not answer");
        expect(await sealingKeyReaderFor(CLIENT, 31337)(SELLER)).toEqual({ status: "failed" });
    });

    it("no live profile is no key", async () => {
        reads.uri = null;
        expect(await sealingKeyReaderFor(CLIENT, 31337)(SELLER)).toEqual({ status: "absent" });
    });

    it("a profile that cannot be taken (bytes not its address's, a shape refused) is a failed read", async () => {
        reads.profile = null;
        expect(await sealingKeyReaderFor(CLIENT, 31337)(SELLER)).toEqual({ status: "failed" });
    });

    it("a profile publishing no key is no key; one publishing a key yields it", async () => {
        reads.profile = { name: "Seller" };
        expect(await sealingKeyReaderFor(CLIENT, 31337)(SELLER)).toEqual({ status: "absent" });
        const field = await signedKeyFor(SELLER, sellerKey.publicKeyHex);
        reads.profile = { name: "Seller", handoffSealingKey: field };
        expect(await sealingKeyReaderFor(CLIENT, 31337)(SELLER)).toEqual({ status: "present", value: field });
    });
});

describe("an offer to a seller's agent endpoint", () => {
    const signer = { sign: vi.fn(async () => WALLET_SIGNATURE) };
    const holder = { address: BUYER, chainId: 31337 };

    /** What an offer to the seller is sent with when the buyer's profile
     *  publishes `field` as its sealing key and the seller's profile is absent. */
    const sendingWhenBuyerPublishes = (field: unknown) => agentOfferSending(SELLER, {
        readProfile: async (member) => (member === BUYER
            ? { status: "present", value: { name: "Buyer", handoffSealingKey: field } }
            : { status: "absent" }) as never,
        holder, signer,
    });

    it("a failed read of the seller's profile sends nothing", async () => {
        await expect(agentOfferSending(SELLER, { readProfile: async () => ({ status: "failed" }), holder, signer }))
            .rejects.toBeInstanceOf(SealingKeyReadFailedError);
    });

    it("a buyer whose profile publishes the key this browser keeps signs nothing: the answer is opened with that key", async () => {
        const own = generateOrderKeypair();
        keepSealingKey(holder, { publicKeyHex: own.publicKeyHex, privateKeyHex: own.privateKeyHex });
        const ownField = await signedKeyFor(BUYER, own.publicKeyHex);
        const options = await sendingWhenBuyerPublishes(ownField);
        expect(options.sealing?.openingKeyHex).toBe(own.privateKeyHex);
        expect(options.sealing?.signReplyKey).toBeUndefined();
    });

    it("a buyer whose profile publishes an older key this browser still keeps signs nothing: that key's private half opens the answer", async () => {
        const older = generateOrderKeypair();
        keepSealingKey(holder, { publicKeyHex: older.publicKeyHex, privateKeyHex: older.privateKeyHex });
        const newer = generateOrderKeypair();
        keepSealingKey(holder, { publicKeyHex: newer.publicKeyHex, privateKeyHex: newer.privateKeyHex });
        const olderField = await signedKeyFor(BUYER, older.publicKeyHex);
        const options = await sendingWhenBuyerPublishes(olderField);
        expect(options.sealing?.openingKeyHex).toBe(older.privateKeyHex);
        expect(options.sealing?.signReplyKey).toBeUndefined();
        expect(await signsReplyKey(holder, { status: "present", value: olderField })).toBe(false);
        expect(await signsReplyKey(holder, await signedKeyRead(BUYER, generateOrderKeypair().publicKeyHex))).toBe(true);
        expect(await signsReplyKey(holder, { status: "failed" })).toBe(true);
        // The kept key, published without the wallet's signature: no
        // counterparty seals to it, so the reply key is signed.
        expect(await signsReplyKey(holder, { status: "present", value: { scheme: SEALING_KEY_SCHEME, publicKeyHex: older.publicKeyHex } })).toBe(true);
    });

    it("the page is told right before the wallet is asked to sign the reply key", async () => {
        const order: string[] = [];
        const signing = { sign: vi.fn(async () => { order.push("sign"); return WALLET_SIGNATURE; }) };
        const options = await agentOfferSending(SELLER, {
            readProfile: async () => ({ status: "absent" }), holder, signer: signing,
            beforeReplyKeySignature: async () => { order.push("announce"); },
        });
        await options.sealing!.signReplyKey!({} as never);
        expect(order).toEqual(["announce", "sign"]);
    });

    it("a buyer that publishes no key signs a reply key, and the options name no way to send unsealed", async () => {
        const options = await agentOfferSending(SELLER, {
            readProfile: async () => ({ status: "absent" }), holder, signer,
        });
        expect(typeof options.sealing?.signReplyKey).toBe("function");
        expect(options.sealing?.openingKeyHex).toBeUndefined();
        expect(Object.keys(options)).toEqual(["sealing"]);
    });
});

describe("a page that names no FigaroCore contract", () => {
    it("opens no sealed order and says why, never a rejection", async () => {
        const seller = { address: SELLER, chainId: 31337 };
        keepSealingKey(seller, { publicKeyHex: sellerKey.publicKeyHex, privateKeyHex: sellerKey.privateKeyHex });
        const text = orderLinkText(await prepare("present"));
        const contracts = CONTRACTS as { core: string };
        const core = contracts.core;
        contracts.core = "";
        try {
            const opening = await openOrderText(text, seller);
            expect(opening).toEqual({ status: "no-deployment" });
            if (opening.status !== "no-deployment") throw new Error("expected no-deployment");
            expect(sealedOpeningLine(opening, SELLER)).toContain("this page names no FigaroCore contract for the connected chain");
        } finally {
            contracts.core = core;
        }
    });

    it("each reason a sealed order was not opened has its own line", () => {
        expect(unopenedSealedLine("no-key", 1)).toContain("1 sealed order reached this wallet that no sealing key kept in this browser opens");
        expect(unopenedSealedLine("refused", 2)).toContain("2 sealed orders reached this wallet and were refused");
        expect(unopenedSealedLine("no-deployment", 1)).toContain("names no FigaroCore contract");
        expect(unopenedSealedLine("no-chain", 1)).toContain("does not know which chain");
        expect(unopenedSealedLine("failed", 1)).toContain("an error stopped the opening");
    });
});

describe("a recipient whose profile names a key its wallet did not sign", () => {
    /** A profile served by a lying endpoint or found through a poisoned event
     *  cache: the reader hands over whatever key it names. */
    const serving = (value: MemberSealingKey): SealingKeyReader => async () => ({ status: "present", value });

    it("is sent nothing when another wallet signed the key, and the refusal is not the no-key refusal", async () => {
        const attacker = generateOrderKeypair();
        const signature = await MEMBER_ACCOUNTS[2]!.signTypedData(sealingKeyTypedData({ member: SELLER as `0x${string}`, chainId: 31337, publicKeyHex: attacker.publicKeyHex }));
        const { carrier, calls } = recordingCarrier();
        const refusal = await sendOrder({
            payload: ORDER, recipientAddress: SELLER, orderId: "o", chainId: 31337, carrier, senderAddress: BUYER,
            readKey: serving({ scheme: SEALING_KEY_SCHEME, publicKeyHex: attacker.publicKeyHex, signature }),
        }).catch((e: unknown) => e);
        expect(refusal).toBeInstanceOf(UnboundSealingKeyError);
        expect((refusal as UnboundSealingKeyError).reason).toBe("bad-signature");
        expect(calls).toEqual([]);
    });

    it("is sent nothing when the key carries no signature", async () => {
        const { carrier, calls } = recordingCarrier();
        const refusal = await sendOrder({
            payload: ORDER, recipientAddress: SELLER, orderId: "o", chainId: 31337, carrier, senderAddress: BUYER,
            readKey: serving({ scheme: SEALING_KEY_SCHEME, publicKeyHex: sellerKey.publicKeyHex }),
        }).catch((e: unknown) => e);
        expect(refusal).toBeInstanceOf(UnboundSealingKeyError);
        expect((refusal as UnboundSealingKeyError).reason).toBe("unsigned");
        expect(calls).toEqual([]);
    });

    it("is sent nothing when its own signature was made on another chain", async () => {
        const { carrier, calls } = recordingCarrier();
        await expect(sendOrder({
            payload: ORDER, recipientAddress: SELLER, orderId: "o", chainId: 31337, carrier, senderAddress: BUYER,
            readKey: serving(await signedKeyFor(SELLER, sellerKey.publicKeyHex, 1)),
        })).rejects.toBeInstanceOf(UnboundSealingKeyError);
        expect(calls).toEqual([]);
    });

    it("is told to the page as a key no answer goes to", async () => {
        const readKey = serving({ scheme: SEALING_KEY_SCHEME, publicKeyHex: sellerKey.publicKeyHex });
        expect(await answerDestination({ orderId: `0x${"98".repeat(32)}`, counterparty: BUYER, readKey, chainId: 31337 })).toBe("unbound-key");
    });
});

describe("an answer to an order that came unsealed", () => {
    it("travels on a fresh random thread, never on the order's hash a carrier could link to its public events", async () => {
        const orderId = `0x${"7a".repeat(32)}`;
        const threads = new Set<string>();
        for (let i = 0; i < 2; i += 1) {
            const sent = await prepareOrder({
                payload: { ...ORDER, sellerSig: "0x01" } as CommitmentPayload, recipientAddress: BUYER, orderId, chainId: 31337,
                readKey: async () => signedKeyRead(BUYER, generateOrderKeypair().publicKeyHex),
            });
            expect(sent.message.threadId).not.toBe(orderId);
            expect(sent.message.threadId).toMatch(/^0x[0-9a-f]{64}$/);
            threads.add(sent.message.threadId);
        }
        expect(threads.size).toBe(2);
    });
});
