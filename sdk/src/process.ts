/**
 * @figaro-protocol/sdk — Process design and agreement identity
 *
 * Two design-time registry families key by content, each a merkle ROOT built
 * with the agreement format's own leaf convention. the agreement key in the list of keyss
 * a registered agreement by `agreementHashOf(composed)` — the root over one
 * leaf per composed clause (the clause key and the designer's fills), so
 * membership of a clause in a registered agreement is a merkle proof
 * (`buildRegisteredClauseInclusionProof`). the process design key in the list of keyss a process design by
 * `processDesignHash` — the root over its agreements (each a registered
 * agreement hash and the agreement's own fills) and its process-design-scoped
 * terms, so membership of an agreement in a process design is a merkle proof
 * (`buildAgreementInclusionProof`).
 * This module is both families' key derivation — pure functions over the
 * documents, no chain access — and the one authoring resolver that turns the
 * clause NAMES a human writes in a source document into the clause keys a
 * published document carries.
 */

import { keccak256, toHex, concat } from "viem";
import type { Hex } from "./types.js";
import { hexEqual, isBytes32Hex, isPlainRecord } from "./types.js";
import {
    distinctClauseKeys,
    buildLeafInclusionProof,
    buildMerkleRoot,
    canonicalize,
    canonicalContentHash,
    computeClauseLeaf,
    PROVENANCE_LEAF_KEY,
    sortLeaves,
    hashClauseData,
} from "./agreement.js";
import type { ProjectionSpecView } from "./projection.js";

// ── The registered agreement (the pinned document behind an agreement hash) ──

/** A registered agreement's pinned document: the clauses composed for ONE
 *  agreement, value-free, with the designer's fills. It names no topology —
 *  who follows whom is the process design's fact (each entry's own `follows`), so
 *  one registered agreement sits in any entry of any process design.
 *  The editorial fields are the designer's own words, pinned in the document
 *  and EXCLUDED from the key, as the process design's are. */
export interface RegisteredAgreement {
    name?: string;
    summary?: string;
    description?: string;
    /** clauseKey → the designer's composed values (`block.design.fills`
     *  only; `{}` for a clause the designer only selects). */
    clauses: Record<Hex, Record<string, unknown>>;
}

/** One composed clause's leaf — the agreement format's leaf convention with
 *  the clause key as the key and the canonical bytes of the designer's fills
 *  as the clause data: `keccak256(keccak256(clauseKey ‖ keccak256(fills)))`.
 *  Throws for a reserved format key, which no clause can be. */
function composedClauseLeaf(clauseKey: Hex, fills: Record<string, unknown>): Hex {
    assertNotReservedKey(clauseKey, "composed clause key");
    return computeClauseLeaf({ clause: clauseKey, data: fills });
}

/** Every leaf of a registered agreement's tree, sorted as the tree is built:
 *  one per composed clause. */
export function agreementClauseLeaves(doc: RegisteredAgreement): Hex[] {
    distinctClauseKeys(Object.keys(doc.clauses));
    return sortLeaves(Object.entries(doc.clauses).map(([clauseKey, fills]) => composedClauseLeaf(clauseKey as Hex, fills)));
}

/** A registered agreement's hash — the merkle root over its composed clause
 *  leaves (`agreementClauseLeaves`), built by the agreement format's own tree
 *  (`buildMerkleRoot`): a one-clause agreement's hash is its leaf. This is the
 *  key the list of keys' `register` takes. Editorial prose is
 *  excluded, so renaming never forks the key. A reader recomputes it from a
 *  fetched document (`anchorRegisteredAgreement`); a clause's membership in it
 *  is a proof under it (`buildRegisteredClauseInclusionProof`). */
export function agreementHashOf(doc: RegisteredAgreement): Hex {
    return buildMerkleRoot(agreementClauseLeaves(doc));
}

