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
 * The fingerprint→address derivation is `witnessContentCid`
 * (`@figaro-protocol/sdk/derive` — pure, no I/O); this module holds the
 * runtime's half: the gateway read that verifies the bytes hash back, and the
 * frame the recovered bytes reach a model in.
 */

import { anchorAttestationContent, isBytes32Hex } from "@figaro-protocol/sdk";
import { witnessContentCid } from "@figaro-protocol/sdk/derive";
import { toHex } from "viem";
import { frame } from "./dataChannel.mjs";
import { fetchIpfsBytes } from "./ipfsRead.mjs";

/**
 * Resolve a fingerprint to its published content bytes, VERIFYING the bytes
 * hash back to the fingerprint before returning them. A gateway that serves
 * some other block fails the check and reads as absence — the verification is
 * what makes an untrusted gateway an acceptable transport.
 *
 * @returns `{ contentRef, cid, content }` (content as a hex string), or `null`
 *          for absence. Throws only when every gateway failed to answer.
 */
export async function fetchWitnessContent(contentRef, options = {}) {
    if (!isBytes32Hex(contentRef)) return null;
    const cid = witnessContentCid(contentRef);
    const bytes = await fetchIpfsBytes(cid, options);
    if (bytes === null || bytes.byteLength === 0) return null;
    const content = anchorAttestationContent(toHex(bytes), contentRef);
    if (content === null) return null;
    return { contentRef: contentRef.toLowerCase(), cid, content };
}

/** The recovered content of `fetchWitnessContent` inside the data channel's
 *  envelope, as every tool of the runtime hands it to a model. */
export function frameAttestationContent(hit) {
    return frame({ source: "attestation-content", refKind: "cid", ref: hit.cid, content: hit.content });
}
