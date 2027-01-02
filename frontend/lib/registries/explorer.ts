/**
 * The registry explorer's pure logic — `/registries` reads all three
 * protocol registries (clauses, process designs, members) and lets a reader
 * search, facet, and sort what is registered. Everything here is DERIVED
 * from event streams and pinned content: the family, an article
 * (`block.design.article`), a registeredBy wallet, the live-stake
 * state, the clauses a process design composes. Nothing is a stored taxonomy or
 * a bundled roster.
 *
 * The URL query IS the state (permalinkable: `?family=clauses&article=…`,
 * `?registeredBy=0x…`, `?family=process-designs&clause=<clause key>`), parsed
 * and serialized here so the page, the marketing count-links, and agents all
 * speak one shape.
 */

import { agreementHashOf, canonicalize, processDesignHashOf, computeClauseKey } from "@figaro-protocol/sdk";
import type { BreadcrumbItem } from "@/lib/shared/breadcrumb";
import { safeJsonParse, strippingReviver } from "@/lib/shared/safeJson";
import { pick, queryParam } from "@/lib/shared/urlQuery";
import { isLiveRegistration } from "@/lib/shared/clauseSpecSource";
import { hexEqual } from "@/lib/shared/evm";
import { REGISTRY_FAMILY_NAMES } from "@/lib/registries/registryFamilyNames";

export const REGISTRY_FAMILIES = ["clauses", "agreements", "process-designs", "members"] as const;
export type RegistryFamily = (typeof REGISTRY_FAMILIES)[number];

export const REGISTRY_SORTS = ["article", "name", "block", "registeredBy"] as const;
type RegistrySort = (typeof REGISTRY_SORTS)[number];

export const STAKE_VIEWS = ["live", "withdrawn", "all"] as const;
type StakeView = (typeof STAKE_VIEWS)[number];

export interface ExplorerQuery {
    family: RegistryFamily;
    /** Free-text, matched case-insensitively against every text column. */
    q: string;
    sort: RegistrySort;
    /** Clauses only — `block.design.article`. */
    article: string;
    /** The registeredBy (clauses and process designs) / member wallet. */
    registeredBy: string;
    /** K4 de-surfacing: the DEFAULT view is the live stake set; withdrawn
     *  is an opt-in archival view, never a silent resurrection. */
    stake: StakeView;
    /** Process designs only — narrow to compositions carrying this clause key. */
    clause: string;
}

/** The default sort per family — the reading order each surface had before
 *  it moved here: clauses by article, process designs most-recent first, members
 *  most-recent first. */
function defaultSortFor(family: RegistryFamily): RegistrySort {
    return family === "clauses" ? "article" : "block";
}

/** Parse the URL query into explorer state. Unknown values fall back to
 *  defaults; nothing throws on a hand-typed link. */
export function parseExplorerQuery(params: URLSearchParams | Record<string, string | undefined>): ExplorerQuery {
    const get = (k: string) => queryParam(params, k);
    const family = pick(REGISTRY_FAMILIES, get("family"), "clauses");
    return {
        family,
        q: get("q").trim(),
        sort: pick(REGISTRY_SORTS, get("sort"), defaultSortFor(family)),
        article: get("article").trim(),
        registeredBy: get("registeredBy").trim(),
        stake: pick(STAKE_VIEWS, get("stake"), "live"),
        clause: get("clause").trim(),
    };
}

/** Serialize state back to a query string, omitting defaults so permalinks
 *  stay short and stable (`?family=clauses` is the whole default state). */
export function serializeExplorerQuery(state: ExplorerQuery): string {
    const p = new URLSearchParams();
    p.set("family", state.family);
    if (state.q) p.set("q", state.q);
    if (state.sort !== defaultSortFor(state.family)) p.set("sort", state.sort);
    if (state.article) p.set("article", state.article);
    if (state.registeredBy) p.set("registeredBy", state.registeredBy);
    if (state.stake !== "live") p.set("stake", state.stake);
    if (state.clause) p.set("clause", state.clause);
    return p.toString();
}

