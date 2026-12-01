/**
 * agreement.ts — clause-agreement + merkle root + inclusion proofs.
 *
 * An Agreement is the off-chain semantic layer whose merkle root becomes the
 * on-chain `checkoutHash` in the signed Commitment struct. Each clause (clause
 * clause) is a leaf; inclusion proofs let runtime attestations prove their
 * content was committed to at contract-signing time.
 *
 * Leaf format: `keccak256(keccak256(clauseKey || hashClauseData))` (double-hashed
 * for leaf/node domain separation) where
 *   - `clauseKey` = the clause's on-chain identity, `keccak256` of the
 *      canonical spec without `block` (`computeClauseKey(spec)` in discovery.ts, the
 *      key the list of keys (clause kind) registers), used DIRECTLY as the leaf id. The
 *      reserved provenance leaf uses `PROVENANCE_LEAF_KEY` the same way.
 *   - `hashClauseData` = `keccak256(canonicalJSON(clause.data))`
 *
 * The topology leaf (`Agreement.follows`, the orders an order follows) has a
 * shape of its own: `keccak256(keccak256(TOPOLOGY_LEAF_DOMAIN ‖ uint256(n) ‖
 * dataHash))`, a 96-byte inner preimage no clause key can reproduce
 * (`computeTopologyLeaf`).
 *
 * Merkle tree: OpenZeppelin-style sorted-pair hashing. Leaves are sorted
 * lexicographically; pair hash = `keccak256(min(a,b) || max(a,b))`. Odd leaves
 * promote to the next layer unpaired. Inclusion proofs verify on-chain via
 * `MerkleProof.verify`.
 */

import { keccak256, toHex, concat, numberToHex, hexToBytes, type Hex } from "viem";
import { ZERO_BYTES32 } from "./commitments.js";
import { isBytes32Hex } from "./types.js";

// ── Core types ──────────────────────────────────────────────────────────────

/**
 * A single clause in the agreement. The clause key identifies the vocabulary
 * (registered in the list of keys under the clause kind); data is the clause content per that clause.
 *
 * A clause is one of two forms, and the merkle leaf is identical either way
 * (`computeClauseLeaf` needs only the data FINGERPRINT):
 *   - PLAINTEXT — `data` is present. The normal form; used for `public`
 *     clauses (the free coordination commons) and by whoever authored a
 *     private one.
 *   - CONTENT-WITHHELD — `dataHash` is present instead of `data`. A `private`
 *     clause's plaintext (the paid edge) stays off every public surface; a
 *     party carrying only the fingerprint can still build and verify the
 *     agreement root. Produce one with `withholdClauseContent`.
 * Exactly one of `data` / `dataHash` is set.
 */
export interface AgreementClause {
    /** The clause KEY — the 32-byte hex identity the list of keys (clause kind) registers,
     *  `keccak256` of the canonical spec without `block` (`computeClauseKey`).
     *  Never a name: a spec's `clauseId` and `version` are its own
     *  presentation fields, read from the spec the key resolves to. */
    clause: Hex;
    /** The clause content, canonical-JSON-hashed into the merkle leaf. Absent
     *  for a content-withheld clause (see `dataHash`). */
    data?: Record<string, unknown>;
    /** The clause's data FINGERPRINT (`keccak256` of its canonical-JSON bytes),
     *  carried in place of `data` for a content-withheld `private` clause. */
    dataHash?: Hex;
}

/**
 * The signed agreement. Parties compose clauses from registered clauses, sort
 * by clause key, and sign the merkle root of the leaves.
 */
