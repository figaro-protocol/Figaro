/**
 * What every offer channel over a socket does with an offer, whatever its
 * wire: it carries the offer to the seller and the counter-signed envelope
 * back, answers null for a decline and for a seller with no endpoint, and
 * throws when the seller refuses an offer changed after it was signed. Each
 * transport's own wire is in its own file.
 */
import { describe, expect, it } from "vitest";
import { A2aChannel, makeA2aOfferResponder } from "../src/agent/a2aChannel.js";
import type { OfferHandler } from "../src/agent/coordination.js";
import { HttpChannel, makeHttpOfferResponder } from "../src/agent/httpChannel.js";
import {
    SELLER, SEALED_ANSWER, SEALED_SEND, buildOffer, repriced, reworded, sellerHandler, startSellerServer, verifies,
} from "./offerHandshake.js";

describe.each([
    { name: "HttpChannel", Channel: HttpChannel, responder: makeHttpOfferResponder, refusal: /HTTP 422/ },
    { name: "A2aChannel", Channel: A2aChannel, responder: makeA2aOfferResponder, refusal: /rejected/ },
])("$name over a real socket", ({ Channel, responder, refusal }) => {
    /** A seller served by `handler`, and a buyer's channel that resolves to it. */
    async function open(handler: OfferHandler) {
        const { url, stop } = await startSellerServer(responder(handler, SEALED_ANSWER));
        return { channel: new Channel({ resolveEndpoint: async () => url, ...SEALED_SEND }), stop };
    }

    it("carries the offer to the seller and returns the envelope with both signatures over the same commitment", async () => {
        const { channel, stop } = await open(sellerHandler);
        try {
            const offer = await buildOffer();
            const signed = await channel.sendOffer(SELLER.address, offer);
            expect(signed?.sellerSig).toBeTruthy();
            // Both signatures recover over the struct that came back: the
            // envelope survived the wire in both directions.
            await verifies(signed!);
            expect(signed!.commitment.checkoutHash).toBe(offer.commitment.checkoutHash);
            // The wire leaves the buyer's signature as it was.
            expect(signed!.buyerSig).toBe(offer.buyerSig);
        } finally {
            await stop();
        }
    });

    it("returns null when the seller declines a clean offer", async () => {
        const { channel, stop } = await open(async () => null);
        try {
            expect(await channel.sendOffer(SELLER.address, await buildOffer())).toBeNull();
        } finally {
            await stop();
        }
    });

    it.each([
        ["its payment raised", repriced],
        ["a clause's data changed", reworded],
    ])("throws, and never reads as a decline, when the seller refuses an offer with %s after signing", async (_what, tamper) => {
        const { channel, stop } = await open(sellerHandler);
        try {
            await expect(channel.sendOffer(SELLER.address, tamper(await buildOffer()))).rejects.toThrow(refusal);
        } finally {
            await stop();
        }
    });

    it("returns null, and throws nothing, when the seller has no endpoint", async () => {
        const channel = new Channel({ resolveEndpoint: async () => null });
        expect(await channel.sendOffer(SELLER.address, await buildOffer())).toBeNull();
    });
});
