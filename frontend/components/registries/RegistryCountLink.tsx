"use client";

/**
 * The registry doorway a concept page keeps once its inventory moved to
 * `/registries`: the derived-not-stored scaffolding for its family, the agent
 * read path, a DERIVED live count, and the link into the explorer with that
 * family preselected. Reads through the same walletless hooks the explorer
 * uses, so the number a visitor sees here is the number they land on there.
 *
 * The scaffolding paragraphs were hand-maintained twice (`/clauses` and
 * `/processes`, character-identical and already drifting on where the "for
 * agents" note pointed); they live here now, keyed by `family`. Whatever is
 * genuinely family-specific — what a clause's article declaration sorts by,
 * what an assembly row is keyed by — stays on the page.
 *
 * `members` carries NO scaffolding by design: /members is a one-subject page
 * whose only outbound links are the wizard and
 * discovery. It renders the count line alone.
 */

import Link from "@/components/shared/Link";
import { useMemo } from "react";
import { useAllRegisteredClauses } from "@/lib/registries/useClauseRegistry";
import { usePublishedAssemblies } from "@/lib/registries/useProcessRegistry";
import { usePublishedAgreements } from "@/lib/registries/useAgreementRegistry";
import { useRegisteredMembers } from "@/lib/registries/useRegisteredMembers";
import type { RegistryFamily } from "@/lib/registries/explorer";
import { isLiveRegistration } from "@/lib/shared/clauseSpecSource";
import { mapRead, type NetworkRead } from "@/lib/shared/networkRead";

const NOUN: Record<RegistryFamily, [string, string]> = {
    clauses: ["clause", "clauses"],
    agreements: ["agreement", "agreements"],
    assemblies: ["process design", "process designs"],
    members: ["member", "members"],
};

const SDK_README = "https://github.com/figaro-protocol/Figaro/blob/main/sdk/README.md";

/** Per-family scaffolding: the registry contract whose event stream IS the
 *  inventory, and the repository directory holding the reference set's
 *  canonical source. `null` = this family's page renders the count alone. */
const SCAFFOLDING: Record<
    RegistryFamily,
    { registry: string; event: string; dir: string } | null
> = {
    clauses: { registry: "the list of keys (clause kind)", event: "Registered", dir: "clauses" },
    // The reference agreements are derived from the reference assemblies'
    // files, one per distinct agreement composition.
    agreements: { registry: "the list of keys (agreement kind)", event: "Registered", dir: "process-designs" },
    assemblies: { registry: "the list of keys (process design kind)", event: "Registered", dir: "process-designs" },
    members: null,
};

/** The family's live count as a read: a failed registry read is `failed` —
 *  never a count of zero. */
function useFamilyCount(family: RegistryFamily): NetworkRead<number> {
    const clauses = useAllRegisteredClauses();
    const assemblies = usePublishedAssemblies(undefined);
    const agreements = usePublishedAgreements(undefined);
    const members = useRegisteredMembers();
    return useMemo(() => {
        if (family === "clauses") return mapRead(clauses.read, (rows) => rows.filter(isLiveRegistration).length);
        if (family === "agreements") return mapRead(agreements.read, (rows) => rows.length);
        if (family === "assemblies") return mapRead(assemblies.read, (rows) => rows.length);
        return mapRead(members.read, (rows) => rows.filter(isLiveRegistration).length);
    }, [family, clauses.read, assemblies.read, agreements.read, members.read]);
}

export function RegistryCountLink({ family }: { family: RegistryFamily }) {
    const count = useFamilyCount(family);
    const [one, many] = NOUN[family];
    const scaffolding = SCAFFOLDING[family];
    return (
        <>
            {scaffolding && (
                <>
                    <p className="text-sm text-ink-muted leading-relaxed mb-6">
                        There is no static roster of {many} &mdash; this count is not a curated
                        list: it is derived, never stored, read directly off the live network, so
                        it shows exactly what is registered today, nothing more and nothing less.
                        The reference set&apos;s canonical source is the{" "}
                        <a
                            href={`https://github.com/figaro-protocol/Figaro/tree/main/${scaffolding.dir}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="underline"
                        >
                            <code>{scaffolding.dir}/</code> directory
                        </a>{" "}
                        in the repository; on chain, discover every registered {one} (reference or
                        third-party) the same way the registry explorer does &mdash; by reading the{" "}
                        <code>{scaffolding.registry}</code>&apos;s <code>{scaffolding.event}</code>{" "}
                        event stream.
                    </p>
                    <p className="text-sm text-ink-muted leading-relaxed mb-6">
                        For agents: the registry explorer derives from the live{" "}
                        <code>{scaffolding.registry}</code> and can be reconstructed
                        programmatically with <code>reconstructDiscovery()</code> from{" "}
                        <code>@figaro-protocol/sdk</code> &mdash; the call, and the deployment
                        data it takes its addresses from, are in the{" "}
                        <a href={SDK_README} target="_blank" rel="noopener noreferrer" className="underline">
                            SDK README
                        </a>
                        , the canonical integration manual.
                    </p>
                </>
            )}
            <p className="text-sm text-ink-body leading-relaxed" data-testid={`registry-count-${family}`}>
                {count.status === "pending" && <>Reading the registry&hellip;{" "}</>}
                {count.status === "present" && (
                    <>
                        {count.value} {count.value === 1 ? `${one} is` : `${many} are`} registered with a live stake on the
                        network this site reads.{" "}
                    </>
                )}
                <Link href={`/registries?family=${family}`} className="text-ink-heading hover:underline">
                    Search the registry &rarr;
                </Link>
            </p>
        </>
    );
}
