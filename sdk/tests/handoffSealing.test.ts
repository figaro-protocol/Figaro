/**
 * /handoff sealing to a published key — the signed order travels sealed
 * whoever carries it.
 *
 * A recording carrier keeps every byte a sender hands it; the suite checks it
 * never holds the agreement's text, a private value or its blinding value
 * when the order travels sealed, and that the recipient opens the order
 * whole. It then checks each refusal: a wrong private key, a message sealed
 * for another wallet, a changed byte of the sealed bytes, a swapped X-Wing
 * ciphertext, and a recipient with no published key, which is sent nothing: no
 * option sends the order unsealed.
 */
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { x25519 } from "@noble/curves/ed25519";
import { hkdf } from "@noble/hashes/hkdf";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";
import { ml_kem768_x25519 } from "@noble/post-quantum/hybrid.js";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import {
    answerExchange,
    generateOrderKeypair,
    NoSealingKeyError,
    openSealed,
    prepareForCarrier,
    sealToKey,
    SealedOpenError,
    type CarrierForm,
    type SealedMessage,
    SEALING_KEY_SCHEME,
    sealingKeyTypedData,
    UnboundSealingKeyError,
    unwrapWithSharedSecret,
    wrapWithSharedSecret,
} from "../src/handoff/index.js";
import { b64UrlDecode, b64UrlEncode } from "../src/handoff/ecdh.js";
import { privateKeyToAccount } from "viem/accounts";
import { PRIVATE_ADDRESS, goldenOrderWithPrivateClause, refusalOf, signedKeyField } from "./sealingKeyFixtures.js";
import {
    deserializeCommitmentPayload,
    MAX_COMMITMENT_PAYLOAD_BYTES,
} from "../src/agent/coordination.js";
import { ANVIL_KEYS } from "../../test/fixtures/anvilAccounts.js";
import { CHAIN_ID, SELLER as OTHER, SELLER2 as SELLER } from "./parties.js";

/** The seller's wallet, which signs its published sealing key. */
const SELLER_ACCOUNT = privateKeyToAccount(ANVIL_KEYS[16]);
/** The thread id each test message travels on, sealed inside it. */
const THREAD = "0x" + "1a".repeat(32);
/** A thread id no test message is sealed under. */
const OTHER_THREAD = "0x" + "2b".repeat(32);

/** The blinding value of the private clause's set: private terms, as the door-grade address is. */
const BLINDING = "0x9f3c1d2e4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f0";

/** The golden order, with a private clause added to its agreement. */
const orderWithPrivateTerms = (): string => goldenOrderWithPrivateClause({ doorAddress: PRIVATE_ADDRESS, blinding: BLINDING });

/** `payload` sealed to the seller's `recipientPublicKeyHex` on the thread the
 *  tests use, `over` naming what a test seals otherwise. */
const seal = (recipientPublicKeyHex: string, payload: string, over: Partial<Parameters<typeof sealToKey>[0]> = {}) =>
    sealToKey({ threadId: THREAD, recipientAddress: SELLER, recipientPublicKeyHex, payload, ...over });
/** `sealed` opened as the seller on that thread, `over` naming what a test opens otherwise. */
const open = (sealed: SealedMessage, recipientPrivateKeyHex: string, over: Partial<Parameters<typeof openSealed>[0]> = {}) =>
    openSealed({ threadId: THREAD, sealed, recipientAddress: SELLER, recipientPrivateKeyHex, ...over });

/** The byte length of the sealed bytes: 12-byte IV, padded plaintext, 16-byte GCM tag. */
const sealedLength = async (recipientPublicKeyHex: string, payload: string) =>
    Buffer.from((await seal(recipientPublicKeyHex, payload)).sealedB64, "base64url").byteLength;

/** The inner text `sealToKey` seals for the seller's key and `payload`. */
const innerFor = (recipientPublicKeyHex: string, payload = "order") =>
    ({ v: 2, recipient: SELLER.toLowerCase(), recipientKey: recipientPublicKeyHex, thread: THREAD, payload });

