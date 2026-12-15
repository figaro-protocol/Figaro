/**
 * /handoff sealed order — the message a carrier holds, its size bound, and
 * the reply key the recipient answers to (`sdk/src/handoff/sealedOrder.ts`).
 *
 * The buyer seals a signed order to the seller's published key and asks for
 * the answer sealed to a reply key its own wallet signed for that order and
 * that seller. The suite checks the carrier never sees the order, that the
 * seller answers to the signed key, and that a party holding a copy of the
 * order cannot seal it again with a reply key of its own and draw the answer.
 * It then checks the size bound at its edge, and each refusal.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
    generateOrderKeypair,
    handoffMessageTypedData,
    MAX_SEALED_ORDER_MESSAGE_BYTES,
    openSealedOrder,
    parseSealedOrderMessage,
    ReplyKeyRefusedError,
    sealAnswer,
    sealedReplyKeyTypedData,
    SealedOpenError,
    sealOrder,
    sealToKey,
    serializeSealedOrderMessage,
    verifyHandoffMessage,
    verifySealedReplyKey,
    type HandoffDeployment,
    type SealedCommitmentPayloadMessage,
    type SealedReplyKey,
} from "../src/handoff/index.js";
import {
    deserializeCommitmentPayload,
    MAX_COMMITMENT_PAYLOAD_BYTES,
    serializeCommitmentPayload,
} from "../src/agent/coordination.js";
import { computeOrderHash } from "../src/commitments.js";

const buyer = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
const seller = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const third = privateKeyToAccount("0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6");

const DEPLOYMENT: HandoffDeployment = { chainId: 31337, contract: "0x5FbDB2315678afecb367f032d93F642f64180aa3" as Address };

const vectors = JSON.parse(
    readFileSync(path.resolve(__dirname, "fixtures/promotion-golden-vectors.json"), "utf8"),
) as { commitmentPayload: { serialized: string } };

const PRIVATE_ADDRESS = "Door 4B, Via Roma 12, Lucca";

/** The golden order between `buyer` and `seller`, with a private clause. */
function order(): string {
    const p = deserializeCommitmentPayload(vectors.commitmentPayload.serialized);
    p.commitment.buyer = buyer.address;
    p.commitment.seller = seller.address;
    p.agreement.clauses.push({
        clause: "0x5c0ffee5c0ffee5c0ffee5c0ffee5c0ffee5c0ffee5c0ffee5c0ffee5c0ffee5",
        data: { doorAddress: PRIVATE_ADDRESS },
    } as (typeof p.agreement.clauses)[number]);
    return serializeCommitmentPayload(p);
}

const orderHashOf = (serialized: string) =>
    computeOrderHash(deserializeCommitmentPayload(serialized).commitment, DEPLOYMENT.chainId, DEPLOYMENT.contract);

/** A reply key signed by `signer`, for the order `orderHashFor`, naming
 *  `recipient` as the wallet asked to answer. */
async function signedReply(
    signer: typeof buyer,
    publicKeyHex: string,
    over: { orderHash?: `0x${string}`; recipient?: Address; claimedSender?: Address; deployment?: HandoffDeployment } = {},
): Promise<SealedReplyKey> {
    const ts = 1_700_000_000_000;
    const sig = await signer.signTypedData(sealedReplyKeyTypedData({
        orderHash: over.orderHash ?? orderHashOf(order()),
        sender: signer.address,
        recipient: over.recipient ?? seller.address,
        ts,
        replyPublicKeyHex: publicKeyHex,
    }, over.deployment ?? DEPLOYMENT));
    return { publicKeyHex, senderAddress: over.claimedSender ?? signer.address, ts, sig };
}

async function refusalOf(p: Promise<unknown>): Promise<string> {
    try {
        await p;
    } catch (e) {
        if (e instanceof SealedOpenError) return e.refusal;
        throw e;
    }
    throw new Error("the sealed order opened");
}

