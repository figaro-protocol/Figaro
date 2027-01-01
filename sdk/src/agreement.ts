/**
 * agreement.ts — clause-agreement + merkle root + inclusion proofs.
 *
 * An Agreement is the off-chain semantic layer whose merkle root becomes the
 * on-chain `checkoutHash` in the signed Commitment struct. Each clause (clause
 * clause) is a leaf; an inclusion proof shows that the clause an attestation
 * names, with its committed data, was signed; it says nothing of `contentRef`.
 *
 * Leaf format: `keccak256(keccak256(clauseKey || hashClauseData))` (double-hashed
 * for leaf/node domain separation) where
 *   - `clauseKey` = the clause's on-chain identity, `keccak256` of the
 *      canonical spec without `block` (`computeClauseKey(spec)` in discovery.ts, the
 *      key the list of keys (clause kind) registers), used DIRECTLY as the leaf id. The
 *      reserved provenance leaf uses `PROVENANCE_LEAF_KEY` the same way.
 *   - `hashClauseData` = `keccak256(canonicalJSON(clause.data))` for a clause
 *      whose committed set is public, and for every private entry signed
 *      before the field tree (format 1); for a private entry built now, the
 *      hash of the set's FIELD TREE (its present names and its root), one leaf per field under a blinding
 *      value of its own (format 2, `clauseFieldTree`), so one field is
 *      disclosed and checked alone (`discloseClauseField`)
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
import { hasLoneSurrogate, hexEqual, isPlainRecord, isBytes32Hex, isBytesHex } from "./types.js";
import type { ClauseSpec } from "./clauses/spec.js";
import { validateContent } from "./clauses/validate.js";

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
    /** The clause's data FINGERPRINT (`hashClauseData`), carried in place of
     *  `data` for a content-withheld `private` clause. */
    dataHash?: Hex;
    /** Present, as 2, on a plaintext entry whose data is hashed as a FIELD
     *  TREE (`clauseFieldTree`): the entry of a clause whose committed set
     *  is private, built by `buildOrderAgreement` from its spec. Absent on a
     *  public clause's entry and on every private entry signed before the
     *  field tree, whose data hash is `keccak256` of the canonical bytes of
     *  the whole set (format 1). Always beside `blindingField`. */
    dataHashFormat?: 2;
    /** Format 2 only: the name of the set's blinding field, the key of
     *  `data` whose value (drawn fresh for each commitment) every field's own
     *  blinding value is derived from (`clauseFieldBlinding`). */
    blindingField?: string;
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
     *  entry binds, and the registered process design (`processDesignHash`, the
     *  the process design key in the list of keys) the entry sits in. Carried by the agreement
     *  FORMAT as one reserved leaf (`PROVENANCE_LEAF_KEY`), never by a
     *  clause. Checkout writes it from the entry the order instantiates; a
     *  design cannot carry it, since neither hash can appear inside the
     *  composition it hashes. Every process instantiates a process design, so a
     *  signed agreement carries it; an agreement built without a design (a
     *  test fixture, a bare pair) leaves it absent and has no provenance
     *  leaf. */
    provenance?: AgreementProvenance;
    /** The orders this order follows: their FigaroCore order hashes, in the
     *  order the design names them, empty for the process's root. Carried by
     *  the agreement FORMAT as one leaf of a shape of its own
     *  (`computeTopologyLeaf`), never by a clause. Checkout writes it from the
     *  process design entry the order instantiates (`ProcessDesignAgreement.follows`,
     *  local labels there, order hashes here), as it writes the provenance; a
     *  registered agreement carries none, since who follows whom is the
     *  process design's. An agreement built from a design carries it, an empty list
     *  included, so absence never reads as "no edges"; an agreement built
     *  without a design (a test fixture, a bare pair) leaves it absent and has
     *  no topology leaf. */
    follows?: Hex[];
}

/** The two design-time keys the provenance leaf names: the registered
 *  agreement and the registered process design an order instantiates. */
export interface AgreementProvenance {
    agreementHash: Hex;
    processDesignHash: Hex;
}

// ── The provenance leaf — the agreement format's own, not a clause ──────────

/** The label the reserved leaf's key is the hash of. Not a clause: a clause's
 *  key is `keccak256` of its spec's canonical bytes without `block` (a JSON object), this is
 *  `keccak256(bytes(label))` of a bare string no spec serializes to. */
