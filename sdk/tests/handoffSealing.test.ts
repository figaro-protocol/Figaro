/**
 * /handoff sealing to a published key — the signed order travels sealed
 * whoever carries it.
 *
 * A recording carrier keeps every byte a sender hands it; the suite checks it
 * never holds the agreement's text, a private value or its blinding value
 * when the order travels sealed, and that the recipient opens the order
 * whole. It then checks each refusal: a wrong private key, a message sealed
 * for another wallet, a changed byte of the sealed bytes, a swapped temporary
 * key, and a recipient with no published key, which is sent nothing: no
 * option sends the order unsealed.
 */
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { x25519 } from "@noble/curves/ed25519";
import { secp256k1 } from "@noble/curves/secp256k1";
import { hkdf } from "@noble/hashes/hkdf";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex, concatBytes, hexToBytes } from "@noble/hashes/utils";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import {
    answerExchange,
    deriveSharedSecretAsSender,
    generateOrderKeypair,
    NoSealingKeyError,
    openSealed,
    prepareForCarrier,
    SealedOpenError,
    sealToKey,
    type CarrierForm,
    type SealedMessage,
    SEALING_KEY_SCHEME,
    sealingKeyTypedData,
    SECP256K1_SEALING_KEY_SCHEME,
    UnboundSealingKeyError,
    unwrapWithSharedSecret,
    wrapWithSharedSecret,
} from "../src/handoff/index.js";
import { privateKeyToAccount } from "viem/accounts";
import { secp256k1Keypair, signedKeyField } from "./sealingKeyFixtures.js";
import {
    deserializeCommitmentPayload,
    serializeCommitmentPayload,
} from "../src/agent/coordination.js";
import { ANVIL_ACCOUNTS, ANVIL_KEYS } from "../../test/fixtures/anvilAccounts.js";

const vectors = JSON.parse(
    readFileSync(path.resolve(__dirname, "fixtures/promotion-golden-vectors.json"), "utf8"),
) as { commitmentPayload: { serialized: string } };

interface RecordedMessage { privateKeyHex: string; sealed: SealedMessage }
const recorded = JSON.parse(
    readFileSync(path.resolve(__dirname, "fixtures/sealed-message-vectors.json"), "utf8"),
) as { threadId: string; recipientAddress: string; payload: string } & Record<typeof SEALING_KEY_SCHEME | typeof SECP256K1_SEALING_KEY_SCHEME, RecordedMessage>;

const SELLER = ANVIL_ACCOUNTS[16];
/** The seller's wallet, which signs its published sealing key. */
const SELLER_ACCOUNT = privateKeyToAccount(ANVIL_KEYS[16]);
const OTHER = ANVIL_ACCOUNTS[1];
/** The thread id each test message travels on, sealed inside it. */
const THREAD = "0x" + "1a".repeat(32);

/** Private terms a carrier must never read: a door-grade address and the
 *  blinding value of the clause's private set. */
const PRIVATE_ADDRESS = "Door 4B, Via Roma 12, Lucca";
const BLINDING = "0x9f3c1d2e4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f0";