/** A raw inner text, `over` naming what differs from the honest one, sealed to
 *  a fresh key and opened with it. A field given as `undefined` is left out. */
async function openInner(over: Record<string, unknown>) {
    const recipient = generateOrderKeypair();
    const inner = JSON.stringify({ ...innerFor(recipient.publicKeyHex), ...over });
    return open(await sealRaw(recipient.publicKeyHex, inner), recipient.privateKeyHex);
}

/** A carrier that keeps a copy of every message it is handed. */
function recordingCarrier() {
    const recorded: string[] = [];
    return {
        recorded,
        send(form: CarrierForm): string {
            const wire = JSON.stringify(form);
            recorded.push(wire);
            return wire;
        },
    };
}

/** Every string of the agreement a carrier must not read: each clause's data
 *  values, and the agreement's JSON whole. */
function agreementTexts(serializedOrder: string): string[] {
    const { agreement } = deserializeCommitmentPayload(serializedOrder);
    const texts = [JSON.stringify(agreement), JSON.stringify(agreement.clauses)];
    const walk = (v: unknown): void => {
        if (typeof v === "string") texts.push(v);
        else if (Array.isArray(v)) v.forEach(walk);
        else if (v && typeof v === "object") Object.values(v).forEach(walk);
    };
    agreement.clauses.forEach((c) => walk((c as { data?: unknown }).data));
    return texts.filter((t) => t.length >= 2);
}

/** Flip one bit of the base64url ciphertext, past the 12-byte IV. */
function tamper(sealed: SealedMessage): SealedMessage {
    const bytes = Buffer.from(sealed.sealedB64, "base64url");
    bytes[20] ^= 0x01;
    return { ...sealed, sealedB64: bytes.toString("base64url") };
}

describe("handoff sealing — the order travels sealed whoever carries it", () => {
    it("a recording carrier never sees the agreement's text, and the recipient opens the order whole", async () => {
        const recipient = generateOrderKeypair();
        const order = orderWithPrivateTerms();
        const carrier = recordingCarrier();

        const form = await prepareForCarrier({ threadId: THREAD,
            recipientAddress: SELLER,
            recipientKey: await signedKeyField(SELLER_ACCOUNT, recipient.publicKeyHex), chainId: CHAIN_ID,
            payload: order,
        });
        const wire = carrier.send(form);

        expect(form.form).toBe("sealed");
        const all = carrier.recorded.join("\n");
        for (const text of agreementTexts(order)) expect(all).not.toContain(text);
        expect(all).not.toContain(PRIVATE_ADDRESS);
        expect(all).not.toContain(BLINDING.slice(2));
        expect(all).not.toContain(order);

        const received = JSON.parse(wire) as CarrierForm;
        if (received.form !== "sealed") throw new Error("expected a sealed form");
        const opened = await open(received.sealed, recipient.privateKeyHex);
        expect(opened.payload).toBe(order);
        expect(deserializeCommitmentPayload(opened.payload).agreement.clauses.at(-1)?.data).toEqual({
            doorAddress: PRIVATE_ADDRESS,
            blinding: BLINDING,
        });
    });

    it("each message uses a fresh secret, so two seals of one order differ", async () => {
        const recipient = generateOrderKeypair();
        const a = await seal(recipient.publicKeyHex, "x");
        const b = await seal(recipient.publicKeyHex, "x");
        expect(a.encapsulatedKeyHex).not.toBe(b.encapsulatedKeyHex);
        expect(a.sealedB64).not.toBe(b.sealedB64);
    });

    it("a reply key sealed inside reaches the recipient with its sender, time and signature, unchanged", async () => {
        const recipient = generateOrderKeypair();
        const replyKp = generateOrderKeypair();
        const reply = { publicKeyHex: replyKp.publicKeyHex, senderAddress: OTHER, ts: 1_000, sig: "0x" + "ab".repeat(65) };
        const sealed = await seal(recipient.publicKeyHex, "order", { reply });
        const opened = await open(sealed, recipient.privateKeyHex);
        expect(opened.reply).toEqual(reply);
        // The answer travels sealed to the reply key, and opens with its private half.
        const answer = await seal(opened.reply!.publicKeyHex, "signed", { recipientAddress: OTHER });
        expect((await open(answer, replyKp.privateKeyHex, { recipientAddress: OTHER })).payload).toBe("signed");
    });

    it("pads the plaintext to a power-of-two length", async () => {
        const recipient = generateOrderKeypair();
        // The recipient's key, 2,432 characters, is sealed inside.
        expect(await sealedLength(recipient.publicKeyHex, "a")).toBe(12 + 4096 + 16);
        expect(await sealedLength(recipient.publicKeyHex, "a".repeat(3000))).toBe(12 + 8192 + 16);
    });

    it.each([4096, 8192])("an inner text of exactly %i bytes is padded no further", async (length) => {
        const recipient = generateOrderKeypair();
        const around = JSON.stringify(innerFor(recipient.publicKeyHex, "")).length;
        expect(await sealedLength(recipient.publicKeyHex, "a".repeat(length - around))).toBe(12 + length + 16);
    });
});