export const PROVENANCE_LEAF_LABEL = "figaro-agreement-provenance";

/** The reserved leaf key, fixed by the agreement format: the one leaf whose
 *  content is reproduced from the agreement and process design named rather
 *  than read from a spec. A party attests to it as to a clause, under this
 *  key. */
export const PROVENANCE_LEAF_KEY: Hex = keccak256(toHex(PROVENANCE_LEAF_LABEL));

// Every 32-byte value the format reads below is checked by `isBytes32Hex` (./types.ts).

/** The provenance leaf's committed bytes — canonical JSON of the two keys,
 *  `{"agreementHash":"0x<64 lowercase hex>","processDesignHash":"0x<64 lowercase hex>"}` —
 *  exactly what a reader reproduces from the two keys. */
export function provenanceLeafBytes(agreementHash: Hex, processDesignHash: Hex): Hex {
    if (!isBytes32Hex(agreementHash)) {
        throw new Error(`provenance agreementHash is not a 32-byte hex hash: ${agreementHash}`);
    }
    if (!isBytes32Hex(processDesignHash)) {
        throw new Error(`provenance processDesignHash is not a 32-byte hex hash: ${processDesignHash}`);
    }
    return canonicalBytes({
        agreementHash: agreementHash.toLowerCase(),
        processDesignHash: processDesignHash.toLowerCase(),
    });
}

/** The provenance leaf: the clause-leaf convention over the reserved key. */
export function computeProvenanceLeaf(agreementHash: Hex, processDesignHash: Hex): Hex {
    return leafOf(PROVENANCE_LEAF_KEY, provenanceContentRef(agreementHash, processDesignHash));
}

/** The provenance leaf's fingerprint — `keccak256(provenanceLeafBytes(…))`:
 *  the leaf's clause data hash, and the `contentRef` of an attestation that
 *  re-asserts it. A reader links a provenance attestation to its agreement
 *  and process design by computing this for a registered pair and comparing. */
export function provenanceContentRef(agreementHash: Hex, processDesignHash: Hex): Hex {
    return keccak256(provenanceLeafBytes(agreementHash, processDesignHash));
}

/** The two keys a provenance leaf's bytes name, or null when the bytes are
 *  not the format's own (`provenanceLeafBytes` of two 32-byte hashes,
 *  byte for byte). The leaf has no clause spec; this is its one decoder. */
export function decodeProvenanceContent(content: Hex): AgreementProvenance | null {
    if (!isBytesHex(content)) return null;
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
    return hexEqual(provenanceLeafBytes(agreementHash, processDesignHash), content)
        ? { agreementHash, processDesignHash }
        : null;
}

// ── The topology leaf — the agreement format's own, in a shape of its own ───

/** The label the topology leaf's domain is the hash of — a bare string no
 *  spec serializes to, as the provenance and process design labels are. */
export const TOPOLOGY_LEAF_LABEL = "figaro-agreement-topology";

/** The domain mixed into the topology leaf, `keccak256("figaro-agreement-topology")`.
 *  No contract and no proof program holds it: the leaf is read by the
 *  parties and the readers that rebuild the root, never attested and never
 *  counted. A process design leaf's inner preimage is also 96 bytes (domain, key,
 *  data hash), and it is kept apart from the topology leaf by its first
 *  word, the domain: `PROCESS_LEAF_DOMAIN` (`keccak256("figaro-process-design-leaf")`,
 *  sdk/src/process.ts) against this one. */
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
    return canonicalBytes({ follows: edges });
}

/** The topology leaf's data hash — `keccak256(topologyLeafBytes(follows))`. */
export function topologyContentRef(follows: readonly Hex[]): Hex {
    return keccak256(topologyLeafBytes(follows));
}

/** The topology leaf: `keccak256(keccak256(TOPOLOGY_LEAF_DOMAIN ‖ uint256(n) ‖
 *  dataHash))`, `n` the number of edges as a 32-byte big-endian word. The
 *  inner preimage is 96 bytes where a clause leaf's (a clause key and a data
 *  hash) is 64, so no clause key, registered or not, reproduces it: no
 *  attestation opens it. The outer hash keeps every leaf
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
    if (isPlainRecord(value)) {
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
 * process design's entry and clauses leaves hash this form, and it is the byte form the reference tooling PINS a clause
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
    return canonicalBytes(clauseEntry.data);
}

/** The UTF-8 bytes of `canonicalize(value)`: the byte form a clause's data,
 *  each value of a field tree, and the format's own leaves are hashed in. */