/** The golden order, with a private clause added to its agreement. */
function orderWithPrivateTerms(): string {
    const payload = deserializeCommitmentPayload(vectors.commitmentPayload.serialized);
    payload.agreement.clauses.push({
        clause: "0x5c0ffee5c0ffee5c0ffee5c0ffee5c0ffee5c0ffee5c0ffee5c0ffee5c0ffee5",
        data: { doorAddress: PRIVATE_ADDRESS, blinding: BLINDING },
    } as (typeof payload.agreement.clauses)[number]);
    return serializeCommitmentPayload(payload);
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

async function refusalOf(p: Promise<unknown>): Promise<string> {
    try {
        await p;
    } catch (e) {
        if (e instanceof SealedOpenError) return e.refusal;
        throw e;
    }
    throw new Error("the sealed message opened");
}

describe("handoff sealing — the order travels sealed whoever carries it", () => {
    it("a recording carrier never sees the agreement's text, and the recipient opens the order whole", async () => {
        const recipient = generateOrderKeypair();
        const order = orderWithPrivateTerms();
        const carrier = recordingCarrier();

        const form = await prepareForCarrier({ threadId: THREAD,
            recipientAddress: SELLER,
            recipientKey: await signedKeyField(SELLER_ACCOUNT, recipient.publicKeyHex), chainId: 31337,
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
        const opened = await openSealed({ threadId: THREAD,
            sealed: received.sealed,
            recipientAddress: SELLER,
            recipientPrivateKeyHex: recipient.privateKeyHex,
        });
        expect(opened.payload).toBe(order);
        expect(deserializeCommitmentPayload(opened.payload).agreement.clauses.at(-1)?.data).toEqual({
            doorAddress: PRIVATE_ADDRESS,
            blinding: BLINDING,
        });
    });

    it("each message uses a fresh temporary key, so two seals of one order differ", async () => {
        const recipient = generateOrderKeypair();
        const a = await sealToKey({ threadId: THREAD, recipientAddress: SELLER, recipientPublicKeyHex: recipient.publicKeyHex, payload: "x" });
        const b = await sealToKey({ threadId: THREAD, recipientAddress: SELLER, recipientPublicKeyHex: recipient.publicKeyHex, payload: "x" });
        expect(a.ephemeralPublicKeyHex).not.toBe(b.ephemeralPublicKeyHex);
        expect(a.sealedB64).not.toBe(b.sealedB64);
    });

    it("a reply key sealed inside reaches the recipient with its sender, time and signature, unchanged", async () => {
        const recipient = generateOrderKeypair();
        const replyKp = generateOrderKeypair();
        const reply = { publicKeyHex: replyKp.publicKeyHex, senderAddress: OTHER, ts: 1_000, sig: "0x" + "ab".repeat(65) };
        const sealed = await sealToKey({ threadId: THREAD,
            recipientAddress: SELLER,
            recipientPublicKeyHex: recipient.publicKeyHex,
            payload: "order",
            reply,
        });
        const opened = await openSealed({ threadId: THREAD, sealed, recipientAddress: SELLER, recipientPrivateKeyHex: recipient.privateKeyHex });
        expect(opened.reply).toEqual(reply);
        // The answer travels sealed to the reply key, and opens with its private half.
        const answer = await sealToKey({ threadId: THREAD, recipientAddress: OTHER, recipientPublicKeyHex: opened.reply!.publicKeyHex, payload: "signed" });
        expect((await openSealed({ threadId: THREAD, sealed: answer, recipientAddress: OTHER, recipientPrivateKeyHex: replyKp.privateKeyHex })).payload).toBe("signed");
    });

    it("pads the plaintext to a power-of-two length of at least 1 KiB", async () => {
        const recipient = generateOrderKeypair();
        const sealedLength = async (payload: string, key = recipient.publicKeyHex) =>
            Buffer.from(
                (await sealToKey({ threadId: THREAD, recipientAddress: SELLER, recipientPublicKeyHex: key, payload })).sealedB64,
                "base64url",
            ).byteLength;
        // 12-byte IV + padded plaintext + 16-byte GCM tag. The recipient's
        // key is sealed inside: 66 characters of secp256k1, 2,432 of X-Wing.
        expect(await sealedLength("a", secp256k1Keypair().publicKeyHex)).toBe(12 + 1024 + 16);
        expect(await sealedLength("a".repeat(700), secp256k1Keypair().publicKeyHex)).toBe(12 + 1024 + 16);
        expect(await sealedLength("a".repeat(1100), secp256k1Keypair().publicKeyHex)).toBe(12 + 2048 + 16);
        expect(await sealedLength("a")).toBe(12 + 4096 + 16);
        expect(await sealedLength("a".repeat(3000))).toBe(12 + 8192 + 16);
    });
});

describe("handoff sealing — refusals", () => {
    it("the wrong private key cannot open the message", async () => {
        const recipient = generateOrderKeypair();
        const stranger = generateOrderKeypair();
        const sealed = await sealToKey({ threadId: THREAD, recipientAddress: SELLER, recipientPublicKeyHex: recipient.publicKeyHex, payload: orderWithPrivateTerms() });
        expect(await refusalOf(openSealed({ threadId: THREAD, sealed, recipientAddress: SELLER, recipientPrivateKeyHex: stranger.privateKeyHex }))).toBe("cannot-open");
    });

    it("a message sealed for another wallet is refused, though the key opens it", async () => {
        const recipient = generateOrderKeypair();
        const sealed = await sealToKey({ threadId: THREAD, recipientAddress: OTHER, recipientPublicKeyHex: recipient.publicKeyHex, payload: "order" });
        expect(await refusalOf(openSealed({ threadId: THREAD, sealed, recipientAddress: SELLER, recipientPrivateKeyHex: recipient.privateKeyHex }))).toBe("wrong-recipient");
    });

    it("a changed byte of the sealed bytes is refused", async () => {
        const recipient = generateOrderKeypair();
        const sealed = await sealToKey({ threadId: THREAD, recipientAddress: SELLER, recipientPublicKeyHex: recipient.publicKeyHex, payload: orderWithPrivateTerms() });
        expect(await refusalOf(openSealed({ threadId: THREAD, sealed: tamper(sealed), recipientAddress: SELLER, recipientPrivateKeyHex: recipient.privateKeyHex }))).toBe("cannot-open");
    });

    it("sealed bytes opened under another thread id than the one sealed inside are refused", async () => {
        const recipient = generateOrderKeypair();
        const sealed = await sealToKey({ threadId: THREAD, recipientAddress: SELLER, recipientPublicKeyHex: recipient.publicKeyHex, payload: "order" });
        const moved = "0x" + "2b".repeat(32);
        expect(await refusalOf(openSealed({ threadId: moved, sealed, recipientAddress: SELLER, recipientPrivateKeyHex: recipient.privateKeyHex }))).toBe("wrong-thread");
        expect((await openSealed({ threadId: THREAD, sealed, recipientAddress: SELLER, recipientPrivateKeyHex: recipient.privateKeyHex })).payload).toBe("order");
    });

    it.each([["X-Wing", generateOrderKeypair], ["secp256k1", secp256k1Keypair]])("a swapped %s secret carrier is refused", async (_, keypair) => {
        const recipient = keypair();
        const sealed = await sealToKey({ threadId: THREAD, recipientAddress: SELLER, recipientPublicKeyHex: recipient.publicKeyHex, payload: "order" });
        const swapped = { ...sealed, ephemeralPublicKeyHex: (await sealToKey({ threadId: THREAD, recipientAddress: SELLER, recipientPublicKeyHex: recipient.publicKeyHex, payload: "order" })).ephemeralPublicKeyHex };
        expect(await refusalOf(openSealed({ threadId: THREAD, sealed: swapped, recipientAddress: SELLER, recipientPrivateKeyHex: recipient.privateKeyHex }))).toBe("cannot-open");
    });

    it("a published key that is not a point of the curve sends nothing", async () => {
        const carrier = recordingCarrier();
        await expect(
            prepareForCarrier({ threadId: THREAD,
                recipientAddress: SELLER,
                recipientKey: { scheme: SEALING_KEY_SCHEME, publicKeyHex: "02" + "00".repeat(32) }, chainId: 31337,
                payload: orderWithPrivateTerms(),
            }).then(carrier.send),
        ).rejects.toThrow();
        expect(carrier.recorded).toEqual([]);
    });
});

describe("handoff sealing — a recipient with no published key", () => {
    it("nothing reaches the carrier, and the refusal names the recipient that must publish its key", async () => {
        const order = orderWithPrivateTerms();
        const carrier = recordingCarrier();
        for (const recipientKey of [null, undefined]) {
            await expect(
                prepareForCarrier({ threadId: THREAD, recipientAddress: SELLER, recipientKey, chainId: 31337, payload: order }).then(carrier.send),
            ).rejects.toBeInstanceOf(NoSealingKeyError);
        }
        expect(carrier.recorded).toEqual([]);
        const refusal = await prepareForCarrier({ threadId: THREAD, recipientAddress: SELLER, recipientKey: null, chainId: 31337, payload: order })
            .catch((e: unknown) => e);
        expect(refusal).toMatchObject({ recipientAddress: SELLER });
        expect(refusal).not.toBeInstanceOf(UnboundSealingKeyError);
    });

    it("no option of the call sends the order unsealed: an option a caller adds is ignored", async () => {
        const order = orderWithPrivateTerms();
        const carrier = recordingCarrier();
        const params = { threadId: THREAD, recipientAddress: SELLER, recipientKey: null, chainId: 31337, payload: order, whenNoKey: "send-readable" };
        await expect(prepareForCarrier(params as Parameters<typeof prepareForCarrier>[0]).then(carrier.send)).rejects.toBeInstanceOf(NoSealingKeyError);
        expect(carrier.recorded).toEqual([]);
    });

    it("a recipient that publishes a key is sealed to", async () => {
        const recipient = generateOrderKeypair();
        const form = await prepareForCarrier({ threadId: THREAD,
            recipientAddress: SELLER,
            recipientKey: await signedKeyField(SELLER_ACCOUNT, recipient.publicKeyHex), chainId: 31337,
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
        const signature = await OTHER_ACCOUNT.signTypedData(sealingKeyTypedData({ member: SELLER, chainId: 31337, publicKeyHex: attacker.publicKeyHex }));
        const refusal = await prepareForCarrier({
            threadId: THREAD, recipientAddress: SELLER, chainId: 31337, payload: order,
            recipientKey: { scheme: SEALING_KEY_SCHEME, publicKeyHex: attacker.publicKeyHex, signature },
        }).then(carrier.send).catch((e: unknown) => e);
        expect(refusal).toBeInstanceOf(UnboundSealingKeyError);
        expect(refusal).toMatchObject({ recipientAddress: SELLER, reason: "bad-signature", name: "UnboundSealingKeyError" });
        expect(carrier.recorded).toEqual([]);
    });

    it("nothing reaches the carrier when the key carries no signature", async () => {
        const carrier = recordingCarrier();
        const refusal = await prepareForCarrier({
            threadId: THREAD, recipientAddress: SELLER, chainId: 31337, payload: orderWithPrivateTerms(),
            recipientKey: { scheme: SEALING_KEY_SCHEME, publicKeyHex: generateOrderKeypair().publicKeyHex },
        }).then(carrier.send).catch((e: unknown) => e);
        expect(refusal).toMatchObject({ reason: "unsigned", name: "UnboundSealingKeyError" });
        expect(carrier.recorded).toEqual([]);
    });
});

/** The sealing secret, written here from the noble primitives and not from
 *  the module: HKDF-SHA256 over the temporary public key (uncompressed) and
 *  the shared point (uncompressed), info `figaro:sealed-message:v1`. */
function sealingSecret(tempPriv: Uint8Array, recipientPubHex: string): string {
    return bytesToHex(
        hkdf(
            sha256,
            concatBytes(
                secp256k1.getPublicKey(tempPriv, false),
                secp256k1.getSharedSecret(tempPriv, hexToBytes(recipientPubHex), false),
            ),
            undefined,
            new TextEncoder().encode("figaro:sealed-message:v1"),
            32,
        ),
    );
}

/** Seal any inner text under the sealing construction, for the refusals an
 *  honest `sealToKey` never produces. */
async function sealRaw(recipientPubHex: string, innerText: string): Promise<SealedMessage> {
    const temp = secp256k1Keypair();
    const secret = sealingSecret(hexToBytes(temp.privateKeyHex), recipientPubHex);
    return { ephemeralPublicKeyHex: temp.publicKeyHex, sealedB64: await wrapWithSharedSecret(innerText, secret) };
}

describe("handoff sealing — the secp256k1 construction", () => {
    it("the recipient side opens with the stated KDF, written independently of the module", async () => {
        const recipient = secp256k1Keypair();
        const sealed = await sealToKey({ threadId: THREAD, recipientAddress: SELLER, recipientPublicKeyHex: recipient.publicKeyHex, payload: "order" });
        const shared = secp256k1.getSharedSecret(hexToBytes(recipient.privateKeyHex), hexToBytes(sealed.ephemeralPublicKeyHex), false);
        const secret = bytesToHex(
            hkdf(
                sha256,
                concatBytes(secp256k1.ProjectivePoint.fromHex(sealed.ephemeralPublicKeyHex).toRawBytes(false), shared),
                undefined,
                new TextEncoder().encode("figaro:sealed-message:v1"),
                32,
            ),
        );
        const inner = JSON.parse(await unwrapWithSharedSecret(sealed.sealedB64, secret));
        expect(inner).toMatchObject({ v: 2, recipient: SELLER.toLowerCase(), recipientKey: recipient.publicKeyHex, thread: THREAD, payload: "order" });
    });

    it("a message built with the per-order exchange's secret does not open as a sealed message", async () => {
        const recipient = secp256k1Keypair();
        const temp = secp256k1Keypair();
        const inner = JSON.stringify({ v: 2, recipient: SELLER.toLowerCase(), recipientKey: recipient.publicKeyHex, thread: THREAD, payload: "order" });
        const sealed = {
            ephemeralPublicKeyHex: temp.publicKeyHex,
            sealedB64: await wrapWithSharedSecret(inner, deriveSharedSecretAsSender(temp.privateKeyHex, recipient.publicKeyHex)),
        };
        expect(await refusalOf(openSealed({ threadId: THREAD, sealed, recipientAddress: SELLER, recipientPrivateKeyHex: recipient.privateKeyHex }))).toBe("cannot-open");
    });

    it("the temporary key travels in one spelling: uncompressed, prefixed or upper-case forms of it are refused", async () => {
        const recipient = secp256k1Keypair();
        const sealed = await sealToKey({ threadId: THREAD, recipientAddress: SELLER, recipientPublicKeyHex: recipient.publicKeyHex, payload: "order" });
        const uncompressed = bytesToHex(secp256k1.ProjectivePoint.fromHex(sealed.ephemeralPublicKeyHex).toRawBytes(false));
        for (const spelling of [uncompressed, "0x" + sealed.ephemeralPublicKeyHex, sealed.ephemeralPublicKeyHex.toUpperCase()]) {
            const respelled = { ...sealed, ephemeralPublicKeyHex: spelling };
            expect(await refusalOf(openSealed({ threadId: THREAD, sealed: respelled, recipientAddress: SELLER, recipientPrivateKeyHex: recipient.privateKeyHex }))).toBe("malformed");
        }
        // The spelling sealToKey produces opens.
        expect((await openSealed({ threadId: THREAD, sealed, recipientAddress: SELLER, recipientPrivateKeyHex: recipient.privateKeyHex })).payload).toBe("order");
    });

    it("each inner refusal: another key named, another version, not the format", async () => {
        const recipient = secp256k1Keypair();
        const other = secp256k1Keypair();
        const base = { v: 2, recipient: SELLER.toLowerCase(), recipientKey: recipient.publicKeyHex, thread: THREAD, payload: "order" };
        const open = async (innerText: string) =>
            refusalOf(openSealed({ threadId: THREAD, sealed: await sealRaw(recipient.publicKeyHex, innerText), recipientAddress: SELLER, recipientPrivateKeyHex: recipient.privateKeyHex }));

        expect(await open(JSON.stringify({ ...base, recipientKey: other.publicKeyHex }))).toBe("wrong-key");
        expect(await open(JSON.stringify({ ...base, v: 1 }))).toBe("wrong-version");
        expect(await open(JSON.stringify({ ...base, thread: "0x" + "2b".repeat(32) }))).toBe("wrong-thread");
        expect(await open(JSON.stringify({ ...base, thread: 7 }))).toBe("malformed");
        expect(await open(JSON.stringify({ v: 2, recipient: base.recipient, recipientKey: base.recipientKey, payload: "order" }))).toBe("malformed");
        expect(await open("not json")).toBe("malformed");
        expect(await open(JSON.stringify([base]))).toBe("malformed");
        expect(await open(JSON.stringify({ ...base, payload: 7 }))).toBe("malformed");
        const reply = { key: other.publicKeyHex, sender: OTHER, ts: 1, sig: "0x" + "ab".repeat(65) };
        expect(await open(JSON.stringify({ ...base, reply: { ...reply, key: "02" + "00".repeat(32) } }))).toBe("malformed");
        expect(await open(JSON.stringify({ ...base, reply: { ...reply, key: "0x" + other.publicKeyHex } }))).toBe("malformed");
        expect(await open(JSON.stringify({ ...base, reply: { ...reply, sender: "nobody" } }))).toBe("malformed");
        expect(await open(JSON.stringify({ ...base, reply: { ...reply, ts: -1 } }))).toBe("malformed");
        expect(await open(JSON.stringify({ ...base, reply: { ...reply, sig: 7 } }))).toBe("malformed");
        expect(await open(JSON.stringify({ ...base, reply: 5 }))).toBe("malformed");
        expect((await openSealed({ threadId: THREAD, sealed: await sealRaw(recipient.publicKeyHex, JSON.stringify({ ...base, reply })), recipientAddress: SELLER, recipientPrivateKeyHex: recipient.privateKeyHex })).reply?.publicKeyHex).toBe(other.publicKeyHex);
        // The same raw sealer with the honest inner opens, so each refusal above is the field's.
        const opened = await openSealed({ threadId: THREAD, sealed: await sealRaw(recipient.publicKeyHex, JSON.stringify(base)), recipientAddress: SELLER, recipientPrivateKeyHex: recipient.privateKeyHex });
        expect(opened.payload).toBe("order");
    });
});

describe("handoff sealing — the X-Wing construction", () => {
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
        return bytesToHex(hkdf(sha256, new Uint8Array(shared), undefined, new TextEncoder().encode("figaro:sealed-message:v2"), 32));
    }

    it("opens with the stated construction, written independently of the module", async () => {
        const recipient = generateOrderKeypair();
        const sealed = await sealToKey({ threadId: THREAD, recipientAddress: SELLER, recipientPublicKeyHex: recipient.publicKeyHex, payload: "order" });
        const secret = xwingSealingSecret(recipient.privateKeyHex, sealed.ephemeralPublicKeyHex);
        expect(JSON.parse(await unwrapWithSharedSecret(sealed.sealedB64, secret)))
            .toMatchObject({ v: 2, recipient: SELLER.toLowerCase(), recipientKey: recipient.publicKeyHex, thread: THREAD, payload: "order" });
    });

    it("a sealing secret is never the secret of the per-order exchange", async () => {
        const recipient = generateOrderKeypair();
        const inner = JSON.stringify({ v: 2, recipient: SELLER.toLowerCase(), recipientKey: recipient.publicKeyHex, thread: THREAD, payload: "order" });
        const answer = Buffer.from((await answerExchange(inner, recipient.publicKeyHex)).wrappedKeyB64, "base64url");
        const sealed = { ephemeralPublicKeyHex: answer.subarray(0, 1120).toString("hex"), sealedB64: answer.subarray(1120).toString("base64url") };
        expect(await refusalOf(openSealed({ threadId: THREAD, sealed, recipientAddress: SELLER, recipientPrivateKeyHex: recipient.privateKeyHex }))).toBe("cannot-open");
    });

    it("refuses every other spelling of the ciphertext, and a key in its place", async () => {
        const recipient = generateOrderKeypair();
        const sealed = await sealToKey({ threadId: THREAD, recipientAddress: SELLER, recipientPublicKeyHex: recipient.publicKeyHex, payload: "order" });
        for (const spelling of ["0x" + sealed.ephemeralPublicKeyHex, sealed.ephemeralPublicKeyHex.toUpperCase(), sealed.ephemeralPublicKeyHex.slice(2), recipient.publicKeyHex]) {
            expect(await refusalOf(openSealed({ threadId: THREAD, sealed: { ...sealed, ephemeralPublicKeyHex: spelling }, recipientAddress: SELLER, recipientPrivateKeyHex: recipient.privateKeyHex }))).toBe("malformed");
        }
    });

    it("a changed byte of either half of the ciphertext is refused", async () => {
        const recipient = generateOrderKeypair();
        const sealed = await sealToKey({ threadId: THREAD, recipientAddress: SELLER, recipientPublicKeyHex: recipient.publicKeyHex, payload: "order" });
        for (const at of [0, 1087, 1088, 1110]) {
            const bytes = hexToBytes(sealed.ephemeralPublicKeyHex);
            bytes[at] ^= 1;
            expect(await refusalOf(openSealed({ threadId: THREAD, sealed: { ...sealed, ephemeralPublicKeyHex: bytesToHex(bytes) }, recipientAddress: SELLER, recipientPrivateKeyHex: recipient.privateKeyHex }))).toBe("cannot-open");
        }
    });
});

describe("handoff sealing — the two schemes side by side", () => {
    it.each([SECP256K1_SEALING_KEY_SCHEME, SEALING_KEY_SCHEME] as const)("a message recorded under %s opens", async (scheme) => {
        const { privateKeyHex, sealed } = recorded[scheme];
        const opened = await openSealed({ sealed, threadId: recorded.threadId, recipientAddress: recorded.recipientAddress, recipientPrivateKeyHex: privateKeyHex });
        expect(opened.payload).toBe(recorded.payload);
    });

    it("the recipient's signed key decides the scheme, and a carrier still reads nothing", async () => {
        for (const [keypair, scheme, carried] of [[generateOrderKeypair(), SEALING_KEY_SCHEME, 2240], [secp256k1Keypair(), SECP256K1_SEALING_KEY_SCHEME, 66]] as const) {
            const field = await signedKeyField(SELLER_ACCOUNT, keypair.publicKeyHex);
            expect(field.scheme).toBe(scheme);
            const { sealed } = await prepareForCarrier({ threadId: THREAD, recipientAddress: SELLER, chainId: 31337, recipientKey: field, payload: orderWithPrivateTerms() });
            expect(sealed.ephemeralPublicKeyHex).toHaveLength(carried);
            expect(JSON.stringify(sealed)).not.toContain(PRIVATE_ADDRESS);
            expect((await openSealed({ threadId: THREAD, sealed, recipientAddress: SELLER, recipientPrivateKeyHex: keypair.privateKeyHex })).payload).toBe(orderWithPrivateTerms());
        }
    });

    it("a key published under the other scheme's name is not sealed to", async () => {
        for (const [keypair, scheme] of [[generateOrderKeypair(), SECP256K1_SEALING_KEY_SCHEME], [secp256k1Keypair(), SEALING_KEY_SCHEME]] as const) {
            const field = { ...(await signedKeyField(SELLER_ACCOUNT, keypair.publicKeyHex)), scheme };
            await expect(prepareForCarrier({ threadId: THREAD, recipientAddress: SELLER, chainId: 31337, recipientKey: field, payload: "order" })).rejects.toBeInstanceOf(NoSealingKeyError);
        }
    });
});