describe("handoff sealing — refusals", () => {
    it("the wrong private key cannot open the message", async () => {
        const recipient = generateOrderKeypair();
        const stranger = generateOrderKeypair();
        const sealed = await seal(recipient.publicKeyHex, orderWithPrivateTerms());
        expect(await refusalOf(open(sealed, stranger.privateKeyHex))).toBe("cannot-open");
    });

    it("a message sealed for another wallet is refused, though the key opens it", async () => {
        const recipient = generateOrderKeypair();
        const sealed = await seal(recipient.publicKeyHex, "order", { recipientAddress: OTHER });
        expect(await refusalOf(open(sealed, recipient.privateKeyHex))).toBe("wrong-recipient");
    });

    it("a changed byte of the sealed bytes is refused", async () => {
        const recipient = generateOrderKeypair();
        const sealed = await seal(recipient.publicKeyHex, orderWithPrivateTerms());
        expect(await refusalOf(open(tamper(sealed), recipient.privateKeyHex))).toBe("cannot-open");
    });

    it("sealed bytes opened under another thread id than the one sealed inside are refused", async () => {
        const recipient = generateOrderKeypair();
        const sealed = await seal(recipient.publicKeyHex, "order");
        expect(await refusalOf(open(sealed, recipient.privateKeyHex, { threadId: OTHER_THREAD }))).toBe("wrong-thread");
        expect((await open(sealed, recipient.privateKeyHex)).payload).toBe("order");
    });

    it("the ciphertext of another message in its place is refused", async () => {
        const recipient = generateOrderKeypair();
        const sealed = await seal(recipient.publicKeyHex, "order");
        const swapped = { ...sealed, encapsulatedKeyHex: (await seal(recipient.publicKeyHex, "order")).encapsulatedKeyHex };
        expect(await refusalOf(open(swapped, recipient.privateKeyHex))).toBe("cannot-open");
    });

    it("a published key that is no X-Wing key sends nothing", async () => {
        const carrier = recordingCarrier();
        await expect(
            prepareForCarrier({ threadId: THREAD,
                recipientAddress: SELLER,
                recipientKey: { scheme: SEALING_KEY_SCHEME, publicKeyHex: "02" + "00".repeat(32) }, chainId: CHAIN_ID,
                payload: orderWithPrivateTerms(),
            }).then(carrier.send),
        ).rejects.toThrow();
        expect(carrier.recorded).toEqual([]);
    });
});

