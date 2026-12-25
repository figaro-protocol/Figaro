/**
 * Clause block-binding — the `block` slice of a clause spec: the UI half of
 * the clause document, on the frontend side of the UI/protocol seam.
 *
 * A clause spec has two halves. The TOP LEVEL is the protocol half — identity,
 * registration, and the content `fields`/`stages` that become clauses of
 * signed agreements (merkle leaves under the on-chain `checkoutHash`).
 * `block` is the UI half: instructions to frontends, organized into PHASE
 * SECTIONS, each named for the phase whose actor it instructs —
 *
 *   - `design`   — the designer, composing clauses into agreements and process designs,
 *   - `checkout` — the seller binding and the buyer filling and signing,
 *   - `runtime`  — the parties while the process runs, after commit.
 *
 * Nothing on-chain reads any of it; any frontend could present the same
 * clause differently. A later phase may read an earlier section; no phase
 * reads a section named for a later one. An attribute read in two phases is
 * declared in the section of its FIRST reader (`design.composes` is declared
 * at design, dispatched at checkout and runtime). The one verb `fills` recurs across sections and
 * always means the same thing: the content fields (by name) whose values that
 * phase's actor fills — the BUYER owns every content field named in no
 * fills list, filled at checkout (the default case; always derived as the
 * complement, never stored).
 *
 * The SDK reads the design and checkout attributes its own projection, sign
 * gate and checkout plan need (`readBlockHints`, giving `ProjectionHints`):
 * the article, the scope, the three fills lists, the catalog measures, the
 * priced lines, the derivations, the time window, the endpoints and the data
 * sources. That is the one reading of them, and this module calls it. What is
 * parsed here is the rest: the attributes only this frontend presents
 * (`ClauseBlockBinding`). `clauseSpecSource.loadClauseSpec` keeps the two
 * results on the loaded spec, as `hints` and `block`.
 *
 * Absence degrades, malformation errors: a spec omitting an attribute gets
 * that attribute's EMPTY value (resolved-empty = absence — a sparser
 * third-party spec still surfaces), but a present-and-malformed value is a
 * `SpecParseError` on a `$.block.*` path, from the SDK's reading or from this
 * one, so the load path folds block errors into one "spec failed to parse" report. The
 * repo's own clause corpus expresses every attribute explicitly (the
 * standard: zero, empty, or null — never absent), enforced by test.
 */

import { isPlainRecord, parseFieldNameMark, parseHeldValuesHint, readBlockHints, type HeldValuesHint, type ProjectionHints } from "@figaro-protocol/sdk";
import { parseEachFieldSpec, type SpecParseError, type FieldSpec } from "@figaro-protocol/sdk/clauses";

/** The `design` section — read by the designer's canvas and drawer. The
 *  article, the scope and the designer's fills are the SDK's reading
 *  (`ProjectionHints`). */
interface ClauseBlockDesign {
    /** The FIELD name (on another, parent clause) this clause nests under in
     *  the designer drawer — a containment relationship read from the spec,
     *  never a hardcoded tree (e.g. a proximity-policy clause nests under a
     *  hand-off clause's `handoff` field). Null for top-level clauses. */
    nestsUnder: string | null;
    /** Composition binding — the on-network contract or external forum this
     *  clause composes with (external, on-chain composition). `interface` names a STANDARD
     *  composition interface (chain-agnostic, read from spec — never a
     *  bundled clause-id switch in code); the concrete instance ADDRESS is
     *  chain-specific and comes at runtime (clause data / chain
     *  self-declaration / env), NOT here. `forumUrl` deep-links a provider's
     *  own web UI for URL-only compositions (e.g. a dispute forum) — parsed
     *  as https: only (see `parseBlockBinding`), since it renders as a link.
     *  Invoking an on-network contract is per-standard-interface integration
     *  code (a handler + the standard's ABI); there is no per-clause
     *  ABI/choreography artifact — the CALL-SHAPE is the interface standard,
     *  and the trade-level coordination is the process design. Null for clauses
     *  that compose with nothing. */
    composes: {
        interface: string;
        forumUrl?: string;
    } | null;
}

/** The `checkout` section — read by the checkout fold: where declared values
 *  come from before the buyer signs. The fills, the measures, the priced
 *  lines, the derivations, the time window, the endpoints and the data
 *  sources are the SDK's reading (`ProjectionHints`). */