/** One explorer row — the family-neutral projection every registry maps
 *  into so search/sort/facet are written once. `text` is the free-text
 *  haystack (id, name, description, wallet, article, clause keys…). */
export interface ExplorerRow {
    family: RegistryFamily;
    /** Stable id for the DOM anchor and the React key. */
    key: string;
    name: string;
    /** Clauses: the clause key; agreements: the agreement hash; process designs:
     *  the slug; members: the address. */
    id: string;
    article: string;
    registeredBy: string;
    blockNumber: bigint;
    stakeWithdrawn: boolean;
    /** Agreements and process designs: composed clause keys. Clauses/members: empty. */
    clauses: readonly string[];
    /** The IPFS locator the registration event carries — where the pinned
     *  document actually IS. Empty for members, whose profile document is the
     *  member's own and not anchored by a registration hash. */
    contentURI: string;
    /** The digest the CHAIN anchors for this row: the clause key (the hash of
     *  the spec without its `block`) for a clause, the list of keys' agreement
     *  hash for an agreement, the list of keys' `processDesignHash` for a
     *  process design.
     *  Empty where the family anchors none. */
    anchoredHash: string;
    text: string;
}

/** Whether a registration belongs to a stake view: the live set, the withdrawn
 *  set, or every registration read. The one rule the selection and the count
 *  both read. */
function inStakeView(registration: { stakeWithdrawn: boolean }, stake: StakeView): boolean {
    return stake === "all" || isLiveRegistration(registration) === (stake === "live");
}

/** How many of a family's registrations stand in a stake view: the one count,
 *  read by the explorer's total and by a concept page's line. It counts what
 *  the chain registered, whether or not a gateway served the document. */
export function registrationCount(registrations: readonly { stakeWithdrawn: boolean }[], stake: StakeView): number {
    return registrations.filter((r) => inStakeView(r, stake)).length;
}

function matchesQuery(row: ExplorerRow, state: ExplorerQuery): boolean {
    if (row.family !== state.family) return false;
    if (!inStakeView(row, state.stake)) return false;
    if (state.article && row.article !== state.article) return false;
    if (state.registeredBy && !hexEqual(row.registeredBy, state.registeredBy)) return false;
    if (state.clause && !row.clauses.some((key) => hexEqual(key, state.clause))) return false;
    if (state.q) {
        const needle = state.q.toLowerCase();
        if (!row.text.toLowerCase().includes(needle)) return false;
    }
    return true;
}

function compareRows(a: ExplorerRow, b: ExplorerRow, sort: RegistrySort): number {
    switch (sort) {
        case "article": {
            const c = a.article.localeCompare(b.article);
            return c !== 0 ? c : a.name.localeCompare(b.name);
        }
        case "name":
            return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
        case "registeredBy":
            return a.registeredBy.toLowerCase().localeCompare(b.registeredBy.toLowerCase()) || a.name.localeCompare(b.name);
        case "block":
        default:
            // Most recent first; ties by name for a stable order.
            return a.blockNumber === b.blockNumber ? a.name.localeCompare(b.name) : (a.blockNumber > b.blockNumber ? -1 : 1);
    }
}

// ── The document as stored ──────────────────────────────────────────────────

/**
 * What a family's on-chain digest is computed OVER. The three are NOT the
 * same shape, and a surface that showed one note for all would misstate one
 * of them:
 *
 *   `content-hash` — clauses. The clause KEY the list of keys (clause kind) registers is the
 *   keccak256 of the canonical bytes of the spec without its top-level `block`
 *   (`computeClauseKey`), so parsing what the gateway served, dropping `block`,
 *   canonicalizing and hashing must reproduce it. The `block` rides in the same
 *   document outside the key.
 *
 *   `agreement-hash` — registered agreements. the list of keys' key is the
 *   merkle root over the document's composed clauses alone
 *   (`agreementHashOf`); the designer's editorial fields ride in the same
 *   document outside the key.
 *
 *   `process-design-hash` — process designs. the list of keys' `processDesignHash` is
 *   the merkle root over the process design's agreements (each agreement's agreement
 *   hash and its own fills) and, where composed, its process-design-scoped clauses
 *   (`processDesignHashOf`). The designer's editorial
 *   fields (name, summary, description) ride in the same document and are
 *   deliberately NOT covered: a differently-worded process design is the same
 *   process design, a differently-termed one is not.
 */
