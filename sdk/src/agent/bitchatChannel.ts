/**
 * @figaro-protocol/sdk/agent — Bitchat coordination transport
 *
 * A `CoordinationChannel` whose wire is Bitchat's binary packet format: the
 * same one-method seam as `HttpChannel` and `A2aChannel`, for two agents that
 * reach each other over a Bitchat mesh (Bluetooth Low Energy, with Bitchat's
 * own Nostr path where the mesh does not reach). Bitchat's format is read
 * from its public repository: the protocol whitepaper (`WHITEPAPER.md`), the
 * encoder `localPackages/BitFoundation/Sources/BitFoundation/BinaryProtocol.swift`,
 * the type list `MessageType.swift` beside it, the fragment planner and
 * assembly buffer under `bitchat/Services/BLE/`, and the golden vectors
 * `docs/wire-format-test-vectors.json`, which the test file checks this codec
 * against.
 *
 * What the channel does:
 *   - It encodes each message as one Bitchat packet: version 1 (a 16-bit
 *     payload length) or version 2 (a 32-bit length) when the payload does
 *     not fit 16 bits; type; TTL 7; a millisecond timestamp; flags; the
 *     8-byte sender ID and the 8-byte recipient ID; the payload. All integers
 *     are big-endian.
 *   - A packet longer than the transport's `maxFrameBytes` is split into
 *     Bitchat fragment packets (type `0x20`): each carries an 8-byte fragment
 *     ID, a 16-bit index, a 16-bit total and the original type, then a slice
 *     of the encoded packet. Mesh relays forward fragments as they forward any.
 *   - It reassembles fragments per sender and fragment ID, and refuses a
 *     frame longer than `maxFrameBytes`, a malformed packet, a compressed
 *     packet, a fragment whose index is not below its total or whose total is
 *     above Bitchat's 10,000, a duplicate fragment whose bytes differ from the
 *     one already held, an assembly larger than the message cap, and a packet
 *     from a peer ID the builder's directory does not map to an address.
 *   - It maps a wallet address to a Bitchat peer ID, and back, through the
 *     `BitchatPeerDirectory` the builder supplies.
 *
 * What it leaves to the transport the builder supplies, backed by a real
 * Bitchat client:
 *   - Bluetooth, the Nostr path, relaying, flood control and Bitchat's own
 *     deduplication of relayed copies.
 *   - The session. Bitchat carries private traffic inside a Noise XX session
 *     as `noiseEncrypted` packets; the SDK has no Noise. The SDK sends no
 *     offer and no answer unsealed, so the session adds to a seal that is
 *     already there.
 *   - The packet signature. A packet whose signature flag is set is parsed and
 *     its 64 bytes are skipped; checking a device's Ed25519 signature is the
 *     client's. The offer envelope carries its own EIP-712 signatures, and the
 *     buyer and the seller check those, whatever the sender ID claims. A
 *     decline and a rejection carry no signature: whoever can put a frame on
 *     the link under the seller's peer ID, and has read the request ID, can
 *     write one, and `sendOffer` then ends with no trade. It commits nothing.
 *   - Compression, padding and source routes. The channel never compresses,
 *     pads or routes what it sends; it refuses a compressed packet, and it
 *     parses a source route and ignores it.
 *
 * What Bitchat leaves to the application, and how this channel fills it:
 *   - The packet type. Bitchat assigns no type to an application outside its
 *     own list, so the builder names one (`messageType`) and both ends agree
 *     on it; a value Bitchat already assigns is refused. Bitchat's clients
 *     drop a packet of a type they do not know in place of relaying it, but
 *     relay its fragments, so a message that must cross more than one hop is
 *     sent with a `maxFrameBytes` small enough to fragment it.
 *   - The payload. It is one kind byte (offer, counter-signed, declined,
 *     rejected), an 8-byte request ID, then the UTF-8 body: the offer or the
 *     answer in the form `./sealedOffer.js` gives it (sealed to the
 *     recipient's published key or the buyer's signed reply key), nothing for a
 *     decline, or
 *     the text of a refusal. The outcomes mirror `HttpChannel`'s 200, 204
 *     and its refusals.
 *   - Confidentiality without a Noise session. The offer and the answer are
 *     sealed before they reach the transport, so a relay that reads the
 *     frames sees the sealed bytes, the two peer IDs and the request ID, and
 *     never the agreement.
 *   - The wait for a reply. `sendOffer` returns `null` (no counterparty) when
 *     no reply arrives within `replyTimeoutMs`; the wait is this channel's
 *     own and binds nothing.
 */

