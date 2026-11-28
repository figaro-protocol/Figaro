/**
 * A test-side writer of the operation stream's layout
 * (prover/lib/src/operation_stream.rs:53-75), for streams the Rust fixture
 * `test/fixtures/operation-stream-vectors.json` does not carry: a stream
 * that mixes every entry kind, a claim on a root order, a stream fed to
 * `fetchSkippedBatchUses`. `operationStream.test.ts` holds this writer to the
 * encoder's bytes, entry for entry, on the fixture's two claim-bearing
 * streams: its commit, `0x05` (both roles) and claim entries, a claim naming
 * no process design and a first order's claim naming one.
 */
import { concatHex, getAddress, numberToHex, type Hex } from "viem";
import type { SequencerCommitment, SequencerUsageClaim } from "../src/agent/sequencer.js";

export const rep = (byte: string, n: number) => `0x${byte.repeat(n)}` as Hex;

/** `commitment(seed, process_id, cumulative)` of operation_stream_vectors.rs:26. */
export function vectorCommitment(seed: number, processId: Hex, cumulative: bigint): SequencerCommitment {
    return {
        process_id: processId,
        buyer: getAddress(rep("b0", 20)),
        seller: getAddress(rep((0x50 + seed).toString(16), 20)),
        token: getAddress(rep("c0", 20)),
        payment: String(100 * seed),
        running_total: cumulative.toString(),
        checkout_hash: rep((0x40 + seed).toString(16), 32),
        salt: String(seed),
        commit_deadline: "4000000000",
    };
}

// ── A test-side writer of the layout, operation_stream.rs:53-75 ──────

export const u16 = (n: number): Hex => numberToHex(n, { size: 2 });
const word = (n: bigint): Hex => numberToHex(n, { size: 32 });
export const packCommitment = (c: SequencerCommitment): Hex =>
    concatHex([
        c.process_id, c.buyer, c.seller, c.token,
        word(BigInt(c.payment)), word(BigInt(c.running_total)),
        c.checkout_hash, word(BigInt(c.salt)), word(BigInt(c.commit_deadline)),
    ]);
const sig = (seed: string): Hex => concatHex([rep(seed, 32), rep(seed, 32), "0x1b"]);
const words = (ws: Hex[]): Hex => concatHex([u16(ws.length), ...ws]);
const bytesWithLength = (b: Hex): Hex => concatHex([u16((b.length - 2) / 2), b]);

export const commitEntry = (c: SequencerCommitment): Hex => concatHex(["0x01", packCommitment(c), sig("61"), sig("62")]);
export const resolveEntry = (processId: Hex, cs: SequencerCommitment[]): Hex =>
    concatHex(["0x02", processId, sig("63"), u16(cs.length), ...cs.map(packCommitment)]);
export const walletResolveEntry = (processId: Hex, authorization: Hex, cs: SequencerCommitment[]): Hex =>
    concatHex(["0x04", processId, bytesWithLength(authorization), u16(cs.length), ...cs.map(packCommitment)]);
/** What a `0x05` entry says beside its target: the clause id, the stage and the content reference. */
export interface AttestedContent { clauseId: Hex; stage: number; contentRef: Hex }
export const attestEntry = (
    role: number,
    target: SequencerCommitment,
    authorization: Hex,
    { clauseId, stage, contentRef }: AttestedContent = { clauseId: rep("d1", 32), stage: 1, contentRef: rep("d2", 32) },
): Hex =>
    concatHex([
        "0x05", numberToHex(role, { size: 1 }), packCommitment(target),
        clauseId, numberToHex(stage, { size: 1 }), contentRef, bytesWithLength(authorization),
    ]);
/** A usage claim's entry: the order, then the flag byte, then for a first
 *  order's claim the agreement, the process design and the proof
 *  (operation_stream.rs:67-70). */
export function claimEntry(claim: SequencerUsageClaim): Hex {
    const p = claim.provenance;
    const provenance: Hex = p === null
        ? "0x00"
        : concatHex(["0x01", p.agreement_hash, p.process_design_hash, words(p.inclusion_proof)]);
    return concatHex(["0x03", packCommitment(claim.order), provenance]);
}

export const PROCESS = rep("aa", 32);
export const FIRST = vectorCommitment(2, PROCESS, 200n);
export const SECOND = vectorCommitment(3, PROCESS, 500n);