describe("sealed order — the round trip", () => {
    it("the carrier never sees the order; the seller answers to the buyer's signed reply key on the same thread", async () => {
        const sellerKey = generateOrderKeypair();
        const replyKey = generateOrderKeypair();
        const theOrder = order();
        const message = await sealOrder({
            recipientAddress: seller.address,
            recipientPublicKeyHex: sellerKey.publicKeyHex,
            payload: theOrder,
            reply: await signedReply(buyer, replyKey.publicKeyHex),
        });
        const wire = serializeSealedOrderMessage(message);
        expect(Object.keys(JSON.parse(wire)).sort()).toEqual(["ephemeralPublicKeyHex", "sealedB64", "threadId", "type"]);
        expect(wire).not.toContain(PRIVATE_ADDRESS);
        expect(wire.toLowerCase()).not.toContain(buyer.address.slice(2).toLowerCase());
        expect(wire.toLowerCase()).not.toContain(seller.address.slice(2).toLowerCase());
        expect(wire).not.toContain(orderHashOf(theOrder).slice(2));
        expect(wire).not.toContain(replyKey.publicKeyHex);

        const opened = await openSealedOrder({
            message: parseSealedOrderMessage(wire),
            recipientAddress: seller.address,
            recipientPrivateKeyHex: sellerKey.privateKeyHex,
            deployment: DEPLOYMENT,
        });
        expect(opened.payload).toBe(theOrder);
        expect(opened.counterparty).toBe(buyer.address);
        expect(opened.replyTo).toBe(replyKey.publicKeyHex);
        expect(opened.replyRefusal).toBeNull();

        const counterSigned = serializeCommitmentPayload({ ...opened.order, sellerSig: `0x${"cd".repeat(65)}` });
        const answer = await sealAnswer({ opened, payload: counterSigned });
        expect(answer.threadId).toBe(message.threadId);
        expect(serializeSealedOrderMessage(answer)).not.toContain(PRIVATE_ADDRESS);
        const back = await openSealedOrder({
            message: answer,
            recipientAddress: buyer.address,
            recipientPrivateKeyHex: replyKey.privateKeyHex,
            deployment: DEPLOYMENT,
        });
        expect(back.payload).toBe(counterSigned);
        expect(back.counterparty).toBe(seller.address);
        expect(back.replyRefusal).toBe("absent");

        // The same sealed answer moved onto a new thread id, as a replay
        // under a later order's thread would be, is refused.
        const moved = { ...answer, threadId: `0x${"77".repeat(32)}` };
        expect(await refusalOf(openSealedOrder({
            message: moved,
            recipientAddress: buyer.address,
            recipientPrivateKeyHex: replyKey.privateKeyHex,
            deployment: DEPLOYMENT,
        }))).toBe("wrong-thread");
    });

    it("each order draws a fresh random thread id, never the order hash", async () => {
        const key = generateOrderKeypair();
        const a = await sealOrder({ recipientAddress: seller.address, recipientPublicKeyHex: key.publicKeyHex, payload: order() });
        const b = await sealOrder({ recipientAddress: seller.address, recipientPublicKeyHex: key.publicKeyHex, payload: order() });
        expect(a.threadId).toMatch(/^0x[0-9a-f]{64}$/);
        expect(a.threadId).not.toBe(b.threadId);
        expect(a.threadId).not.toBe(orderHashOf(order()));
    });
});