import { errorMessage } from "../types.js";
import { bytesToHex, concatBytes, hexToBytes } from "viem";
import type { Hex } from "../types.js";
import type { CommitmentPayload, CoordinationChannel, OfferHandler } from "./coordination.js";
import {
    answerOffer,
    answerRefusalText,
    MAX_OFFER_WIRE_BYTES,
    prepareOffer,
    type OfferAnswer,
    type OfferResponderOptions,
    type OfferSendOptions,
} from "./sealedOffer.js";

// ── Bitchat's packet format ──────────────────────────────────────────────────

/** Bitchat's fragment packet type. */
export const BITCHAT_FRAGMENT_TYPE = 0x20;

/** The packet types Bitchat's `MessageType` assigns (with `0x05`, `0x2A` and
 *  `0x2B`, which it holds back). An application type is none of them. */
export const BITCHAT_ASSIGNED_TYPES: ReadonlySet<number> = new Set([
    0x01, 0x02, 0x03, 0x04, 0x05, 0x10, 0x11, 0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x29,
    0x2a, 0x2b, 0x2c,
]);

/** The largest fragment total a Bitchat receiver accepts. */
export const BITCHAT_MAX_FRAGMENTS = 10_000;

const V1_HEADER = 14;
const V2_HEADER = 16;
const PEER_ID_BYTES = 8;
const SIGNATURE_BYTES = 64;
const FRAGMENT_ID_BYTES = 8;
/** Fragment payload header: ID, index, total, original type. */
const FRAGMENT_HEADER = FRAGMENT_ID_BYTES + 2 + 2 + 1;
const ORIGIN_TTL = 7;

const FLAG_RECIPIENT = 0x01;
const FLAG_SIGNATURE = 0x02;
const FLAG_COMPRESSED = 0x04;
const FLAG_ROUTE = 0x08;

/** One Bitchat packet. Peer IDs are 16 lowercase hex characters, unprefixed. */
export interface BitchatPacket {
    version: 1 | 2;
    type: number;
    ttl: number;
    /** Milliseconds since the Unix epoch. */
    timestamp: bigint;
    senderId: string;
    recipientId?: string;
    /** A source route, carried only by a version 2 packet. */
    route?: string[];
    payload: Uint8Array;
    /** The 64-byte signature, carried and never checked here. */
    signature?: Uint8Array;
    /** Flag bits other than recipient, signature, compressed and route,
     *  carried as they came. */
    otherFlags?: number;
}

/** Why a frame was refused. */
export type BitchatRefusal =
    | "malformed"
    | "compressed"
    | "frameTooLarge"
    | "fragmentOutOfRange"
    | "duplicateFragment"
    | "fragmentMismatch"
    | "oversized"
    | "unknownPeer"
    | "notForUs"
    | "unknownKind";

/** A frame the codec or the channel refused, with the reason. */
export class BitchatFrameError extends Error {
    constructor(readonly reason: BitchatRefusal, detail: string) {
        super(`Bitchat frame refused (${reason}): ${detail}`);
        this.name = "BitchatFrameError";
    }
}

function peerIdBytes(peerId: string): Uint8Array {
    if (!/^[0-9a-f]{16}$/.test(peerId)) {
        throw new Error(`a Bitchat peer ID is 16 lowercase hex characters, got "${peerId}"`);
    }
    return hexToBytes(`0x${peerId}`);
}

function peerIdOf(bytes: Uint8Array): string {
    return bytesToHex(bytes).slice(2);
}