describe("handoff sealing — the order's size", () => {
    it("an order over MAX_COMMITMENT_PAYLOAD_BYTES is not sealed, and one at the cap is", async () => {
        const recipient = generateOrderKeypair();
        const recipientKey = await signedKeyField(SELLER_ACCOUNT, recipient.publicKeyHex);
        const prepare = (length: number) =>
            prepareForCarrier({ threadId: THREAD, recipientAddress: SELLER, recipientKey, chainId: CHAIN_ID, payload: "a".repeat(length) });
        await expect(prepare(MAX_COMMITMENT_PAYLOAD_BYTES + 1)).rejects.toThrow(/longer than MAX_COMMITMENT_PAYLOAD_BYTES/);
        expect((await prepare(MAX_COMMITMENT_PAYLOAD_BYTES)).form).toBe("sealed");
    });
});

describe("handoff sealing — a recipient with no published key", () => {
    it("nothing reaches the carrier, and the refusal names the recipient that must publish its key", async () => {
        const order = orderWithPrivateTerms();
        const carrier = recordingCarrier();
        for (const recipientKey of [null, undefined]) {
            await expect(
                prepareForCarrier({ threadId: THREAD, recipientAddress: SELLER, recipientKey, chainId: CHAIN_ID, payload: order }).then(carrier.send),
            ).rejects.toBeInstanceOf(NoSealingKeyError);
        }
        expect(carrier.recorded).toEqual([]);
        const refusal = await prepareForCarrier({ threadId: THREAD, recipientAddress: SELLER, recipientKey: null, chainId: CHAIN_ID, payload: order })
            .catch((e: unknown) => e);
        expect(refusal).toMatchObject({ recipientAddress: SELLER });
        expect(refusal).not.toBeInstanceOf(UnboundSealingKeyError);
    });

    it("no option of the call sends the order unsealed: an option a caller adds is ignored", async () => {
        const order = orderWithPrivateTerms();
        const carrier = recordingCarrier();
        const params = { threadId: THREAD, recipientAddress: SELLER, recipientKey: null, chainId: CHAIN_ID, payload: order, whenNoKey: "send-readable" };
        await expect(prepareForCarrier(params as Parameters<typeof prepareForCarrier>[0]).then(carrier.send)).rejects.toBeInstanceOf(NoSealingKeyError);
        expect(carrier.recorded).toEqual([]);
    });

    it("a recipient that publishes a key is sealed to", async () => {
        const recipient = generateOrderKeypair();
        const form = await prepareForCarrier({ threadId: THREAD,
            recipientAddress: SELLER,
            recipientKey: await signedKeyField(SELLER_ACCOUNT, recipient.publicKeyHex), chainId: CHAIN_ID,
            payload: orderWithPrivateTerms(),
        });
        expect(form.form).toBe("sealed");
    });
});

describe("handoff sealing — a key the recipient's wallet did not sign", () => {
    const OTHER_ACCOUNT = privateKeyToAccount(ANVIL_KEYS[1]);

    it("nothing reaches the carrier when another wallet signed it, and the refusal is not the no-key refusal", async () => {
        const attacker = generateOrderKeypair();
        const order = orderWithPrivateTerms();
        const carrier = recordingCarrier();
        const signature = await OTHER_ACCOUNT.signTypedData(sealingKeyTypedData({ member: SELLER, chainId: CHAIN_ID, publicKeyHex: attacker.publicKeyHex }));
        const refusal = await prepareForCarrier({
            threadId: THREAD, recipientAddress: SELLER, chainId: CHAIN_ID, payload: order,
            recipientKey: { scheme: SEALING_KEY_SCHEME, publicKeyHex: attacker.publicKeyHex, signature },
        }).then(carrier.send).catch((e: unknown) => e);
        expect(refusal).toBeInstanceOf(UnboundSealingKeyError);
        expect(refusal).toMatchObject({ recipientAddress: SELLER, reason: "bad-signature", name: "UnboundSealingKeyError" });
        expect(carrier.recorded).toEqual([]);
    });

    it("nothing reaches the carrier when the key carries no signature", async () => {
        const carrier = recordingCarrier();
        const refusal = await prepareForCarrier({
            threadId: THREAD, recipientAddress: SELLER, chainId: CHAIN_ID, payload: orderWithPrivateTerms(),
            recipientKey: { scheme: SEALING_KEY_SCHEME, publicKeyHex: generateOrderKeypair().publicKeyHex },
        }).then(carrier.send).catch((e: unknown) => e);
        expect(refusal).toMatchObject({ reason: "unsigned", name: "UnboundSealingKeyError" });
        expect(carrier.recorded).toEqual([]);
    });
});

