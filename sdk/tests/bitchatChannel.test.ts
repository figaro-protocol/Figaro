/**
 * Bitchat coordination transport — the CoordinationChannel over Bitchat's
 * binary packet format.
 *
 * Same discipline as the A2A and HTTP transport tests: the handshake is real
 * (the buyer builds and signs the offer, the seller's handler runs the
 * anti-tamper gate and counter-signs, both signatures verify as typed data).
 * The mesh is an in-memory transport pair with a small frame limit, so every
 * offer is fragmented and reassembled. The codec is checked against Bitchat's
 * own golden vectors (docs/wire-format-test-vectors.json in
 * https://github.com/permissionlesstech/bitchat), copied below.
 */
import { generateOrderKeypair } from "../src/handoff/index.js";
import { signedKeyFieldFor } from "./sealingKeyFixtures.js";
import { describe, it, expect } from "vitest";
import type { MemberProfileReader } from "../src/memberProfile.js";
import { privateKeyToAccount } from "viem/accounts";
import { bytesToHex, createWalletClient, hexToBytes, http, verifyTypedData, type Hex } from "viem";
import { buildBuyerOffer, counterSignOffer } from "../src/agent/originate.js";
import {
    BitchatChannel,
    BitchatFrameError,
    BitchatReassembler,
    BITCHAT_FRAGMENT_TYPE,
    decodeBitchatPacket,
    encodeBitchatPacket,
    fragmentBitchatPacket,
    serveBitchatOffers,
    type BitchatPacket,
    type BitchatPeerDirectory,
    type BitchatTransport,
} from "../src/agent/bitchatChannel.js";
import type { OfferHandler, CommitmentPayload } from "../src/agent/coordination.js";
import type { OfferResponderOptions } from "../src/agent/sealedOffer.js";
import { COMMITMENT_TYPES, buildDomain } from "../src/commitments.js";
import { keyOf, specSourceFromFixtures } from "./specFixtures.js";
import { hydrateAuthored, profileBinding } from "./hydrate.js";

const CHAIN_ID = 31337;
const CORE = "0x5FbDB2315678afecb367f032d93F642f64180aa3";
const CURRENCY = "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512";
const PAYMENT = 1000n;
const BUYER = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"); // anvil[0]
const SELLER = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"); // anvil[1]

/** Both wallets publish a sealing key in their member profiles: the offer
 *  goes sealed to the seller's key and the answer to the reply key the
 *  buyer signs. No offer and no answer ever goes unsealed. The exchange's
 *  refusals are tests/agentSealedOffer.test.ts. */
const SELLER_KEY = generateOrderKeypair();
const BUYER_KEY = generateOrderKeypair();
const PUBLISHED: MemberProfileReader = async (member) => {
    const key = member.toLowerCase() === SELLER.address.toLowerCase() ? SELLER_KEY.publicKeyHex
        : member.toLowerCase() === BUYER.address.toLowerCase() ? BUYER_KEY.publicKeyHex
        : null;
    return key ? { name: "Member", handoffSealingKey: await signedKeyFieldFor([BUYER, SELLER], member, key) } : null;
};
const DEPLOYMENT = { chainId: CHAIN_ID, contract: CORE as `0x${string}` };
const SEALED_SEND = {
    sealing: {
        readProfile: PUBLISHED,
        deployment: DEPLOYMENT,
        signReplyKey: (td: Parameters<typeof BUYER.signTypedData>[0]) => BUYER.signTypedData(td),
    },
};
const SEALED_ANSWER: OfferResponderOptions = {
    sealing: { address: SELLER.address, sealingPrivateKeyHex: SELLER_KEY.privateKeyHex, deployment: DEPLOYMENT },
    readProfile: PUBLISHED,
};
const STRANGER = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a"); // anvil[2]

const buyerW = createWalletClient({ account: BUYER, transport: http("http://127.0.0.1:0") });
const sellerW = createWalletClient({ account: SELLER, transport: http("http://127.0.0.1:0") });