export interface Agreement {
    version: "a1";
    buyer: `0x${string}`;
    seller: `0x${string}`;
    clauses: AgreementClause[];
    /** Where this agreement came from at design time: the registered
     *  agreement (`agreementHash`, the agreement key in the list of keys) the order's
     *  entry binds, and the registered assembly (`processDesignHash`, the
     *  the process design key in the list of keys) the entry sits in. Carried by the agreement
     *  FORMAT as one reserved leaf (`PROVENANCE_LEAF_KEY`), never by a
     *  clause. Checkout writes it from the entry the order instantiates; a
     *  design cannot carry it, since neither hash can appear inside the
     *  composition it hashes. Every process instantiates an assembly, so a
     *  signed agreement carries it; an agreement built without a design (a
     *  test fixture, a bare pair) leaves it absent and has no provenance
     *  leaf. */
    provenance?: AgreementProvenance;
    /** The orders this order follows: their FigaroCore order hashes, in the
     *  order the design names them, empty for the process's root. Carried by
     *  the agreement FORMAT as one leaf of a shape of its own
     *  (`computeTopologyLeaf`), never by a clause. Checkout writes it from the
     *  assembly entry the order instantiates (`ProcessDesignAgreement.follows`,
     *  local labels there, order hashes here), as it writes the provenance; a
     *  registered agreement carries none, since who follows whom is the
     *  assembly's. An agreement built from a design carries it, an empty list
     *  included, so absence never reads as "no edges"; an agreement built
     *  without a design (a test fixture, a bare pair) leaves it absent and has
     *  no topology leaf. */
    follows?: Hex[];
}

/** The two design-time keys the provenance leaf names: the registered
 *  agreement and the registered assembly an order instantiates. */
export interface AgreementProvenance {
    agreementHash: Hex;
    processDesignHash: Hex;
}

// ── The provenance leaf — the agreement format's own, not a clause ──────────

/** The label the reserved leaf's key is the hash of. Not a clause: a clause's
 *  key is `keccak256` of its spec's canonical bytes without `block` (a JSON object), this is
 *  `keccak256(bytes(label))` of a bare string no spec serializes to. */
export const PROVENANCE_LEAF_LABEL = "figaro-agreement-provenance";

/** The reserved leaf key, fixed by the agreement format and mirrored in
 *  `UsageCounter.provenanceLeaf()` and the guest: the one leaf whose content
 *  is reproduced from the agreement and assembly claimed rather than read
 *  from a spec. */
export const PROVENANCE_LEAF_KEY: Hex = keccak256(toHex(PROVENANCE_LEAF_LABEL));

// Every 32-byte value the format reads below is checked by `isBytes32Hex` (./types.ts).

/** The provenance leaf's committed bytes — canonical JSON of the two keys,
 *  `{"agreementHash":"0x<64 lowercase hex>","processDesignHash":"0x<64 lowercase hex>"}` —
 *  exactly what the counter reproduces from the claimed keys
 *  (`UsageCounter.recordUse`, for a process's first order) and the guest
 *  reproduces for a batch claim. */
export function provenanceLeafBytes(agreementHash: Hex, processDesignHash: Hex): Hex {
    if (!isBytes32Hex(agreementHash)) {
        throw new Error(`provenance agreementHash is not a 32-byte hex hash: ${agreementHash}`);
    }
    if (!isBytes32Hex(processDesignHash)) {
        throw new Error(`provenance processDesignHash is not a 32-byte hex hash: ${processDesignHash}`);
    }
    return toHex(new TextEncoder().encode(canonicalize({
        agreementHash: agreementHash.toLowerCase(),
        processDesignHash: processDesignHash.toLowerCase(),
    })));
}

/** The provenance leaf: the clause-leaf convention over the reserved key. */
export function computeProvenanceLeaf(agreementHash: Hex, processDesignHash: Hex): Hex {
    return keccak256(keccak256(concat([PROVENANCE_LEAF_KEY, provenanceContentRef(agreementHash, processDesignHash)])));
}

/** The provenance leaf's fingerprint — `keccak256(provenanceLeafBytes(…))`:
 *  the leaf's clause data hash, and the `contentRef` of an attestation that
 *  re-asserts it. A reader links a provenance attestation to its agreement
 *  and assembly by computing this for a registered pair and comparing. */
export function provenanceContentRef(agreementHash: Hex, processDesignHash: Hex): Hex {
    return keccak256(provenanceLeafBytes(agreementHash, processDesignHash));
}

/** The two keys a provenance leaf's bytes name, or null when the bytes are
 *  not the format's own (`provenanceLeafBytes` of two 32-byte hashes,
 *  byte for byte). The leaf has no clause spec; this is its one decoder. */
