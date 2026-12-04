"use client";

import type { ProcessDesign } from "@figaro-protocol/sdk";
import { readUtilityTokenPin } from "@figaro-protocol/sdk";
import { specSource } from "@/lib/shared/clauseSpecSource";
import { useClauseSpecs } from "@/lib/registries/useClauseSpecs";
import { useTokenSymbol } from "@/hooks/useTokenSymbol";

/**
 * PinnedTokenNote — what a seller accepts by binding an assembly whose
 * designer pinned its token.
 *
 * The pin is an assembly-scoped term of the design (read by its declared
 * field through `readUtilityTokenPin`, never by clause id), folded into every
 * agreement at checkout, where it overrides the buyer's selection. A seller
 * that binds the assembly therefore accepts that token for every payment and
 * bond under it, so the binding surface says so before the checkbox is ticked.
 * The pin is read from the loaded specs, so while they are still being read
 * the note says that, never silence a seller would read as "no pin"; it
 * renders nothing for an assembly with no pin once the specs are read.
 */
export function PinnedTokenNote({ assembly, slug }: { assembly: ProcessDesign; slug: string }) {
    const { loaded, failed } = useClauseSpecs();
    const pin = loaded ? readUtilityTokenPin(assembly.assemblyClauses ?? {}, specSource()) : undefined;
    const { data: symbol } = useTokenSymbol(pin ?? "");
    // A failed registry read is not a read in flight: nothing renders for it.
    if (failed) return null;
    if (!loaded) {
        return (
            <p className="mt-3 text-xs text-ink-muted" data-testid={`seller-assembly-terms-reading-${slug}`}>
                Reading the process design&rsquo;s terms&hellip;
            </p>
        );
    }
    if (!pin) return null;
    return (
        <p className="mt-3 text-xs text-ink-muted" data-testid={`seller-assembly-pinned-token-${slug}`}>
            By binding this process design you accept {symbol ? `${symbol} (${pin})` : pin} for every payment and
            bond under it: its designer pinned the token.
        </p>
    );
}
