/**
 * A second implementation of a private set's field tree (data-hash format 2),
 * written from the normative statement in the manual
 * (docs-site/site/protocol/clauses.mdx § "One field of a private set") and the published format
 * (`sdk/src/clauses/clause-spec.schema.json`, the blinding field's
 * description), and from nothing in `sdk/src/`. It hashes with
 * `@noble/hashes` directly and builds its own bytes and its own tree, so the
 * vectors in `test/fixtures/field-tree-vectors.json`, which it produced once,
 * hold the SDK to the statement and not to itself.
 *
 * Its canonical JSON is the sorted-keys, no-whitespace form, which is the
 * SDK's `canonicalize` for the values the vectors carry (plain keys, ASCII
 * and non-ASCII strings, safe integers, booleans, arrays, nested objects);
 * the canonical form's own edge cases are held by
 * `test/fixtures/clause-key-canonical-form.json`.
 */
import { keccak_256 } from "@noble/hashes/sha3";

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);
const hex = (b: Uint8Array): string => `0x${Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")}`;
const bytes = (h: string): Uint8Array => Uint8Array.from((h.slice(2).match(/../g) ?? []).map((x) => parseInt(x, 16)));
const cat = (...parts: Uint8Array[]): Uint8Array => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
};
const k = (...parts: Uint8Array[]): Uint8Array => keccak_256(cat(...parts));

function canonical(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
    if (value !== null && typeof value === "object") {
        const o = value as Record<string, unknown>;
        return `{${Object.keys(o).sort().map((key) => `${JSON.stringify(key)}:${canonical(o[key])}`).join(",")}}`;
    }
    return JSON.stringify(value);
}

export const REF_LEAF_DOMAIN = k(utf8("figaro-clause-field"));
export const REF_BLINDING_DOMAIN = k(utf8("figaro-clause-field-blinding"));
export const REF_TREE_DOMAIN = k(utf8("figaro-clause-field-tree"));

/** One field, as the tree lays it out. */
export interface RefField {
    name: string;
    value: unknown;
}

/** Each level of the ordered tree, leaves first: a pair is hashed left then
 *  right, and an unpaired last node is carried up unchanged. */
export function refLevels(leaves: Uint8Array[]): Uint8Array[][] {
    const levels = [leaves];
    while (levels[levels.length - 1]!.length > 1) {
        const prev = levels[levels.length - 1]!;
        const next: Uint8Array[] = [];
        for (let i = 0; i < prev.length; i += 2) next.push(i + 1 < prev.length ? k(prev[i]!, prev[i + 1]!) : prev[i]!);
        levels.push(next);
    }
    return levels;
}

/** The siblings of position `index`, leaf level first. */
export function refPath(leaves: Uint8Array[], index: number): string[] {
    const path: string[] = [];
    let i = index;
    for (const level of refLevels(leaves).slice(0, -1)) {
        const sibling = i % 2 === 0 ? i + 1 : i - 1;
        if (sibling < level.length) path.push(hex(level[sibling]!));
        i = Math.floor(i / 2);
    }
    return path;
}

/** The tree over fields already in the order given, under `seed`: what a
 *  party that builds a tree by hand computes. It neither sorts nor checks. */
export function refTreeInOrder(fields: RefField[], seed: string) {
    const nameHashes = fields.map((f) => k(utf8(f.name)));
    const blindings = nameHashes.map((h) => k(REF_BLINDING_DOMAIN, bytes(seed), h));
    const valueHashes = fields.map((f) => k(utf8(canonical(f.value))));
    const leaves = fields.map((_, i) => k(k(REF_LEAF_DOMAIN, nameHashes[i]!, valueHashes[i]!, blindings[i]!)));
    const fieldRoot = refLevels(leaves).at(-1)![0]!;
    const namesHash = k(...nameHashes);
    const dataHash = k(REF_TREE_DOMAIN, namesHash, fieldRoot);
    return { nameHashes, blindings, valueHashes, leaves, fieldRoot, namesHash, dataHash };
}

/** The field tree of a set's data, as the statement orders it: every
 *  present name, ordered by its name hash ascending. */
export function refFieldTree(data: Record<string, unknown>, blindingField: string) {
    const fields = Object.keys(data)
        .filter((name) => data[name] !== undefined)
        .map((name) => ({ name, value: data[name], h: hex(k(utf8(name))) }))
        .sort((a, b) => (a.h < b.h ? -1 : a.h > b.h ? 1 : 0));
    const tree = refTreeInOrder(fields, data[blindingField] as string);
    return {
        names: fields.map((f) => f.name),
        nameHashes: tree.nameHashes.map(hex),
        blindings: tree.blindings.map(hex),
        valueHashes: tree.valueHashes.map(hex),
        leaves: tree.leaves.map(hex),
        fieldRoot: hex(tree.fieldRoot),
        namesHash: hex(tree.namesHash),
        dataHash: hex(tree.dataHash),
        paths: fields.map((_, i) => refPath(tree.leaves, i)),
    };
}

export { hex as refHex };