export function canonicalBytes(value: unknown): Hex {
    return toHex(new TextEncoder().encode(canonicalize(value)));
}

/**
 * The clause's data FINGERPRINT. This is the ONLY thing the merkle leaf (and the on-chain `clauseDataHash`
 * argument to the attest calls) needs, so a `private` clause's
 * plaintext never has to be present to build or verify the agreement root. For
 * a content-withheld clause the fingerprint is carried directly (`dataHash`).
 * Otherwise it is computed from the plaintext, by the format the entry
 * itself carries, never read from a spec:
 *   - no `dataHashFormat` (format 1): `keccak256` of the canonical-JSON bytes
 *     of the whole data — every public clause, and every private entry signed
 *     before the field tree;
 *   - `dataHashFormat: 2`: the hash of the set's field tree, its names and root
 *     (`clauseFieldTree`), so one field can be disclosed and checked
 *     without the others (`discloseClauseField`).
 * The chain reads the result as 32 opaque bytes under either format.
 */
export function hashClauseData(clauseEntry: AgreementClause): Hex {
    if (clauseEntry.dataHash !== undefined) {
        // A withheld entry carries its fingerprint and nothing that selects
        // a hashing rule: the format belongs to the plaintext that made it.
        if (clauseEntry.dataHashFormat !== undefined || clauseEntry.blindingField !== undefined) {
            throw new Error(
                `Clause ${clauseEntry.clause} carries a dataHash fingerprint beside a data-hash format — a withheld clause carries the fingerprint alone`,
            );
        }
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
    if (clauseEntry.dataHashFormat === undefined && clauseEntry.blindingField === undefined) {
        return keccak256(getClauseDataBytes(clauseEntry));
    }
    if (clauseEntry.dataHashFormat !== 2 || typeof clauseEntry.blindingField !== "string") {
        throw new Error(
            `Clause ${clauseEntry.clause} declares data-hash format ${String(clauseEntry.dataHashFormat)} with blinding field ${String(clauseEntry.blindingField)} — format 2 names its blinding field, and no other format exists`,
        );
    }
    if (clauseEntry.data === undefined) {
        throw new Error(`Clause ${clauseEntry.clause} is content-withheld (dataHash only) — its field tree cannot be built`);
    }
    return clauseFieldTree(clauseEntry.data, clauseEntry.blindingField).dataHash;
}

// ── The field tree of a private set — data-hash format 2 ───────────────────
//
// The normative statement is the published format,
// `sdk/src/clauses/clause-spec.schema.json`; the frozen vectors are
// `test/fixtures/field-tree-vectors.json`. In short, for a set's data and its
// blinding field β, with seed = data[β]:
//   names    every key of the data whose value has a JSON form, β among them,
//            each a non-empty well-formed UTF-16 string, ordered by
//            h(name) = keccak256(utf8(name)) ascending; no two equal
//   b_i      keccak256(FIELD_BLINDING_DOMAIN ‖ seed ‖ h(name_i))
//   leaf_i   keccak256(keccak256(FIELD_LEAF_DOMAIN ‖ h(name_i) ‖
//            keccak256(utf8(canonicalize(value_i))) ‖ b_i))
//   root     the ordered tree over leaf_0 … leaf_{n-1}: each level pairs
//            (2j, 2j+1) as keccak256(left ‖ right), an unpaired last node is
//            carried up unchanged
//   dataHash keccak256(FIELD_TREE_DOMAIN ‖ keccak256(h(name_0) ‖ … ‖
//            h(name_{n-1})) ‖ root)

/** The label the field leaf's domain is the hash of. */
export const FIELD_LEAF_LABEL = "figaro-clause-field";

/** `keccak256("figaro-clause-field")`, the first word of a field leaf. A
 *  field leaf's inner preimage is 128 bytes (domain, name hash, value hash,
 *  blinding value) and it is hashed twice, where a node of the tree is one
 *  hash over 64 bytes, so no node passes as a leaf. */
export const FIELD_LEAF_DOMAIN: Hex = keccak256(toHex(FIELD_LEAF_LABEL));

/** The label of the domain a field's own blinding value is derived under. */
export const FIELD_BLINDING_LABEL = "figaro-clause-field-blinding";

/** `keccak256("figaro-clause-field-blinding")`. */
export const FIELD_BLINDING_DOMAIN: Hex = keccak256(toHex(FIELD_BLINDING_LABEL));

/** The label of the domain the data hash of a field tree is made under. */
export const FIELD_TREE_LABEL = "figaro-clause-field-tree";

/** `keccak256("figaro-clause-field-tree")`, the first word of the 96-byte
 *  preimage of a field tree's data hash: the domain, the hash of the list of
 *  present names, and the tree's root. */
export const FIELD_TREE_DOMAIN: Hex = keccak256(toHex(FIELD_TREE_LABEL));

/** A field name's hash, `keccak256(utf8(name))`. Throws on an empty name and
 *  on one that is not well-formed UTF-16: UTF-8 encoding turns every lone
 *  surrogate into U+FFFD, so two such names would share one hash. */
function fieldNameHash(name: string): Hex {
    if (name.length === 0) throw new Error("a field name is empty");
    if (hasLoneSurrogate(name)) throw new Error(`field name ${JSON.stringify(name)} holds a lone UTF-16 surrogate, so its hash is not its own`);
    return keccak256(toHex(name));
}

/** Whether a `bytes32-hex` blinding value is zero, which blinds nothing. */
export function isZeroBlindingValue(value: string): boolean {
    return /^0x0{64}$/i.test(value);
}

/** Whether a set's blinding value can seed a field tree: 32 bytes of hex,
 *  never zero. */
function assertSeed(seed: unknown): asserts seed is Hex {
    if (!isBytes32Hex(seed)) throw new Error(`the blinding field's value is not a 32-byte hex value: ${String(seed)}`);
    if (isZeroBlindingValue(seed)) throw new Error("the blinding field's value is zero, which blinds nothing; draw a fresh value (withClauseBlinding)");
}

/** One field's own blinding value in a private set's field tree:
 *  `keccak256(FIELD_BLINDING_DOMAIN ‖ seed ‖ keccak256(utf8(name)))`, `seed`
 *  the value of the set's blinding field. The party that fills the set draws
 *  the seed fresh for each commitment (`withClauseBlinding`), so every
 *  field's value is fresh for each commitment too. Throws when the seed is
 *  not 32 bytes of hex, or is zero. */
export function clauseFieldBlinding(seed: unknown, field: string): Hex {
    assertSeed(seed);
    return keccak256(concat([FIELD_BLINDING_DOMAIN, seed.toLowerCase() as Hex, fieldNameHash(field)]));
}

/** One leaf of a private set's field tree:
 *  `keccak256(keccak256(FIELD_LEAF_DOMAIN ‖ keccak256(utf8(name)) ‖
 *  keccak256(canonical bytes of the value) ‖ blinding))`. */
export function clauseFieldLeaf(field: string, value: unknown, blinding: Hex): Hex {
    if (!isBytes32Hex(blinding)) throw new Error(`field ${field}'s blinding value is not 32 bytes of hex: ${String(blinding)}`);
    if (value === undefined) throw new Error(`field ${field} has no value, so no canonical bytes`);
    return keccak256(keccak256(concat([
        FIELD_LEAF_DOMAIN,
        fieldNameHash(field),
        keccak256(canonicalBytes(value)),
        blinding.toLowerCase() as Hex,
    ])));
}

/** A private set's field tree, laid out: the present names in tree order,
 *  one leaf per name, the root of the ordered tree, the hash of the name
 *  list, and the data hash that commits to both. */
export interface ClauseFieldTree {
    names: string[];
    leaves: Hex[];
    fieldRoot: Hex;
    namesHash: Hex;
    dataHash: Hex;
}

/** The present names of a set's data in tree order: every key whose value
 *  has a JSON form, ordered by name hash ascending. Throws when the data
 *  carries no value for its blinding field. */
function treeNames(data: Record<string, unknown>, blindingField: string): string[] {
    if (data[blindingField] === undefined) {
        throw new Error(`the clause data carries no value for its blinding field ${blindingField}`);
    }
    return Object.keys(data)
        .filter((name) => data[name] !== undefined)
        .map((name) => ({ name, h: fieldNameHash(name).toLowerCase() }))
        .sort((x, y) => (x.h < y.h ? -1 : x.h > y.h ? 1 : 0))
        .map((x) => x.name);
}

/** The data hash of a field tree: `keccak256(FIELD_TREE_DOMAIN ‖
 *  keccak256(h(name_0) ‖ … ‖ h(name_{n-1})) ‖ root)`. */
function fieldTreeDataHash(names: readonly string[], fieldRoot: Hex): { namesHash: Hex; dataHash: Hex } {
    const namesHash = keccak256(concat(names.map(fieldNameHash)));
    return { namesHash, dataHash: keccak256(concat([FIELD_TREE_DOMAIN, namesHash, fieldRoot])) };
}

/** The field tree of a private set's data under its blinding field
 *  (`hashClauseData` of `{ clause, data, dataHashFormat: 2, blindingField }`
 *  is its `dataHash`). Throws when the seed is absent, malformed or zero, or
 *  when a name is empty or not well-formed UTF-16. */
export function clauseFieldTree(data: Record<string, unknown>, blindingField: string): ClauseFieldTree {
    const names = treeNames(data, blindingField);
    const seed = data[blindingField];
    const leaves = names.map((name) => clauseFieldLeaf(name, data[name], clauseFieldBlinding(seed, name)));
    const fieldRoot = treeLevels(leaves, orderedPair).at(-1)![0]!;
    return { names, leaves, fieldRoot, ...fieldTreeDataHash(names, fieldRoot) };
}

/** What a party hands over to disclose ONE field of a private clause hashed
 *  as a field tree: the field's name and value, its own blinding value, the
 *  list of present names in tree order (which fixes the field's place and
 *  the count), the sibling hashes from its leaf to the tree's root
 *  (`fieldProof`, leaf level first), and the sibling hashes from the
 *  clause's leaf to the agreement's root (`clauseProof`). It holds no other
 *  field's value, no other field's blinding value and not the set's
 *  blinding value. */
export interface ClauseFieldDisclosure {
    clause: Hex;
    field: string;
    value: unknown;
    blinding: Hex;
    names: string[];
    fieldProof: Hex[];
    clauseProof: Hex[];
}

/** Disclose one field of a clause the agreement carries in plaintext and
 *  hashes as a field tree. Throws when the clause is absent or withheld, when
 *  its entry is hashed as one set (a public clause, or a private entry
 *  signed before the field tree: disclosed whole, with its blinding value),
 *  when the field is the set's blinding field, whose value would open every
 *  other field, or when the data carries no such field. */
export function discloseClauseField(agreement: Agreement, clauseKey: Hex, field: string): ClauseFieldDisclosure {
    const clauseEntry = agreement.clauses.find((s) => hexEqual(s.clause, clauseKey));
    if (!clauseEntry) throw new Error(`Clause not found: ${clauseKey}`);
    if (clauseEntry.data === undefined) throw new Error(`Clause ${clauseKey} is content-withheld — its fields cannot be disclosed`);
    if (clauseEntry.dataHashFormat !== 2 || typeof clauseEntry.blindingField !== "string") {
        throw new Error(`Clause ${clauseKey} is hashed as one set (format 1) — it is disclosed whole, with its blinding value`);
    }
    if (field === clauseEntry.blindingField) {
        throw new Error(`${field} is the set's blinding field — its value opens every other field, so it is never disclosed alone`);
    }
    const tree = clauseFieldTree(clauseEntry.data, clauseEntry.blindingField);
    const index = tree.names.indexOf(field);
    if (index < 0) throw new Error(`Clause ${clauseKey} carries no field ${field}`);
    const fieldProof = siblingsOf(treeLevels(tree.leaves, orderedPair), index);
    const { proof: clauseProof } = buildSignedClauseInclusionProof(agreement, clauseEntry.clause);
    return {
        clause: clauseEntry.clause,
        field,
        value: clauseEntry.data[field],
        blinding: clauseFieldBlinding(clauseEntry.data[clauseEntry.blindingField], field),
        names: tree.names,
        fieldProof,
        clauseProof,
    };
}

/** The data hash a disclosed field opens to, or null when the disclosure is
 *  malformed: the name list must be non-empty, well-formed and in strictly
 *  ascending name-hash order (so no name twice), the field must be in it,
 *  and the path must be exactly as long as the field's place in a tree of
 *  that many leaves asks. The leaf is folded up the ordered tree by its
 *  place: a sibling stands to the right of an even place and to the left of
 *  an odd one, and the last place of an odd-sized level takes no sibling. */
function disclosedDataHash(disclosure: ClauseFieldDisclosure): Hex | null {
    const { names, field, fieldProof } = disclosure;
    if (!Array.isArray(names) || names.length === 0 || !names.every((n) => typeof n === "string")) return null;
    const hashes = names.map((n) => fieldNameHash(n).toLowerCase());
    for (let j = 1; j < hashes.length; j++) if (!(hashes[j - 1]! < hashes[j]!)) return null;
    let i = names.indexOf(field);
    if (i < 0) return null;
    let node = clauseFieldLeaf(field, disclosure.value, disclosure.blinding);
    let width = names.length;
    let used = 0;
    while (width > 1) {
        const last = i === width - 1 && width % 2 === 1;
        if (!last) {
            const sibling = fieldProof[used++];
            if (sibling === undefined || !isBytes32Hex(sibling)) return null;
            node = keccak256(concat(i % 2 === 0 ? [node, sibling] : [sibling, node]));
        }
        i = Math.floor(i / 2);
        width = Math.ceil(width / 2);
    }
    if (used !== fieldProof.length) return null;
    return fieldTreeDataHash(names, node).dataHash;
}

/** The checks a reader that holds the clause's spec adds: the spec's
 *  committed set is private, the disclosed name is one of its fields and not
 *  its blinding field, the value is valid for that field, and the present
 *  names are declared fields that hold the blinding field and every required
 *  field. */
function disclosureFitsSpec(disclosure: ClauseFieldDisclosure, spec: ClauseSpec): boolean {
    if (spec.emptyAnchor === true) return false;
    const blinding = spec.fields.find((f) => f.blinding === true);
    if (blinding === undefined || disclosure.field === blinding.name) return false;
    const declared = new Map(spec.fields.map((f) => [f.name, f]));
    const field = declared.get(disclosure.field);
    if (field === undefined) return false;
    if (!disclosure.names.every((n) => declared.has(n)) || !disclosure.names.includes(blinding.name)) return false;
    if (spec.fields.some((f) => f.required && !disclosure.names.includes(f.name))) return false;
    return validateContent({ [field.name]: disclosure.value }, { ...spec, fields: [field] }).ok;
}

/** Whether a disclosed field opens to `dataHash`, a clause data hash the
 *  reader already holds (the withheld public form's, or an attestation's
 *  `clauseDataHash`). Given the clause's `spec`, it also holds the
 *  disclosure to the spec (`disclosureFitsSpec`). */
export function verifyClauseFieldDisclosure(disclosure: ClauseFieldDisclosure, dataHash: Hex, spec?: ClauseSpec): boolean {
    try {
        const opened = disclosedDataHash(disclosure);
        if (opened === null || !hexEqual(opened, dataHash)) return false;
        return spec === undefined || disclosureFitsSpec(disclosure, spec);
    } catch {
        return false;
    }
}

/** Whether a disclosed field opens to `checkoutHash`, the root a commitment
 *  signed: the data hash it opens to, through the clause leaf the chain
 *  rebuilds (`computeClauseLeaf`) and `clauseProof`. Given the clause's
 *  `spec`, it also holds the disclosure to the spec. */
export function verifyClauseFieldInAgreement(disclosure: ClauseFieldDisclosure, checkoutHash: Hex, spec?: ClauseSpec): boolean {
    try {
        const opened = disclosedDataHash(disclosure);
        if (opened === null) return false;
        const leaf = computeClauseLeaf({ clause: disclosure.clause, dataHash: opened });
        if (!verifyInclusionProof(checkoutHash, leaf, disclosure.clauseProof)) return false;
        return spec === undefined || disclosureFitsSpec(disclosure, spec);
    } catch {
        return false;
    }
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

/** A leaf's format, for a clause's key and for the reserved provenance key. */
function leafOf(key: Hex, dataHash: Hex): Hex {
    return keccak256(keccak256(concat([key, dataHash])));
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
    return leafOf(clauseEntry.clause, hashClauseData(clauseEntry));
}

/** Two sibling nodes hashed left then right. */
function orderedPair(left: Hex, right: Hex): Hex {
    return keccak256(concat([left, right]));
}

/** Two sibling nodes hashed lower value first, whichever side each stands on. */
function hashPair(a: Hex, b: Hex): Hex {
    return a.toLowerCase() < b.toLowerCase() ? orderedPair(a, b) : orderedPair(b, a);
}

/** The leaves of a tree in the order it is built: ascending by value, never by
 *  the machine's language (Danish sorts "aa" last), as every root here assumes. */
export function sortLeaves(leaves: readonly Hex[]): Hex[] {
    return [...leaves].sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0));
}

