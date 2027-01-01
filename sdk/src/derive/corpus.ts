/**
 * @figaro-protocol/sdk/derive — One reader's corpus, from chain events to graphs
 *
 * The two steps every reader of the whole chain shares, whoever it is: the
 * content behind the attestations is read newest first and a few at a time
 * (`recoverAttestationContents`), then the events and whatever content was
 * recovered become the four graphs (`projectCorpusGraphs`). Each caller brings
 * its own readers and its own limits: where the events come from, how content
 * is fetched, how many attestations it reads content for, and which process
 * designs and funding legs it holds.
 */

import type { Address, Hex } from "../types.js";
import type { CoreEvents } from "../state.js";
import type { UniverseAttestationEvent } from "../events.js";
import type { SpecSource } from "../projection.js";
import { forEachConcurrently } from "../boundedConcurrency.js";
import { projectProcessGraph, projectResolutionGraph, type ProcessGraph, type ResolutionGraph } from "./graphs.js";
import { extractOverlays, type OverlayGraph } from "./overlay.js";
import { projectValueFlow, type SwapLeg, type ValueFlowGraph, type VenueEvent } from "./composition.js";

/** How many attestations' contents one pass reads at a time. */
export const CONTENT_READ_CONCURRENCY = 8;

/** What one pass over the attestations' contents found. */
export interface RecoveredContents {
    /** Content reference, in lower case → the content. */
    contents: Map<string, Hex>;
    /** The content references, in lower case, whose read got no answer. They
     *  are failed reads, to be said as such and read again, and not content
     *  that was withheld: a reference in neither place is absent. */
    unread: Set<string>;
}

/**
 * Read the content behind each attestation, newest first, each reference once.
 * A party keeps private content and never pins it, and an address nobody
 * pinned runs a gateway out of time instead of answering, so the reads run
 * `concurrency` at a time: a pass waits for the slowest read of each group,
 * never for the sum of every absent content.
 *
 * `readContent` returns null for content that is absent, and throws when it
 * got no answer; a throw never fails the pass. `limit` is how many
 * attestations, counted from the newest, are read for; all when left out.
 */
export async function recoverAttestationContents(
    attestations: readonly Pick<UniverseAttestationEvent, "contentRef" | "blockNumber">[],
    options: {
        readContent: (contentRef: Hex) => Promise<Hex | null>;
        limit?: number;
        concurrency?: number;
    },
): Promise<RecoveredContents> {
    const { readContent, limit, concurrency = CONTENT_READ_CONCURRENCY } = options;
    const references = new Map<string, Hex>();
    for (const { contentRef } of newestFirst(attestations).slice(0, limit)) {
        if (!references.has(contentRef.toLowerCase())) references.set(contentRef.toLowerCase(), contentRef);
    }
    const contents = new Map<string, Hex>();
    const unread = new Set<string>();
    await forEachConcurrently([...references], concurrency, async ([key, contentRef]) => {
        try {
            const content = await readContent(contentRef);
            if (content !== null) contents.set(key, content);
        } catch {
            unread.add(key);
        }
    });
    return { contents, unread };
}

/** The attestations from the newest block to the oldest. */
export function newestFirst<T extends { blockNumber: number }>(attestations: readonly T[]): T[] {
    return [...attestations].sort((a, b) => b.blockNumber - a.blockNumber);
}

/** The four graphs one corpus projects to, each carrying its truth boundary. */
export interface CorpusGraphs {
    process: ProcessGraph;
    resolution: ResolutionGraph;
    /** One per attestable clause family present. */
    overlays: OverlayGraph[];
    valueFlow: ValueFlowGraph;
}

/**
 * Project one reader's corpus. `contents` holds the content recovered so far
 * by reference (`recoverAttestationContents`); an attestation whose content is
 * not there stays a fingerprint. Which process design each process
 * instantiated is a second question over the same overlays:
 * `attributeProcessDesigns`.
 */
export function projectCorpusGraphs(input: {
    core: CoreEvents;
    attestations: readonly UniverseAttestationEvent[];
    contents: ReadonlyMap<string, Hex>;
    specs: SpecSource;
    fundingLegs: readonly VenueEvent<SwapLeg>[];
    /** The utility tokens the reader's process designs pin. */
    pins: readonly Address[];
}): CorpusGraphs {
    const { core, attestations, contents, specs, fundingLegs, pins } = input;
    const resolution = projectResolutionGraph(core);
    const records = attestations.map((event) => ({ event, content: contents.get(event.contentRef.toLowerCase()) ?? null }));
    return {
        process: projectProcessGraph(core),
        resolution,
        overlays: extractOverlays(records, specs),
        valueFlow: projectValueFlow(resolution, fundingLegs, pins),
    };
}