/** Seal any inner text under the sealing construction, for the refusals an
 *  honest `sealToKey` never produces. Written here from X-Wing and HKDF, not
 *  from the module. */
async function sealRaw(recipientPublicKeyHex: string, innerText: string): Promise<SealedMessage> {
    const { cipherText, sharedSecret } = ml_kem768_x25519.encapsulate(hexToBytes(recipientPublicKeyHex));
    const secret = bytesToHex(hkdf(sha256, sharedSecret, undefined, new TextEncoder().encode("figaro:sealed-message:v1"), 32));
    return { encapsulatedKeyHex: bytesToHex(cipherText), sealedB64: await wrapWithSharedSecret(innerText, secret) };
}

describe("handoff sealing — the construction", () => {
    /** The sealing secret from its parts, by the X-Wing draft (§ 5.2 to 5.5)
     *  and not by the module: the 32-byte private key expands under SHAKE-256
     *  into an ML-KEM-768 seed and an X25519 key; SHA3-256 combines the two
     *  shared secrets with the X25519 ciphertext, public key and label. */
    function xwingSealingSecret(privateKeyHex: string, ciphertextHex: string): string {
        const expanded = createHash("shake256", { outputLength: 96 }).update(hexToBytes(privateKeyHex)).digest();
        const curveKey = new Uint8Array(expanded.subarray(64));
        const ciphertext = hexToBytes(ciphertextHex);
        const curveCiphertext = ciphertext.slice(1088);
        const shared = createHash("sha3-256")
            .update(ml_kem768.decapsulate(ciphertext.slice(0, 1088), ml_kem768.keygen(new Uint8Array(expanded.subarray(0, 64))).secretKey))
            .update(x25519.getSharedSecret(curveKey, curveCiphertext))
            .update(curveCiphertext)
            .update(x25519.getPublicKey(curveKey))
            .update("\\.//^\\")
            .digest();
        return bytesToHex(hkdf(sha256, new Uint8Array(shared), undefined, new TextEncoder().encode("figaro:sealed-message:v1"), 32));
    }

    it("opens with the stated construction, written independently of the module", async () => {
        const recipient = generateOrderKeypair();
        const sealed = await seal(recipient.publicKeyHex, "order");
        const secret = xwingSealingSecret(recipient.privateKeyHex, sealed.encapsulatedKeyHex);
        expect(JSON.parse(await unwrapWithSharedSecret(sealed.sealedB64, secret)))
            .toMatchObject({ v: 2, recipient: SELLER.toLowerCase(), recipientKey: recipient.publicKeyHex, thread: THREAD, payload: "order" });
    });

    it("a sealing secret is never the secret of the per-order exchange", async () => {
        const recipient = generateOrderKeypair();
        const inner = JSON.stringify(innerFor(recipient.publicKeyHex));
        const answer = Buffer.from(await answerExchange(inner, recipient.publicKeyHex), "base64url");
        const sealed = { encapsulatedKeyHex: answer.subarray(0, 1120).toString("hex"), sealedB64: answer.subarray(1120).toString("base64url") };
        expect(await refusalOf(open(sealed, recipient.privateKeyHex))).toBe("cannot-open");
    });

    it("refuses every other spelling of the ciphertext, and a key in its place", async () => {
        const recipient = generateOrderKeypair();
        const sealed = await seal(recipient.publicKeyHex, "order");
        for (const spelling of ["0x" + sealed.encapsulatedKeyHex, sealed.encapsulatedKeyHex.toUpperCase(), sealed.encapsulatedKeyHex.slice(2), recipient.publicKeyHex]) {
            expect(await refusalOf(open({ ...sealed, encapsulatedKeyHex: spelling }, recipient.privateKeyHex))).toBe("malformed");
        }
    });

    it("a changed byte of either half of the ciphertext is refused", async () => {
        const recipient = generateOrderKeypair();
        const sealed = await seal(recipient.publicKeyHex, "order");
        for (const at of [0, 1087, 1088, 1110]) {
            const bytes = hexToBytes(sealed.encapsulatedKeyHex);
            bytes[at] ^= 1;
            expect(await refusalOf(open({ ...sealed, encapsulatedKeyHex: bytesToHex(bytes) }, recipient.privateKeyHex))).toBe("cannot-open");
        }
    });

    it("each inner refusal: another key named, another version, not the format", async () => {
        // In sorted order, so that which key is above the other is no matter of chance.
        const [recipient, other] = [generateOrderKeypair(), generateOrderKeypair()]
            .sort((a, b) => (a.publicKeyHex < b.publicKeyHex ? -1 : 1));
        const base = innerFor(recipient.publicKeyHex);
        const openRaw = async (innerText: string) =>
            refusalOf(open(await sealRaw(recipient.publicKeyHex, innerText), recipient.privateKeyHex));

        expect(await openRaw(JSON.stringify({ ...base, recipientKey: other.publicKeyHex }))).toBe("wrong-key");
        // The lower key named to the holder of the higher one.
        expect(await refusalOf(open(await sealRaw(other.publicKeyHex, JSON.stringify(base)), other.privateKeyHex))).toBe("wrong-key");
        expect(await openRaw(JSON.stringify({ ...base, v: 1 }))).toBe("wrong-version");
        expect(await openRaw(JSON.stringify({ ...base, thread: OTHER_THREAD }))).toBe("wrong-thread");
        expect(await openRaw(JSON.stringify({ ...base, thread: 7 }))).toBe("malformed");
        expect(await openRaw(JSON.stringify({ v: 2, recipient: base.recipient, recipientKey: base.recipientKey, payload: "order" }))).toBe("malformed");
        expect(await openRaw("not json")).toBe("malformed");
        expect(await openRaw(JSON.stringify([base]))).toBe("malformed");
        expect(await openRaw(JSON.stringify({ ...base, payload: 7 }))).toBe("malformed");
        const reply = { key: other.publicKeyHex, sender: OTHER, ts: 1, sig: "0x" + "ab".repeat(65) };
        expect(await openRaw(JSON.stringify({ ...base, reply: { ...reply, key: "02" + "00".repeat(32) } }))).toBe("malformed");
        expect(await openRaw(JSON.stringify({ ...base, reply: { ...reply, key: "0x" + other.publicKeyHex } }))).toBe("malformed");
        expect(await openRaw(JSON.stringify({ ...base, reply: { ...reply, sender: "nobody" } }))).toBe("malformed");
        expect(await openRaw(JSON.stringify({ ...base, reply: { ...reply, ts: -1 } }))).toBe("malformed");
        expect(await openRaw(JSON.stringify({ ...base, reply: { ...reply, sig: 7 } }))).toBe("malformed");
        expect(await openRaw(JSON.stringify({ ...base, reply: 5 }))).toBe("malformed");
        expect((await open(await sealRaw(recipient.publicKeyHex, JSON.stringify({ ...base, reply })), recipient.privateKeyHex)).reply?.publicKeyHex).toBe(other.publicKeyHex);
        // The same raw sealer with the honest inner opens, so each refusal above is the field's.
        const opened = await open(await sealRaw(recipient.publicKeyHex, JSON.stringify(base)), recipient.privateKeyHex);
        expect(opened.payload).toBe("order");
    });
});