/** The membership proof of one composed clause under `agreementHashOf`: its
 *  leaf, its sorted-pair proof, and `fillsHash` = `keccak256` of the canonical
 *  bytes of the designer's fills for it. Throws for a clause the agreement
 *  does not compose. The clause key is compared case-insensitively. */
export function buildRegisteredClauseInclusionProof(
    doc: RegisteredAgreement,
    clauseKey: Hex,
): { leaf: Hex; proof: Hex[]; fillsHash: Hex } {
    const entry = Object.entries(doc.clauses).find(([k]) => hexEqual(k, clauseKey));
    if (!entry) throw new Error(`clause ${clauseKey} is not composed in this agreement`);
    const [key, fills] = entry;
    const fillsHash = canonicalContentHash(fills);
    const { leaf, proof } = buildLeafInclusionProof(agreementClauseLeaves(doc), composedClauseLeaf(key as Hex, fills));
    return { leaf, proof, fillsHash };
}

// ── The process design document (the pinned process design, hydrated off-chain) ──────────

/** One agreement of a process design: the registered agreement it binds and the
 *  agreement's own fills over it. */
export interface ProcessDesignAgreement {
    /** Local label for the agreement — `agreement-<index>`, stable within the
     *  process design; the reference target another entry's `follows` names. NOT a
     *  chain id, and NOT a party — the process design is party-agnostic. */
    id: string;
    /** The registered agreement this agreement binds (the list of keys (agreement kind)
     *  key). */
    agreementHash: Hex;
    /** The agreement's own fills, clauseKey → values, merged over the
     *  registered agreement's `clauses` at checkout (the agreement's fill
     *  wins for the keys it names); `{}` when it fills none. */
    clauses: Record<Hex, Record<string, unknown>>;
    /** The entries this one follows, by their `id` labels — the design's
     *  topology, empty or absent on the root. Hashed into the entry's leaf
     *  (`agreementLeafBytes`), and written by checkout into each order's
     *  topology leaf as the order hashes of those entries' orders
     *  (`Agreement.follows`). */
    follows?: string[];
}

/** One question a designer answers about their process design, in plain words. */
export interface ProcessDesignFaqEntry {
    question: string;
    answer: string;
}

export interface ProcessDesign {
    /** EDITORIAL — the designer's own words, for legibility (the content-derived
     *  slug is opaque at scale). Free-form prose, NOT a taxonomy. Pinned in the
     *  document but EXCLUDED from the process design hash — identity stays
     *  composition-derived, so renaming never forks the slug. All optional. */
    name?: string;
    summary?: string;
    description?: string;
    /** EDITORIAL — the designer's own image for the process design, a
     *  content-addressed locator (`ipfs://…`) as a member's `logoURI` is, and
     *  the designer's words for a reader who cannot see it. Presentation only:
     *  nothing on the chain reads it, it is EXCLUDED from the hash like the
     *  prose, and another frontend may ignore it. A design that names none
     *  has no image; a reader supplies none in its place. */
    imageURI?: string;
    imageAlt?: string;
    /** EDITORIAL — the questions a party to THIS process design asks and the
     *  designer's answers: where orders come from, what a party needs in hand,
     *  how and when each side is paid under this design. Rendered wherever the
     *  process design is offered to a user; the users' FAQ surfaces every published
     *  process design's entries from the registry at runtime. Excluded from the
     *  process design hash like the rest of the editorial prose. */
    faq?: readonly ProcessDesignFaqEntry[];
    /** PROCESS-DESIGN-SCOPED clauses — clauses declaring
     *  `design.scope: "process-design"`, composed ONCE for the whole design
     *  (clauseKey → the designer's values, `design.fills` only — same
     *  value-free rule as agreements). At checkout every one of these folds
     *  into EVERY agreement, so every party signs the process-design-wide term in
     *  their own agreement. Sparse: absent when none composed; when present,
     *  one leaf of the composition tree (`PROCESS_DESIGN_CLAUSES_LEAF_KEY`). */
    processDesignClauses?: Record<Hex, Record<string, unknown>>;
    /** The composition: one agreement per future FigaroCore order, in
     *  process design order — each a registered agreement and its own fills. */
    agreements: ProcessDesignAgreement[];
}