interface ClauseBlockCheckout {
    /** Which content field holds an outside register's URI template
     *  and which holds the identifier it is looked up by
     *  (`RegisterLinkMark`). A reader offers a link to the register's own
     *  entry through this mark, never through the names of the fields.
     *  Null for a clause that offers no such link. */
    registerLink: RegisterLinkMark | null;
    /** The enum content fields (by name, the map's keys) whose values a
     *  checkout offers only when the chain in use holds what each value
     *  names (`HeldValuesHint`): read at checkout by the reader the hint
     *  names, from the contracts it gives for that chain. A presentation
     *  hint like every attribute here: what the parties sign is unchanged,
     *  and a frontend that knows no reader for the standard offers none of
     *  the values. */
    heldValues: Readonly<Record<string, HeldValuesHint>>;
    /** The composition's input field specs: values the buyer supplies at
     *  checkout for the contract `design.composes` names (its opening
     *  parameters). They are not the clause's content `fields`, so they are
     *  not committed into the agreement at signing. ONE generic form renders
     *  them; the surface reads no interface name. Same `FieldSpec` shape as
     *  content fields: one parser, one renderer. Empty for a clause that
     *  composes with nothing or takes no input. */
    compositionFields: readonly FieldSpec[];
}


/** The `runtime` section — read by the capability rail while the process runs. */
interface ClauseBlockRuntime {
    /** Interaction binding — the party↔party runtime interaction standard
     *  this clause's tasks use (the sibling of `design.composes`, which names
     *  an on-network contract interface). `interface` names a STANDARD
     *  interaction (e.g. a QR order-identity challenge at a physical
     *  hand-off) — read from the spec, never a bundled clause-id switch.
     *  A frontend that registered a surface for the interface mounts it
     *  (`interactionSurfaces`); one that didn't renders nothing extra — the
     *  affordance is progressive enhancement, the protocol never depends on
     *  it. Null for clauses whose tasks need no dedicated interaction. */
    interaction: { interface: string } | null;
    /** The content field that holds the order's modality: how the order is
     *  fulfilled. A reader shows the committed value through this mark,
     *  never through the name of the field. Null for a clause that carries
     *  no modality. */
    modality: string | null;
    /** Which content field names the governing law, and which name the
     *  forum and the language when the clause carries them
     *  (`JurisdictionMark`). Null for a clause that carries no jurisdiction. */
    jurisdiction: JurisdictionMark | null;
    /** The section of a trade document this clause fills, in the words a
     *  document layout uses (`frontend/lib/data/audit/documentLayouts.ts`).
     *  It names no field. Null for a clause that fills no section. */
    documentPart: string | null;
    /** The enum content field whose ordered values are the clause's runtime
     *  ladder: the value at index k is the event a party attests at stage k.
     *  The capability rail offers and labels the next event through this
     *  mark, never through the shape of the fields. Null for a clause that
     *  carries no ladder. */
    ladder: string | null;
    /** The stage and the field where a party attests the keccak256 of the
     *  content it delivered over a private channel (`ContentDigestMark`).
     *  Null for a clause that carries no delivery evidence. */
    contentDigest: ContentDigestMark | null;
}

/** The mark on a link to an outside register (`block.checkout.registerLink`):
 *  the content field that holds the register's URI template, with an
 *  `{id}` placeholder, and the one that holds the identifier. */
export interface RegisterLinkMark {
    uri: string;
    id: string;
}

/** The mark on a clause's jurisdiction (`block.runtime.jurisdiction`): the
 *  content field that names the governing law, and, when present, the ones
 *  that name the forum and the language of the proceedings. */
export interface JurisdictionMark {
    law: string;
    forum?: string;
    language?: string;
}

/** The mark on a clause's delivery evidence (`block.runtime.contentDigest`):
 *  the stage a party attests at, and the field of that stage's set that
 *  holds the keccak256 of the delivered bytes. */
export interface ContentDigestMark {
    stage: number;
    field: string;
}

/**
 * Block-binding metadata — the attributes of a clause spec's `block` this
 * frontend presents, sectioned by phase. Every section is present on the
 * parsed binding (absent attributes degrade to their empty values).
 */
export interface ClauseBlockBinding {
    design: ClauseBlockDesign;
    checkout: ClauseBlockCheckout;
    runtime: ClauseBlockRuntime;
}

/** A clause spec's `block`, read whole: the SDK's hints and this frontend's
 *  binding. */
export interface ParsedBlock {
    hints: ProjectionHints;
    block: ClauseBlockBinding;
}

// A plain object (`isPlainRecord`) is the SDK's shape check.
const isObject = isPlainRecord;

/** A `checkout.heldValues` map: absent is `{}`; present, every entry names
 *  its reader, its contracts per decimal chain id (each an address by role
 *  name) and, per enum value, a non-empty list of non-empty strings — the
 *  rule of `clause-spec.schema.json`. */