describe("sealed order — the reply key the recipient answers to", () => {
    async function openWith(reply: SealedReplyKey | undefined) {
        const sellerKey = generateOrderKeypair();
        const message = await sealOrder({
            recipientAddress: seller.address,
            recipientPublicKeyHex: sellerKey.publicKeyHex,
            payload: order(),
            reply,
        });
        return openSealedOrder({
            message,
            recipientAddress: seller.address,
            recipientPrivateKeyHex: sellerKey.privateKeyHex,
            deployment: DEPLOYMENT,
        });
    }

    it("a copy of the signed order sealed again with another party's reply key draws no answer", async () => {
        const attackerKey = generateOrderKeypair();
        // The holder of the copy signs its own key, under its own address.
        const own = await openWith(await signedReply(third, attackerKey.publicKeyHex));
        expect(own.replyTo).toBeNull();
        expect(own.replyRefusal).toBe("wrong-sender");
        await expect(sealAnswer({ opened: own, payload: "counter-signed" })).rejects.toBeInstanceOf(ReplyKeyRefusedError);
        // It claims the buyer's address over its own signature.
        const claimed = await openWith(await signedReply(third, attackerKey.publicKeyHex, { claimedSender: buyer.address }));
        expect(claimed.replyTo).toBeNull();
        expect(claimed.replyRefusal).toBe("bad-signature");
        await expect(sealAnswer({ opened: claimed, payload: "counter-signed" })).rejects.toBeInstanceOf(ReplyKeyRefusedError);
    });

    it("the buyer's signature does not carry over to another key, another order, another recipient or another contract", async () => {
        const replyKey = generateOrderKeypair();
        const attackerKey = generateOrderKeypair();
        const genuine = await signedReply(buyer, replyKey.publicKeyHex);
        expect((await openWith({ ...genuine, publicKeyHex: attackerKey.publicKeyHex })).replyRefusal).toBe("bad-signature");
        const otherOrder = `0x${"cd".repeat(32)}` as const;
        expect((await openWith(await signedReply(buyer, replyKey.publicKeyHex, { orderHash: otherOrder }))).replyRefusal).toBe("bad-signature");
        expect((await openWith(await signedReply(buyer, replyKey.publicKeyHex, { recipient: third.address }))).replyRefusal).toBe("bad-signature");
        const otherContract = { ...DEPLOYMENT, contract: "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512" as Address };
        expect((await openWith(await signedReply(buyer, replyKey.publicKeyHex, { deployment: otherContract }))).replyRefusal).toBe("bad-signature");
        const otherChain = { ...DEPLOYMENT, chainId: 1 };
        expect((await openWith(await signedReply(buyer, replyKey.publicKeyHex, { deployment: otherChain }))).replyRefusal).toBe("bad-signature");
        // The genuine one is answered to, so each refusal above is the change's.
        expect((await openWith(genuine)).replyTo).toBe(replyKey.publicKeyHex);
    });

    it("an order with no reply key is opened and not answered", async () => {
        const opened = await openWith(undefined);
        expect(opened.replyTo).toBeNull();
        expect(opened.replyRefusal).toBe("absent");
        await expect(sealAnswer({ opened, payload: "x" })).rejects.toBeInstanceOf(ReplyKeyRefusedError);
    });

    it("a reply key in any spelling but the canonical one is refused before signing and before sealing", async () => {
        const replyKey = generateOrderKeypair();
        expect(() => sealedReplyKeyTypedData({
            orderHash: orderHashOf(order()), sender: buyer.address, recipient: seller.address,
            ts: 1, replyPublicKeyHex: "0x" + replyKey.publicKeyHex,
        }, DEPLOYMENT)).toThrow();
        const genuine = await signedReply(buyer, replyKey.publicKeyHex);
        await expect(sealOrder({
            recipientAddress: seller.address, recipientPublicKeyHex: generateOrderKeypair().publicKeyHex,
            payload: order(), reply: { ...genuine, publicKeyHex: genuine.publicKeyHex.toUpperCase() },
        })).rejects.toThrow();
    });
});