/** A process design with every agreement's registered agreement
 *  beside it, keyed by lowercased `agreementHash` — what checkout plans from.
 *  Each document is read from the list of keys' binding and verified
 *  against its key (`anchorRegisteredAgreement`) before it lands here. */
export interface HydratedProcessDesign {
    processDesign: ProcessDesign;
    agreements: Record<Hex, RegisteredAgreement>;
}

/** The registered agreement an agreement binds. Throws when the hydrated
 *  map does not carry it — a checkout never plans an agreement it cannot
 *  read. */
export function boundAgreement(hydrated: HydratedProcessDesign, entry: ProcessDesignAgreement): RegisteredAgreement {
    const doc = hydrated.agreements[entry.agreementHash.toLowerCase() as Hex]
        ?? hydrated.agreements[entry.agreementHash];
    if (!doc) {
        throw new Error(`agreement ${entry.id} binds agreement ${entry.agreementHash}, which is not hydrated`);
    }
    return doc;
}

/** A process design refused for what it holds, as distinct from one that
 *  could not be read: a surface words the two differently. */
export class ProcessDesignRefusedError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "ProcessDesignRefusedError";
    }
}

/** The clauses an agreement instantiates: the registered agreement's
 *  `clauses` with the agreement's own fills merged over them (per clause,
 *  the agreement's values win for the fields it names). An agreement
 *  fills clauses its agreement composes and never adds one: a fill naming a
 *  clause the registered agreement does not carry is refused
 *  (`ProcessDesignRefusedError`): the design holds it, no read failed. */
export function agreementClauses(hydrated: HydratedProcessDesign, entry: ProcessDesignAgreement): Record<Hex, Record<string, unknown>> {
    const composed = boundAgreement(hydrated, entry).clauses;
    const out: Record<Hex, Record<string, unknown>> = { ...composed };
    const carried = new Map((Object.keys(composed) as Hex[]).map((k) => [k.toLowerCase(), k]));
    for (const [clauseKey, values] of Object.entries(entry.clauses ?? {}) as [Hex, Record<string, unknown>][]) {
        const key = carried.get(clauseKey.toLowerCase());
        if (!key) {
            throw new ProcessDesignRefusedError(`agreement ${entry.id} fills clause ${clauseKey}, which its agreement ${entry.agreementHash} does not compose`);
        }
        out[key] = { ...out[key], ...values };
    }
    return out;
}

/** THE PROCESS-DESIGN-SCOPE FOLD: the clause bag of the order an entry
 *  instantiates. The process design clauses — terms of the composition itself
 *  (a denomination pin, a dispute forum) — fold into the entry's clauses
 *  (`agreementClauses`), so every agreement carries them and every party signs
 *  them. Mechanical: neither the designer nor any party repeats anything. */
export function foldedOrderClauses(hydrated: HydratedProcessDesign, entry: ProcessDesignAgreement): Record<string, Record<string, unknown>> {
    return { ...(hydrated.processDesign.processDesignClauses ?? {}), ...agreementClauses(hydrated, entry) };
}

/** Clauses are assembled into an agreement, and agreements into a process
 *  design: a clause key stands at one level only. Throws when a key of the
 *  design's `processDesignClauses` also stands among the clauses of an agreement
 *  the design binds (`agreementClauses`: the registered agreement's and the
 *  entry's own fills), keys compared without regard to letter case; the
 *  error names the key and the agreement. No reader then chooses between two
 *  sets of values for one clause. The one refusal: every hydration
 *  (`hydrateProcessDesign`) and every build that binds a registered
 *  agreement as is (`buildProcessDesign`, `composeAuthoredProcessDesign`)
 *  calls it. */