function parseHeldValues(
    raw: unknown,
    path: string,
    errors: SpecParseError[],
): Readonly<Record<string, HeldValuesHint>> | null {
    if (raw === undefined) return {};
    if (!isObject(raw)) {
        errors.push({ path, message: "must be an object mapping enum content field names to { reader, contracts, values } when present" });
        return null;
    }
    const out: Record<string, HeldValuesHint> = {};
    for (const [field, entry] of Object.entries(raw)) {
        const parsed = parseHeldValuesHint(entry);
        if (!("hint" in parsed)) {
            errors.push({ path: `${path}.${field}${parsed.at}`, message: parsed.message });
            return null;
        }
        out[field] = parsed.hint;
    }
    return out;
}

/**
 * Parse and validate the `block` slice of a clause spec. Returns null (and
 * pushes `SpecParseError`s) on any malformed field, in the SDK spec parser's
 * error shape so callers fold block errors into one parse report. The SDK's
 * reading (`readBlockHints`) comes first: `design` and its `article` are
 * required there, and a malformed hint is refused there. Absent attributes
 * (and absent `checkout`/`runtime` sections) degrade to their empty values.
 */
export function parseBlockBinding(
    raw: unknown,
    path: string,
    errors: SpecParseError[],
): ParsedBlock | null {
    const read = readBlockHints(raw, path);
    if (!read.ok) {
        errors.push(...read.errors);
        return null;
    }
    // `readBlockHints` holds `raw`, its `design` and a present `checkout` to objects.
    const rawBlock = raw as { design: Record<string, unknown>; checkout?: Record<string, unknown>; runtime?: unknown };
    return parsePresentation(rawBlock, path, errors, read.hints);
}

