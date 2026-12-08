/**
 * The tokens a seller accepts, as a reader shows them: derived when read,
 * stored nowhere.
 *
 * Two sources, unioned by address:
 *   - the tokens the seller's profile declares (`acceptedTokens`), each with
 *     the symbol the seller wrote;
 *   - the token each process design the seller has bound pins, when its
 *     designer pinned one (`readUtilityTokenPin`). Binding such a design
 *     accepts its token for every payment and bond under it
 *     (`PinnedTokenNote`), though the profile never lists it.
 *
 * Nothing is written to the profile, to IPFS or to the chain. This is a
 * display: no sign path reads it, and checkout's own token rule (the pin,
 * else the buyer's pick, else the seller's default) is untouched.
 */

import { useMemo } from "react";
import {
    agreementClauses,
    readUtilityTokenPin,
    type Address,
    type HydratedProcessDesign,
    type SpecSource,
} from "@figaro-protocol/sdk";
import type { AcceptedTokenMetadata } from "@/lib/registries/acceptedTokenMetadata";
import { useMemberBoundAssemblies } from "@/lib/registries/useMemberBoundAssemblies";
import { useAssemblyChoices } from "@/lib/registries/assemblyChoices";
import { useClauseSpecs } from "@/lib/registries/useClauseSpecs";
import { specSource } from "@/lib/shared/clauseSpecSource";
import { hexEqual } from "@/lib/shared/evm";

/** Every composed clause set of one process design, each keyed by clause
 *  key: the design-scoped set, where a denomination pin composes once, and
 *  each agreement's own set. */
interface DesignClauseSets {
    clauseSets: readonly { clauses: Record<string, Record<string, unknown>> }[];
}

/** The composed clause sets of a hydrated process design: its design-scoped
 *  clauses, then each agreement's. */
export function designClauseSets(hydrated: HydratedProcessDesign): DesignClauseSets["clauseSets"] {
    return [
        ...(hydrated.assembly.assemblyClauses ? [{ clauses: hydrated.assembly.assemblyClauses }] : []),
        ...hydrated.assembly.agreements.map((entry) => ({ clauses: agreementClauses(hydrated, entry) })),
    ];
}

/** The designers' utility-token pins across the given process designs, each
 *  distinct address once — a designer's registered fact, never a bundled
 *  token list. Every clause is read from the spec its key names. */
export function readAssemblyUtilityTokenPins(designs: readonly DesignClauseSets[], specs: SpecSource): Address[] {
    const pins: Address[] = [];
    for (const design of designs) {
        for (const { clauses } of design.clauseSets) {
            const pin = readUtilityTokenPin(clauses, specs);
            if (pin && !pins.some((p) => hexEqual(p, pin))) pins.push(pin);
        }
    }
    return pins;
}

/** One token of a seller's accepted set. `symbol` is the seller's own
 *  word for a declared token; a token only a bound design pins carries none,
 *  and a reader reads it from the token (`pinned`). */
export interface SellerAcceptedToken {
    address: string;
    symbol?: string;
    /** True when no declaration names the token: it is accepted only through
     *  a bound process design's pin. */
    pinned: boolean;
}

/** The union of the declared tokens and the bound designs' pins, deduped by
 *  address (case-insensitive). A declared token comes first and keeps its
 *  declared symbol; a pin it already names adds nothing. */
export function sellerAcceptedTokens(
    declared: readonly AcceptedTokenMetadata[] | undefined,
    pins: readonly string[],
): SellerAcceptedToken[] {
    const set: SellerAcceptedToken[] = [];
    for (const t of declared ?? []) {
        if (set.some((s) => hexEqual(s.address, t.address))) continue;
        set.push({ address: t.address, symbol: t.symbol, pinned: false });
    }
    for (const pin of pins) {
        if (set.some((s) => hexEqual(s.address, pin))) continue;
        set.push({ address: pin, pinned: true });
    }
    return set;
}

/**
 * The seller's full accepted set: its declared tokens, plus the pin of each
 * process design it has bound (`useMemberBoundAssemblies`, the one read of a
 * member's bound designs, hydrated). While the bound designs or the clause
 * specs are still being read, and when either read failed, the set is the
 * declared tokens alone: a design that could not be read adds nothing, and
 * nothing stands in for it.
 */
export function useSellerAcceptedTokens(
    sellerAddress: `0x${string}` | undefined,
    declared: readonly AcceptedTokenMetadata[] | undefined,
): SellerAcceptedToken[] {
    const bound = useMemberBoundAssemblies(sellerAddress);
    const { loaded } = useClauseSpecs();
    return useMemo(() => {
        const pins = bound.status === "present" && loaded
            ? readAssemblyUtilityTokenPins(
                bound.value.map((b) => ({ clauseSets: designClauseSets(b.hydratedAssembly) })),
                specSource(),
            )
            : [];
        return sellerAcceptedTokens(declared, pins);
    }, [bound, loaded, declared]);
}

/**
 * The accepted set of a draft profile, before it is published: its declared
 * tokens, plus the pin of each process design the draft binds, read from the
 * registry's published process designs (`useAssemblyChoices`). It is the set
 * the member page shows once the draft is published, since that page reads
 * the same bound designs (`useSellerAcceptedTokens`). A bound design that has
 * not loaded, or whose read failed, adds nothing, and nothing stands in.
 */
export function useDraftAcceptedTokens(
    declared: readonly AcceptedTokenMetadata[] | undefined,
    boundProcessDesignHashes: readonly string[],
): SellerAcceptedToken[] {
    const { read } = useAssemblyChoices();
    const { loaded } = useClauseSpecs();
    return useMemo(() => {
        const designs = read.status === "present" && loaded
            ? read.value.flatMap((choice) =>
                choice.hydratedAssembly !== null
                && boundProcessDesignHashes.some((h) => hexEqual(h, choice.processDesignHash))
                    ? [{ clauseSets: designClauseSets(choice.hydratedAssembly) }]
                    : [])
            : [];
        return sellerAcceptedTokens(declared, readAssemblyUtilityTokenPins(designs, specSource()));
    }, [read, loaded, declared, boundProcessDesignHashes]);
}
