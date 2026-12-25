"use client";

import {
    type AssemblyChoice,
    formatAssemblyClauseList,
} from "@/lib/registries/assemblyChoices";
import { useClauseSpecs } from "@/lib/registries/useClauseSpecs";
import { plural } from "@/lib/shared/utils";

/**
 * AssemblyShapeLine — the one-line summary of an assembly's shape, shared by
 * every surface that lists `AssemblyChoice`s: the `/processes` inventory, the
 * designer's published list, and the member wizard's assembly picker. It
 * renders the lazy IPFS-hydration states so those surfaces cannot drift on how
 * an assembly is described.
 *
 *   loading → "Loading process design content…"
 *   error   → "Document unavailable …"  (the on-chain identity still rendered)
 *   loaded  → "N orders · M clauses: <clause list>"
 *
 * `className` carries surface-specific size/spacing; the state color is owned
 * here so it stays consistent. `testId` attaches to the loaded line for the
 * surfaces whose specs key off it.
 */
export function AssemblyShapeLine({
    choice,
    className = "text-xs",
    testId,
}: {
    choice: AssemblyChoice;
    className?: string;
    testId?: string;
}) {
    // The assembly names its clauses by key; each reads as its spec's title
    // once the spec cache has warmed (a re-render on each warm).
    useClauseSpecs();
    if (choice.state === "loading") {
        return <p className={`${className} text-ink-muted`}>Loading process design content&hellip;</p>;
    }
    if (choice.state === "loaded" && choice.agreementCount !== null && choice.clauses !== null) {
        return (
            <p className={`${className} text-ink-body`} data-testid={testId} title={choice.clauses.join(", ")}>
                {plural(choice.agreementCount, "agreement", "agreements")}
                {" · "}
                {plural(choice.clauses.length, "clause", "clauses")}
                {choice.clauses.length > 0 && `: ${formatAssemblyClauseList(choice.clauses)}`}
            </p>
        );
    }
    return null;
}