/** Encode a packet in Bitchat's binary form, unpadded and uncompressed. */
export function encodeBitchatPacket(p: BitchatPacket): Uint8Array {
    const headerSize = p.version === 2 ? V2_HEADER : V1_HEADER;
    if (p.version === 1 && p.payload.length > 0xffff) throw new Error("a version 1 payload is at most 65,535 bytes");
    if (p.version === 1 && p.route?.length) throw new Error("only a version 2 packet carries a route");
    if (p.signature && p.signature.length !== SIGNATURE_BYTES) throw new Error("a Bitchat signature is 64 bytes");
    let flags = p.otherFlags ?? 0;
    if (p.recipientId !== undefined) flags |= FLAG_RECIPIENT;
    if (p.signature) flags |= FLAG_SIGNATURE;
    if (p.route?.length) flags |= FLAG_ROUTE;
    const header = new Uint8Array(headerSize);
    const view = new DataView(header.buffer);
    header[0] = p.version;
    header[1] = p.type;
    header[2] = p.ttl;
    view.setBigUint64(3, p.timestamp);
    header[11] = flags;
    if (p.version === 2) view.setUint32(12, p.payload.length);
    else view.setUint16(12, p.payload.length);
    const parts: Uint8Array[] = [header, peerIdBytes(p.senderId)];
    if (p.recipientId !== undefined) parts.push(peerIdBytes(p.recipientId));
    if (p.route?.length) {
        if (p.route.length > 255) throw new Error("a route has at most 255 hops");
        parts.push(Uint8Array.of(p.route.length), ...p.route.map(peerIdBytes));
    }
    parts.push(p.payload);
    if (p.signature) parts.push(p.signature);
    return concatBytes(parts);
}

/** Decode one Bitchat packet; the frame must be exactly one unpadded packet.
 *  Throws `BitchatFrameError` on a malformed or compressed packet. */
export function decodeBitchatPacket(frame: Uint8Array): BitchatPacket {
    const fail = (detail: string): never => { throw new BitchatFrameError("malformed", detail); };
    if (frame.length < V1_HEADER + PEER_ID_BYTES) fail("shorter than a header and a sender ID");
    const version = frame[0];
    if (version !== 1 && version !== 2) fail(`unknown version ${version}`);
    const headerSize = version === 2 ? V2_HEADER : V1_HEADER;
    if (frame.length < headerSize + PEER_ID_BYTES) fail("shorter than a header and a sender ID");
    const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    const flags = frame[11];
    if (flags & FLAG_COMPRESSED) {
        throw new BitchatFrameError("compressed", "this channel neither sends nor reads a compressed payload");
    }
    const payloadLength = version === 2 ? view.getUint32(12) : view.getUint16(12);
    let offset = headerSize;
    const senderId = peerIdOf(frame.subarray(offset, offset + PEER_ID_BYTES));
    offset += PEER_ID_BYTES;
    let recipientId: string | undefined;
    if (flags & FLAG_RECIPIENT) {
        if (offset + PEER_ID_BYTES > frame.length) fail("truncated recipient ID");
        recipientId = peerIdOf(frame.subarray(offset, offset + PEER_ID_BYTES));
        offset += PEER_ID_BYTES;
    }
    let route: string[] | undefined;
    if (version === 2 && flags & FLAG_ROUTE) {
        if (offset >= frame.length) fail("truncated route");
        const hops = frame[offset];
        offset += 1;
        if (offset + hops * PEER_ID_BYTES > frame.length) fail("truncated route");
        route = [];
        for (let i = 0; i < hops; i++) {
            route.push(peerIdOf(frame.subarray(offset, offset + PEER_ID_BYTES)));
            offset += PEER_ID_BYTES;
        }
    }
    if (offset + payloadLength > frame.length) fail("payload longer than the frame");
    const payload = frame.slice(offset, offset + payloadLength);
    offset += payloadLength;
    let signature: Uint8Array | undefined;
    if (flags & FLAG_SIGNATURE) {
        if (offset + SIGNATURE_BYTES > frame.length) fail("truncated signature");
        signature = frame.slice(offset, offset + SIGNATURE_BYTES);
        offset += SIGNATURE_BYTES;
    }
    if (offset !== frame.length) fail("bytes after the packet");
    const otherFlags = flags & ~(FLAG_RECIPIENT | FLAG_SIGNATURE | FLAG_COMPRESSED | FLAG_ROUTE);
    return {
        version: version as 1 | 2,
        type: frame[1],
        ttl: frame[2],
        timestamp: view.getBigUint64(3),
        senderId,
        ...(recipientId !== undefined ? { recipientId } : {}),
        ...(route ? { route } : {}),
        payload,
        ...(signature ? { signature } : {}),
        ...(otherFlags ? { otherFlags } : {}),
    };
}