describe("sealed order — the reply key's kind is its own", () => {
    const orderHash = () => orderHashOf(order());
    const expectation = () => ({ deployment: DEPLOYMENT, orderHash: orderHash(), sender: buyer.address, recipient: seller.address });

    it("a key-exchange offer the buyer signed over the same order, recipient and key is not a reply key", async () => {
        const key = generateOrderKeypair();
        const ts = 1_700_000_000_000;
        const offerSig = await buyer.signTypedData(handoffMessageTypedData({
            kind: "ECDH_PUBKEY", ceremony: orderHash(), sender: buyer.address, recipient: seller.address, ts, body: key.publicKeyHex,
        }, DEPLOYMENT));
        const asReply = { publicKeyHex: key.publicKeyHex, senderAddress: buyer.address, ts, sig: offerSig };
        expect(await verifySealedReplyKey(asReply, expectation())).toEqual({ accepted: false, refusal: "bad-signature" });
        // The same key signed as a reply key is accepted, so the refusal above is the kind's.
        expect(await verifySealedReplyKey(await signedReply(buyer, key.publicKeyHex), expectation())).toEqual({ accepted: true });
    });

    it("a reply key's signature handed in as a ceremony message is refused, whatever type the message names", async () => {
        const key = generateOrderKeypair();
        const reply = await signedReply(buyer, key.publicKeyHex);
        const listening = { deployment: DEPLOYMENT, ceremony: orderHash(), sender: buyer.address, recipient: seller.address };
        for (const type of ["SEALED_REPLY_KEY", "ECDH_WRAPPED_KEY", "ECDH_PUBKEY"]) {
            const msg = {
                type, orderId: orderHash(), senderAddress: buyer.address, ts: reply.ts, sig: reply.sig,
                wrappedKeyB64: key.publicKeyHex, pubKeyHex: key.publicKeyHex,
            } as unknown as Parameters<typeof verifyHandoffMessage>[0];
            expect(await verifyHandoffMessage(msg, listening)).toEqual({ accepted: false, refusal: "bad-signature" });
        }
    });

    it("a recipient address in a mixed-case spelling whose checksum is off still verifies the 20 bytes signed", async () => {
        const key = generateOrderKeypair();
        const lower = seller.address.slice(2).toLowerCase();
        const offChecksum = ("0x" + lower.split("").map((c, i) => (i % 2 ? c.toUpperCase() : c)).join("")) as Address;
        expect(offChecksum.toLowerCase()).toBe(seller.address.toLowerCase());
        expect(offChecksum).not.toBe(seller.address);
        expect(await verifySealedReplyKey(await signedReply(buyer, key.publicKeyHex), { ...expectation(), recipient: offChecksum }))
            .toEqual({ accepted: true });
    });
});

describe("sealed order — the recipient refuses", () => {
    it("an order that names it as neither buyer nor seller", async () => {
        const key = generateOrderKeypair();
        const message = await sealOrder({ recipientAddress: third.address, recipientPublicKeyHex: key.publicKeyHex, payload: order() });
        expect(await refusalOf(openSealedOrder({
            message, recipientAddress: third.address, recipientPrivateKeyHex: key.privateKeyHex, deployment: DEPLOYMENT,
        }))).toBe("not-a-party");
        // The same order sealed to the seller opens.
        const toSeller = await sealOrder({ recipientAddress: seller.address, recipientPublicKeyHex: key.publicKeyHex, payload: order() });
        expect((await openSealedOrder({
            message: toSeller, recipientAddress: seller.address, recipientPrivateKeyHex: key.privateKeyHex, deployment: DEPLOYMENT,
        })).counterparty).toBe(buyer.address);
    });

    it("a payload that is not an order", async () => {
        const key = generateOrderKeypair();
        for (const payload of ["not json", "{}", JSON.stringify({ commitment: { buyer: "nobody", seller: seller.address } })]) {
            const message = await sealOrder({ recipientAddress: seller.address, recipientPublicKeyHex: key.publicKeyHex, payload });
            expect(await refusalOf(openSealedOrder({
                message, recipientAddress: seller.address, recipientPrivateKeyHex: key.privateKeyHex, deployment: DEPLOYMENT,
            }))).toBe("not-an-order");
        }
    });

    it("a message whose thread id, temporary key or type is not in its one spelling", async () => {
        const key = generateOrderKeypair();
        const good = await sealOrder({ recipientAddress: seller.address, recipientPublicKeyHex: key.publicKeyHex, payload: order() });
        const variants: Record<string, unknown>[] = [
            { ...good, threadId: good.threadId.toUpperCase().replace("0X", "0x") },
            { ...good, threadId: good.threadId.slice(2) },
            { ...good, threadId: orderHashOf(order()).slice(0, 10) },
            { ...good, ephemeralPublicKeyHex: "0x" + good.ephemeralPublicKeyHex },
            { ...good, type: "COMMITMENT_PAYLOAD" },
            { ...good, sealedB64: good.sealedB64 + "=" },
        ];
        for (const v of variants) expect(() => parseSealedOrderMessage(JSON.stringify(v))).toThrow(SealedOpenError);
        expect(parseSealedOrderMessage(serializeSealedOrderMessage(good))).toEqual(good);
    });
});