export function assertClauseKeysAtOneLevel(hydrated: HydratedProcessDesign): void {
    const designLevel = new Map(Object.keys(hydrated.processDesign.processDesignClauses ?? {}).map((key) => [key.toLowerCase(), key]));
    for (const entry of hydrated.processDesign.agreements) {
        for (const clauseKey of Object.keys(agreementClauses(hydrated, entry))) {
            const key = designLevel.get(clauseKey.toLowerCase());
            if (key !== undefined) {
                throw new ProcessDesignRefusedError(
                    `clause ${key} is composed for the whole process design and also in agreement ${entry.id} (${entry.agreementHash}): a clause key stands at one level only`,
                );
            }
        }
    }
}

/** The entries an entry follows — its own `follows`, the sibling
 *  `agreement-<i>` labels; empty for the root and for an entry that names
 *  none. */
export function processDesignFollows(entry: Pick<ProcessDesignAgreement, "follows">): string[] {
    const ids = entry.follows;
    return Array.isArray(ids) ? ids.filter((p): p is string => typeof p === "string") : [];
}

/**
 * The root agreement of a process design: the entry whose order opens the
 * process. It is the first entry, in the design's own order, that follows
 * nothing: its `follows` is empty or absent. Every other entry's order is a
 * sub-order, and the commit order fixes the running total each seller bonds
 * against.
 *
 * A design may hold several entries that follow nothing: two sellers whose
 * work does not depend on each other. The first is the root, and the others
 * commit after it as sub-orders that follow no order. FigaroCore reads no
 * topology: to it a process is its root commit and the commits after it.
 *
 * Throws when no entry follows nothing (an empty design, a cycle, an entry
 * that follows itself, a design whose every entry names a parent): the
 * design states no order that opens the process.
 */
export function rootAgreementOf<E extends Pick<ProcessDesignAgreement, "id" | "follows">>(
    design: { agreements: readonly E[] },
): E {
    const root = design.agreements.find((entry) => processDesignFollows(entry).length === 0);
    if (root === undefined) {
        throw new Error("the process design has no root agreement: every entry follows another");
    }
    return root;
}

/** Every clause a hydrated process design composes — the process-design-scoped clauses
 *  plus each agreement's — as one sorted, de-duplicated key list: each of these must be live on the list of keys under the clause kind for the design to
 *  check out. */
export function processDesignComposedClauseKeys(
    processDesign: ProcessDesign,
    agreements: Readonly<Record<Hex, RegisteredAgreement>>,
): Hex[] {
    const hydrated: HydratedProcessDesign = { processDesign, agreements: agreements as Record<Hex, RegisteredAgreement> };
    const keys = new Set<Hex>(Object.keys(processDesign.processDesignClauses ?? {}) as Hex[]);
    for (const entry of processDesign.agreements) {
        for (const clauseKey of Object.keys(agreementClauses(hydrated, entry)) as Hex[]) keys.add(clauseKey);
    }
    return Array.from(keys).sort();
}

// ── The composition tree ────────────────────────────────────────────────────

/** The label the process design clauses leaf's key is the hash of — a bare string no
 *  spec or agreement document serializes to. */
export const PROCESS_DESIGN_CLAUSES_LEAF_LABEL = "figaro-process-design-clauses";

/** The reserved key of the composition tree's process design clauses leaf, whose
 *  bytes are the canonical JSON of `processDesignClauses`. */
export const PROCESS_DESIGN_CLAUSES_LEAF_KEY: Hex = keccak256(toHex(PROCESS_DESIGN_CLAUSES_LEAF_LABEL));

/** The label the process design tree's leaf domain is the hash of — a bare string
 *  no spec or agreement document serializes to. */
export const PROCESS_LEAF_DOMAIN_LABEL = "figaro-process-design-leaf";