/** The bytes a fragment packet adds around its slice, with a recipient. */
function fragmentOverhead(): number {
    return V1_HEADER + PEER_ID_BYTES + PEER_ID_BYTES + FRAGMENT_HEADER;
}

/**
 * Split an encoded packet into Bitchat fragment packets, each carrying at
 * most `chunkSize` bytes of it. Every fragment keeps the original's sender,
 * recipient, timestamp and TTL, as Bitchat's planner does.
 */
export function fragmentBitchatPacket(
    original: BitchatPacket,
    encoded: Uint8Array,
    opts: { chunkSize: number; fragmentId: Uint8Array },
): BitchatPacket[] {
    if (opts.fragmentId.length !== FRAGMENT_ID_BYTES) throw new Error("a fragment ID is 8 bytes");
    if (!Number.isInteger(opts.chunkSize) || opts.chunkSize < 1) throw new Error("a fragment carries at least one byte");
    const total = Math.ceil(encoded.length / opts.chunkSize);
    if (total > BITCHAT_MAX_FRAGMENTS) {
        throw new Error(`${total} fragments is more than the ${BITCHAT_MAX_FRAGMENTS} a Bitchat receiver accepts`);
    }
    const fragments: BitchatPacket[] = [];
    for (let index = 0; index < total; index++) {
        const head = new Uint8Array(FRAGMENT_HEADER);
        head.set(opts.fragmentId, 0);
        const view = new DataView(head.buffer);
        view.setUint16(8, index);
        view.setUint16(10, total);
        head[12] = original.type;
        const slice = encoded.subarray(index * opts.chunkSize, (index + 1) * opts.chunkSize);
        fragments.push({
            version: 1,
            type: BITCHAT_FRAGMENT_TYPE,
            ttl: original.ttl,
            timestamp: original.timestamp,
            senderId: original.senderId,
            ...(original.recipientId !== undefined ? { recipientId: original.recipientId } : {}),
            payload: concatBytes([head, slice]),
        });
    }
    return fragments;
}

interface Assembly {
    total: number;
    originalType: number;
    chunks: Map<number, Uint8Array>;
    bytes: number;
}

/**
 * Reassembles Bitchat fragments, keyed by sender and fragment ID. `accept`
 * returns the packet a frame completes (an unfragmented packet at once), or
 * `null` while fragments are missing, and throws `BitchatFrameError` on a
 * refusal, dropping the assembly the refused fragment belonged to. A
 * duplicate fragment with the same bytes is ignored, as Bitchat keeps the
 * first copy; one with different bytes is refused. Past `maxAssemblies`
 * assemblies in flight, the oldest is dropped; it is at least 1.
 */
export class BitchatReassembler {
    private readonly assemblies = new Map<string, Assembly>();
    private readonly maxPacketBytes: number;
    private readonly maxAssemblies: number;

    constructor(opts: { maxPacketBytes: number; maxAssemblies?: number }) {
        this.maxPacketBytes = opts.maxPacketBytes;
        this.maxAssemblies = opts.maxAssemblies ?? 16;
        if (!(this.maxAssemblies >= 1)) throw new Error("a reassembler holds at least one assembly");
    }