function parsePresentation(
    raw: { design: Record<string, unknown>; checkout?: Record<string, unknown>; runtime?: unknown },
    path: string,
    errors: SpecParseError[],
    hints: ProjectionHints,
): ParsedBlock | null {
    // ── design ──────────────────────────────────────────────────────────
    const rawDesign = raw.design;
    let nestsUnder: string | null = null;
    if (rawDesign.nestsUnder !== undefined && rawDesign.nestsUnder !== null) {
        if (typeof rawDesign.nestsUnder !== "string" || rawDesign.nestsUnder.length === 0) {
            errors.push({ path: `${path}.design.nestsUnder`, message: "nestsUnder must be a non-empty string or null when present" });
            return null;
        }
        nestsUnder = rawDesign.nestsUnder;
    }
    let composes: ClauseBlockDesign["composes"] = null;
    if (rawDesign.composes !== undefined && rawDesign.composes !== null) {
        if (!isObject(rawDesign.composes)) {
            errors.push({ path: `${path}.design.composes`, message: "composes must be an object or null when present" });
            return null;
        }
        if (typeof rawDesign.composes.interface !== "string" || rawDesign.composes.interface.length === 0) {
            errors.push({ path: `${path}.design.composes.interface`, message: "composes.interface is required and must be a non-empty string" });
            return null;
        }
        const rawForumUrl = rawDesign.composes.forumUrl;
        if (rawForumUrl !== undefined && (typeof rawForumUrl !== "string" || rawForumUrl.length === 0)) {
            errors.push({ path: `${path}.design.composes.forumUrl`, message: "composes.forumUrl must be a non-empty string when present" });
            return null;
        }
        if (typeof rawForumUrl === "string") {
            // forumUrl is rendered as a link — gate the scheme to https only.
            // `javascript:`/`data:`/plain `http:` are an XSS/downgrade vector;
            // parse with `new URL` (never a string-prefix check) so a scheme
            // hidden behind whitespace/case tricks or a protocol-relative `//`
            // URL (which `new URL` rejects without a base) is caught too.
            let scheme: string | null = null;
            try {
                scheme = new URL(rawForumUrl).protocol;
            } catch {
                scheme = null;
            }
            if (scheme !== "https:") {
                errors.push({ path: `${path}.design.composes.forumUrl`, message: "composes.forumUrl must be an https: URL" });
                return null;
            }
        }
        composes = {
            interface: rawDesign.composes.interface,
            ...(rawForumUrl !== undefined && { forumUrl: rawForumUrl as string }),
        };
    }

    // ── checkout ────────────────────────────────────────────────────────
    let registerLink: RegisterLinkMark | null = null;
    let heldValues: Readonly<Record<string, HeldValuesHint>> = {};
    let compositionFields: readonly FieldSpec[] = [];
    if (raw.checkout !== undefined) {
        if (raw.checkout.registerLink !== undefined && raw.checkout.registerLink !== null) {
            const parsed = parseFieldNameMark(raw.checkout.registerLink, ["uri", "id"], []);
            if (parsed === null) {
                errors.push({ path: `${path}.checkout.registerLink`, message: "registerLink must name its uri and id as non-empty strings" });
                return null;
            }
            registerLink = { uri: parsed.uri!, id: parsed.id! };
        }
        const parsedHeld = parseHeldValues(raw.checkout.heldValues, `${path}.checkout.heldValues`, errors);
        if (parsedHeld === null) return null;
        heldValues = parsedHeld;
        if (raw.checkout.compositionFields !== undefined) {
            if (!Array.isArray(raw.checkout.compositionFields)) {
                errors.push({ path: `${path}.checkout.compositionFields`, message: "compositionFields must be an array of field specs when present" });
                return null;
            }
            // Reuse the SDK's field-spec parser: composition input fields are
            // the SAME shape as a clause's content fields, so one parser drives both.
            const parsed = parseEachFieldSpec(raw.checkout.compositionFields, `${path}.checkout.compositionFields`, errors);
            if (parsed.length !== raw.checkout.compositionFields.length) return null;
            compositionFields = parsed;
        }
    }

    // ── runtime ─────────────────────────────────────────────────────────
    let interaction: ClauseBlockRuntime["interaction"] = null;
    let modality: string | null = null;
    let jurisdiction: JurisdictionMark | null = null;
    let documentPart: string | null = null;
    let ladder: string | null = null;
    let contentDigest: ContentDigestMark | null = null;
    if (raw.runtime !== undefined) {
        if (!isObject(raw.runtime)) {
            errors.push({ path: `${path}.runtime`, message: "runtime section must be an object when present" });
            return null;
        }
        if (raw.runtime.interaction !== undefined && raw.runtime.interaction !== null) {
            if (!isObject(raw.runtime.interaction)) {
                errors.push({ path: `${path}.runtime.interaction`, message: "interaction must be an object or null when present" });
                return null;
            }
            if (typeof raw.runtime.interaction.interface !== "string" || raw.runtime.interaction.interface.length === 0) {
                errors.push({ path: `${path}.runtime.interaction.interface`, message: "interaction.interface is required and must be a non-empty string" });
                return null;
            }
            interaction = { interface: raw.runtime.interaction.interface };
        }
        // Each names a field (modality, ladder) or a section (documentPart) as a
        // non-empty string; absent or null is none.
        const nameOrNull = (value: unknown, at: string): string | null | undefined => {
            if (value === undefined || value === null) return null;
            if (typeof value === "string" && value.length > 0) return value;
            errors.push({ path: `${path}.runtime.${at}`, message: `${at} must be a non-empty string or null when present` });
            return undefined;
        };
        const parsedModality = nameOrNull(raw.runtime.modality, "modality");
        if (parsedModality === undefined) return null;
        modality = parsedModality;
        const parsedPart = nameOrNull(raw.runtime.documentPart, "documentPart");
        if (parsedPart === undefined) return null;
        documentPart = parsedPart;
        const parsedLadder = nameOrNull(raw.runtime.ladder, "ladder");
        if (parsedLadder === undefined) return null;
        ladder = parsedLadder;
        if (raw.runtime.jurisdiction !== undefined && raw.runtime.jurisdiction !== null) {
            const parsed = parseFieldNameMark(raw.runtime.jurisdiction, ["law"], ["forum", "language"]);
            if (parsed === null) {
                errors.push({ path: `${path}.runtime.jurisdiction`, message: "jurisdiction must name its law (and its forum and language, when present) as non-empty strings" });
                return null;
            }
            jurisdiction = {
                law: parsed.law!,
                ...(parsed.forum !== undefined && { forum: parsed.forum }),
                ...(parsed.language !== undefined && { language: parsed.language }),
            };
        }
        if (raw.runtime.contentDigest !== undefined && raw.runtime.contentDigest !== null) {
            const digest = raw.runtime.contentDigest;
            const field = isObject(digest) ? parseFieldNameMark({ field: digest.field }, ["field"], []) : null;
            const stage = isObject(digest) ? digest.stage : undefined;
            if (field === null || typeof stage !== "number" || !Number.isInteger(stage) || stage < 0 || stage > 255) {
                errors.push({ path: `${path}.runtime.contentDigest`, message: "contentDigest must name its stage (an integer 0..255) and its field (a non-empty string)" });
                return null;
            }
            contentDigest = { stage, field: field.field! };
        }
    }

    return {
        hints,
        block: {
            design: { nestsUnder, composes },
            checkout: { registerLink, heldValues, compositionFields },
            runtime: { interaction, modality, jurisdiction, documentPart, ladder, contentDigest },
        },
    };
}