/** The domain mixed into every leaf of the process design tree (the agreement
 *  leaves and the process design clauses leaf), `keccak256("figaro-process-design-leaf")`:
 *  a process design hash is built as `keccak256(keccak256(domain ‖ key ‖ dataHash))`
 *  per leaf where the agreement format builds `keccak256(keccak256(key ‖
 *  dataHash))`, so a tree over agreements and a tree over clauses never share
 *  one shape and no agreement root can pass as a process design hash. No contract
 *  and no proof program holds it: the tree is the readers' and the designers'
 *  format, and the list of keys (process design kind) stores its root without opening it. */
export const PROCESS_LEAF_DOMAIN: Hex = keccak256(toHex(PROCESS_LEAF_DOMAIN_LABEL));

/** A leaf of the process design tree: the domain, the leaf's key (an agreement's
 *  `agreementHash`, or the process design clauses leaf's key) and the keccak256 of its
 *  committed bytes, double-hashed as every leaf of the format is. */
export function computeProcessLeaf(key: Hex, dataHash: Hex): Hex {
    if (!isBytes32Hex(key) || !isBytes32Hex(dataHash)) throw new Error("a process design leaf takes a 32-byte key and a 32-byte data hash");
    return keccak256(keccak256(concat([PROCESS_LEAF_DOMAIN, key, dataHash])));
}

/** An agreement leaf's committed bytes — canonical JSON
 *  `{"agreement":i,"clauses":{…},"follows":[…]}` (`agreement`, the agreement's index) of the agreement's own fills
 *  and the labels of the entries it follows (`[]` on the root and when
 *  absent; object keys sorted, arrays in authored order). `i` is the
 *  agreement's 0-based position in the process design. */
export function agreementLeafBytes(entry: Pick<ProcessDesignAgreement, "clauses" | "follows">, i: number): Hex {
    if (!Number.isSafeInteger(i) || i < 0) throw new Error(`entry index is not a non-negative integer: ${i}`);
    const follows = entry.follows ?? [];
    if (!Array.isArray(follows) || follows.some((label) => typeof label !== "string")) {
        throw new Error(`entry ${i} follows is not a list of entry labels`);
    }
    // One label named twice would register but never check out: checkout
    // writes each label's order hash, and the topology leaf refuses an order
    // hash named twice (`topologyLeafBytes`).
    const seen = new Set<string>();
    for (const label of follows) {
        if (seen.has(label)) throw new Error(`entry ${i} follows names entry ${label} twice`);
        seen.add(label);
    }
    return toHex(new TextEncoder().encode(canonicalize({ agreement: i, clauses: entry.clauses ?? {}, follows })));
}

/** The two format keys an agreement hash may never be: the provenance leaf's
 *  and the process design clauses leaf's. Throws for either. */
export function assertNotReservedKey(agreementHash: Hex, where = "agreementHash"): void {
    const k = agreementHash.toLowerCase();
    if (k === PROVENANCE_LEAF_KEY.toLowerCase() || k === PROCESS_DESIGN_CLAUSES_LEAF_KEY.toLowerCase()) {
        throw new Error(`${where} ${agreementHash} is a reserved format key, never a registered agreement`);
    }
}

/** An agreement's leaf in the process design tree — the process design leaf shape with
 *  the agreement's own `agreementHash` as the key and
 *  `keccak256(agreementLeafBytes)` as the data hash. Throws for a reserved key. */
function agreementLeaf(entry: ProcessDesignAgreement, i: number): Hex {
    assertNotReservedKey(entry.agreementHash, `agreement ${i} agreementHash`);
    return computeProcessLeaf(entry.agreementHash, keccak256(agreementLeafBytes(entry, i)));
}

/** Every leaf of the composition tree, sorted as the tree is built: one per
 *  agreement, plus the process design clauses leaf when any process-design-scoped clause is
 *  composed. */