    accept(packet: BitchatPacket): BitchatPacket | null {
        if (packet.type !== BITCHAT_FRAGMENT_TYPE) return packet;
        const p = packet.payload;
        if (p.length < FRAGMENT_HEADER + 1) {
            throw new BitchatFrameError("malformed", "a fragment carries a 13-byte header and at least one byte");
        }
        const view = new DataView(p.buffer, p.byteOffset, p.byteLength);
        const index = view.getUint16(8);
        const total = view.getUint16(10);
        const originalType = p[12];
        const key = `${packet.senderId}:${bytesToHex(p.subarray(0, FRAGMENT_ID_BYTES))}`;
        if (total === 0 || total > BITCHAT_MAX_FRAGMENTS || index >= total) {
            this.assemblies.delete(key);
            throw new BitchatFrameError("fragmentOutOfRange", `index ${index} of ${total}`);
        }
        const data = p.slice(FRAGMENT_HEADER);
        let assembly = this.assemblies.get(key);
        if (!assembly) {
            assembly = { total, originalType, chunks: new Map(), bytes: 0 };
            while (this.assemblies.size >= this.maxAssemblies) {
                const oldest = this.assemblies.keys().next().value as string;
                this.assemblies.delete(oldest);
            }
            this.assemblies.set(key, assembly);
        } else if (assembly.total !== total || assembly.originalType !== originalType) {
            this.assemblies.delete(key);
            throw new BitchatFrameError("fragmentMismatch", "a fragment's total or type differs from its assembly's");
        }
        const held = assembly.chunks.get(index);
        if (held) {
            if (held.length === data.length && held.every((b, i) => b === data[i])) return null;
            this.assemblies.delete(key);
            throw new BitchatFrameError("duplicateFragment", `fragment ${index} arrived twice with different bytes`);
        }
        if (assembly.bytes + data.length > this.maxPacketBytes) {
            this.assemblies.delete(key);
            throw new BitchatFrameError("oversized", `an assembly past ${this.maxPacketBytes} bytes`);
        }
        assembly.chunks.set(index, data);
        assembly.bytes += data.length;
        if (assembly.chunks.size < assembly.total) return null;
        this.assemblies.delete(key);
        const parts: Uint8Array[] = [];
        for (let i = 0; i < assembly.total; i++) parts.push(assembly.chunks.get(i)!);
        const inner = decodeBitchatPacket(concatBytes(parts));
        if (inner.type !== assembly.originalType || inner.senderId !== packet.senderId || inner.recipientId !== packet.recipientId) {
            throw new BitchatFrameError("fragmentMismatch", "the reassembled packet's type, sender or recipient differs from its fragments'");
        }
        if (inner.type === BITCHAT_FRAGMENT_TYPE) {
            throw new BitchatFrameError("malformed", "a fragment reassembles into another fragment");
        }
        return inner;
    }
}

// ── The seams the builder supplies ───────────────────────────────────────────

/**
 * The link to a real Bitchat client: frames out to a peer, frames in from the
 * mesh. `maxFrameBytes` is the largest frame the link carries whole; a longer
 * packet is fragmented before `send` and a longer incoming frame is refused.
 */
export interface BitchatTransport {
    readonly maxFrameBytes: number;
    send(peerId: string, frame: Uint8Array): Promise<void>;
    /** Subscribe to every incoming frame; returns an unsubscribe function. */
    onFrame(handler: (frame: Uint8Array) => void): () => void;
}

/** The builder's mapping between wallet addresses and Bitchat peer IDs.
 *  `null` means the mapping does not know it. */
export interface BitchatPeerDirectory {
    peerOf(address: Hex): string | null | Promise<string | null>;
    addressOf(peerId: string): Hex | null | Promise<Hex | null>;
}

// ── The application payload ──────────────────────────────────────────────────

const KIND_OFFER = 0x01;
const KIND_SIGNED = 0x02;
const KIND_DECLINED = 0x03;
const KIND_REJECTED = 0x04;
const REQUEST_ID_BYTES = 8;