/** The levels of a tree, leaves first and the root's own level last: each pair
 *  is hashed by `pairHash`, and an odd last node is carried up unchanged. An
 *  agreement's tree hashes the sorted pair (`hashPair`); a clause's field tree
 *  hashes left then right (`orderedPair`), so a node fixes its children's places. */
function treeLevels(leaves: readonly Hex[], pairHash: (left: Hex, right: Hex) => Hex): Hex[][] {
    const levels: Hex[][] = [[...leaves]];
    for (let layer = levels[0]!; layer.length > 1; layer = levels[levels.length - 1]!) {
        const next: Hex[] = [];
        for (let i = 0; i < layer.length; i += 2) {
            next.push(i + 1 < layer.length ? pairHash(layer[i]!, layer[i + 1]!) : layer[i]!);
        }
        levels.push(next);
    }
    return levels;
}

/** The sibling hashes from the leaf at `index` up to the root, leaf level first. */
function siblingsOf(levels: readonly Hex[][], index: number): Hex[] {
    const proof: Hex[] = [];
    let i = index;
    for (const level of levels.slice(0, -1)) {
        const sibling = i % 2 === 0 ? i + 1 : i - 1;
        if (sibling < level.length) proof.push(level[sibling]!);
        i = Math.floor(i / 2);
    }
    return proof;
}

