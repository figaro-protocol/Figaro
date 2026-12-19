/**
 * /handoff ECDH — byte-exactness against the promotion golden vectors.
 *
 * The fixture is derived from eciesjs@0.5's `encapsulate`/`decapsulate`
 * construction; this suite proves the noble reimplementation derives the
 * SAME secrets and unwraps the SAME frozen blob. The wrap draws a random IV,
 * so the frozen blob is proven through unwrap and a fresh wrap through a
 * round-trip.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
    answerExchange,
    deriveSharedSecretAsReceiver,
    deriveSharedSecretAsSender,
    generateOrderKeypair,
    openExchange,
    unwrapWithSharedSecret,
    wrapWithSharedSecret,
} from "../src/handoff/index.js";
import { secp256k1Keypair } from "./sealingKeyFixtures.js";

const { ecdh } = JSON.parse(
    readFileSync(path.resolve(__dirname, "fixtures/promotion-golden-vectors.json"), "utf8"),
) as {
    ecdh: {
        privA: string;
        privB: string;
        pubA: string;
        pubB: string;
        sharedSecretAtoB: string;
        sharedSecretBtoA: string;
        plaintextKeyB64: string;
        wrappedBlobB64: string;
    };
};

describe("handoff ECDH — golden-vector byte-exactness vs the eciesjs original", () => {
    it("both halves reproduce the frozen A→B shared secret", () => {
        expect(deriveSharedSecretAsSender(ecdh.privA, ecdh.pubB)).toBe(ecdh.sharedSecretAtoB);
        expect(deriveSharedSecretAsReceiver(ecdh.pubA, ecdh.privB)).toBe(ecdh.sharedSecretAtoB);
    });

    it("the reverse pairing derives the frozen B→A secret — and it differs (direction pin)", () => {
        expect(deriveSharedSecretAsSender(ecdh.privB, ecdh.pubA)).toBe(ecdh.sharedSecretBtoA);
        expect(deriveSharedSecretAsReceiver(ecdh.pubB, ecdh.privA)).toBe(ecdh.sharedSecretBtoA);
        expect(ecdh.sharedSecretBtoA).not.toBe(ecdh.sharedSecretAtoB);
    });

    it("unwraps the frozen eciesjs-era blob, and a fresh wrap round-trips", async () => {
        expect(await unwrapWithSharedSecret(ecdh.wrappedBlobB64, ecdh.sharedSecretAtoB)).toBe(
            ecdh.plaintextKeyB64,
        );
        const fresh = await wrapWithSharedSecret(ecdh.plaintextKeyB64, ecdh.sharedSecretAtoB);
        expect(await unwrapWithSharedSecret(fresh, ecdh.sharedSecretAtoB)).toBe(
            ecdh.plaintextKeyB64,
        );
    });

    it("fresh secp256k1 keypairs interoperate end-to-end", async () => {
        const a = secp256k1Keypair();
        const b = secp256k1Keypair();
        const senderSide = deriveSharedSecretAsSender(a.privateKeyHex, b.publicKeyHex);
        const receiverSide = deriveSharedSecretAsReceiver(a.publicKeyHex, b.privateKeyHex);
        expect(receiverSide).toBe(senderSide);
        const blob = await wrapWithSharedSecret("c2VjcmV0LWtleQ", senderSide);
        expect(await unwrapWithSharedSecret(blob, receiverSide)).toBe("c2VjcmV0LWtleQ");
    });

    describe("the answer to a request", () => {
        it("opens with the requester's X-Wing keypair alone, and names no key of the sender", async () => {
            const requester = generateOrderKeypair();
            const answer = await answerExchange("door 4B", requester.publicKeyHex);
            expect(answer.senderPublicKeyHex).toBeUndefined();
            expect(answer.wrappedKeyB64).not.toContain("door");
            expect(await openExchange({ keypair: requester, wrappedKeyB64: answer.wrappedKeyB64, senderPublicKeyHex: "" })).toBe("door 4B");
            await expect(openExchange({ keypair: generateOrderKeypair(), wrappedKeyB64: answer.wrappedKeyB64, senderPublicKeyHex: "" })).rejects.toThrow();
        });

        it("to a secp256k1 request is the construction an older tool opens", async () => {
            const requester = secp256k1Keypair();
            const answer = await answerExchange("door 4B", requester.publicKeyHex);
            const secret = deriveSharedSecretAsReceiver(answer.senderPublicKeyHex!, requester.privateKeyHex);
            expect(await unwrapWithSharedSecret(answer.wrappedKeyB64, secret)).toBe("door 4B");
            expect(await openExchange({ keypair: requester, wrappedKeyB64: answer.wrappedKeyB64, senderPublicKeyHex: answer.senderPublicKeyHex! })).toBe("door 4B");
        });

        it("is refused when a byte is changed, when it is cut short, and to a key of no scheme", async () => {
            const requester = generateOrderKeypair();
            const { wrappedKeyB64 } = await answerExchange("door 4B", requester.publicKeyHex);
            for (const at of [0, 1100, 1125, 1140]) {
                const bytes = Buffer.from(wrappedKeyB64, "base64url");
                bytes[at] ^= 1;
                await expect(openExchange({ keypair: requester, wrappedKeyB64: bytes.toString("base64url"), senderPublicKeyHex: "" })).rejects.toThrow();
            }
            await expect(openExchange({ keypair: requester, wrappedKeyB64: wrappedKeyB64.slice(0, 900), senderPublicKeyHex: "" })).rejects.toThrow();
            await expect(answerExchange("door 4B", requester.publicKeyHex.slice(2))).rejects.toThrow("not a public key");
        });
    });
});