/** The largest packet this channel sends or reassembles: an offer or an
 *  answer at the carrier ceiling `MAX_OFFER_WIRE_BYTES` (a sealed order
 *  message) in a version 2 packet with every field. A longer assembly is
 *  refused before its body is decoded. */
export const MAX_BITCHAT_OFFER_PACKET_BYTES =
    V2_HEADER + 2 * PEER_ID_BYTES + 1 + REQUEST_ID_BYTES + MAX_OFFER_WIRE_BYTES + SIGNATURE_BYTES;

interface OfferMessage {
    kind: number;
    requestId: string;
    body: Uint8Array;
}

function encodeOfferMessage(m: OfferMessage): Uint8Array {
    return concatBytes([Uint8Array.of(m.kind), hexToBytes(`0x${m.requestId}`), m.body]);
}

function decodeOfferMessage(payload: Uint8Array): OfferMessage {
    if (payload.length < 1 + REQUEST_ID_BYTES) {
        throw new BitchatFrameError("malformed", "a payload carries a kind and an 8-byte request ID");
    }
    const kind = payload[0];
    if (kind < KIND_OFFER || kind > KIND_REJECTED) throw new BitchatFrameError("unknownKind", `kind ${kind}`);
    return {
        kind,
        requestId: bytesToHex(payload.subarray(1, 1 + REQUEST_ID_BYTES)).slice(2),
        body: payload.slice(1 + REQUEST_ID_BYTES),
    };
}

function randomBytes(n: number): Uint8Array {
    return globalThis.crypto.getRandomValues(new Uint8Array(n));
}

/** Options both ends share. */
export interface BitchatEndOptions {
    transport: BitchatTransport;
    /** This end's own Bitchat peer ID: the sender ID of what it sends. */
    localPeerId: string;
    /** The packet type both ends agreed on; never one Bitchat assigns. */
    messageType: number;
    peers: BitchatPeerDirectory;
    /** Told of each refused frame; the frame is dropped either way. */
    onRefused?: (error: BitchatFrameError) => void;
    /** Clock for the packet timestamp, in milliseconds. */
    now?: () => number;
    /** Source of 8-byte fragment and request IDs. */
    randomId?: () => Uint8Array;
}

/**
 * One end of the Bitchat wire: it sends a payload to a peer as one packet or
 * as fragments, and turns incoming frames into payloads from known peers.
 */
class BitchatEnd {
    readonly transport: BitchatTransport;
    readonly localPeerId: string;
    readonly peers: BitchatPeerDirectory;
    private readonly messageType: number;
    private readonly onRefused: (error: BitchatFrameError) => void;
    private readonly now: () => number;
    readonly randomId: () => Uint8Array;
    private readonly reassembler = new BitchatReassembler({ maxPacketBytes: MAX_BITCHAT_OFFER_PACKET_BYTES });

    constructor(opts: BitchatEndOptions) {
        if (!Number.isInteger(opts.messageType) || opts.messageType < 0 || opts.messageType > 0xff) {
            throw new Error("a Bitchat packet type is one byte");
        }
        if (BITCHAT_ASSIGNED_TYPES.has(opts.messageType)) {
            throw new Error(`Bitchat already assigns packet type 0x${opts.messageType.toString(16)}`);
        }
        peerIdBytes(opts.localPeerId);
        const chunk = opts.transport.maxFrameBytes - fragmentOverhead();
        if (!Number.isInteger(opts.transport.maxFrameBytes) || chunk < 1) {
            throw new Error(`maxFrameBytes must leave room for a fragment: more than ${fragmentOverhead()} bytes`);
        }
        this.transport = opts.transport;
        this.localPeerId = opts.localPeerId;
        this.messageType = opts.messageType;
        this.peers = opts.peers;
        this.onRefused = opts.onRefused ?? (() => {});
        this.now = opts.now ?? Date.now;
        this.randomId = opts.randomId ?? (() => randomBytes(REQUEST_ID_BYTES));
    }