describe("handoff sealing — what an opened message must hold", () => {
    it.each([
        ["a later version", 3],
        ["the version as a text", "2"],
        ["no version", undefined],
    ])("%s is wrong-version", async (_what, v) => {
        expect(await refusalOf(openInner({ v }))).toBe("wrong-version");
    });

    it.each([
        ["no recipient", { recipient: undefined }],
        ["a recipient that is no text", { recipient: 7 }],
        ["no recipient key", { recipientKey: undefined }],
        ["a recipient key that is no text", { recipientKey: 7 }],
        ["no payload", { payload: undefined }],
        ["a reply key of null", { reply: null }],
    ])("%s is malformed", async (_what, over) => {
        expect(await refusalOf(openInner(over))).toBe("malformed");
    });

    it("a ciphertext inside a list is malformed", async () => {
        const recipient = generateOrderKeypair();
        const sealed = await seal(recipient.publicKeyHex, "order");
        const listed = { ...sealed, encapsulatedKeyHex: [sealed.encapsulatedKeyHex] as unknown as string };
        expect(await refusalOf(open(listed, recipient.privateKeyHex))).toBe("malformed");
    });
});

describe("handoff sealing — what a sender is stopped from sending", () => {
    const { publicKeyHex } = generateOrderKeypair();
    const noThread = "A sealed message needs the thread id it travels on.";

    it.each([
        ["a recipient that is a name", { recipientAddress: "seller.eth" }, "Not an address: seller.eth"],
        ["a recipient too short for an address", { recipientAddress: "0x12" }, "Not an address: 0x12"],
        ["the recipient's key in capitals", { recipientPublicKeyHex: publicKeyHex.toUpperCase() }, "not a public key this SDK can seal to"],
        ["an empty thread id", { threadId: "" }, noThread],
        ["a thread id that is a number", { threadId: 5 as unknown as string }, noThread],
        ["no thread id", { threadId: undefined }, noThread],
    ])("%s is not sealed", async (_what, over, message) => {
        await expect(seal(publicKeyHex, "order", over)).rejects.toThrow(message);
    });
});

