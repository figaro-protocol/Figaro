/**
 * /handoff — the answer to a request for content: what one party encrypts to
 * the public key the other sent, and what opens it.
 */
import { describe, expect, it } from "vitest";
import { bytesToHex, randomBytes } from "@noble/hashes/utils";
import {
    answerExchange,
    generateOrderKeypair,
    openExchange,
    unwrapWithSharedSecret,
    wrapWithSharedSecret,
} from "../src/handoff/index.js";
import { b64UrlDecode } from "../src/handoff/ecdh.js";

describe("handoff — wrapping under a secret", () => {
    it("round-trips any text, under a secret with or without its 0x", async () => {
        const secret = "5a".repeat(32);
        const blob = await wrapWithSharedSecret("Via Roma 12 — città", secret);
        expect(await unwrapWithSharedSecret(blob, secret)).toBe("Via Roma 12 — città");
        expect(await unwrapWithSharedSecret(blob, `0x${secret}`)).toBe("Via Roma 12 — città");
        await expect(unwrapWithSharedSecret(blob, "5b".repeat(32))).rejects.toThrow();
    });

    it("the same text under the same secret is wrapped with a fresh IV each time", async () => {
        const secret = bytesToHex(randomBytes(32));
        const iv = async () => b64UrlDecode(await wrapWithSharedSecret("door 4B", secret)).slice(0, 12);
        expect(await iv()).not.toEqual(await iv());
    });
});

describe("handoff — the answer to a request", () => {
    it("opens with the key the request was made with, and with no other", async () => {
        const requester = generateOrderKeypair();
        const answer = await answerExchange("door 4B", requester.publicKeyHex);
        expect(answer).not.toContain("door");
        expect(await openExchange(answer, requester.privateKeyHex)).toBe("door 4B");
        await expect(openExchange(answer, generateOrderKeypair().privateKeyHex)).rejects.toThrow();
    });

    it("is drawn fresh each time", async () => {
        const requester = generateOrderKeypair();
        expect(await answerExchange("door 4B", requester.publicKeyHex)).not.toBe(await answerExchange("door 4B", requester.publicKeyHex));
    });

    it("does not open when a byte of any part is changed, or when it is cut short", async () => {
        const requester = generateOrderKeypair();
        const answer = await answerExchange("door 4B", requester.publicKeyHex);
        for (const at of [0, 1100, 1125, 1140]) {
            const bytes = Buffer.from(answer, "base64url");
            bytes[at] ^= 1;
            await expect(openExchange(bytes.toString("base64url"), requester.privateKeyHex)).rejects.toThrow();
        }
        await expect(openExchange(answer.slice(0, 900), requester.privateKeyHex)).rejects.toThrow();
    });

    it("is not made for a key in another spelling", async () => {
        const { publicKeyHex } = generateOrderKeypair();
        for (const key of [publicKeyHex.slice(2), publicKeyHex.toUpperCase(), `0x${publicKeyHex}`]) {
            await expect(answerExchange("door 4B", key)).rejects.toThrow("not a public key");
        }
    });
});