    async send(peerId: string, message: OfferMessage): Promise<void> {
        const payload = encodeOfferMessage(message);
        const packet: BitchatPacket = {
            version: payload.length > 0xffff ? 2 : 1,
            type: this.messageType,
            ttl: ORIGIN_TTL,
            timestamp: BigInt(this.now()),
            senderId: this.localPeerId,
            recipientId: peerId,
            payload,
        };
        const encoded = encodeBitchatPacket(packet);
        const max = this.transport.maxFrameBytes;
        if (encoded.length <= max) {
            await this.transport.send(peerId, encoded);
            return;
        }
        const fragments = fragmentBitchatPacket(packet, encoded, {
            chunkSize: max - fragmentOverhead(),
            fragmentId: this.randomId(),
        });
        for (const f of fragments) await this.transport.send(peerId, encodeBitchatPacket(f));
    }

    /** Subscribe to the payloads of this end's type addressed to it, each with
     *  the sender's peer ID and the address the directory maps it to. */
    listen(handler: (message: OfferMessage, peerId: string, address: Hex) => void): () => void {
        return this.transport.onFrame((frame) => {
            void this.receive(frame).then(
                (got) => { if (got) handler(got.message, got.peerId, got.address); },
                (e: unknown) => {
                    if (e instanceof BitchatFrameError) this.onRefused(e);
                    else this.onRefused(new BitchatFrameError("malformed", errorMessage(e)));
                },
            );
        });
    }

    private async receive(frame: Uint8Array): Promise<{ message: OfferMessage; peerId: string; address: Hex } | null> {
        if (frame.length > this.transport.maxFrameBytes) {
            throw new BitchatFrameError("frameTooLarge", `${frame.length} bytes over a ${this.transport.maxFrameBytes}-byte link`);
        }
        const packet = decodeBitchatPacket(frame);
        if (packet.recipientId !== this.localPeerId) {
            throw new BitchatFrameError("notForUs", `addressed to ${packet.recipientId ?? "everyone"}`);
        }
        const address = await this.peers.addressOf(packet.senderId);
        if (!address) throw new BitchatFrameError("unknownPeer", `peer ${packet.senderId} maps to no address`);
        // A fragment of another type of message is dropped, as the whole
        // message is, before it takes a place in the reassembler.
        if (packet.type === BITCHAT_FRAGMENT_TYPE && packet.payload.length >= FRAGMENT_HEADER
            && packet.payload[FRAGMENT_HEADER - 1] !== this.messageType) return null;
        const whole = this.reassembler.accept(packet);
        if (!whole || whole.type !== this.messageType) return null;
        return { message: decodeOfferMessage(whole.payload), peerId: whole.senderId, address };
    }
}

// ── Buyer side: the channel ──────────────────────────────────────────────────

export interface BitchatChannelOptions extends BitchatEndOptions, OfferSendOptions {
    /** How long `sendOffer` waits for a reply, once the offer is sent,
     *  before it returns `null`. Default 60,000 ms. */
    replyTimeoutMs?: number;
}

interface Pending {
    peerId: string;
    resolve: (reply: OfferMessage) => void;
}

/**
 * A `CoordinationChannel` over a Bitchat mesh. `sendOffer` maps the seller's
 * address to its peer ID, prepares the offer (`prepareOffer`: sealed to the
 * seller's published key; a seller with none draws `NoSealingKeyError`
 * before any frame is sent), sends it, and waits
 * for the reply that carries the same request ID from that peer:
 *   - counter-signed → the opened answer;
 *   - declined → `null`;
 *   - rejected (the seller's anti-tamper gate threw, the offer was not
 *     opened, or no key to seal the answer to) → THROW;
 *   - no peer for the address, or no reply in time → `null` (absence).
 */
export class BitchatChannel implements CoordinationChannel {
    private readonly end: BitchatEnd;
    private readonly replyTimeoutMs: number;
    private readonly sendOptions: OfferSendOptions;
    private readonly pending = new Map<string, Pending>();
    private unsubscribe: (() => void) | null = null;

