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
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import { bytesToHex, hexToBytes } from "viem";
import {
    BitchatFrameError,
    BitchatReassembler,
    BITCHAT_FRAGMENT_TYPE,
    decodeBitchatPacket,
    encodeBitchatPacket,
    fragmentBitchatPacket,
    serveBitchatOffers,
    MAX_BITCHAT_OFFER_PACKET_BYTES,
    type BitchatPacket,
    type BitchatPeerDirectory,
} from "../src/agent/bitchatChannel.js";
import type { CommitmentPayload, OfferHandler } from "../src/agent/coordination.js";
import { MAX_OFFER_WIRE_BYTES } from "../src/agent/sealedOffer.js";
import { ANVIL_KEYS } from "../../test/fixtures/anvilAccounts.js";
import { BUYER_PEER, MESSAGE_TYPE, PEERS, SELLER_PEER, buyerChannelOn, meshPair, serveSellerOn, type MeshEnd } from "./bitchatMesh.js";
import { SELLER, buildOffer, sellerHandler, repriced, verifies } from "./offerHandshake.js";

const STRANGER = privateKeyToAccount(ANVIL_KEYS[2]);

// ── The in-memory mesh ───────────────────────────────────────────────────────

const STRANGER_PEER = "0102030405060708";
const MAX_FRAME = 200;

function startPair(handler: OfferHandler, tap?: (frame: Uint8Array) => Uint8Array[]) {
    const { a, b } = meshPair({ maxFrameBytes: MAX_FRAME, tap });
    const refused: BitchatFrameError[] = [];
    const onRefused = (e: BitchatFrameError) => { refused.push(e); };
    const stop = serveSellerOn(b, handler, { onRefused });
    const channel = buyerChannelOn(a, { replyTimeoutMs: 2_000, onRefused });
    return { channel, buyerEnd: a, sellerEnd: b, refused, stop };
}

// ── The codec against Bitchat's golden vectors ───────────────────────────────