export function decodeProvenanceContent(content: Hex): AgreementProvenance | null {
    if (!/^0x([0-9a-fA-F]{2})*$/.test(content)) return null;
    let text: string;
    try {
        // The content is whole bytes of hex (checked above); a value that
        // is no UTF-8 is refused by the decoder.
        text = new TextDecoder("utf-8", { fatal: true }).decode(hexToBytes(content));
    } catch {
        return null;
    }
    const match = /^\{"agreementHash":"(0x[0-9a-f]{64})","processDesignHash":"(0x[0-9a-f]{64})"\}$/.exec(text);
    if (!match) return null;
    const agreementHash = match[1] as Hex;
    const processDesignHash = match[2] as Hex;
    return provenanceLeafBytes(agreementHash, processDesignHash).toLowerCase() === content.toLowerCase()
        ? { agreementHash, processDesignHash }
        : null;
}

// ── The topology leaf — the agreement format's own, in a shape of its own ───

/** The label the topology leaf's domain is the hash of — a bare string no
 *  spec serializes to, as the provenance and assembly labels are. */
export const TOPOLOGY_LEAF_LABEL = "figaro-agreement-topology";

/** The domain mixed into the topology leaf, `keccak256("figaro-agreement-topology")`.
 *  No contract and no proof program holds it: the leaf is read by the
 *  parties and the readers that rebuild the root, never attested and never
 *  counted. An assembly leaf's inner preimage is also 96 bytes (domain, key,
 *  data hash), and it is kept apart from the topology leaf by its first
 *  word, the domain: `PROCESS_LEAF_DOMAIN` (`keccak256("figaro-assembly-leaf")`,
 *  sdk/src/assembly.ts) against this one. */
export const TOPOLOGY_LEAF_DOMAIN: Hex = keccak256(toHex(TOPOLOGY_LEAF_LABEL));

/** The topology leaf's committed bytes — canonical JSON of the edges,
 *  `{"follows":["0x<64 lowercase hex>",…]}`, in the order given (`[]` for a
 *  root). Throws when `follows` is not a list, when an edge is not a 32-byte
 *  hash, or when one edge is named twice: such a topology is not well
 *  formed, and the sign gate refuses it (`validateCommitmentAgreement`). */
export function topologyLeafBytes(follows: readonly Hex[]): Hex {
    if (!Array.isArray(follows)) throw new Error("topology follows is not a list of order hashes");
    const seen = new Set<string>();
    const edges = follows.map((edge) => {
        if (!isBytes32Hex(edge)) {
            throw new Error(`topology edge is not a 32-byte order hash: ${String(edge)}`);
        }
        const lower = edge.toLowerCase();
        if (seen.has(lower)) throw new Error(`topology names order ${lower} twice`);
        seen.add(lower);
        return lower;
    });
    return toHex(new TextEncoder().encode(canonicalize({ follows: edges })));
}

/** The topology leaf's data hash — `keccak256(topologyLeafBytes(follows))`. */
export function topologyContentRef(follows: readonly Hex[]): Hex {
    return keccak256(topologyLeafBytes(follows));
}

/** The topology leaf: `keccak256(keccak256(TOPOLOGY_LEAF_DOMAIN ‖ uint256(n) ‖
 *  dataHash))`, `n` the number of edges as a 32-byte big-endian word. The
 *  inner preimage is 96 bytes where a clause leaf's (a clause key and a data
 *  hash) is 64, so no clause key, registered or not, reproduces it: no
 *  attestation and no usage claim opens it. The outer hash keeps every leaf
 *  apart from an internal node, as for every leaf of the format. */
export function computeTopologyLeaf(follows: readonly Hex[]): Hex {
    const dataHash = topologyContentRef(follows);
    return keccak256(keccak256(concat([TOPOLOGY_LEAF_DOMAIN, numberToHex(follows.length, { size: 32 }), dataHash])));
}

// ── Canonical serialization ─────────────────────────────────────────────────

/** Each key is written as an own property (`Object.defineProperty`): an
 *  assignment to `__proto__` on a plain object sets its prototype instead,
 *  and the key would drop out of the bytes, so two contents differing only
 *  there would share one hash. The guest reads the key as any other. */
function sortedReplacer(_key: string, value: unknown): unknown {
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
        return Object.keys(value as Record<string, unknown>)
            .sort()
            .reduce<Record<string, unknown>>((acc, k) => {
                Object.defineProperty(acc, k, {
                    value: (value as Record<string, unknown>)[k],
                    enumerable: true,
                    writable: true,
                    configurable: true,
                });
                return acc;
            }, {});
    }
    return value;
}