export type StoredDocumentAnchor = "content-hash" | "agreement-hash" | "process-design-hash";

/** Which digest a family anchors. Members anchor none — a profile is the
 *  member's own declaration, re-pinnable at will, not a registration. */
export function anchorForFamily(family: RegistryFamily): StoredDocumentAnchor | null {
    return family === "clauses"
        ? "content-hash"
        : family === "agreements"
            ? "agreement-hash"
            : family === "process-designs" ? "process-design-hash" : null;
}

/** The one-line statement of what the chain's digest covers, per anchor. Shown
 *  beside the hash so a reader re-deriving it knows what to hash. */
export const STORED_DOCUMENT_NOTE: Record<StoredDocumentAnchor, string> = {
    "content-hash":
        "The hash on chain is the clause key: the keccak256 of this spec's canonical form without its block — object keys sorted at every depth, no whitespace, the top-level block left out. Anyone can parse the document the gateway serves, drop the block, canonicalize it and reproduce the key. The block is presentation: it rides in the same document and is deliberately outside the key.",
    "agreement-hash":
        "The hash on chain is the agreement hash: the merkle root over this document's clauses, one leaf per clause with the designer's fills. The designer's editorial wording rides in the same document and is deliberately outside the key.",
    "process-design-hash":
        "The hash on chain is the process design hash: the merkle root over this document's agreements — each one the key of the registered agreement it binds and its own fills — and the process-design-scoped clauses where it composes any. The designer's editorial wording rides in the same document and is deliberately outside the anchor.",
};

/** A pinned document read back and checked against the chain's own digest. */
export interface StoredDocumentVerdict {
    /** Which digest was checked, and therefore which note applies. */
    anchor: StoredDocumentAnchor;
    /** The digest the registration event carries. */
    anchored: string;
    /** Recomputed from the served bytes; null when they will not parse as
     *  JSON, which is a permanent failure and not a hash disagreement. Each is
     *  recomputed from the parsed document: a clause's is the hash of the spec
     *  without its `block`, an agreement's and a process design's their roots. */
    recomputed: string | null;
    /** True only when the recomputation reproduced the anchor. A false here is
     *  a real finding — the pin does not answer for what the chain claims. */
    matches: boolean;
    /** How the served bytes read differently from the value the recomputation
     *  ran over; empty when they read the same. A repeated key parses to its
     *  LAST occurrence, while a reader of the text meets the first; a
     *  `__proto__`, `constructor` or `prototype` key is dropped at parse. */
    differences: StoredDocumentDifference[];
    /** The parsed value in canonical form — the value the recomputation ran
     *  over. null when the bytes do not parse. */
    parsedCanonical: string | null;
}

/** One way served bytes can read differently from what was hashed. */
type StoredDocumentDifference = "repeated-key" | "dropped-key";

/**
 * Scan JSON text that has ALREADY parsed for the two ways its text reads
 * differently from its parsed value: a key repeated within one object, and a
 * key the parse drops (`strippingReviver`'s set). A scan, not a parse — the
 * parsed value cannot show either, since both are gone from it.
 */
function textDifferences(text: string): StoredDocumentDifference[] {
    const found = new Set<StoredDocumentDifference>();
    // One frame per open object/array; an object frame tracks its keys and
    // whether the next string is a key.
    const stack: Array<{ keys: Set<string> | null; expectKey: boolean }> = [];
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch === "{") stack.push({ keys: new Set(), expectKey: true });
        else if (ch === "[") stack.push({ keys: null, expectKey: false });
        else if (ch === "}" || ch === "]") stack.pop();
        else if (ch === ",") {
            const top = stack[stack.length - 1];
            if (top?.keys) top.expectKey = true;
        } else if (ch === '"') {
            let j = i + 1;
            while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
            const top = stack[stack.length - 1];
            if (top?.keys && top.expectKey) {
                const key = JSON.parse(text.slice(i, j + 1)) as string;
                if (top.keys.has(key)) found.add("repeated-key");
                if (strippingReviver(key, true) === undefined) found.add("dropped-key");
                top.keys.add(key);
                top.expectKey = false;
            }
            i = j;
        }
    }
    return Array.from(found);
}

