/**
 * A second implementation of the merkle rules the coordinator and the
 * counter apply, written in a few lines over `@noble/hashes` and never
 * through the SDK. A test that builds a root or a proof with the SDK checks
 * it here, so a change to the SDK's pair order, its tree or its leaf domain
 * fails the test instead of agreeing with itself.
 *
 * The rules restated, from the contracts:
 * - a pair is hashed in ascending order of its two 32-byte values
 *   (OpenZeppelin `MerkleProof.verify`, `Hashes.commutativeKeccak256`, which
 *   `AttestationCoordinator` calls);
 * - a clause leaf is `keccak256(keccak256(clauseKey ‖ dataHash))`
 *   (`AttestationCoordinator._leaf`, `CommitmentTypes.clauseLeaf`);
 * - a tree is built bottom-up over the leaves sorted ascending, pairing
 *   neighbors and promoting an odd last node unchanged.
 */
import { keccak_256 } from "@noble/hashes/sha3";
import { bytesToHex as hex, concatBytes as cat, hexToBytes as bytes } from "./bytes.js";
import { word } from "./hex.js";


/** The UTF-8 bytes of a string, as hex. */
export function utf8Hex(s: string): `0x${string}` {
    return hex(new TextEncoder().encode(s));
}

/** keccak256 of the concatenated hex strings. */
export function keccakHex(...parts: string[]): `0x${string}` {
    return hex(keccak_256(cat(...parts.map(bytes))));
}

/** OpenZeppelin's commutative pair hash: the smaller value first. */
export function pairHash(a: string, b: string): `0x${string}` {
    const [x, y] = BigInt(a) < BigInt(b) ? [a, b] : [b, a];
    return keccakHex(x, y);
}

/** `MerkleProof.verify(proof, root, leaf)`. */
export function ozVerify(root: string, leaf: string, proof: readonly string[]): boolean {
    let computed: string = leaf;
    for (const sibling of proof) computed = pairHash(computed, sibling);
    return BigInt(computed) === BigInt(root);
}

/** A clause leaf: the double keccak of the clause key and the data hash. */
export function clauseLeaf(clauseKey: string, dataHash: string): `0x${string}` {
    return hex(keccak_256(keccak_256(cat(bytes(clauseKey), bytes(dataHash)))));
}

/** A leaf of a process design's own tree, under its own domain. */
export function processDesignLeaf(key: string, dataHash: string): `0x${string}` {
    return keccakHex(keccakHex(keccakHex(utf8Hex("figaro-process-design-leaf")), key, dataHash));
}

/** The root over the leaves, sorted ascending, odd node promoted. */
export function rootOf(leaves: readonly string[]): `0x${string}` {
    if (leaves.length === 0) return word(0);
    let layer = [...leaves].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0));
    while (layer.length > 1) {
        const next: string[] = [];
        for (let i = 0; i < layer.length; i += 2) {
            next.push(i + 1 < layer.length ? pairHash(layer[i], layer[i + 1]) : layer[i]);
        }
        layer = next;
    }
    return layer[0] as `0x${string}`;
}