/**
 * Deterministic JSON serialization: sorted object keys at every depth,
 * preserved array order, no whitespace. THE one canonical-JSON convention —
 * agreement clauses, agreement documents (`agreementHashOf`) and the
 * assembly's entry and terms leaves hash this form, and it is the byte form the reference tooling PINS a clause
 * spec in. The clause key (`computeClauseKey`) is the hash of this form of
 * the spec without its top-level `block`; a clause reader parses what it
 * fetched and recomputes it (`anchorClauseSpec`), so the byte form a spec is
 * pinned in does not change its key. The serialized value must carry
 * no bigints.
 */
export function canonicalize(value: unknown): string {
    return JSON.stringify(value, sortedReplacer);
}

/** keccak256 over the canonical serialization. A clause spec's key is this
 *  hash of the spec without its `block` (`computeClauseKey`). */
export function canonicalContentHash(value: unknown): Hex {
    return keccak256(toHex(canonicalize(value)));
}

// ── Merkle primitives ───────────────────────────────────────────────────────

/**
 * Return the on-chain `clauseData` bytes for an agreement clauseEntry: the
 * canonical JSON of the clause data. The chain merkle-binds the clause data hash
 * and never sees these bytes, but they are what a party pins to IPFS (plaintext
 * for a public clause, encrypted for a private one) and what
 * `hashClauseData` fingerprints. No clause spec is consulted — specs live ONLY
 * in the list of keys under the clause kind (→ IPFS), never bundled into the SDK. A never-seen clause
 * hashes the same way as any other. Throws for a content-withheld clauseEntry: its
 * plaintext is not available, only its `dataHash`.
 */
export function getClauseDataBytes(clauseEntry: AgreementClause): Hex {
    if (clauseEntry.data === undefined) {
        throw new Error(
            `Clause ${clauseEntry.clause} is content-withheld (dataHash only) — its plaintext bytes are not available`,
        );
    }
    return toHex(new TextEncoder().encode(canonicalize(clauseEntry.data)));
}

/**
 * The clause's data FINGERPRINT — `keccak256` of its canonical-JSON bytes.
 * This is the ONLY thing the merkle leaf (and the on-chain `clauseDataHash`
 * argument to the attest calls) needs, so a `private` clause's
 * plaintext never has to be present to build or verify the agreement root. For
 * a content-withheld clause the fingerprint is carried directly (`dataHash`);
 * otherwise it is computed from the plaintext.
 */
export function hashClauseData(clauseEntry: AgreementClause): Hex {
    if (clauseEntry.dataHash !== undefined) {
        // A clause carries EITHER plaintext `data` OR a content-withheld
        // `dataHash` — never both. The merkle leaf uses `dataHash` verbatim
        // while a review surface renders `data`, so a clause carrying both
        // would sign one thing and show another. Refuse it at the hashing
        // locus, so no consumer (leaf, root, sign gate) can pass it.
        if (clauseEntry.data !== undefined) {
            throw new Error(
                `Clause ${clauseEntry.clause} carries both plaintext data and a dataHash fingerprint — exactly one is allowed`,
            );
        }
        // A fingerprint is a keccak256: 32 bytes, as the chain's `bytes32`
        // takes it. A longer one would let a withheld entry rebuild a leaf
        // whose inner preimage is longer than a clause leaf's, such as the
        // topology leaf (`computeTopologyLeaf`).
        if (!isBytes32Hex(clauseEntry.dataHash)) {
            throw new Error(`Clause ${clauseEntry.clause} dataHash is not a 32-byte hex hash: ${String(clauseEntry.dataHash)}`);
        }
        return clauseEntry.dataHash;
    }
    return keccak256(getClauseDataBytes(clauseEntry));
}

/**
 * Convert a clause to its CONTENT-WITHHELD form: replace the plaintext `data`
 * with its fingerprint `dataHash`. The withheld clause contributes the exact
 * same merkle leaf, so the agreement root is unchanged — a party can publish or
 * verify the agreement's structure while keeping a `private` clause's plaintext
 * (the paid-edge data) off every public surface.
 */
export function withholdClauseContent(clauseEntry: AgreementClause): AgreementClause {
    return { clause: clauseEntry.clause, dataHash: hashClauseData(clauseEntry) };
}