/** The sorted-pair merkle root over leaves already in `sortLeaves` order —
 *  the one tree builder: an agreement's root (`computeCheckoutHash`) and a
 *  process design's (`processDesignHashOf`) are both this function. A one-leaf
 *  tree's root is its leaf; an empty tree's is bytes32(0). */
export function buildMerkleRoot(leaves: readonly Hex[]): Hex {
    if (leaves.length === 0) return ZERO_BYTES32;
    return treeLevels(leaves, hashPair).at(-1)![0]!;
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
    const clauseEntry = agreement.clauses.find((s) => hexEqual(s.clause, clauseKey));
    if (!clauseEntry) {
        throw new Error(`Clause not found: ${clauseKey}`);
    }
    return buildLeafInclusionProof(agreementLeaves(agreement), computeClauseLeaf(clauseEntry));
}

/**
 * Build the inclusion proof of the reserved provenance leaf under the
 * signed root: what an attestation to the leaf carries.
 * Throws if the agreement names no design.
 */
export function buildProvenanceInclusionProof(agreement: Agreement): { leaf: Hex; proof: Hex[] } {
    if (agreement.provenance === undefined) {
        throw new Error("Agreement names no process design: no provenance leaf to prove");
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
 * to its registered agreement and process design through that attestation. Throws if the agreement names no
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
    const index = sortedLeaves.findIndex((l) => hexEqual(l, targetLeaf));
    if (index < 0) throw new Error("Internal error: leaf not in sorted tree");
    return { leaf: targetLeaf, proof: siblingsOf(treeLevels(sortedLeaves, hashPair), index) };
}

/**
 * Verify an inclusion proof against a root. Mirrors the on-chain OZ
 * `MerkleProof.verify` so receipts produced here validate identically
 * off-chain and on-chain: the chain takes the leaf and each sibling as a
 * `bytes32`, so a piece of any other length is refused.
 */
export function verifyInclusionProof(
    root: Hex,
    leaf: Hex,
    proof: readonly Hex[],
): boolean {
    if (![leaf, ...proof].every(isBytes32Hex)) return false;
    let computed = leaf;
    for (const sibling of proof) {
        computed = hashPair(computed, sibling);
    }
    return hexEqual(computed, root);
}