describe("handoff sealing — a reply key's time and signature", () => {
    const signature = "0x" + "ab".repeat(65);
    const replyKey = generateOrderKeypair().publicKeyHex;
    /** The reply as `sealToKey` takes it, `over` naming its time or signature. */
    const sealWithReply = (over: Record<string, unknown>) =>
        seal(generateOrderKeypair().publicKeyHex, "order", {
            reply: { publicKeyHex: replyKey, senderAddress: OTHER, ts: 1, sig: signature, ...over },
        });
    /** The same reply as the sealed bytes carry it, opened. */
    const openWithReply = (over: Record<string, unknown>) =>
        openInner({ reply: { key: replyKey, sender: OTHER, ts: 1, sig: signature, ...over } });

    it.each([
        ["a time that is no whole number", { ts: 1.5 }],
        ["a signature that is no hex", { sig: "zz" }],
        ["a signature inside a list", { sig: [signature] }],
        ["a signature that ends in half a byte", { sig: `${signature}a` }],
        ["a signature of no bytes", { sig: "0x" }],
    ])("%s is neither sealed nor opened", async (_what, over) => {
        await expect(sealWithReply(over)).rejects.toThrow("The reply key is not a canonical public key");
        expect(await refusalOf(openWithReply(over))).toBe("malformed");
    });

    it("a time of 0 is sealed and opened", async () => {
        await expect(sealWithReply({ ts: 0 })).resolves.toHaveProperty("sealedB64");
        expect((await openWithReply({ ts: 0 })).reply?.ts).toBe(0);
    });
});