/**
 * Compute one merkle leaf:
 * `keccak256(keccak256(clauseId || hashClauseData))` — the inner hash binds the
 * clause, the outer hash DOMAIN-SEPARATES leaves from internal nodes (OZ
 * double-hash convention: a leaf preimage is 32 bytes, an internal node's is 64,
 * so no internal node can ever be replayed as a leaf). Uses `hashClauseData`,
 * so a plaintext and a content-withheld clause for the same content produce the
 * identical leaf, and leaves computed off-chain match the coordinator's
 * reconstruction during inclusion-proof verification.
 */
export function computeClauseLeaf(clauseEntry: AgreementClause): Hex {
    if (!isBytes32Hex(clauseEntry.clause)) {
        throw new Error(`Clause key is not 32 bytes: ${clauseEntry.clause}`);
    }
    return keccak256(keccak256(concat([clauseEntry.clause, hashClauseData(clauseEntry)])));
}

function hashPair(a: Hex, b: Hex): Hex {
    return a.toLowerCase() < b.toLowerCase()
        ? keccak256(concat([a, b]))
        : keccak256(concat([b, a]));
}

/** The leaves of a tree in the order it is built: lexicographic on the
 *  lowercased hex, the order every root and proof here assumes. */
export function sortLeaves(leaves: readonly Hex[]): Hex[] {
    return [...leaves].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
}

/** The sorted-pair merkle root over leaves already in `sortLeaves` order —
 *  the one tree builder: an agreement's root (`computeCheckoutHash`) and an
 *  assembly's (`processDesignHashOf`) are both this function. A one-leaf
 *  tree's root is its leaf; an empty tree's is bytes32(0). */
export function buildMerkleRoot(leaves: readonly Hex[]): Hex {
    if (leaves.length === 0) return ZERO_BYTES32;
    let layer: Hex[] = [...leaves];
    while (layer.length > 1) {
        const next: Hex[] = [];
        for (let i = 0; i < layer.length; i += 2) {
            next.push(i + 1 < layer.length ? hashPair(layer[i], layer[i + 1]) : layer[i]);
        }
        layer = next;
    }
    return layer[0];
}

// ── Public API ──────────────────────────────────────────────────────────────

/**
 * Compute the `checkoutHash` for an Agreement: merkle root over sorted
 * clause leaves. The checkout hash IS the merkle root — there is no separate
 * "root" object. Empty agreements return bytes32(0).
 */
export function computeCheckoutHash(agreement: Agreement): Hex {
    return buildMerkleRoot(agreementLeaves(agreement));
}

/** Every leaf of the agreement, sorted as the tree is built: one per clause,
 *  plus the reserved provenance leaf when the agreement names the design it
 *  instantiates, plus the topology leaf when it carries `follows`. */
export function agreementLeaves(agreement: Agreement): Hex[] {
    const keys = distinctClauseKeys(agreement.clauses.map((s) => s.clause));
    // The format's own leaves are built from `provenance` and `follows`,
    // never from a clause entry: an entry under either reserved key could
    // stand in for them and hide the design or the order links an agreement
    // carries.
    const reserved = keys.find((k) => k === PROVENANCE_LEAF_KEY.toLowerCase() || k === TOPOLOGY_LEAF_DOMAIN.toLowerCase());
    if (reserved !== undefined) {
        throw new Error(`Clause key ${reserved} is a reserved format key, never a clause`);
    }
    const leaves = agreement.clauses.map(computeClauseLeaf);
    if (agreement.provenance !== undefined) {
        leaves.push(computeProvenanceLeaf(agreement.provenance.agreementHash, agreement.provenance.processDesignHash));
    }
    if (agreement.follows !== undefined) leaves.push(computeTopologyLeaf(agreement.follows));
    return sortLeaves(leaves);
}

/** An agreement's clause keys, lowercased; throws when two of them are one
 *  key: a tree holds one leaf per clause. */
export function distinctClauseKeys(clauseKeys: readonly string[]): string[] {
    const keys = clauseKeys.map((k) => k.toLowerCase());
    const dupes = keys.filter((k, i) => keys.indexOf(k) !== i);
    if (dupes.length > 0) {
        throw new Error(`Duplicate clause keys in agreement: ${[...new Set(dupes)].join(", ")}`);
    }
    return keys;
}