/**
 * Verify served bytes against the chain's digest. PURE — the fetch is the
 * caller's; this is the arithmetic, and it is the same arithmetic the loaders
 * already run before they will use a document (`loadClauseSpec`,
 * `fetchProcessDesign`). Stated separately so the reader can be SHOWN it
 * rather than told the loader did it. `fetched` is the served bytes, or
 * their exact text.
 */
export function verifyStoredDocument(fetched: Uint8Array | string, anchored: string, anchor: StoredDocumentAnchor): StoredDocumentVerdict {
    const text = typeof fetched === "string" ? fetched : new TextDecoder().decode(fetched);
    const parsed = safeJsonParse<Record<string, unknown>>(text);
    if (parsed === null) {
        return { anchor, anchored, recomputed: null, matches: false, differences: [], parsedCanonical: null };
    }
    const read = { differences: textDifferences(text), parsedCanonical: canonicalize(parsed) };
    let recomputed: string;
    try {
        recomputed =
            anchor === "content-hash"
                ? computeClauseKey(parsed)
                : anchor === "agreement-hash"
                    ? agreementHashOf(parsed as unknown as Parameters<typeof agreementHashOf>[0])
                    : processDesignHashOf(parsed as unknown as Parameters<typeof processDesignHashOf>[0]);
    } catch {
        // A document that parses but carries no composition to hash cannot
        // reproduce the anchor. Absence of a recomputation, never a match.
        return { anchor, anchored, recomputed: null, matches: false, ...read };
    }
    return {
        anchor,
        anchored,
        recomputed,
        matches: hexEqual(recomputed, anchored),
        ...read,
    };
}

/** Filter + sort in one pass — the explorer's whole read model. */
export function selectRows<T extends ExplorerRow>(rows: readonly T[], state: ExplorerQuery): T[] {
    return rows.filter((r) => matchesQuery(r, state)).sort((a, b) => compareRows(a, b, state.sort));
}

/** The distinct values a facet can take within a family — derived from the
 *  rows themselves (never a list the frontend knows in advance). */
export function facetValues(rows: readonly ExplorerRow[], family: RegistryFamily, facet: "article" | "registeredBy"): string[] {
    const set = new Set<string>();
    for (const r of rows) {
        if (r.family !== family) continue;
        const v = r[facet];
        if (v) set.add(facet === "registeredBy" ? v.toLowerCase() : v);
    }
    return Array.from(set).sort();
}

/** The breadcrumb trail a deep-linked arrival sees — derived from the
 *  active state, never a stored taxonomy. The last item is hrefless. */
export function explorerBreadcrumb(state: ExplorerQuery): BreadcrumbItem[] {
    const familyLabel = REGISTRY_FAMILY_NAMES[state.family].title;
    const trail: BreadcrumbItem[] = [
        { label: "Terms", href: "/terms" },
        { label: "Registries", href: "/registries" },
    ];
    const facetLeaf = state.article || state.clause || state.registeredBy;
    if (facetLeaf) {
        trail.push({ label: familyLabel, href: `/registries?family=${state.family}` });
        trail.push({ label: state.article || (state.clause ? `composing ${state.clause}` : state.registeredBy) });
    } else {
        trail.push({ label: familyLabel });
    }
    return trail;
}

/** Where a family's CONCEPT lives — the explorer answers "what is
 *  registered", the concept page answers "what it is". */
export const FAMILY_CONCEPT_ROUTE: Record<RegistryFamily, string> = {
    clauses: "/clauses",
    agreements: "/processes",
    "process-designs": "/processes",
    members: "/members",
};
