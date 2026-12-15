/**
 * /handoff auth — what a sealed-exchange message's signature covers, and what
 * a receiver refuses (`sdk/src/handoff/auth.ts`).
 *
 * Each message is EIP-712 typed data under the domain of the contract the
 * order lives in, naming the kind, the ceremony, the sender, the recipient,
 * the sender's time and the body's hash. Each refusal has its own test, and
 * each expected value is written out or computed outside the module.
 */
import { describe, expect, it } from "vitest";
import { keccak256, parseSignature, toHex, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
    handoffMessageTypedData,
    sealingKeyTypedData,
    signedSealingKey,
    verifyHandoffMessage,
    verifyPublishedSealingKey,
    type HandoffDeployment,
    type HandoffMessageFields,
} from "../src/handoff/auth.js";
import { generateOrderKeypair } from "../src/handoff/ecdh.js";
import type { EcdhPubkeyMessage, EcdhWrappedKeyMessage } from "../src/handoff/messages.js";

const seller = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const buyer = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
const third = privateKeyToAccount("0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6");

const CORE = "0x5FbDB2315678afecb367f032d93F642f64180aa3" as Address;
const VERIFIER = "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512" as Address;
const DEPLOYMENT: HandoffDeployment = { chainId: 31337, contract: CORE };
const ORDER = `0x${"ab".repeat(32)}`;
const CEREMONY = `${ORDER}#content`;
const PUBKEY = `02${"11".repeat(32)}`;

/** The seller's signed offer of its public key to the buyer, as the wire
 *  carries it. Every argument after the first lets one test sign a message
 *  that differs from what the wire then claims. */
async function sellerOffer(over: Partial<HandoffMessageFields> = {}, deployment = DEPLOYMENT): Promise<EcdhPubkeyMessage> {
    const fields: HandoffMessageFields = {
        kind: "ECDH_PUBKEY", ceremony: CEREMONY, sender: seller.address,
        recipient: buyer.address, ts: 1_000, body: PUBKEY, ...over,
    };
    return {
        type: "ECDH_PUBKEY", orderId: CEREMONY, pubKeyHex: PUBKEY,
        senderAddress: seller.address, ts: 1_000,
        sig: await seller.signTypedData(handoffMessageTypedData(fields, deployment)),
    };
}

/** What the buyer expects of a message from the seller on this ceremony. */
const buyerExpects = { deployment: DEPLOYMENT, ceremony: CEREMONY, sender: seller.address, recipient: buyer.address };

describe("handoff auth — the typed data a sender signs", () => {
    it("names the order's own domain, the kind, the ceremony, both wallets, the time and the body's hash", () => {
        const typed = handoffMessageTypedData({
            kind: "ECDH_WRAPPED_KEY", ceremony: CEREMONY, sender: seller.address,
            recipient: buyer.address, ts: 1_700_000_000_123, body: "blob",
        }, { chainId: 11155111, contract: VERIFIER });
        expect(typed.domain).toEqual({ name: "FigaroCore", version: "3", chainId: 11155111, verifyingContract: VERIFIER });
        expect(typed.primaryType).toBe("HandoffMessage");
        expect(typed.types.HandoffMessage.map((f) => `${f.type} ${f.name}`)).toEqual([
            "string kind", "string ceremony", "address sender", "address recipient", "uint64 ts", "bytes32 bodyHash",
        ]);
        expect(typed.message).toEqual({
            kind: "ECDH_WRAPPED_KEY", ceremony: CEREMONY, sender: seller.address,
            recipient: buyer.address, ts: 1_700_000_000_123n, bodyHash: keccak256(toHex("blob")),
        });
    });
});