export function processDesignLeaves(processDesign: ProcessDesign): Hex[] {
    const leaves = processDesign.agreements.map((entry, i) => agreementLeaf(entry, i));
    const terms = processDesign.processDesignClauses;
    if (terms && Object.keys(terms).length > 0) {
        leaves.push(computeProcessLeaf(PROCESS_DESIGN_CLAUSES_LEAF_KEY, hashClauseData({ clause: PROCESS_DESIGN_CLAUSES_LEAF_KEY, data: terms })));
    }
    return sortLeaves(leaves);
}

/** The process design's identity — the merkle root over its agreement leaves and its
 *  process design clauses leaf (`processDesignLeaves`, each in the process design tree's own
 *  leaf shape, `computeProcessLeaf`), built by the format's tree
 *  (`buildMerkleRoot`): a one-leaf tree's root is its leaf.
 *  Editorial prose is excluded, so renaming never forks identity. This is
 *  the hash the process design key in the list of keyss bindings on. Publishers anchor it;
 *  readers recompute it from a fetched document to verify integrity. */
export function processDesignHashOf(
    processDesign: ProcessDesign,
): Hex {
    return buildMerkleRoot(processDesignLeaves(processDesign));
}

/** The membership proof of agreement `i` under `processDesignHashOf`:
 *  its leaf, its sorted-pair proof, and `agreementContentHash` =
 *  `keccak256(agreementLeafBytes(entry, i))`: what a reader opens to see that
 *  an agreement is one of a process design's. Throws for an index outside
 *  the process design. */
export function buildAgreementInclusionProof(
    processDesign: ProcessDesign,
    i: number,
): { leaf: Hex; proof: Hex[]; agreementContentHash: Hex } {
    const entry = processDesign.agreements[i];
    if (!entry) throw new Error(`agreement ${i} is not in the process design (${processDesign.agreements.length} agreements)`);
    const agreementContentHash = keccak256(agreementLeafBytes(entry, i));
    const { leaf, proof } = buildLeafInclusionProof(processDesignLeaves(processDesign), agreementLeaf(entry, i));
    return { leaf, proof, agreementContentHash };
}

/** The published slug — presentation only, a deterministic pure function of
 *  the process design hash. Identical compositions → identical slug; distinct
 *  compositions → distinct slug. The slug exists nowhere on-chain: the
 *  registry keys bindings by `processDesignHash`, and every reader derives the
 *  slug from the event's hash. */
export function deriveProcessDesignSlug(processDesignHash: Hex): string {
    return `process-design-${processDesignHash.slice(2, 18)}`;
}

// ── Authoring: clause names → clause keys ───────────────────────────────────

/** The specs an authored document's names resolve against — the specs the
 *  caller loaded (seeding reads them from `clauses/`), each with its key. */
export interface AuthoredSpecSet {
    list(): readonly Pick<ProjectionSpecView, "clauseKey" | "clauseId" | "version">[];
}

/**
 * Resolve the clause NAMES in an authored source document to clause KEYS.
 *
 * A human authors `agreements/*.json` agreements, `process-designs/*.json`
 * process designs and `members/*.json` documents by clause name; a published
 * document carries keys. Each name is
 * matched against the loaded specs' own `clauseId` — written `name@version`,
 * the spec's `version` must match too. A name two loaded specs share, written
 * without `@version`, is refused (the document must say which), as is a name
 * no loaded spec carries. A value that is already a 32-byte key passes
 * through. This is a LOCAL authoring read over the caller's spec set, never a
 * chain read by name: on chain a clause is only its key.
 *
 * Rewritten in an authored agreement: the top-level `clauses` keys. In a
 * process design: every `agreements[].clauses` and `processDesignClauses` key. In a
 * member profile: `processDesignBindings[].coSellerBindings[].clauseId` (becomes
 * `clauseKey`), and the `profileClauseValues` keys. In a catalog: every
 * `items[].clauseValues` key.
 * Everything else is copied unchanged. The input is not mutated.
 */