describe("sealed order — the size bound", () => {
    /** A real message, serialized, padded with JSON whitespace to `bytes`. */
    async function messageOfLength(bytes: number): Promise<{ wire: string; message: SealedCommitmentPayloadMessage }> {
        const key = generateOrderKeypair();
        const message = await sealOrder({ recipientAddress: seller.address, recipientPublicKeyHex: key.publicKeyHex, payload: order() });
        const json = serializeSealedOrderMessage(message);
        return { wire: json + " ".repeat(bytes - json.length), message };
    }

    it("a message of exactly the bound parses; one byte over is refused as too large", async () => {
        const atBound = await messageOfLength(MAX_SEALED_ORDER_MESSAGE_BYTES);
        expect(new TextEncoder().encode(atBound.wire).byteLength).toBe(MAX_SEALED_ORDER_MESSAGE_BYTES);
        expect(parseSealedOrderMessage(atBound.wire)).toEqual(atBound.message);

        const over = await messageOfLength(MAX_SEALED_ORDER_MESSAGE_BYTES + 1);
        expect(() => parseSealedOrderMessage(over.wire)).toThrow(expect.objectContaining({ refusal: "too-large" }));
        expect(() => parseSealedOrderMessage(new TextEncoder().encode(over.wire))).toThrow(expect.objectContaining({ refusal: "too-large" }));
        // Bytes as the transport hands them in: the bound parses there too.
        expect(parseSealedOrderMessage(new TextEncoder().encode(atBound.wire))).toEqual(atBound.message);
    });

    it("the bound is checked before the bytes are decoded or parsed: an oversize text that is no JSON is too large, not malformed", () => {
        const garbage = "x".repeat(MAX_SEALED_ORDER_MESSAGE_BYTES + 1);
        expect(() => parseSealedOrderMessage(garbage)).toThrow(expect.objectContaining({ refusal: "too-large" }));
        const invalidUtf8 = new Uint8Array(MAX_SEALED_ORDER_MESSAGE_BYTES + 1).fill(0xff);
        expect(() => parseSealedOrderMessage(invalidUtf8)).toThrow(expect.objectContaining({ refusal: "too-large" }));
        // Multi-byte characters count as bytes: under the bound in characters, over it in bytes.
        const wide = "é".repeat(Math.floor(MAX_SEALED_ORDER_MESSAGE_BYTES / 2) + 1);
        expect(wide.length).toBeLessThanOrEqual(MAX_SEALED_ORDER_MESSAGE_BYTES);
        expect(() => parseSealedOrderMessage(wide)).toThrow(expect.objectContaining({ refusal: "too-large" }));
    });

    it("the sealed bytes of a message handed in as an object are bounded before they are decrypted", async () => {
        const key = generateOrderKeypair();
        const good = await sealOrder({ recipientAddress: seller.address, recipientPublicKeyHex: key.publicKeyHex, payload: order() });
        const message = { ...good, sealedB64: "A".repeat(MAX_SEALED_ORDER_MESSAGE_BYTES + 1) };
        expect(await refusalOf(openSealedOrder({
            message, recipientAddress: seller.address, recipientPrivateKeyHex: key.privateKeyHex, deployment: DEPLOYMENT,
        }))).toBe("too-large");
    });

    it("a message within its bound that opens into a payload over MAX_COMMITMENT_PAYLOAD_BYTES is refused as too large", async () => {
        const key = generateOrderKeypair();
        // A hostile sender seals with the lower-level sealer, which has no order cap.
        const threadId = `0x${"11".repeat(32)}`;
        const sealed = await sealToKey({
            recipientAddress: seller.address, recipientPublicKeyHex: key.publicKeyHex, payload: "a".repeat(MAX_COMMITMENT_PAYLOAD_BYTES + 1), threadId,
        });
        const message: SealedCommitmentPayloadMessage = { type: "SEALED_COMMITMENT_PAYLOAD", threadId, ...sealed };
        const wire = serializeSealedOrderMessage(message);
        expect(new TextEncoder().encode(wire).byteLength).toBeLessThanOrEqual(MAX_SEALED_ORDER_MESSAGE_BYTES);
        expect(await refusalOf(openSealedOrder({
            message: parseSealedOrderMessage(wire), recipientAddress: seller.address, recipientPrivateKeyHex: key.privateKeyHex, deployment: DEPLOYMENT,
        }))).toBe("too-large");
    });

    it("an order one byte over MAX_COMMITMENT_PAYLOAD_BYTES is not sealed; one at the cap is, within the message bound", async () => {
        const key = generateOrderKeypair();
        const atCap = "\"".repeat(MAX_COMMITMENT_PAYLOAD_BYTES);
        const message = await sealOrder({ recipientAddress: seller.address, recipientPublicKeyHex: key.publicKeyHex, payload: atCap });
        expect(new TextEncoder().encode(serializeSealedOrderMessage(message)).byteLength).toBeLessThanOrEqual(MAX_SEALED_ORDER_MESSAGE_BYTES);
        await expect(sealOrder({
            recipientAddress: seller.address, recipientPublicKeyHex: key.publicKeyHex, payload: atCap + "\"",
        })).rejects.toThrow(/MAX_COMMITMENT_PAYLOAD_BYTES/);
    });
});