describe("handoff auth — what a receiver accepts and refuses", () => {
    it("accepts the counterparty's message signed for this receiver, ceremony and deployment", async () => {
        expect(await verifyHandoffMessage(await sellerOffer(), buyerExpects)).toEqual({ accepted: true });
    });

    it("refuses a message signed for another recipient", async () => {
        const msg = await sellerOffer({ recipient: third.address });
        expect(await verifyHandoffMessage(msg, buyerExpects)).toEqual({ accepted: false, refusal: "bad-signature" });
    });

    it("refuses a message signed under another chain", async () => {
        const msg = await sellerOffer({}, { chainId: 1, contract: CORE });
        expect(await verifyHandoffMessage(msg, buyerExpects)).toEqual({ accepted: false, refusal: "bad-signature" });
    });

    it("refuses a message signed under another contract of the same chain", async () => {
        const msg = await sellerOffer({}, { chainId: 31337, contract: VERIFIER });
        expect(await verifyHandoffMessage(msg, buyerExpects)).toEqual({ accepted: false, refusal: "bad-signature" });
    });

    it("refuses a time no later than one already accepted, and accepts a later one", async () => {
        const msg = await sellerOffer();
        expect(await verifyHandoffMessage(msg, { ...buyerExpects, after: 1_000 })).toEqual({ accepted: false, refusal: "not-newer" });
        expect(await verifyHandoffMessage(msg, { ...buyerExpects, after: 999 })).toEqual({ accepted: true });
    });

    it("refuses a wire time other than the one signed", async () => {
        const msg = { ...(await sellerOffer()), ts: 2_000 };
        expect(await verifyHandoffMessage(msg, buyerExpects)).toEqual({ accepted: false, refusal: "bad-signature" });
    });

    it("refuses a time that is not a whole number of milliseconds", async () => {
        const msg = { ...(await sellerOffer()), ts: -1 };
        expect(await verifyHandoffMessage(msg, buyerExpects)).toEqual({ accepted: false, refusal: "bad-time" });
    });

    it("refuses a sender other than the order's counterparty", async () => {
        const msg = { ...(await sellerOffer()), senderAddress: third.address };
        expect(await verifyHandoffMessage(msg, buyerExpects)).toEqual({ accepted: false, refusal: "wrong-sender" });
    });

    it("refuses the counterparty's name on a message another wallet signed", async () => {
        const fields: HandoffMessageFields = {
            kind: "ECDH_PUBKEY", ceremony: CEREMONY, sender: seller.address,
            recipient: buyer.address, ts: 1_000, body: PUBKEY,
        };
        const msg = { ...(await sellerOffer()), sig: await third.signTypedData(handoffMessageTypedData(fields, DEPLOYMENT)) };
        expect(await verifyHandoffMessage(msg, buyerExpects)).toEqual({ accepted: false, refusal: "bad-signature" });
    });

    it("refuses a signature carried over to another kind with the same body", async () => {
        const offer = await sellerOffer({ body: "blob" });
        const wrapped: EcdhWrappedKeyMessage = {
            type: "ECDH_WRAPPED_KEY", orderId: CEREMONY, wrappedKeyB64: "blob",
            senderAddress: seller.address, ts: 1_000, sig: offer.sig,
        };
        expect(await verifyHandoffMessage(wrapped, buyerExpects)).toEqual({ accepted: false, refusal: "bad-signature" });
    });

    it("refuses another body under the signature", async () => {
        const msg = { ...(await sellerOffer()), pubKeyHex: `03${"11".repeat(32)}` };
        expect(await verifyHandoffMessage(msg, buyerExpects)).toEqual({ accepted: false, refusal: "bad-signature" });
    });

    it("refuses a message of another ceremony, before any signature check", async () => {
        const msg = await sellerOffer();
        expect(await verifyHandoffMessage(msg, { ...buyerExpects, ceremony: ORDER })).toEqual({ accepted: false, refusal: "wrong-ceremony" });
    });

    it("refuses a malformed signature without throwing", async () => {
        const msg = { ...(await sellerOffer()), sig: "0x1234" };
        expect(await verifyHandoffMessage(msg, buyerExpects)).toEqual({ accepted: false, refusal: "bad-signature" });
    });

    it("accepts the counterparty's wrapped key, whose signed body is the blob", async () => {
        const fields: HandoffMessageFields = {
            kind: "ECDH_WRAPPED_KEY", ceremony: CEREMONY, sender: seller.address,
            recipient: buyer.address, ts: 1_000, body: "blob",
        };
        const wrapped: EcdhWrappedKeyMessage = {
            type: "ECDH_WRAPPED_KEY", orderId: CEREMONY, wrappedKeyB64: "blob",
            senderAddress: seller.address, ts: 1_000,
            sig: await seller.signTypedData(handoffMessageTypedData(fields, DEPLOYMENT)),
        };
        expect(await verifyHandoffMessage(wrapped, buyerExpects)).toEqual({ accepted: true });
    });

    it("refuses a kind that is no ceremony message, even when the counterparty signed it as that kind", async () => {
        // A kind that sorts below both ceremony kinds, signed over the body
        // the receiver would read: only the check of the kind refuses it.
        const kind = "A_KIND" as unknown as HandoffMessageFields["kind"];
        const fields: HandoffMessageFields = {
            kind, ceremony: CEREMONY, sender: seller.address, recipient: buyer.address, ts: 1_000, body: "blob",
        };
        const msg = {
            type: kind, orderId: CEREMONY, wrappedKeyB64: "blob", senderAddress: seller.address, ts: 1_000,
            sig: await seller.signTypedData(handoffMessageTypedData(fields, DEPLOYMENT)),
        } as unknown as EcdhWrappedKeyMessage;
        expect(await verifyHandoffMessage(msg, buyerExpects)).toEqual({ accepted: false, refusal: "bad-signature" });
    });

    it("names the ceremony as the refusal for a ceremony that sorts before the expected one", async () => {
        const msg = { ...(await sellerOffer()), orderId: "0x00" };
        expect(await verifyHandoffMessage(msg, buyerExpects)).toEqual({ accepted: false, refusal: "wrong-ceremony" });
    });

    it("refuses a sender that is no string without throwing", async () => {
        for (const senderAddress of [undefined, 5, null, {}]) {
            const msg = { ...(await sellerOffer()), senderAddress } as unknown as EcdhPubkeyMessage;
            expect(await verifyHandoffMessage(msg, buyerExpects)).toEqual({ accepted: false, refusal: "wrong-sender" });
        }
    });

    it("refuses a time older than one already accepted", async () => {
        const msg = await sellerOffer();
        expect(await verifyHandoffMessage(msg, { ...buyerExpects, after: 5_000 })).toEqual({ accepted: false, refusal: "not-newer" });
    });

    it("accepts a time of zero", async () => {
        const msg = { ...(await sellerOffer({ ts: 0 })), ts: 0 };
        expect(await verifyHandoffMessage(msg, buyerExpects)).toEqual({ accepted: true });
    });
});