export function resolveAuthoredClauseKeys<T extends object>(doc: T, specs: AuthoredSpecSet): T {
    const loaded = specs.list();
    const resolve = (authored: string, where: string): Hex => {
        if (isBytes32Hex(authored)) return authored.toLowerCase() as Hex;
        const at = authored.lastIndexOf("@");
        const name = at > 0 ? authored.slice(0, at) : authored;
        const versionText = at > 0 ? authored.slice(at + 1) : undefined;
        if (versionText !== undefined && !/^[1-9]\d*$/.test(versionText)) {
            throw new Error(`${where}: "${authored}" — the version after "@" must be a positive integer`);
        }
        const version = versionText === undefined ? undefined : Number(versionText);
        const matches = loaded.filter((spec) =>
            spec.clauseId === name && (version === undefined || spec.version === version));
        if (matches.length === 0) {
            throw new Error(`${where}: no loaded clause spec is named "${authored}"`);
        }
        if (matches.length > 1) {
            const which = matches.map((m) => `${m.clauseId}@${m.version} (${m.clauseKey})`).join(", ");
            throw new Error(`${where}: "${authored}" names ${matches.length} loaded clause specs — write name@version to say which: ${which}`);
        }
        return matches[0].clauseKey.toLowerCase() as Hex;
    };
    const rekey = (map: unknown, where: string): unknown => {
        if (!isPlainRecord(map)) return map;
        const out: Record<string, unknown> = {};
        for (const [authored, value] of Object.entries(map)) {
            const key = resolve(authored, where);
            if (key in out) throw new Error(`${where}: two entries resolve to clause ${key}`);
            out[key] = value;
        }
        return out;
    };
    const renameClauseId = (entry: unknown, where: string): unknown => {
        if (!isPlainRecord(entry) || typeof entry.clauseId !== "string") return entry;
        const { clauseId, ...rest } = entry;
        return { ...rest, clauseKey: resolve(clauseId, where) };
    };
    const mapArray = (value: unknown, fn: (entry: unknown, i: number) => unknown): unknown =>
        Array.isArray(value) ? value.map(fn) : value;

    if (!isPlainRecord(doc)) return doc;
    const src = doc as Record<string, unknown>;
    if ("clauseVersions" in src) {
        throw new Error("the document carries a version map — write a clause as name@version instead");
    }
    const out: Record<string, unknown> = { ...src };
    if ("clauses" in src) out.clauses = rekey(src.clauses, "clauses");
    if ("agreements" in src) {
        out.agreements = mapArray(src.agreements, (agreement, i) => {
            if (!isPlainRecord(agreement)) return agreement;
            if ("clauseVersions" in agreement) {
                throw new Error(`agreements[${i}] carries a version map — write a clause as name@version instead`);
            }
            return { ...agreement, clauses: rekey(agreement.clauses, `agreements[${i}].clauses`) };
        });
    }
    if ("processDesignClauses" in src) out.processDesignClauses = rekey(src.processDesignClauses, "processDesignClauses");
    if ("profileClauseValues" in src) out.profileClauseValues = rekey(src.profileClauseValues, "profileClauseValues");
    if ("processDesignBindings" in src) {
        out.processDesignBindings = mapArray(src.processDesignBindings, (binding, i) => {
            if (!isPlainRecord(binding)) return binding;
            return {
                ...binding,
                ...("coSellerBindings" in binding && {
                    coSellerBindings: mapArray(binding.coSellerBindings, (e, j) =>
                        renameClauseId(e, `processDesignBindings[${i}].coSellerBindings[${j}]`)),
                }),
            };
        });
    }
    if ("items" in src) {
        out.items = mapArray(src.items, (item, i) => {
            if (!isPlainRecord(item)) return item;
            return {
                ...item,
                ...("clauseValues" in item && { clauseValues: rekey(item.clauseValues, `items[${i}].clauseValues`) }),
            };
        });
    }
    return out as T;
}
