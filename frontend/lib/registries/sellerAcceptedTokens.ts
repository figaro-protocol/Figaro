/**
 * The tokens a seller accepts, as a reader shows them: derived when read,
 * stored nowhere.
 *
 * Two sources, unioned by address:
 *   - the tokens the seller's profile declares (`acceptedTokens`), each with
 *     the symbol the seller wrote;
 *   - the token each process design the seller has bound pins, when its
 *     designer pinned one (`readUtilityTokenPins`). Binding such a design
 *     accepts its token for every payment and bond under it
 *     (`PinnedTokenNote`), though the profile never lists it.
 *
 * Nothing is written to the profile, to IPFS or to the chain. This is a
 * display: no sign path reads it, and checkout's own token rule (the pin,
 * else the buyer's pick, else the seller's default) is untouched.
 */

import { useMemo } from "react";
import { designClauseSets, readUtilityTokenPins } from "@figaro-protocol/sdk";
import type { AcceptedTokenMetadata } from "@/lib/registries/acceptedTokenMetadata";
import { useMemberBoundProcessDesigns } from "@/lib/registries/useMemberBoundProcessDesigns";
import { useProcessDesignChoices } from "@/lib/registries/processDesignChoices";
import { useClauseSpecs } from "@/lib/registries/useClauseSpecs";
import { specSource } from "@/lib/shared/clauseSpecSource";
import { hexEqual } from "@/lib/shared/evm";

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
 * process design it has bound (`useMemberBoundProcessDesigns`, the one read of a
 * member's bound designs, hydrated). While the bound designs or the clause
 * specs are still being read, and when either read failed, the set is the
 * declared tokens alone: a design that could not be read adds nothing, and
 * nothing stands in for it.
 */
export function useSellerAcceptedTokens(
    sellerAddress: `0x${string}` | undefined,
    declared: readonly AcceptedTokenMetadata[] | undefined,
): SellerAcceptedToken[] {
    const bound = useMemberBoundProcessDesigns(sellerAddress);
    const { loaded } = useClauseSpecs();
    return useMemo(() => {
        const pins = bound.status === "present" && loaded
            ? readUtilityTokenPins(bound.value.flatMap((b) => designClauseSets(b.hydratedProcessDesign)), specSource())
            : [];
        return sellerAcceptedTokens(declared, pins);
    }, [bound, loaded, declared]);
}

/**
 * The accepted set of a draft profile, before it is published: its declared
 * tokens, plus the pin of each process design the draft binds, read from the
 * registry's published process designs (`useProcessDesignChoices`). It is the set
 * the member page shows once the draft is published, since that page reads
 * the same bound designs (`useSellerAcceptedTokens`). A bound design that has
 * not loaded, or whose read failed, adds nothing, and nothing stands in.
 */
export function useDraftAcceptedTokens(
    declared: readonly AcceptedTokenMetadata[] | undefined,
    boundProcessDesignHashes: readonly string[],
): SellerAcceptedToken[] {
    const { read } = useProcessDesignChoices();
    const { loaded } = useClauseSpecs();
    return useMemo(() => {
        const designs = read.status === "present" && loaded
            ? read.value.flatMap((choice) =>
                choice.hydratedProcessDesign !== null
                && boundProcessDesignHashes.some((h) => hexEqual(h, choice.processDesignHash))
                    ? designClauseSets(choice.hydratedProcessDesign)
                    : [])
            : [];
        return sellerAcceptedTokens(declared, readUtilityTokenPins(designs, specSource()));
    }, [read, loaded, declared, boundProcessDesignHashes]);
}