describe("handoff sealing — the name and words of each error", () => {
    it("a refusal to open names itself and its reason", async () => {
        const refusal = await openInner({ v: 3 }).catch((e: unknown) => e);
        expect(refusal).toBeInstanceOf(SealedOpenError);
        expect(refusal).toMatchObject({ name: "SealedOpenError", message: "The sealed message was refused: wrong-version." });
    });

    it("a recipient with no key, and one with an unsigned key, are each told what to publish", async () => {
        const send = (recipientKey: Parameters<typeof prepareForCarrier>[0]["recipientKey"]) =>
            prepareForCarrier({ threadId: THREAD, recipientAddress: SELLER, recipientKey, chainId: CHAIN_ID, payload: "order" });
        await expect(send(null)).rejects.toMatchObject({
            name: "NoSealingKeyError",
            message: `${SELLER} publishes no sealing key, so the order was not sent: ` +
                "it must publish its sealing key in its member profile first.",
        });
        const unsigned = { scheme: SEALING_KEY_SCHEME, publicKeyHex: generateOrderKeypair().publicKeyHex };
        await expect(send(unsigned)).rejects.toMatchObject({
            message: `${SELLER} publishes a sealing key its wallet did not sign (unsigned), so the order was not sent: ` +
                "it must publish its sealing key again, signed by its wallet.",
        });
    });
});

describe("handoff sealing — base64url in a browser", () => {
    /** `run` as a browser runs it: a `window`, and no `Buffer`. */
    function inBrowser<T>(run: () => T): T {
        vi.stubGlobal("window", {});
        vi.stubGlobal("Buffer", undefined);
        try {
            return run();
        } finally {
            vi.unstubAllGlobals();
        }
    }
    /** Every length from 0 to 12, and bytes whose base64 holds "+" and "/".
     *  Each expected text is Node's own, taken outside the browser. */
    const cases = [
        ...Array.from({ length: 13 }, (_, n) => Uint8Array.from({ length: n }, (_byte, i) => 255 - 19 * i)),
        Uint8Array.of(0xfb, 0xef, 0xff),
    ].map((bytes) => ({ bytes, text: Buffer.from(bytes).toString("base64url") }));

    it.each(cases)("writes and reads '$text' as Node does", ({ bytes, text }) => {
        expect(inBrowser(() => b64UrlEncode(bytes))).toBe(text);
        expect(inBrowser(() => b64UrlDecode(text))).toEqual(bytes);
    });

    it.each(["-_-_", "abcd", "abcdefgh"])("reads '%s' as Node does, and writes it back", (text) => {
        const bytes = Uint8Array.from(Buffer.from(text, "base64url"));
        expect(inBrowser(() => b64UrlDecode(text))).toEqual(bytes);
        expect(inBrowser(() => b64UrlEncode(bytes))).toBe(text);
    });
});

describe("handoff sealing — base64url wherever it runs, and what a caller hands over malformed", () => {
    it("writes and reads in a worker, which has no window and no Buffer", () => {
        const bytes = Uint8Array.of(0xfb, 0xef, 0xff, 0x01);
        vi.stubGlobal("Buffer", undefined);
        try {
            expect(b64UrlEncode(bytes)).toBe("--__AQ");
            expect(b64UrlDecode("--__AQ")).toEqual(bytes);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it.each(["ab+/", "QQ==", "ab cd", "ab\ncd", "a", "abcde"])("refuses %j, which is not unpadded base64url", (text) => {
        expect(() => b64UrlDecode(text)).toThrow("not base64url");
    });

    it("a sealed text with a character outside the alphabet is not opened", async () => {
        const { publicKeyHex, privateKeyHex } = generateOrderKeypair();
        const sealed = await seal(publicKeyHex, "order");
        expect((await open(sealed, privateKeyHex)).payload).toBe("order");
        expect(await refusalOf(open({ ...sealed, sealedB64: `${sealed.sealedB64}!` }, privateKeyHex))).toBe("cannot-open");
    });

    it.each(["zz", "ab", ""])("a private key written %j is refused as cannot-open", async (privateKey) => {
        const sealed = await seal(generateOrderKeypair().publicKeyHex, "order");
        expect(await refusalOf(open(sealed, privateKey))).toBe("cannot-open");
    });

    it("a reply key given as null is refused by name", async () => {
        await expect(seal(generateOrderKeypair().publicKeyHex, "order", { reply: null as never }))
            .rejects.toThrow("The reply key is not a canonical public key");
    });
});
