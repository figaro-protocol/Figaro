/**
 * witnessContent — recover the SUBSTANCE behind an attestation's fingerprint.
 *
 * `AttestationCoordinator` records only `contentRef = keccak256(content)`; the
 * preimage never touches calldata (src/core/attestation/
 * AttestationCoordinator.sol § "Content encoding"). The public half of that
 * seam is readable again because of one convention the attester follows: the
 * content bytes are pinned as a RAW block multihashed with keccak-256, so the
 * CID's digest IS the on-chain `contentRef` and ANY reader derives the address
 * from the event alone. No registry, no pointer, no locator field: the
 * fingerprint is the lookup.
 *
 * A read that resolves nothing is ABSENCE, not an error — a private-
 * disposition field, an erased pin, a payload the attester never published,
 * and a leaf whose substance is sold rather than given all read the same way.
 * Substance withheld from the commons is bought on the data market, never
 * inferred here.
 *
 * The address, the check of the bytes and what counts as absence are the
 * SDK's (`readAttestationContent`, `@figaro-protocol/sdk/derive`), which the
 * site reads through too; this module gives it the runtime's gateway read, and
 * holds the frame the recovered bytes reach a model in.
 */

import { readAttestationContent } from "@figaro-protocol/sdk/derive";
import { frame } from "./dataChannel.mjs";
import { fetchIpfsBytes } from "./ipfsRead.mjs";

/**
 * Resolve a fingerprint to its published content bytes, VERIFYING the bytes
 * hash back to the fingerprint before returning them. A gateway that serves
 * some other block fails the check and reads as absence — the verification is
 * what makes an untrusted gateway an acceptable transport.
 *
 * @returns `{ contentRef, cid, content }` (content as a hex string, `0x` when
 *          the attester filed no bytes), or `null` for absence. Throws when no
 *          gateway served the content and one of them failed.
 */
export function fetchWitnessContent(contentRef, options = {}) {
    return readAttestationContent(contentRef, (cid) => fetchIpfsBytes(cid, options));
}

/** The recovered content of `fetchWitnessContent` inside the data channel's
 *  envelope, as every tool of the runtime hands it to a model. */
export function frameAttestationContent(hit) {
    return frame({ source: "attestation-content", refKind: "cid", ref: hit.cid, content: hit.content });
}