const design = hydrateAuthored({
    agreements: [{
        id: "root",
        clauses: { [keyOf("figaro-commerce")]: { lineItems: [] } },
    }],
});

const SPECS = specSourceFromFixtures(["figaro-commerce"]);

async function buildOffer(): Promise<CommitmentPayload> {
    return buildBuyerOffer(buyerW, {
        assembly: design, buyer: BUYER.address, seller: SELLER.address,
        currency: CURRENCY, payment: PAYMENT, chainId: CHAIN_ID, core: CORE, salt: 1n, deadline: 0n,
        specs: SPECS,
    });
}

const sellerHandler: OfferHandler = (offer) => counterSignOffer(
    sellerW, offer, { chainId: CHAIN_ID, core: CORE, chainNow: 0n }, SPECS, () => true,
    { requireRootShape: true, currencyAllowlist: [CURRENCY], maxValue: 10_000n },
    design, profileBinding(design),
);

// ── The in-memory mesh ───────────────────────────────────────────────────────

const BUYER_PEER = "1122334455667788";
const SELLER_PEER = "99aabbccddeeff00";
const STRANGER_PEER = "0102030405060708";
const MESSAGE_TYPE = 0x7f;
const MAX_FRAME = 200;

interface MeshEnd extends BitchatTransport {
    /** Every frame this end sent, in order. */
    sent: Uint8Array[];
    /** Deliver a frame to this end as if the mesh carried it. */
    deliver(frame: Uint8Array): void;
}

/** Two transport ends joined in memory. A frame sent from one end reaches the
 *  other on a later tick; `tap` may rewrite or drop frames in flight. */
