/**
 * The usage claims of a batch's operation stream.
 *
 * `FigaroBatchVerifier.settleBatch` takes the stream as calldata, refuses a
 * batch whose bytes do not hash to the proof's committed word, and logs the
 * stream in `BatchOperations` on every call route. The layout is the guest's
 * (`prover/lib/src/operation_stream.rs:52-71`); this reader mirrors its
 * decoder, `decode_operation_stream` (operation_stream.rs:245-350), and
 * keeps only the usage claims. Every other entry is walked by its own
 * length and checked as the Rust decoder checks it, so a claim is never read
 * from bytes that belong to another entry.
 */
import { bytesToHex, getAddress, hexToBytes, isHex, type Hex } from "viem";
import type { SequencerCommitment, SequencerUsageClaim } from "./agent/sequencer.js";

// operation_stream.rs:80-93
const TAG_COMMIT = 0x01;
const TAG_RESOLVE = 0x02;
const TAG_USAGE_CLAIM = 0x03;
const TAG_RESOLVE_BY_WALLET_CODE = 0x04;
const TAG_ATTEST_BY_WALLET_CODE = 0x05;

// operation_stream.rs:86-89, a usage claim's flag byte: the claim names no
// process design, or a process's first order names its process design.
const USAGE_FLAG_NONE = 0x00;
const USAGE_FLAG_PROVENANCE = 0x01;

/** operation_stream.rs:135, `COMMITMENT_BYTES`. */
const COMMITMENT_BYTES = 32 + 20 + 20 + 20 + 32 + 32 + 32 + 32 + 32;
/** operation_stream.rs:137, `SIGNATURE_BYTES`: r(32) s(32) v(1). */
const SIGNATURE_BYTES = 65;

const MAX_UINT256 = (1n << 256n) - 1n;

/** The Rust `Reader` (operation_stream.rs:392-456), with its error words. */
class Reader {
    pos = 0;
    constructor(private readonly data: Uint8Array) {}
    done(): boolean {
        return this.pos >= this.data.length;
    }
    take(n: number): Uint8Array {
        if (this.pos + n > this.data.length) {
            throw new Error(`stream ends at byte ${this.data.length} while ${n} more were needed at byte ${this.pos}`);
        }
        const s = this.data.subarray(this.pos, this.pos + n);
        this.pos += n;
        return s;
    }
    u8(): number {
        return this.take(1)[0];
    }
    /** A big-endian `u16` count or length (operation_stream.rs:416). */
    count(): number {
        const b = this.take(2);
        return (b[0] << 8) | b[1];
    }
    b256(): Hex {
        return bytesToHex(this.take(32));
    }
    u256(): bigint {
        return BigInt(bytesToHex(this.take(32)));
    }
    address(): Hex {
        return getAddress(bytesToHex(this.take(20)));
    }
    /** operation_stream.rs:435-447 and :64-65: the nine fields, packed. */
    commitment(): SequencerCommitment {
        return {
            process_id: this.b256(),
            buyer: this.address(),
            seller: this.address(),
            token: this.address(),
            payment: this.u256().toString(),
            running_total: this.u256().toString(),
            checkout_hash: this.b256(),
            salt: this.u256().toString(),
            commit_deadline: this.u256().toString(),
        };
    }
    /** operation_stream.rs:448-455 and :70: count(2) word(32)*. */
    words(): Hex[] {
        const n = this.count();
        const out: Hex[] = [];
        for (let i = 0; i < n; i++) out.push(this.b256());
        return out;
    }
    /** A resolve's commitments, refused when their payments overflow a word
     *  (operation_stream.rs:355-359, `resolved_running_total`). */
    resolvedCommitments(): void {
        const n = this.count();
        let sum = 0n;
        for (let i = 0; i < n; i++) {
            sum += BigInt(this.commitment().payment);
            if (sum > MAX_UINT256) throw new Error("a resolve whose payments overflow");
        }
    }
}

/**
 * Read every usage claim a batch's operation stream carries, in the order
 * the guest applied them, each in the wire form
 * `SequencerClient.submitUsageClaim` sends: the claim whole, its order and,
 * for a process's first order, the provenance it names with its proof, so it
 * can be sent again without the agreement.
 *
 * Strict as `decode_operation_stream` is: an unknown tag, attester role or
 * usage claim flag, a short read, a trailing byte, an entry out of its place (a
 * commit or resolve after a `0x05` or a `0x03`, a `0x05` after a `0x03`),
 * a resolve whose payments overflow a word, or input that is not hex of
 * whole bytes throws. No partial list is returned.
 */
export function usageClaimsOfOperationStream(stream: Hex): SequencerUsageClaim[] {
    if (!isHex(stream, { strict: true }) || stream.length % 2 !== 0) {
        throw new Error("an operation stream is hex of whole bytes");
    }
    const r = new Reader(hexToBytes(stream));
    const claims: SequencerUsageClaim[] = [];
    let attestations = 0;
    while (!r.done()) {
        const tag = r.u8();
        switch (tag) {
            case TAG_COMMIT: // operation_stream.rs:255-264, :54
                if (claims.length > 0 || attestations > 0) throw new Error("a commit after a usage claim or a wallet-code attestation");
                r.take(COMMITMENT_BYTES + 2 * SIGNATURE_BYTES);
                break;
            case TAG_RESOLVE: // operation_stream.rs:265-284, :55
                if (claims.length > 0 || attestations > 0) throw new Error("a resolve after a usage claim or a wallet-code attestation");
                r.take(32 + SIGNATURE_BYTES);
                r.resolvedCommitments();
                break;
            case TAG_RESOLVE_BY_WALLET_CODE: // operation_stream.rs:285-305, :57
                if (claims.length > 0 || attestations > 0) throw new Error("a resolve after a usage claim or a wallet-code attestation");
                r.take(32);
                r.take(r.count());
                r.resolvedCommitments();
                break;
            case TAG_ATTEST_BY_WALLET_CODE: { // operation_stream.rs:306-327, :59-61
                if (claims.length > 0) throw new Error("a wallet-code attestation after a usage claim");
                const role = r.u8();
                if (role !== 0x00 && role !== 0x01) {
                    throw new Error(`unknown attester role 0x${role.toString(16).padStart(2, "0")}`);
                }
                r.take(COMMITMENT_BYTES + 32 + 1 + 32);
                r.take(r.count());
                attestations++;
                break;
            }
            case TAG_USAGE_CLAIM: { // operation_stream.rs:328-339, :56, :67-70
                const order = r.commitment();
                const flag = r.u8();
                if (flag === USAGE_FLAG_NONE) {
                    claims.push({ order, provenance: null });
                } else if (flag === USAGE_FLAG_PROVENANCE) {
                    const agreementHash = r.b256();
                    const processDesignHash = r.b256();
                    claims.push({ order, provenance: { agreement_hash: agreementHash, process_design_hash: processDesignHash, inclusion_proof: r.words() } });
                } else {
                    throw new Error(`unknown usage claim flag 0x${flag.toString(16).padStart(2, "0")}`);
                }
                break;
            }
            default:
                throw new Error(`unknown stream tag 0x${tag.toString(16).padStart(2, "0")} at byte ${r.pos - 1}`);
        }
    }
    return claims;
}