describe("handoff auth — a published sealing key", () => {
    const CHAIN = 31337;
    const key = generateOrderKeypair().publicKeyHex;
    const signed = () => signedSealingKey({
        member: seller.address, chainId: CHAIN, publicKeyHex: key, sign: (td) => seller.signTypedData(td),
    });
    const expects = { member: seller.address, chainId: CHAIN };
    const unbound = { status: "unbound", reason: "bad-signature" };

    it("takes the key its member signed", async () => {
        expect(await verifyPublishedSealingKey(await signed(), expects)).toEqual({ status: "present", publicKeyHex: key });
    });

    it("builds no typed data for a key that is not in the canonical spelling", () => {
        expect(() => sealingKeyTypedData({ member: seller.address, chainId: CHAIN, publicKeyHex: key.toUpperCase() }))
            .toThrow("The sealing key must be compressed, unprefixed lowercase hex: a point of secp256k1.");
    });

    it("reads a key under a scheme that sorts before this one as absent, whatever its signature", async () => {
        const field = { ...(await signed()), scheme: "a:scheme" };
        expect(await verifyPublishedSealingKey(field, expects)).toEqual({ status: "absent" });
    });

    it("reads a signature that is null as a bad signature, and a missing one as unsigned", async () => {
        const field = await signed();
        expect(await verifyPublishedSealingKey({ ...field, signature: null as unknown as string }, expects)).toEqual(unbound);
        expect(await verifyPublishedSealingKey({ scheme: field.scheme, publicKeyHex: key }, expects))
            .toEqual({ status: "unbound", reason: "unsigned" });
    });

    it("takes a signature in the 65-byte spelling alone", async () => {
        const field = await signed();
        const { r, s, yParity } = parseSignature(field.signature as Hex);
        // The same signature as an object, and in the 64-byte compact form.
        const asObject = { r, s, yParity } as unknown as string;
        const compact = `${r}${(BigInt(s) | (BigInt(yParity) << 255n)).toString(16).padStart(64, "0")}`;
        expect(await verifyPublishedSealingKey({ ...field, signature: asObject }, expects)).toEqual(unbound);
        expect(await verifyPublishedSealingKey({ ...field, signature: compact }, expects)).toEqual(unbound);
    });

    it("reads a 65-byte signature that is no signature as a bad one, without throwing", async () => {
        const field = { ...(await signed()), signature: `0x${"00".repeat(65)}` };
        expect(await verifyPublishedSealingKey(field, expects)).toEqual(unbound);
    });
});