describe("the Bitchat packet codec", () => {
    const TS = 1764460800000n;
    const SIG = hexToBytes(`0x${Array.from({ length: 64 }, (_, i) => i.toString(16).padStart(2, "0")).join("")}`);

    /** The v1 public-message vector. */
    const hex = "0102070000019ad20f280000000a112233445566778868656c6c6f206d657368";

    it("encodes and decodes Bitchat's v1 public-message vector", () => {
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

    it("a policy decline comes back as null by the seller's word, not by the end of the wait", async () => {
        vi.useFakeTimers({ toFake: FAKED });
        const { buyerEnd, stop } = startPair(async () => null);
        try {
            const channel = buyerOn(buyerEnd);
            expect(await ended(channel.sendOffer(SELLER.address, await buildOffer()))).toEqual({ value: null });
        } finally {
            stop();
            vi.useRealTimers();
        }
    });

    it("a tampered offer is rejected, never a silent decline — sendOffer throws", async () => {
        const { channel, stop } = startPair(sellerHandler);
        try {
            await expect(channel.sendOffer(SELLER.address, repriced(await buildOffer()))).rejects.toThrow(/rejected/);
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
            expect(await buyerChannelOn(buyerEnd, { replyTimeoutMs: 50 }).sendOffer(SELLER.address, await buildOffer())).toBeNull();
        } finally {
            stop();
        }
    });

    it("refuses a packet type Bitchat already assigns", () => {
        const { a } = meshPair({ maxFrameBytes: MAX_FRAME });
        expect(() => buyerChannelOn(a, { messageType: 0x11 })).toThrow(/assigns/);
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
        expect(await buyerChannelOn(buyerEnd, { replyTimeoutMs: 300 }).sendOffer(SELLER.address, await buildOffer())).toBeNull();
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
            version: 1, type: MESSAGE_TYPE, ttl: 7, timestamp: 0n, senderId: BUYER_PEER, payload: new Uint8Array(40),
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
            version: 1, type: MESSAGE_TYPE, ttl: 7, timestamp: 0n, senderId: BUYER_PEER, payload: new Uint8Array(60),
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

// ── A link and a clock the test drives ───────────────────────────────────────

/** How long a wait for the sealing's own work may take before it is a failure. */
const WAIT = { timeout: 4_000 };

/** The clock stands still until the test moves it; the sealing's own work
 *  still runs on the real event loop. */
const FAKED: ("setTimeout" | "clearTimeout" | "Date")[] = ["setTimeout", "clearTimeout", "Date"];
const LOW_PEER = STRANGER_PEER;
const HIGH_PEER = "fedcba9876543210";
/** A directory that also knows two other peers, one on each side of the seller's ID. */
const CROWD: BitchatPeerDirectory = {
    peerOf: PEERS.peerOf,
    addressOf: (peerId) => (peerId === LOW_PEER || peerId === HIGH_PEER ? STRANGER.address : PEERS.addressOf(peerId)),
};
const [OFFER, SIGNED, DECLINED, REJECTED] = [1, 2, 3, 4];

/** A buyer's channel on `end`, with the default wait of a minute. */
const buyerOn = (end: MeshEnd, peers: BitchatPeerDirectory = CROWD) => buyerChannelOn(end, { peers });

/** A seller serving on `end`; returns what it refused. */
function sellerOn(end: MeshEnd, handler: OfferHandler = sellerHandler, peers: BitchatPeerDirectory = PEERS) {
    const refused: BitchatFrameError[] = [];
    serveSellerOn(end, handler, { peers, onRefused: (e) => refused.push(e) });
    return refused;
}

/** How `sent` ends. It moves the clock a few seconds at most, far short of the
 *  reply wait, so a reply that is lost fails here. */
async function ended(sent: Promise<unknown>): Promise<{ value: unknown } | { error: string }> {
    let end: { value: unknown } | { error: string } | undefined;
    void sent.then(
        (value) => { end = { value }; },
        (e: Error) => { end = { error: e.message }; },
    );
    await vi.waitFor(() => { if (!end) throw new Error("the offer has not ended"); }, WAIT);
    return end!;
}

/** Deliver every frame on its way, and let what it starts run out. */
async function drain(): Promise<void> {
    for (let i = 0; i < 10; i++) {
        await vi.advanceTimersByTimeAsync(0);
        await new Promise((resolve) => setImmediate(resolve));
    }
}

/** The whole packets an end sent, its fragments put back together. */
function wholePackets(end: MeshEnd): BitchatPacket[] {
    const r = new BitchatReassembler({ maxPacketBytes: MAX_BITCHAT_OFFER_PACKET_BYTES });
    return end.sent.map((f) => r.accept(decodeBitchatPacket(f))).filter((p): p is BitchatPacket => p !== null);
}

/** The request IDs of the offers a buyer's end has sent, once there are `count`. */
async function asked(end: MeshEnd, count: number): Promise<Uint8Array[]> {
    await vi.waitFor(() => { if (wholePackets(end).length < count) throw new Error("not all offers are sent"); }, WAIT);
    return wholePackets(end).map((p) => p.payload.slice(1, 9));
}

interface Wire {
    from: string;
    kind?: number;
    requestId?: Uint8Array;
    text?: string;
    to?: string;
    type?: number;
}

/** One message of the channel's, as a packet. */
function message({ from, kind = OFFER, requestId = new Uint8Array(8), text = "", to = SELLER_PEER, type = MESSAGE_TYPE }: Wire): BitchatPacket {
    const payload = new Uint8Array([kind, ...requestId, ...new TextEncoder().encode(text)]);
    return { version: 1, type, ttl: 7, timestamp: 0n, senderId: from, recipientId: to, payload };
}

/** `packet` cut into fragments that `from` sends, each with `chunkSize` bytes of it. */
function piecesOf(packet: BitchatPacket, chunkSize: number, from = packet.senderId, id = 0): BitchatPacket[] {
    return fragmentBitchatPacket({ ...packet, senderId: from }, encodeBitchatPacket(packet), {
        chunkSize, fragmentId: new Uint8Array(8).fill(id),
    });
}

/** A packet of 40 payload bytes and the three fragments that carry it. */
function threePieces(id = 0) {
    const whole: BitchatPacket = {
        version: 1, type: MESSAGE_TYPE, ttl: 7, timestamp: 0n, senderId: BUYER_PEER,
        payload: Uint8Array.from({ length: 40 }, (_, i) => i + 1),
    };
    return { whole, pieces: piecesOf(whole, 21, BUYER_PEER, id) };
}

/** `fragment` with its payload rewritten. */
const altered = (fragment: BitchatPacket, edit: (payload: DataView) => void): BitchatPacket =>
    decodeBitchatPacket(withFragmentHeader(encodeBitchatPacket(fragment), edit));

const refusalOf = (reason: string) => expect.objectContaining({ reason });

let uncaught: unknown[] = [];
const noteUncaught = (reason: unknown) => { uncaught.push(reason); };

/** Fake timers, and a note of every rejection nothing handles. */
function drivenClock() {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: FAKED });
        uncaught = [];
        process.on("unhandledRejection", noteUncaught);
    });
    afterEach(() => {
        process.off("unhandledRejection", noteUncaught);
        vi.useRealTimers();
    });
}

// ── Who may answer ───────────────────────────────────────────────────────────

describe("only the seller asked answers an offer", () => {
    drivenClock();

    const decline = (from: string, requestId: Uint8Array) =>
        message({ from, kind: DECLINED, requestId, to: BUYER_PEER });

    it.each([
        { who: "a peer whose ID sorts below the seller's, sent whole", frames: (id: Uint8Array) => [decline(LOW_PEER, id)] },
        { who: "a peer whose ID sorts above the seller's, sent whole", frames: (id: Uint8Array) => [decline(HIGH_PEER, id)] },
        { who: "a lower peer's fragments naming the seller inside", frames: (id: Uint8Array) => piecesOf(decline(SELLER_PEER, id), 30, LOW_PEER) },
        { who: "a higher peer's fragments naming the seller inside", frames: (id: Uint8Array) => piecesOf(decline(SELLER_PEER, id), 30, HIGH_PEER) },
    ])("a decline from $who does not end the offer", async ({ frames }) => {
        const { a } = meshPair({ maxFrameBytes: MAX_FRAME });
        const sent = buyerOn(a).sendOffer(SELLER.address, await buildOffer());
        const [requestId] = await asked(a, 1);
        for (const packet of frames(requestId)) a.deliver(encodeBitchatPacket(packet));
        await drain();
        a.deliver(encodeBitchatPacket(message({ from: SELLER_PEER, kind: REJECTED, requestId, text: "the seller's word", to: BUYER_PEER })));
        expect(await ended(sent)).toEqual({ error: expect.stringContaining("the seller's word") });
    });

    it.each([
        { what: "an answer under a request ID nothing waits for", kind: DECLINED, wrongId: true },
        { what: "an offer under the buyer's own request ID", kind: OFFER, wrongId: false },
    ])("$what is dropped, and the offer waits on", async ({ kind, wrongId }) => {
        const { a } = meshPair({ maxFrameBytes: MAX_FRAME });
        const sent = buyerOn(a).sendOffer(SELLER.address, await buildOffer());
        const [requestId] = await asked(a, 1);
        const stray = wrongId ? requestId.map((b) => b ^ 0xff) : requestId;
        a.deliver(encodeBitchatPacket(message({ from: SELLER_PEER, kind, requestId: stray, to: BUYER_PEER })));
        await drain();
        a.deliver(encodeBitchatPacket(message({ from: SELLER_PEER, kind: REJECTED, requestId, text: "the seller's word", to: BUYER_PEER })));
        expect(await ended(sent)).toEqual({ error: expect.stringContaining("the seller's word") });
        expect(uncaught).toEqual([]);
    });

    it("two offers waiting on one channel both get their answer", async () => {
        const { a } = meshPair({ maxFrameBytes: MAX_FRAME });
        const channel = buyerOn(a);
        const offer = await buildOffer();
        const first = channel.sendOffer(SELLER.address, offer);
        const [firstId] = await asked(a, 1);
        const second = channel.sendOffer(SELLER.address, offer);
        const [, secondId] = await asked(a, 2);
        const refuse = (requestId: Uint8Array, text: string) =>
            a.deliver(encodeBitchatPacket(message({ from: SELLER_PEER, kind: REJECTED, requestId, text, to: BUYER_PEER })));
        refuse(firstId, "no to the first");
        expect(await ended(first)).toEqual({ error: expect.stringContaining("no to the first") });
        refuse(secondId, "no to the second");
        expect(await ended(second)).toEqual({ error: expect.stringContaining("no to the second") });
    });
});

// ── A directory that answers later ───────────────────────────────────────────

describe("a peer directory that answers with a promise", () => {
    drivenClock();

    const LATER: BitchatPeerDirectory = {
        peerOf: async (address) => PEERS.peerOf(address),
        addressOf: async (peerId) => PEERS.addressOf(peerId),
    };

    it("serves the whole handshake", async () => {
        const { a, b } = meshPair({ maxFrameBytes: MAX_FRAME });
        sellerOn(b, sellerHandler, LATER);
        const end = await ended(buyerOn(a, LATER).sendOffer(SELLER.address, await buildOffer()));
        expect(end).toEqual({ value: expect.objectContaining({ sellerSig: expect.any(String) }) });
        await verifies((end as { value: CommitmentPayload }).value);
    });

    it("keeps an offer from a peer it does not know away from the handler", async () => {
        const handler = vi.fn(sellerHandler);
        const { a, b } = meshPair({ maxFrameBytes: 100_000 });
        const refused = sellerOn(b, handler, { ...LATER, addressOf: async () => null });
        void buyerOn(a).sendOffer(SELLER.address, await buildOffer());
        await vi.waitFor(() => { if (!refused.length && !b.sent.length) throw new Error("the offer is not handled"); }, WAIT);
        expect(refused.map((e) => e.reason)).toEqual(["unknownPeer"]);
        expect(handler).not.toHaveBeenCalled();
        expect(b.sent).toEqual([]);
    });
});

// ── A link that fails ────────────────────────────────────────────────────────

describe("a link whose send rejects", () => {
    drivenClock();

    const down = () => vi.fn(async (_peerId: string, _frame: Uint8Array) => { throw new Error("link down"); });

    it.each([
        { form: "whole", maxFrameBytes: 100_000 },
        { form: "as fragments", maxFrameBytes: MAX_FRAME },
    ])("fails the buyer's own call, the offer sent $form", async ({ maxFrameBytes }) => {
        const { a } = meshPair({ maxFrameBytes });
        const send = down();
        a.send = send;
        expect(await ended(buyerOn(a).sendOffer(SELLER.address, await buildOffer()))).toEqual({ error: "link down" });
        await drain();
        expect(send).toHaveBeenCalledTimes(1);
        expect(uncaught).toEqual([]);
    });

    it.each<{ reply: string; handler: OfferHandler; prepare: (o: CommitmentPayload) => CommitmentPayload }>([
        { reply: "a counter-signature", handler: sellerHandler, prepare: (o) => o },
        { reply: "a decline", handler: async () => null, prepare: (o) => o },
        { reply: "a refusal", handler: sellerHandler, prepare: repriced },
    ])("is reported to the seller, not left uncaught, when $reply cannot go", async ({ handler, prepare }) => {
        const { a, b } = meshPair({ maxFrameBytes: MAX_FRAME });
        const refused = sellerOn(b, handler);
        b.send = down();
        void buyerOn(a).sendOffer(SELLER.address, prepare(await buildOffer()));
        await vi.waitFor(() => { if (!refused.length && !uncaught.length) throw new Error("no reply was tried"); }, WAIT);
        await drain();
        expect(uncaught).toEqual([]);
        expect(refused.map((e) => e.message)).toEqual([expect.stringContaining("reply not sent: link down")]);
    });
});

// ── Good messages at the size bounds ─────────────────────────────────────────

describe("a good message of any size the codec takes", () => {
    drivenClock();

    it("carries an offer of more than 65,535 bytes to the handler and the answer back", async () => {
        const padding = "p".repeat(70_000);
        const offer = await buildOffer();
        const large: CommitmentPayload = {
            ...offer,
            agreement: {
                ...offer.agreement,
                clauses: offer.agreement.clauses.map((c) => ({ ...c, data: { ...c.data, padding } })),
            },
        };
        const seen: CommitmentPayload[] = [];
        const { a, b } = meshPair({ maxFrameBytes: 4096 });
        const refused = sellerOn(b, async (o) => { seen.push(o); return null; });
        expect(await ended(buyerOn(a).sendOffer(SELLER.address, large))).toEqual({ value: null });
        expect(seen.map((o) => o.agreement.clauses[0].data?.padding)).toEqual([padding]);
        expect(refused).toEqual([]);
        expect(wholePackets(a)[0].version).toBe(2);
    });

    it.each([
        { bytes: 65_535, version: 1 as const },
        { bytes: 65_536, version: 2 as const },
    ])("round-trips a payload of $bytes bytes in version $version", ({ bytes, version }) => {
        const packet: BitchatPacket = { ...message({ from: BUYER_PEER }), version, payload: new Uint8Array(bytes).fill(7) };
        expect(decodeBitchatPacket(encodeBitchatPacket(packet))).toEqual(packet);
    });

    it("fills each frame of a 200-byte link with 157 bytes of the packet", async () => {
        const { a } = meshPair({ maxFrameBytes: MAX_FRAME });
        void buyerOn(a).sendOffer(SELLER.address, await buildOffer());
        await asked(a, 1);
        const length = encodeBitchatPacket(wholePackets(a)[0]).length;
        expect(a.sent.length).toBe(Math.ceil(length / 157));
        expect(a.sent.slice(0, -1).map((f) => f.length)).toEqual(a.sent.slice(0, -1).map(() => MAX_FRAME));
    });

    it("reassembles a packet whose last fragment carries one byte", () => {
        const packet = message({ from: BUYER_PEER, text: "one over" });
        const pieces = piecesOf(packet, encodeBitchatPacket(packet).length - 1);
        const r = new BitchatReassembler({ maxPacketBytes: 1024 });
        expect(pieces.map((f) => r.accept(f))).toEqual([null, packet]);
    });

    it("keeps apart two messages of one sender whose fragments are mixed", () => {
        const one = threePieces(1);
        const two = threePieces(2);
        const r = new BitchatReassembler({ maxPacketBytes: 1024 });
        const mixed = one.pieces.flatMap((f, i) => [f, two.pieces[i]]);
        expect(mixed.map((f) => r.accept(f))).toEqual([null, null, null, null, one.whole, two.whole]);
    });
});

// ── Messages that are not for this end ───────────────────────────────────────

describe("a seller's end and messages that are not for it", () => {
    drivenClock();

    /** A seller fed one frame: what it refused and what it sent. */
    async function fed(packet: BitchatPacket, b = meshPair({ maxFrameBytes: MAX_FRAME }).b) {
        const refused = sellerOn(b);
        b.deliver(encodeBitchatPacket(packet));
        await drain();
        return { reasons: refused.map((e) => e.reason), sent: b.sent.length };
    }

    it.each([
        { what: "addressed to a lower peer ID", packet: message({ from: BUYER_PEER, to: LOW_PEER }), reasons: ["notForUs"] },
        { what: "addressed to a higher peer ID", packet: message({ from: BUYER_PEER, to: HIGH_PEER }), reasons: ["notForUs"] },
        { what: "addressed to everyone", packet: { ...message({ from: BUYER_PEER }), recipientId: undefined }, reasons: ["notForUs"] },
        { what: "of the type below the agreed one", packet: message({ from: BUYER_PEER, type: MESSAGE_TYPE - 1 }), reasons: [] },
        { what: "of the type above the agreed one", packet: message({ from: BUYER_PEER, type: MESSAGE_TYPE + 1 }), reasons: [] },
        { what: "of kind 0", packet: message({ from: BUYER_PEER, kind: 0 }), reasons: ["unknownKind"] },
        { what: "of kind 5", packet: message({ from: BUYER_PEER, kind: 5 }), reasons: ["unknownKind"] },
        { what: "with no payload", packet: { ...message({ from: BUYER_PEER }), payload: new Uint8Array(0) }, reasons: ["malformed"] },
        { what: "with a 1-byte payload", packet: { ...message({ from: BUYER_PEER }), payload: Uint8Array.of(1) }, reasons: ["malformed"] },
        { what: "with an 8-byte payload", packet: { ...message({ from: BUYER_PEER }), payload: new Uint8Array(8).fill(1) }, reasons: ["malformed"] },
        { what: "that is an answer", packet: message({ from: BUYER_PEER, kind: SIGNED }), reasons: [] },
    ])("sends nothing for a message $what", async ({ packet, reasons }) => {
        expect(await fed(packet)).toEqual({ reasons, sent: 0 });
    });

    it("answers an offer of the shortest payload, a kind and a request ID", async () => {
        expect(await fed(message({ from: BUYER_PEER }))).toEqual({ reasons: [], sent: 1 });
    });

    it.each([
        { fits: "one byte too few for it", maxFrameBytes: 62, types: Array(4).fill(BITCHAT_FRAGMENT_TYPE) },
        { fits: "exactly its size", maxFrameBytes: 63, types: [MESSAGE_TYPE] },
        { fits: "one byte more than it", maxFrameBytes: 64, types: [MESSAGE_TYPE] },
    ])("sends a refusal of 63 bytes over a link of $fits in $types.length version 1 frames", async ({ maxFrameBytes, types }) => {
        const { b } = meshPair({ maxFrameBytes });
        await fed(message({ from: BUYER_PEER }), b);
        const sent = b.sent.map(decodeBitchatPacket);
        expect(sent.map((p) => p.type)).toEqual(types);
        expect(wholePackets(b).map((p) => p.version)).toEqual([1]);
    });

    it("a directory that throws is told as a refusal with a reason, and the frame is dropped", async () => {
        const { b } = meshPair({ maxFrameBytes: MAX_FRAME });
        const refused = sellerOn(b, sellerHandler, { ...PEERS, addressOf: () => { throw new Error("directory down"); } });
        b.deliver(encodeBitchatPacket(message({ from: BUYER_PEER })));
        await drain();
        expect(refused).toEqual([refusalOf("malformed")]);
        expect(refused[0].message).toContain("directory down");
    });

    it("two selling ends answer one offer once, and do not answer each other's answer", async () => {
        let carried = 0;
        const { a, b, frames } = meshPair({ maxFrameBytes: MAX_FRAME, tap: (f) => (carried++ < 6 ? [f] : []) });
        serveBitchatOffers({
            transport: a, localPeerId: BUYER_PEER, messageType: MESSAGE_TYPE, peers: PEERS, handler: async () => null,
        });
        sellerOn(b);
        b.deliver(encodeBitchatPacket(message({ from: BUYER_PEER })));
        await drain();
        expect(frames.length).toBe(1);
    });
});

// ── The limits on what is held ───────────────────────────────────────────────

describe("what a reassembler holds", () => {
    it("is as large as a sealed order message in a version 2 packet with every field", () => {
        // 16 of header, two peer IDs, a kind, a request ID and a signature.
        expect(MAX_BITCHAT_OFFER_PACKET_BYTES).toBe(MAX_OFFER_WIRE_BYTES + 16 + 16 + 1 + 8 + 64);
    });

    it.each([
        { begun: 16, oldestFinishes: true },
        { begun: 17, oldestFinishes: false },
    ])("with $begun assemblies begun, the first can finish: $oldestFinishes", ({ begun, oldestFinishes }) => {
        const r = new BitchatReassembler({ maxPacketBytes: 1024 });
        const all = Array.from({ length: begun }, (_, id) => threePieces(id));
        for (const { pieces } of all) r.accept(pieces[0]);
        const finish = ({ pieces }: (typeof all)[number]) => [r.accept(pieces[1]), r.accept(pieces[2])][1];
        expect(finish(all[1])).toEqual(all[1].whole);
        expect(finish(all[0])).toEqual(oldestFinishes ? all[0].whole : null);
    });

    it("an assembly of exactly the cap is taken, and one byte more is refused", () => {
        const { whole, pieces } = threePieces();
        const cap = encodeBitchatPacket(whole).length;
        const exact = new BitchatReassembler({ maxPacketBytes: cap });
        expect(pieces.map((f) => exact.accept(f))).toEqual([null, null, whole]);
        const short = new BitchatReassembler({ maxPacketBytes: cap - 1 });
        expect(() => pieces.map((f) => short.accept(f))).toThrow(refusalOf("oversized"));
    });

    it("takes a fragment total of 10,000 and refuses 10,001", () => {
        const [first] = threePieces().pieces;
        const totalling = (total: number) =>
            new BitchatReassembler({ maxPacketBytes: 1024 }).accept(altered(first, (v) => v.setUint16(10, total)));
        expect(totalling(10_000)).toBeNull();
        expect(() => totalling(10_001)).toThrow(refusalOf("fragmentOutOfRange"));
    });
});

// ── Fragments that do not fit ────────────────────────────────────────────────

describe("a fragment that does not fit", () => {
    const fresh = () => new BitchatReassembler({ maxPacketBytes: 1024 });

    it("a whole packet of a type below the fragment's passes as it is", () => {
        const packet = message({ from: BUYER_PEER, type: 0x06 });
        expect(fresh().accept(packet)).toBe(packet);
    });

    it.each([{ bytes: 5 }, { bytes: 13 }])("is refused as malformed with a payload of $bytes bytes", ({ bytes }) => {
        const [first] = threePieces().pieces;
        expect(() => fresh().accept({ ...first, payload: first.payload.slice(0, bytes) })).toThrow(refusalOf("malformed"));
    });

    it("is refused with an index far above its total", () => {
        const { pieces } = threePieces();
        const r = fresh();
        r.accept(pieces[0]);
        r.accept(pieces[1]);
        expect(() => r.accept(altered(pieces[2], (v) => v.setUint16(8, 99)))).toThrow(refusalOf("fragmentOutOfRange"));
    });

    it.each([
        { differs: "a lower total", edit: (v: DataView) => v.setUint16(10, 2) },
        { differs: "a higher total", edit: (v: DataView) => v.setUint16(10, 4) },
        { differs: "a lower type", edit: (v: DataView) => v.setUint8(12, MESSAGE_TYPE - 1) },
        { differs: "a higher type", edit: (v: DataView) => v.setUint8(12, MESSAGE_TYPE + 1) },
    ])("is refused with $differs than its assembly's", ({ edit }) => {
        const { pieces } = threePieces();
        const r = fresh();
        r.accept(pieces[0]);
        expect(() => r.accept(altered(pieces[1], edit))).toThrow(refusalOf("fragmentMismatch"));
    });

    it.each([
        { copy: "with one byte lower", change: (p: Uint8Array) => p.map((b, i) => (i === p.length - 1 ? b - 1 : b)) },
        { copy: "that is longer and starts the same", change: (p: Uint8Array) => Uint8Array.of(...p, 0) },
    ])("is refused as a second copy $copy", ({ change }) => {
        const [first] = threePieces().pieces;
        const r = fresh();
        r.accept(first);
        expect(() => r.accept({ ...first, payload: change(first.payload) })).toThrow(refusalOf("duplicateFragment"));
    });

    it("does not linger: the same fragments sent again give the packet again", () => {
        const { whole, pieces } = threePieces();
        const r = fresh();
        expect([...pieces, ...pieces].map((f) => r.accept(f))).toEqual([null, null, whole, null, null, whole]);
    });

    it.each([{ named: 0x03 }, { named: 0xf0 }])("is refused when it names type $named for a packet of another", ({ named }) => {
        const pieces = threePieces().pieces.map((f) => altered(f, (v) => v.setUint8(12, named)));
        const r = fresh();
        expect(() => pieces.map((f) => r.accept(f))).toThrow(refusalOf("fragmentMismatch"));
    });

    it("is refused when the packet it completes is itself a fragment", () => {
        const [inner] = threePieces().pieces;
        const r = fresh();
        expect(() => piecesOf(inner, 30).map((f) => r.accept(f))).toThrow(refusalOf("malformed"));
    });
});

// ── What other traffic, a slow link and a failing hook may not do ────────────

describe("a message the channel does not lose, and a setting it refuses", () => {
    drivenClock();

    it.each([0, -1, Number.NaN])("a reassembler that would hold %s assemblies is refused", (maxAssemblies) => {
        expect(() => new BitchatReassembler({ maxPacketBytes: 1024, maxAssemblies })).toThrow("at least one assembly");
    });

    it("the reply is sent when the seller's onAnswer throws, and the error is told", async () => {
        const { a, b } = meshPair({ maxFrameBytes: MAX_FRAME });
        const refused: string[] = [];
        serveSellerOn(b, sellerHandler, {
            onRefused: (e) => refused.push(e.message), onAnswer: () => { throw new Error("the seller's log is full"); },
        });
        expect(await ended(buyerOn(a).sendOffer(SELLER.address, await buildOffer()))).toEqual({ value: expect.objectContaining({ sellerSig: expect.any(String) }) });
        expect(refused).toEqual([expect.stringContaining("the seller's log is full")]);
    });

    it("the wait for a reply starts once the offer is sent, however slow the link", async () => {
        const { a, b } = meshPair({ maxFrameBytes: MAX_FRAME });
        sellerOn(b);
        let reached = false;
        let release = () => {};
        const held = new Promise<void>((resolve) => { release = resolve; });
        const slow: MeshEnd = { ...a, send: async (peerId, frame) => { reached = true; await held; return a.send(peerId, frame); } };
        const sent = buyerOn(slow).sendOffer(SELLER.address, await buildOffer());
        await vi.waitFor(() => { if (!reached) throw new Error("nothing is sent yet"); }, WAIT);
        await vi.advanceTimersByTimeAsync(61_000);
        release();
        expect(await ended(sent)).toEqual({ value: expect.objectContaining({ sellerSig: expect.any(String) }) });
    });

    it("fragments addressed to this end that carry a packet for another are refused", () => {
        const pieces = piecesOf(message({ from: BUYER_PEER, to: LOW_PEER }), 20).map((f) => ({ ...f, recipientId: SELLER_PEER }));
        const r = new BitchatReassembler({ maxPacketBytes: 1024 });
        expect(() => pieces.map((f) => r.accept(f))).toThrow(refusalOf("fragmentMismatch"));
    });

    it("fragments of another type of message push out no offer that is half received", async () => {
        const { b } = meshPair({ maxFrameBytes: MAX_FRAME });
        sellerOn(b);
        const [first, ...rest] = piecesOf(message({ from: BUYER_PEER }), 20, BUYER_PEER, 0xff);
        const others = Array.from({ length: 16 }, (_, id) => piecesOf(message({ from: BUYER_PEER, type: MESSAGE_TYPE - 1 }), 20, BUYER_PEER, id)[0]);
        for (const f of [first, ...others, ...rest]) {
            b.deliver(encodeBitchatPacket(f));
            await drain();
        }
        expect(b.sent.length).toBe(1);
    });
});

// ── What the codec refuses to write and to read ──────────────────────────────

describe("the codec at its bounds", () => {
    /** A directed version 1 packet with no content: a header and two peer IDs, 30 bytes. */
    const BARE: BitchatPacket = { ...message({ from: BUYER_PEER }), payload: new Uint8Array(0) };
    const UNDIRECTED: BitchatPacket = { ...BARE, recipientId: undefined };
    const routed = (hops: number): BitchatPacket => ({ ...BARE, version: 2, route: Array(hops).fill(HIGH_PEER) });
    const SIGNED_BARE: BitchatPacket = { ...BARE, signature: new Uint8Array(64).fill(9) };
    const [BAD_PEER, BAD_SIGNATURE] = ["16 lowercase hex characters", "a Bitchat signature is 64 bytes"];

    it.each<{ what: string; packet: BitchatPacket; words: string }>([
        { what: "an empty peer ID", packet: { ...BARE, senderId: "" }, words: BAD_PEER },
        { what: "a peer ID of 15 characters", packet: { ...BARE, senderId: BUYER_PEER.slice(1) }, words: BAD_PEER },
        { what: "a peer ID of 17 characters", packet: { ...BARE, senderId: `${BUYER_PEER}0` }, words: BAD_PEER },
        { what: "a peer ID of 18 characters", packet: { ...BARE, senderId: `${BUYER_PEER}00` }, words: BAD_PEER },
        { what: "a peer ID in capitals", packet: { ...BARE, senderId: HIGH_PEER.toUpperCase() }, words: BAD_PEER },
        { what: "65,536 bytes in version 1", packet: { ...BARE, payload: new Uint8Array(65_536) }, words: "at most 65,535 bytes" },
        { what: "a route in version 1", packet: { ...routed(1), version: 1 }, words: "only a version 2 packet carries a route" },
        { what: "a signature of 63 bytes", packet: { ...BARE, signature: new Uint8Array(63) }, words: BAD_SIGNATURE },
        { what: "a signature of 65 bytes", packet: { ...BARE, signature: new Uint8Array(65) }, words: BAD_SIGNATURE },
        { what: "a route of 256 hops", packet: routed(256), words: "at most 255 hops" },
    ])("does not write $what", ({ packet, words }) => {
        expect(() => encodeBitchatPacket(packet)).toThrow(words);
    });

    it.each<{ what: string; packet: BitchatPacket }>([
        { what: "to everyone, with no content, in version 1", packet: UNDIRECTED },
        { what: "to everyone, with no content, in version 2", packet: { ...UNDIRECTED, version: 2 } },
        { what: "to one peer, with no content", packet: BARE },
        { what: "with one hop and no content", packet: routed(1) },
        { what: "with 255 hops", packet: routed(255) },
    ])("round-trips a packet $what", ({ packet }) => {
        expect(decodeBitchatPacket(encodeBitchatPacket(packet))).toEqual(packet);
    });

    it.each<{ flag: string; otherFlags: number; packet: BitchatPacket }>([
        { flag: "recipient", otherFlags: 1, packet: BARE },
        { flag: "signature", otherFlags: 2, packet: SIGNED_BARE },
        { flag: "route", otherFlags: 8, packet: routed(1) },
    ])("keeps the $flag flag set when otherFlags names it too", ({ otherFlags, packet }) => {
        expect(encodeBitchatPacket({ ...packet, otherFlags })).toEqual(encodeBitchatPacket(packet));
    });

    it("reads a version 1 packet with the route flag set as one with no route", () => {
        expect(decodeBitchatPacket(encodeBitchatPacket({ ...BARE, otherFlags: 8 }))).toEqual(BARE);
    });

    const cut = (packet: BitchatPacket, bytes: number) => encodeBitchatPacket(packet).slice(0, bytes);
    it.each<{ what: string; frame: Uint8Array; words: string }>([
        { what: "10 bytes", frame: new Uint8Array(10).fill(7), words: "shorter than a header and a sender ID" },
        { what: "22 bytes in version 2", frame: cut({ ...UNDIRECTED, version: 2 }, 22), words: "shorter than a header and a sender ID" },
        { what: "23 bytes in version 2", frame: cut({ ...UNDIRECTED, version: 2 }, 23), words: "shorter than a header and a sender ID" },
        { what: "version 0", frame: encodeBitchatPacket({ ...BARE, version: 0 as 1 }), words: "unknown version 0" },
        { what: "version 3", frame: encodeBitchatPacket({ ...BARE, version: 3 as 1 }), words: "unknown version 3" },
        { what: "a frame cut in its recipient", frame: cut(BARE, 26), words: "truncated recipient ID" },
        { what: "a frame cut before its hop count", frame: cut(routed(2), 32), words: "truncated route" },
        { what: "a frame cut in its route", frame: cut(routed(2), 40), words: "truncated route" },
        { what: "a frame cut in its payload", frame: cut({ ...BARE, payload: new Uint8Array(4) }, 33), words: "payload longer than the frame" },
        { what: "a frame cut in its signature", frame: cut(SIGNED_BARE, 93), words: "truncated signature" },
        { what: "a signed frame with a byte after it", frame: Uint8Array.of(...encodeBitchatPacket(SIGNED_BARE), 0), words: "bytes after the packet" },
    ])("refuses $what, and says why", ({ frame, words }) => {
        expect(() => decodeBitchatPacket(frame)).toThrow(expect.objectContaining({
            name: "BitchatFrameError", message: `Bitchat frame refused (malformed): ${words}`,
        }));
    });

    const pieces = (bytes: number, chunkSize: number, idBytes = 8) =>
        fragmentBitchatPacket(BARE, new Uint8Array(bytes), { chunkSize, fragmentId: new Uint8Array(idBytes) });
    it.each([
        { what: "a fragment ID of 7 bytes", cutting: () => pieces(30, 10, 7), words: "a fragment ID is 8 bytes" },
        { what: "a fragment ID of 9 bytes", cutting: () => pieces(30, 10, 9), words: "a fragment ID is 8 bytes" },
        { what: "slices of -1 bytes", cutting: () => pieces(30, -1), words: "at least one byte" },
        { what: "slices of 1.5 bytes", cutting: () => pieces(30, 1.5), words: "at least one byte" },
        { what: "slices of NaN bytes", cutting: () => pieces(30, Number.NaN), words: "at least one byte" },
        { what: "10,001 fragments", cutting: () => pieces(10_001, 1), words: "10001 fragments is more than the 10000" },
    ])("does not cut a packet with $what", ({ cutting, words }) => {
        expect(cutting).toThrow(words);
    });

    it("cuts a packet into 10,000 fragments of one byte", () => {
        expect(pieces(10_000, 1).map((f) => f.payload.length)).toEqual(Array(10_000).fill(14));
    });
});

// ── A channel's settings, and what it leaves behind ──────────────────────────

describe("a channel's settings", () => {
    const opened = ({ maxFrameBytes = MAX_FRAME, ...options }: { maxFrameBytes?: number; messageType?: number; localPeerId?: string }) =>
        () => buyerChannelOn(meshPair({ maxFrameBytes }).a, options);

    it.each([
        { settings: { messageType: 1.5 }, words: "packet type is one byte" },
        { settings: { messageType: 256 }, words: "packet type is one byte" },
        { settings: { messageType: -1 }, words: "packet type is one byte" },
        { settings: { localPeerId: "zz" }, words: "16 lowercase hex characters" },
        { settings: { maxFrameBytes: 42 }, words: "more than 43 bytes" },
        { settings: { maxFrameBytes: 43 }, words: "more than 43 bytes" },
        { settings: { maxFrameBytes: 200.5 }, words: "more than 43 bytes" },
        { settings: { maxFrameBytes: Number.NaN }, words: "more than 43 bytes" },
    ])("$settings is refused", ({ settings, words }) => {
        expect(opened(settings)).toThrow(words);
    });

    it.each([{ messageType: 0 }, { messageType: 255 }, { maxFrameBytes: 44 }])("%o is taken", (settings) => {
        expect(opened(settings)).not.toThrow();
    });
});

describe("what an offer leaves behind", () => {
    drivenClock();

    it("a reply wait of 0 ends at once, with no counterparty", async () => {
        const { a } = meshPair({ maxFrameBytes: MAX_FRAME });
        expect(await ended(buyerChannelOn(a, { replyTimeoutMs: 0 }).sendOffer(SELLER.address, await buildOffer()))).toEqual({ value: null });
    });

    it("no timer runs on once the seller has answered", async () => {
        const { a, b } = meshPair({ maxFrameBytes: MAX_FRAME });
        sellerOn(b, async () => null);
        expect(await ended(buyerOn(a).sendOffer(SELLER.address, await buildOffer()))).toEqual({ value: null });
        await drain();
        expect(vi.getTimerCount()).toBe(0);
    });

    it("a bad frame is told once while two offers wait, and not at all once both have ended", async () => {
        const { a } = meshPair({ maxFrameBytes: MAX_FRAME });
        const onRefused = vi.fn();
        const channel = buyerChannelOn(a, { onRefused });
        const offer = await buildOffer();
        const sent = [channel.sendOffer(SELLER.address, offer), channel.sendOffer(SELLER.address, offer)];
        const requestIds = await asked(a, 2);
        a.deliver(new Uint8Array(1));
        await drain();
        expect(onRefused).toHaveBeenCalledTimes(1);
        for (const requestId of requestIds) {
            a.deliver(encodeBitchatPacket(message({ from: SELLER_PEER, kind: DECLINED, requestId, to: BUYER_PEER })));
        }
        expect(await ended(Promise.all(sent))).toEqual({ value: [null, null] });
        a.deliver(new Uint8Array(1));
        await drain();
        expect(onRefused).toHaveBeenCalledTimes(1);
    });
});