describe("sealed order — the edges of each check", () => {
    const sealedTo = async (recipient: Address, payload: string) => {
        const key = generateOrderKeypair();
        const message = await sealOrder({ recipientAddress: recipient, recipientPublicKeyHex: key.publicKeyHex, payload });
        return { key, message };
    };
    /** The golden order with `b` as its buyer and `s` as its seller. */
    const orderBetween = (b: Address, s: Address): string => {
        const p = deserializeCommitmentPayload(order());
        p.commitment.buyer = b;
        p.commitment.seller = s;
        return serializeCommitmentPayload(p);
    };
    const malformed = expect.objectContaining({ refusal: "malformed" });

    it("the message bound is 1,399,163 bytes", () => {
        expect(MAX_SEALED_ORDER_MESSAGE_BYTES).toBe(1_399_163);
    });

    it("a text that is JSON and no object is malformed", () => {
        for (const text of ["null", "5", '"SEALED_COMMITMENT_PAYLOAD"', "[]", "true"]) {
            expect(() => parseSealedOrderMessage(text)).toThrow(malformed);
        }
    });

    it("a type that sorts after the message's own, and sealed bytes that are no string, are malformed", async () => {
        const { message } = await sealedTo(seller.address, order());
        const { sealedB64: _dropped, ...withoutSealed } = message;
        for (const v of [{ ...message, type: "ZZZ" }, { ...message, sealedB64: 5 }, withoutSealed]) {
            expect(() => parseSealedOrderMessage(JSON.stringify(v))).toThrow(malformed);
        }
    });

    it("a message with keys the format does not read parses to its own four fields", async () => {
        const { message } = await sealedTo(seller.address, order());
        expect(parseSealedOrderMessage(JSON.stringify({ ...message, valueOf: 1, toString: 1 }))).toStrictEqual(message);
    });

    it("bytes that are not UTF-8 are malformed, wherever they sit", async () => {
        const { message } = await sealedTo(seller.address, order());
        const json = serializeSealedOrderMessage(message);
        const head = new TextEncoder().encode('{"x":"');
        const tail = new TextEncoder().encode(`",${json.slice(1)}`);
        const wire = new Uint8Array([...head, 0xff, ...tail]);
        expect(() => parseSealedOrderMessage(wire)).toThrow(malformed);
        // The same bytes with a valid character in that place parse.
        expect(parseSealedOrderMessage(new Uint8Array([...head, 0x41, ...tail]))).toStrictEqual(message);
    });

    it("sealed bytes of exactly the bound pass the size check and fail later; one more is too large", async () => {
        const { key, message } = await sealedTo(seller.address, order());
        const open = (sealedB64: string) => refusalOf(openSealedOrder({
            message: { ...message, sealedB64 }, recipientAddress: seller.address, recipientPrivateKeyHex: key.privateKeyHex, deployment: DEPLOYMENT,
        }));
        expect(await open("A".repeat(MAX_SEALED_ORDER_MESSAGE_BYTES))).not.toBe("too-large");
        expect(await open("A".repeat(MAX_SEALED_ORDER_MESSAGE_BYTES + 1))).toBe("too-large");
    });

    it("a thread id that is empty or not in its one spelling is not sealed", async () => {
        const key = generateOrderKeypair();
        for (const threadId of ["", "0xABC", `0x${"AB".repeat(32)}`]) {
            await expect(sealOrder({
                recipientAddress: seller.address, recipientPublicKeyHex: key.publicKeyHex, payload: order(), threadId,
            })).rejects.toThrow("A thread id is 0x and 64 lowercase hex characters.");
        }
    });

    it("a recipient that is no address is refused by name before anything is opened", async () => {
        const { key, message } = await sealedTo(seller.address, order());
        await expect(openSealedOrder({
            message, recipientAddress: "seller.eth", recipientPrivateKeyHex: key.privateKeyHex, deployment: DEPLOYMENT,
        })).rejects.toThrow("Not an address: seller.eth");
    });

    it("an opened payload of exactly MAX_COMMITMENT_PAYLOAD_BYTES is within the bound", async () => {
        const { key, message } = await sealedTo(seller.address, "a".repeat(MAX_COMMITMENT_PAYLOAD_BYTES));
        expect(await refusalOf(openSealedOrder({
            message, recipientAddress: seller.address, recipientPrivateKeyHex: key.privateKeyHex, deployment: DEPLOYMENT,
        }))).toBe("not-an-order");
    });

    it("an order whose buyer or whose seller is no address is not an order", async () => {
        const bad = (field: "buyer" | "seller", value: unknown): string => {
            const raw = JSON.parse(order());
            raw.commitment[field] = value;
            return JSON.stringify(raw);
        };
        for (const payload of [bad("buyer", 5), bad("buyer", "0x12"), bad("seller", 5), bad("seller", "0x12"), bad("seller", null)]) {
            const { key, message } = await sealedTo(seller.address, payload);
            expect(await refusalOf(openSealedOrder({
                message, recipientAddress: seller.address, recipientPrivateKeyHex: key.privateKeyHex, deployment: DEPLOYMENT,
            }))).toBe("not-an-order");
        }
    });

    it("a party is told from a stranger whichever address sorts first, and its counterparty is the other one", async () => {
        // seller < third < buyer, as addresses sort.
        const [low, mid, high] = [seller.address, third.address, buyer.address];
        expect([high, low, mid].map((x) => x.toLowerCase()).sort()).toEqual([low, mid, high].map((x) => x.toLowerCase()));
        const open = async (payload: string, recipient: Address) => {
            const { key, message } = await sealedTo(recipient, payload);
            return openSealedOrder({ message, recipientAddress: recipient, recipientPrivateKeyHex: key.privateKeyHex, deployment: DEPLOYMENT });
        };
        // A stranger above both parties, between them, and below both, with the buyer on either side of the seller.
        for (const [b, s, stranger] of [[low, mid, high], [mid, low, high], [low, high, mid], [high, low, mid], [mid, high, low], [high, mid, low]]) {
            expect(await refusalOf(open(orderBetween(b, s), stranger))).toBe("not-a-party");
        }
        // Each party, with the buyer sorting below the seller and above it.
        for (const [b, s] of [[low, high], [high, low]]) {
            expect((await open(orderBetween(b, s), s)).counterparty).toBe(b);
            expect((await open(orderBetween(b, s), b)).counterparty).toBe(s);
        }
    });

    it("an order with no signed reply key draws a named refusal that carries its reason; a key that is no point draws another error", async () => {
        const { key, message } = await sealedTo(seller.address, order());
        const opened = await openSealedOrder({
            message, recipientAddress: seller.address, recipientPrivateKeyHex: key.privateKeyHex, deployment: DEPLOYMENT,
        });
        await expect(sealAnswer({ opened, payload: "ok" })).rejects.toMatchObject({ name: "ReplyKeyRefusedError", refusal: "absent" });
        await expect(sealAnswer({ opened: { ...opened, replyRefusal: "bad-signature" }, payload: "ok" }))
            .rejects.toMatchObject({ name: "ReplyKeyRefusedError", refusal: "bad-signature" });
        const digits = sealAnswer({ opened: { ...opened, replyTo: `02${"1".repeat(64)}`, replyRefusal: null }, payload: "ok" });
        await expect(digits).rejects.not.toBeInstanceOf(ReplyKeyRefusedError);
    });
});
