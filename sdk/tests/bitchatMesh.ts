/**
 * A Bitchat mesh of two peers in memory: the buyer's end and the seller's,
 * joined so a frame sent from one reaches the other on a later tick. The mesh
 * keeps every frame it carried, as a relay on the path would hold them.
 */
import {
    BitchatChannel, serveBitchatOffers,
    type BitchatChannelOptions, type BitchatPeerDirectory, type BitchatTransport,
} from "../src/agent/bitchatChannel.js";
import type { OfferHandler } from "../src/agent/coordination.js";
import { BUYER, SEALED_ANSWER, SEALED_SEND, SELLER } from "./offerHandshake.js";

export const BUYER_PEER = "1122334455667788";
export const SELLER_PEER = "99aabbccddeeff00";
/** The packet type both ends exchange offers under: one Bitchat assigns nothing to. */
export const MESSAGE_TYPE = 0x7f;

/** The directory both ends hold: each wallet's peer id, and no other's. */
export const PEERS: BitchatPeerDirectory = {
    peerOf: (address) => {
        if (address.toLowerCase() === SELLER.address.toLowerCase()) return SELLER_PEER;
        if (address.toLowerCase() === BUYER.address.toLowerCase()) return BUYER_PEER;
        return null;
    },
    addressOf: (peerId) => (peerId === SELLER_PEER ? SELLER.address : peerId === BUYER_PEER ? BUYER.address : null),
};

export interface MeshEnd extends BitchatTransport {
    /** Every frame this end sent, in order. */
    sent: Uint8Array[];
    /** Deliver a frame to this end as if the mesh carried it. */
    deliver(frame: Uint8Array): void;
}

/** Two transport ends joined in memory, each with the frame limit given.
 *  `tap` may rewrite or drop a frame in flight. `frames` holds every frame
 *  either end sent, in the order sent. */
export function meshPair(options: { maxFrameBytes: number; tap?: (frame: Uint8Array) => Uint8Array[] }): { a: MeshEnd; b: MeshEnd; frames: Uint8Array[] } {
    const frames: Uint8Array[] = [];
    const make = (): MeshEnd & { peer?: MeshEnd } => {
        const handlers = new Set<(frame: Uint8Array) => void>();
        const end: MeshEnd & { peer?: MeshEnd } = {
            maxFrameBytes: options.maxFrameBytes,
            sent: [],
            async send(_peerId, frame) {
                end.sent.push(frame);
                frames.push(frame);
                for (const f of options.tap ? options.tap(frame) : [frame]) setTimeout(() => end.peer!.deliver(f), 0);
            },
            onFrame(handler) {
                handlers.add(handler);
                return () => handlers.delete(handler);
            },
            deliver(frame) {
                for (const h of [...handlers]) h(frame);
            },
        };
        return end;
    };
    const a = make();
    const b = make();
    a.peer = b;
    b.peer = a;
    return { a, b, frames };
}

/** The buyer's channel on `end`, sealing as the handshake does; `options` replace what they name. */
export const buyerChannelOn = (end: BitchatTransport, options: Partial<BitchatChannelOptions> = {}) =>
    new BitchatChannel({ transport: end, localPeerId: BUYER_PEER, messageType: MESSAGE_TYPE, peers: PEERS, ...SEALED_SEND, ...options });

/** The seller serving on `end`, answering as the handshake does; `options`
 *  replace what they name. Returns its stop. */
export const serveSellerOn = (end: BitchatTransport, handler: OfferHandler, options: Partial<Parameters<typeof serveBitchatOffers>[0]> = {}) =>
    serveBitchatOffers({ transport: end, localPeerId: SELLER_PEER, messageType: MESSAGE_TYPE, peers: PEERS, handler, ...SEALED_ANSWER, ...options });