/**
 * Build an inclusion proof for a given clause. Returns the leaf and the
 * sibling hashes walking the tree toward the root. Throws if the clause is
 * absent from the agreement.
 *
 * @param clauseKey The clause KEY — `clauseEntry.clause`, the same bytes32
 *        the attest calls (`attestAsSeller`/`attestAsBuyer`) take as their
 *        `clauseId`. Compared case-insensitively.
 */
export function buildSignedClauseInclusionProof(
    agreement: Agreement,
    clauseKey: Hex,
): { leaf: Hex; proof: Hex[] } {
    const clauseEntry = agreement.clauses.find((s) => s.clause.toLowerCase() === clauseKey.toLowerCase());
    if (!clauseEntry) {
        throw new Error(`Clause not found: ${clauseKey}`);
    }
    return buildLeafInclusionProof(agreementLeaves(agreement), computeClauseLeaf(clauseEntry));
}

/**
 * Build the inclusion proof of the reserved provenance leaf — what
 * `UsageCounter.recordUse` and the batch path's usage claim verify against
 * the signed root for a process's first order.
 * Throws if the agreement names no design.
 */
export function buildProvenanceInclusionProof(agreement: Agreement): { leaf: Hex; proof: Hex[] } {
    if (agreement.provenance === undefined) {
        throw new Error("Agreement names no assembly: no provenance leaf to prove");
    }
    const { agreementHash, processDesignHash } = agreement.provenance;
    return buildLeafInclusionProof(agreementLeaves(agreement), computeProvenanceLeaf(agreementHash, processDesignHash));
}

/**
 * The attestation inputs of the provenance leaf, in the shape the attest
 * helpers take (`attestAsBuyer` / `executeAction`'s `inputs.attestation`,
 * beside the caller's `target`): the reserved key where a clause key goes,
 * the leaf's fingerprint as both `clauseDataHash` and `contentRef` (the
 * attestation re-asserts the committed leaf), its inclusion proof, and stage
 * 0. The buyer files it while the process is open, as every attestation is; the data corpus links the process
 * to its registered agreement and assembly through that attestation. Throws if the agreement names no
 * design.
 */
export function provenanceLeafAttestation(agreement: Agreement): {
    clauseId: Hex;
    stage: number;
    clauseDataHash: Hex;
    proof: Hex[];
    contentRef: Hex;
} {
    const { proof } = buildProvenanceInclusionProof(agreement);
    const { agreementHash, processDesignHash } = agreement.provenance as AgreementProvenance;
    const clauseDataHash = provenanceContentRef(agreementHash, processDesignHash);
    return { clauseId: PROVENANCE_LEAF_KEY, stage: 0, clauseDataHash, proof, contentRef: clauseDataHash };
}

/** The sorted-pair inclusion proof of `targetLeaf` among leaves already in
 *  `sortLeaves` order — the one proof builder, beside `buildMerkleRoot`. */
export function buildLeafInclusionProof(sortedLeaves: readonly Hex[], targetLeaf: Hex): { leaf: Hex; proof: Hex[] } {
    let idx = sortedLeaves.findIndex((l) => l.toLowerCase() === targetLeaf.toLowerCase());
    if (idx < 0) throw new Error("Internal error: leaf not in sorted tree");
    const proof: Hex[] = [];
    let layer: Hex[] = [...sortedLeaves];
    while (layer.length > 1) {
        const siblingIdx = idx % 2 === 0 ? idx + 1 : idx - 1;
        if (siblingIdx < layer.length) {
            proof.push(layer[siblingIdx]);
        }
        const next: Hex[] = [];
        for (let i = 0; i < layer.length; i += 2) {
            next.push(i + 1 < layer.length ? hashPair(layer[i], layer[i + 1]) : layer[i]);
        }
        layer = next;
        idx = Math.floor(idx / 2);
    }
    return { leaf: targetLeaf, proof };
}

/**
 * Verify an inclusion proof against a root. Mirrors the on-chain OZ
 * `MerkleProof.verify` so receipts produced here validate identically
 * off-chain and on-chain.
 */
export function verifyInclusionProof(
    root: Hex,
    leaf: Hex,
    proof: readonly Hex[],
): boolean {
    let computed = leaf;
    for (const sibling of proof) {
        computed = hashPair(computed, sibling);
    }
    return computed.toLowerCase() === root.toLowerCase();
}