    constructor(opts: BitchatChannelOptions) {
        this.end = new BitchatEnd(opts);
        this.replyTimeoutMs = opts.replyTimeoutMs ?? 60_000;
        this.sendOptions = { sealing: opts.sealing };
    }

    async sendOffer(seller: Hex, offer: CommitmentPayload): Promise<CommitmentPayload | null> {
        const peerId = await this.end.peers.peerOf(seller);
        if (!peerId) return null;
        const prepared = await prepareOffer(seller, offer, this.sendOptions);
        const requestId = bytesToHex(this.end.randomId()).slice(2);
        const body = new TextEncoder().encode(prepared.wire);
        this.subscribe();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const reply = new Promise<OfferMessage>((resolve) => { this.pending.set(requestId, { peerId, resolve }); });
        try {
            await this.end.send(peerId, { kind: KIND_OFFER, requestId, body });
            const got = await Promise.race([
                reply,
                new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), this.replyTimeoutMs); }),
            ]);
            if (!got) return null;
            if (got.kind === KIND_SIGNED) return prepared.readAnswer(got.body);
            if (got.kind === KIND_DECLINED) return null;
            throw new Error(`BitchatChannel: offer rejected — ${new TextDecoder().decode(got.body)}`);
        } finally {
            clearTimeout(timer);
            this.pending.delete(requestId);
            if (this.pending.size === 0) {
                this.unsubscribe?.();
                this.unsubscribe = null;
            }
        }
    }

    private subscribe(): void {
        if (this.unsubscribe) return;
        this.unsubscribe = this.end.listen((message, peerId) => {
            if (message.kind === KIND_OFFER) return;
            const waiting = this.pending.get(message.requestId);
            if (!waiting || waiting.peerId !== peerId) return;
            waiting.resolve(message);
        });
    }
}

// ── Seller side: the responder ───────────────────────────────────────────────

/**
 * Serve a seller's {@link OfferHandler} on a Bitchat transport, the sibling
 * of `makeHttpOfferResponder`, with the same options and the same result
 * (`answerOffer`). Each offer from a peer the directory knows is answered to
 * that peer under the offer's request ID:
 *   - handler returned a signed offer → counter-signed, the answer sealed to
 *     the buyer's reply key or published key;
 *   - handler returned `null` (policy decline) → declined;
 *   - the offer was not read or opened, no key to seal the answer to (the
 *     handler is not run), or the handler THREW → rejected, with the text of
 *     the refusal; a sealed offer's rejection reason stays with the seller.
 * `onAnswer` is told each result before the reply is sent; an error it throws
 * goes to `onRefused` and the reply is sent all the same. Returns a function
 * that stops serving.
 */
export function serveBitchatOffers(
    opts: BitchatEndOptions & OfferResponderOptions & { handler: OfferHandler; onAnswer?: (answer: OfferAnswer) => void },
): () => void {
    const end = new BitchatEnd(opts);
    const reply = (peerId: string, requestId: string, kind: number, text: string) =>
        end.send(peerId, { kind, requestId, body: new TextEncoder().encode(text) });
    return end.listen((message, peerId) => {
        if (message.kind !== KIND_OFFER) return;
        void (async () => {
            const answer = await answerOffer(message.body, opts.handler, opts);
            try {
                opts.onAnswer?.(answer);
            } catch (e) {
                opts.onRefused?.(new BitchatFrameError("malformed", `onAnswer threw: ${errorMessage(e)}`));
            }
            if (answer.outcome === "signed") await reply(peerId, message.requestId, KIND_SIGNED, answer.wire);
            else if (answer.outcome === "declined") await reply(peerId, message.requestId, KIND_DECLINED, "");
            else await reply(peerId, message.requestId, KIND_REJECTED, answerRefusalText(answer));
        })().catch((e: unknown) =>
            opts.onRefused?.(new BitchatFrameError("malformed", `reply not sent: ${errorMessage(e)}`)),
        );
    });
}