function meshPair(tap?: (frame: Uint8Array) => Uint8Array[]): { a: MeshEnd; b: MeshEnd } {
    const make = (): MeshEnd & { peer?: MeshEnd } => {
        const handlers = new Set<(frame: Uint8Array) => void>();
        const end: MeshEnd & { peer?: MeshEnd } = {
            maxFrameBytes: MAX_FRAME,
            sent: [],
            async send(_peerId, frame) {
                end.sent.push(frame);
                for (const f of tap ? tap(frame) : [frame]) setTimeout(() => end.peer!.deliver(f), 0);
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
    return { a, b };
}

const DIRECTORY: BitchatPeerDirectory = {
    peerOf: (address) => {
        if (address.toLowerCase() === SELLER.address.toLowerCase()) return SELLER_PEER;
        if (address.toLowerCase() === BUYER.address.toLowerCase()) return BUYER_PEER;
        return null;
    },
    addressOf: (peerId) => (peerId === SELLER_PEER ? SELLER.address : peerId === BUYER_PEER ? BUYER.address : null),
};

function startPair(handler: OfferHandler, tap?: (frame: Uint8Array) => Uint8Array[]) {
    const { a, b } = meshPair(tap);
    const refused: BitchatFrameError[] = [];
    const stop = serveBitchatOffers({
        transport: b, localPeerId: SELLER_PEER, messageType: MESSAGE_TYPE, peers: DIRECTORY, handler, ...SEALED_ANSWER,
        onRefused: (e) => refused.push(e),
    });
    const channel = new BitchatChannel({
        transport: a, localPeerId: BUYER_PEER, messageType: MESSAGE_TYPE, peers: DIRECTORY,
        replyTimeoutMs: 2_000, onRefused: (e) => refused.push(e), ...SEALED_SEND,
    });
    return { channel, buyerEnd: a, sellerEnd: b, refused, stop };
}

async function verifies(signed: CommitmentPayload): Promise<void> {
    const domain = buildDomain(CHAIN_ID, CORE);
    for (const [sig, signer] of [
        [signed.buyerSig!, BUYER.address],
        [signed.sellerSig!, SELLER.address],
    ] as const) {
        expect(await verifyTypedData({
            address: signer, domain, types: COMMITMENT_TYPES,
            primaryType: "Commitment", message: signed.commitment as never, signature: sig as Hex,
        })).toBe(true);
    }
}

// ── The codec against Bitchat's golden vectors ───────────────────────────────

describe("the Bitchat packet codec", () => {
    const TS = 1764460800000n;
    const SIG = hexToBytes(`0x${Array.from({ length: 64 }, (_, i) => i.toString(16).padStart(2, "0")).join("")}`);

    it("encodes and decodes Bitchat's v1 public-message vector", () => {
        const hex = "0102070000019ad20f280000000a112233445566778868656c6c6f206d657368";
        const packet: BitchatPacket = {
            version: 1, type: 2, ttl: 7, timestamp: TS, senderId: "1122334455667788",
            payload: hexToBytes("0x68656c6c6f206d657368"),
        };
        expect(bytesToHex(encodeBitchatPacket(packet)).slice(2)).toBe(hex);
        expect(decodeBitchatPacket(hexToBytes(`0x${hex}`))).toEqual(packet);
    });

    it("encodes Bitchat's v1 directed, signed vector", () => {
        const hex = "0111050000019ad20f2800030008112233445566778899aabbccddeeff00deadbeef01020304"
            + bytesToHex(SIG).slice(2);
        const packet: BitchatPacket = {
            version: 1, type: 0x11, ttl: 5, timestamp: TS, senderId: "1122334455667788",
            recipientId: "99aabbccddeeff00", payload: hexToBytes("0xdeadbeef01020304"), signature: SIG,
        };
        expect(bytesToHex(encodeBitchatPacket(packet)).slice(2)).toBe(hex);
        expect(decodeBitchatPacket(hexToBytes(`0x${hex}`))).toEqual(packet);
    });

    it("decodes Bitchat's v2 routed vector, route and all", () => {
        const hex = "0211030000019ad20f28001b00000008112233445566778899aabbccddeeff0002aa01020304050607bb01020304050607deadbeef01020304"
            + bytesToHex(SIG).slice(2);
        const packet = decodeBitchatPacket(hexToBytes(`0x${hex}`));
        expect(packet.version).toBe(2);
        expect(packet.route).toEqual(["aa01020304050607", "bb01020304050607"]);
        expect(bytesToHex(packet.payload)).toBe("0xdeadbeef01020304");
        expect(bytesToHex(encodeBitchatPacket(packet)).slice(2)).toBe(hex);
    });

    it("fragments Bitchat's fragmentation vector byte for byte, and reassembles it", () => {
        const inner = hexToBytes("0x0102050000019ad20f280000008011223344556677886b43fc37730dbd2bc289426b306a1059fe6f3fcfbf56cc201cc698a223103fc1a7683b420627a0e47bbf6367ab84830f3ea8769cc9f7e6b0327e775665ca3f0b7ffa9c5dbe2bd2d536dcdb9ea8190f69b6394261ed26d4bd30f4b37dcca5ae307fb5429a2f47343b0e59d65b3870036c0926dfff3997079771e260c59e7bdca6");
        const expected = [
            "010203040506070800000003020102050000019ad20f280000008011223344556677886b43fc37730dbd2bc289426b306a1059fe6f3fcfbf56cc201cc698a223103fc1a7683b420627a0e47bbf",
            "010203040506070800010003026367ab84830f3ea8769cc9f7e6b0327e775665ca3f0b7ffa9c5dbe2bd2d536dcdb9ea8190f69b6394261ed26d4bd30f4b37dcca5ae307fb5429a2f47343b0e59",
            "01020304050607080002000302d65b3870036c0926dfff3997079771e260c59e7bdca6",
        ];
        const original = decodeBitchatPacket(inner);
        const fragments = fragmentBitchatPacket(original, inner, {
            chunkSize: 64, fragmentId: hexToBytes("0x0102030405060708"),
        });
        expect(fragments.map((f) => bytesToHex(f.payload).slice(2))).toEqual(expected);
        expect(fragments.every((f) => f.type === BITCHAT_FRAGMENT_TYPE && f.ttl === 5)).toBe(true);
        const r = new BitchatReassembler({ maxPacketBytes: 1024 });
        expect(r.accept(fragments[2])).toBeNull();
        expect(r.accept(fragments[0])).toBeNull();
        expect(r.accept(fragments[1])).toEqual(original);
    });

    it("refuses a compressed packet and trailing bytes", () => {
        const hex = "0102070000019ad20f280000000a112233445566778868656c6c6f206d657368";
        const compressed = hexToBytes("0x0102070000019ad20f280004000a112233445566778868656c6c6f206d657368");
        expect(() => decodeBitchatPacket(compressed)).toThrow(/compressed/);
        expect(() => decodeBitchatPacket(hexToBytes(`0x${hex}00`))).toThrow(BitchatFrameError);
    });
});

// ── The handshake over the in-memory mesh ────────────────────────────────────

describe("BitchatChannel over an in-memory mesh", () => {
    it("carries a signed offer out and its counter-signature back, fragmented both ways; both signatures verify", async () => {
        const { channel, buyerEnd, sellerEnd, refused, stop } = startPair(sellerHandler);
        try {
            const offer = await buildOffer();
            const signed = await channel.sendOffer(SELLER.address, offer);
            expect(signed).not.toBeNull();
            expect(signed!.commitment.checkoutHash).toBe(offer.commitment.checkoutHash);
            await verifies(signed!);
            // The small frame limit split each direction into Bitchat fragments.
            for (const sent of [buyerEnd.sent, sellerEnd.sent]) {
                expect(sent.length).toBeGreaterThan(1);
                expect(sent.every((f) => f.length <= MAX_FRAME)).toBe(true);
                expect(sent.every((f) => decodeBitchatPacket(f).type === BITCHAT_FRAGMENT_TYPE)).toBe(true);
            }
            expect(refused).toEqual([]);
        } finally {
            stop();
        }
    });

    it("a policy decline comes back as null", async () => {
        const { channel, stop } = startPair(async () => null);
        try {
            expect(await channel.sendOffer(SELLER.address, await buildOffer())).toBeNull();
        } finally {
            stop();
        }
    });

    it("a tampered offer is rejected, never a silent decline — sendOffer throws", async () => {
        const { channel, stop } = startPair(sellerHandler);
        try {
            const offer = await buildOffer();
            const tampered: CommitmentPayload = {
                ...offer,
                commitment: { ...offer.commitment, payment: offer.commitment.payment + 1n },
            };
            await expect(channel.sendOffer(SELLER.address, tampered)).rejects.toThrow(/rejected/);
        } finally {
            stop();
        }
    });

    it("a seller the directory does not map is absence — null, nothing sent", async () => {
        const { channel, buyerEnd, stop } = startPair(sellerHandler);
        try {
            expect(await channel.sendOffer(STRANGER.address, await buildOffer())).toBeNull();
            expect(buyerEnd.sent).toEqual([]);
        } finally {
            stop();
        }
    });

    it("no reply in time is absence — null", async () => {
        const { buyerEnd, stop } = startPair(sellerHandler, () => []);
        try {
            const quick = new BitchatChannel({
                transport: buyerEnd,
                localPeerId: BUYER_PEER, messageType: MESSAGE_TYPE, peers: DIRECTORY, replyTimeoutMs: 50, ...SEALED_SEND,
            });
            expect(await quick.sendOffer(SELLER.address, await buildOffer())).toBeNull();
        } finally {
            stop();
        }
    });

    it("refuses a packet type Bitchat already assigns", () => {
        const { a } = meshPair();
        expect(() => new BitchatChannel({
            transport: a, localPeerId: BUYER_PEER, messageType: 0x11, peers: DIRECTORY,
        })).toThrow(/assigns/);
    });
});

// ── Refusals ─────────────────────────────────────────────────────────────────

/** Rewrite the first frame of an offer in flight and report what the seller refused. */
async function refusalsFor(tap: (frame: Uint8Array, n: number) => Uint8Array[]): Promise<BitchatFrameError[]> {
    let n = 0;
    const calls: number[] = [];
    const handler: OfferHandler = async (o) => { calls.push(1); return sellerHandler(o); };
    const { buyerEnd, refused, stop } = startPair(handler, (frame) => {
        // Only the buyer's frames (addressed to the seller) are tampered.
        if (decodeBitchatPacket(frame).recipientId !== SELLER_PEER) return [frame];
        return tap(frame, n++);
    });
    try {
        const quick = new BitchatChannel({
            transport: buyerEnd,
            localPeerId: BUYER_PEER, messageType: MESSAGE_TYPE, peers: DIRECTORY, replyTimeoutMs: 300, ...SEALED_SEND,
        });
        expect(await quick.sendOffer(SELLER.address, await buildOffer())).toBeNull();
        expect(calls).toEqual([]);
        return refused;
    } finally {
        stop();
    }
}

function withFragmentHeader(frame: Uint8Array, edit: (payload: DataView) => void): Uint8Array {
    const packet = decodeBitchatPacket(frame);
    const payload = packet.payload.slice();
    edit(new DataView(payload.buffer));
    return encodeBitchatPacket({ ...packet, payload });
}

describe("BitchatChannel refusals", () => {
    it("refuses a fragment whose index is not below its total", async () => {
        const refused = await refusalsFor((frame, n) => (n === 0
            ? [withFragmentHeader(frame, (v) => v.setUint16(8, v.getUint16(10)))]
            : [frame]));
        expect(refused.map((e) => e.reason)).toContain("fragmentOutOfRange");
    });

    it("refuses a duplicate fragment whose bytes differ, and ignores an identical one", async () => {
        const refused = await refusalsFor((frame, n) => {
            if (n !== 0) return [frame];
            const forged = withFragmentHeader(frame, (v) => v.setUint8(v.byteLength - 1, v.getUint8(v.byteLength - 1) ^ 0xff));
            return [frame, forged];
        });
        expect(refused.map((e) => e.reason)).toContain("duplicateFragment");

        const r = new BitchatReassembler({ maxPacketBytes: 1024 });
        const original = decodeBitchatPacket(encodeBitchatPacket({
            version: 1, type: 0x7f, ttl: 7, timestamp: 0n, senderId: BUYER_PEER, payload: new Uint8Array(40),
        }));
        const [f0, f1] = fragmentBitchatPacket(original, encodeBitchatPacket(original), {
            chunkSize: 40, fragmentId: new Uint8Array(8),
        });
        expect(r.accept(f0)).toBeNull();
        expect(r.accept(f0)).toBeNull();
        expect(r.accept(f1)).toEqual(original);
    });

    it("refuses a frame over the link's limit", async () => {
        const refused = await refusalsFor((frame, n) => (n === 0
            ? [encodeBitchatPacket({ ...decodeBitchatPacket(frame), payload: new Uint8Array(MAX_FRAME) })]
            : [frame]));
        expect(refused.map((e) => e.reason)).toContain("frameTooLarge");
    });

    it("refuses an assembly larger than the reassembly cap", () => {
        const r = new BitchatReassembler({ maxPacketBytes: 50 });
        const original: BitchatPacket = {
            version: 1, type: 0x7f, ttl: 7, timestamp: 0n, senderId: BUYER_PEER, payload: new Uint8Array(60),
        };
        const fragments = fragmentBitchatPacket(original, encodeBitchatPacket(original), {
            chunkSize: 30, fragmentId: new Uint8Array(8),
        });
        expect(r.accept(fragments[0])).toBeNull();
        expect(() => r.accept(fragments[1])).toThrow(expect.objectContaining({ reason: "oversized" }));
    });

    it("refuses a message from a peer the mapping does not know, and the handler never runs", async () => {
        const refused = await refusalsFor((frame) => [
            encodeBitchatPacket({ ...decodeBitchatPacket(frame), senderId: STRANGER_PEER }),
        ]);
        expect(refused.length).toBeGreaterThan(0);
        expect(refused.every((e) => e.reason === "unknownPeer")).toBe(true);
    });
});
