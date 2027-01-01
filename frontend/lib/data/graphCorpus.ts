"use client";

/**
 * graphCorpus — the explorer's READ: chain events in, projected graphs out.
 *
 * The four steps are the analyst runnable's own
 * (`ecosystem-agents/runtime/analyst.mjs`), performed in the browser against
 * the same SDK: FETCH the events, RECOVER what substance is publicly
 * recoverable, PROJECT the graphs, and let the caller ANSWER. Nothing is
 * re-derived here — the recovery and the projection are the ones the analyst
 * runs (`recoverAttestationContents`, `projectCorpusGraphs`) and
 * the events come from the frontend's EXISTING caches (`lib/core/indexer.ts`
 * `getCoreEvents` for the order events, `lib/core/attestationIndexer.ts` for
 * attestations, each across both resolution paths), so this module adds a
 * fold, never a second indexer.
 *
 * Three boundaries this reader states rather than papers over:
 *
 *   core events are read from both emitters: FigaroBatchVerifier emits the
 *   Core's own order and process events for batched trade, so the process
 *   and resolution graphs fold both paths. Attestations are read from both
 *   emitters and tagged.
 *
 *   substance is recovered AT THE EDGE, and often absent. An attestation's
 *   `contentRef` IS its content address (the bytes are pinned as a raw block
 *   multihashed with keccak-256), so a public payload resolves from the
 *   fingerprint alone; a withheld, private or erased payload resolves to
 *   nothing and its entry stays fingerprint-only. A payload no gateway
 *   answered for is a failed read: it is counted as unread, said to be, and
 *   read again.
 *
 *   process-design attribution is the SDK's (`attributeProcessDesigns`):
 *   a party's attestation of the agreement format's provenance leaf
 *   (`PROVENANCE_LEAF_KEY`), never a clause name. Two attestations naming
 *   two designs leave the process contested, and a contested process is
 *   unattributed: neither design stands in. A process neither source names
 *   is counted as unattributed and said to be.
 *
 *   no edge between two orders is read here. Which order follows which is
 *   each agreement's topology leaf, which no event carries and this reader
 *   does not hold, and FigaroCore fixes no order among sibling orders, so a
 *   commit's position names no edge. Every order's edges are unknown, and the
 *   market layer (`drawMarkets`, lib/data/explorer.ts) counts its process as
 *   unshaped. A process attributed to a
 *   registered process design the page loaded carries that design's own
 *   edges between its entries, which name no order.
 */

import { useEffect, useMemo, useState } from "react";
import type { Hex, PublicClient } from "viem";
import {
    designClauseSets,
    readUtilityTokenPins,
    type CoreEvents,
    type Address,
    type OrderCommittedEvent,
    type UniverseAttestationEvent,
} from "@figaro-protocol/sdk";
import {
    attributeProcessDesigns,
    CONTENT_READ_CONCURRENCY,
    discoverCommitFundingLegs,
    newestFirst,
    projectCorpusGraphs,
    recoverAttestationContents,
    type MarketShape,
    type OverlayGraph,
    type ProcessGraph,
    type ReadScope,
    type ReceiptLogInput,
    type ResolutionGraph,
    type SwapLeg,
    type ValueFlowGraph,
    type VenueEvent,
} from "@figaro-protocol/sdk/derive";
import {
    ORDER_EMITTERS,
    coreReadScope,
    getCoreEvents,
    getReceiptLogsOf,
    type IndexedLog,
} from "@/lib/core/indexer";
import { getAllAttestationRecords } from "@/lib/core/attestationIndexer";
import { cachedGetContractEvents, openHistoryView, type HistoryView } from "@/lib/core/eventCache";
import { useHistoryDisagreements } from "@/lib/core/useHistoryDisagreements";
import { fetchWitnessContent } from "@/lib/core/witnessContent";
import { specSource } from "@/lib/shared/clauseSpecSource";
import { readTokenSymbolAndDecimals, type TokenSymbolAndDecimals } from "@/lib/shared/tokenSymbolAndDecimals";
import { activeChain } from "@/lib/shared/chains";
import { hexEqual } from "@/lib/shared/evm";
import { scheduleContentRetry } from "@/lib/shared/ipfsService";
import { useProcessDesignChoices } from "@/lib/registries/processDesignChoices";
import { useClauseSpecs } from "@/lib/registries/useClauseSpecs";
import { ABSENT, FAILED, PENDING, present, readNetwork, applyUntilCleanup, presentValue, type NetworkRead } from "@/lib/shared/networkRead";
import { useDepsChanged } from "@/lib/shared/useDepsChanged";
import type { DesignedEdges, FundingLegsUnread } from "@/lib/data/explorer";

/**
 * How many attestation payloads one pass tries to recover, most recent first.
 * Recovery is one gateway round-trip per fingerprint, so an unbounded corpus
 * would open unbounded connections; the cap is stated in the UI as "recovered
 * X of Y" rather than hidden, so a reader knows the substance they are seeing
 * is a window and not the whole of the data.
 */
const SUBSTANCE_RECOVERY_CAP = 250;

/** The token-metadata read every denomination row wants. Resolved-null when
 *  the token does not answer — the row then shows base units and the address,
 *  which is honest, rather than assuming 18 decimals. */
export type TokenMeta = TokenSymbolAndDecimals;

export interface GraphCorpus {
    chainId: number;
    /** Where the order and process events were read (`coreReadScope`): the
     *  endpoint's host, the block range and the order emitters. Null when the
     *  range is not known; a figure that needs it is then not shown. */
    scope: ReadScope | null;
    /** Both protocol-enforced base graphs. */
    process: ProcessGraph;
    resolution: ResolutionGraph;
    /** One per attestable clause family present — the open class. */
    overlays: OverlayGraph[];
    /** The fifth-noun projection: denominations, pins, and venue corridors. */
    valueFlow: ValueFlowGraph;
    /** How many attestations this pass read the content of, out of how many it
     *  tried, and for how many no gateway answered (`unread`), which are read
     *  again. `recovering` is true on the projection drawn from the chain alone, before
     *  the gateway has answered for the content (`recovered` is then 0). */
    substance: { attempted: number; recovered: number; unread: number; total: number; recovering: boolean };
    /** Lowercased token address → metadata, absent when unreadable. */
    tokenMeta: Map<string, TokenMeta>;
    /** The commit transactions whose funding legs this pass did not read
     *  (`discoverCommitFundingLegs`): shown as unread, never as no swap. */
    fundingUnread: FundingLegsUnread;
    /** processDesignHash (lowercased) → registered process design name. */
    processDesignNames: Map<string, string>;
    /** processId (lowercased) → the processDesignHash (lowercased) the SDK's
     *  `attributeProcessDesigns` names for it. A process absent from this map
     *  is the honest unattributed case. The market layer draws its markets
     *  from this map and the process graph (`drawMarkets`). */
    attributionByProcess: Map<string, string>;
    /** processDesignHash (lowercased) → the tokens that registered process
     *  design pins, empty for one that pins none: one entry per design the
     *  page loaded, read from the design's own clauses
     *  (`readUtilityTokenPins`), never from a token list. */
    pinsByDesign: Map<string, readonly string[]>;
    /** processIds (lowercased) two attestations name two designs for:
     *  absent from `attributionByProcess`, so they are
     *  unattributed, with no design in their place. */
    contestedProcesses: Set<string>;
    /** processId (lowercased) → the edges of the loaded registered process
     *  design the process is linked to, between the design's entries. They are
     *  the design's, and name no order of the process. */
    designByProcess: Map<string, DesignedEdges>;
}

/** A published process design in the minimal shape this read needs: its registered
 *  identity and name, plus every composed clause set the designer composed
 *  (the process-design-scoped set, where a denomination pin composes once, and each
 *  agreement's own set), each keyed by clause key. */
interface CorpusProcessDesign {
    processDesignHash: `0x${string}`;
    /** The registered agreement each agreement binds, in process design order. */
    agreementHashes: readonly `0x${string}`[];
    name: string;
    /** The design's entries and the entries each follows, by the design's own
     *  labels, as the registered process design declares them. */
    entries: DesignedEdges["entries"];
    clauseSets: readonly Record<string, Record<string, unknown>>[];
}

/**
 * The funding legs beside the commits, derived from each commit transaction
 * alone, with no list of known coordinators: the SDK's
 * `discoverCommitFundingLegs`, which reads the coordinator from each receipt
 * and keeps it when it answers `permit2()` and `router()`. Each receipt is
 * read once through this app's receipt cache (`getReceiptLogsOf`). What is
 * not read is counted, never shown as no swap: a receipt that cannot be read,
 * and a transaction whose contract does not answer as a coordinator.
 */
async function readCommitFundingLegs(
    chainId: number,
    view: HistoryView,
    committedLogs: readonly IndexedLog[],
    orderCommitted: readonly OrderCommittedEvent[],
): Promise<{ legs: VenueEvent<SwapLeg>[]; unread: FundingLegsUnread }> {
    const logByTx = new Map<string, IndexedLog>();
    for (const log of committedLogs) {
        if (log.transactionHash) logByTx.set(String(log.transactionHash).toLowerCase(), log);
    }
    const read = await discoverCommitFundingLegs({
        client: {
            async getTransactionReceipt({ hash }) {
                const log = logByTx.get(hash.toLowerCase());
                const logs = log ? await getReceiptLogsOf(chainId, log, { view }) : null;
                if (!logs) throw new Error(`no receipt for ${hash}`);
                return { logs: logs as unknown as readonly ReceiptLogInput[] };
            },
            readContract: view.client.readContract,
        },
        orderCommitted,
        emitters: ORDER_EMITTERS(),
        concurrency: CONTENT_READ_CONCURRENCY,
    });
    // In the order the legs ran on the chain.
    const legs = [...read.legs].sort((a, b) => a.blockNumber - b.blockNumber);
    return { legs, unread: { receipts: read.unreadReceipts, transactions: read.unreadTransactions } };
}

/**
 * The registered process design a process is attributed to, with the
 * design's own edges between its entries. The link holds only when the page
 * loaded that design. The edges are the design's, and no entry is matched to
 * an order.
 */
function designLinkOf(
    processId: Hex,
    attributionByProcess: ReadonlyMap<string, string>,
    processDesigns: readonly Pick<CorpusProcessDesign, "processDesignHash" | "entries">[],
): DesignedEdges | undefined {
    const key = attributionByProcess.get(processId.toLowerCase());
    if (key === undefined) return undefined;
    const design = processDesigns.find((a) => hexEqual(a.processDesignHash, key));
    if (!design) return undefined;
    return { processDesignHash: design.processDesignHash, entries: design.entries };
}

/** Best-effort `symbol()` + `decimals()` for each denomination the data
 *  names. A token that does not answer is simply absent from the map. */
async function readTokenMeta(
    client: PublicClient,
    tokens: readonly Address[],
): Promise<Map<string, TokenMeta>> {
    const out = new Map<string, TokenMeta>();
    await Promise.all(
        tokens.map(async (token) => {
            try {
                out.set(token.toLowerCase(), await readTokenSymbolAndDecimals(client, token));
            } catch {
                // Unreadable token metadata is absence — the row shows base
                // units against the address, never a guessed 18.
            }
        }),
    );
    return out;
}

/** A pass's corpus, and the read that asks again for the contents no gateway
 *  answered for; null when there are none. */
interface CorpusPass {
    corpus: GraphCorpus;
    readUnreadAgain: (() => Promise<CorpusPass>) | null;
}

/**
 * One full pass. `deps` exist so the hook can hand in the process designs it already
 * loaded. Every read of one pass, scans and point reads alike, goes through
 * one view (`openHistoryView`): one of the page's endpoints, never a wallet's,
 * which is what makes this surface walletless, and the same endpoint for
 * every row the pass joins. Internal —
 * `useGraphCorpus` is this module's contract.
 */
async function readGraphCorpus(
    deps?: {
        chainId?: number;
        processDesigns?: readonly CorpusProcessDesign[];
    },
    onChainProjection?: (corpus: GraphCorpus) => void,
): Promise<CorpusPass> {
    const view = await openHistoryView();
    const client = view.client;
    const chainId = deps?.chainId ?? activeChain.id;

    // 1. FETCH — the order events and the attestations, each from both emitters.
    const [{ events: core, committedLogs }, attestations] = await Promise.all([
        getCoreEvents(chainId, { view }),
        getAllAttestationRecords(chainId, { view }),
    ]);
    const scope = coreReadScope(chainId, view);
    const { legs: fundingLegs, unread: fundingUnread } = await readCommitFundingLegs(chainId, view, committedLogs, core.orderCommitted);

    const attempted = newestFirst(attestations).slice(0, SUBSTANCE_RECOVERY_CAP);
    const projectWith = await corpusProjector({ client, chainId, scope, processDesigns: deps?.processDesigns ?? [], core, attestations, fundingLegs, fundingUnread, attempted });

    // 2. DRAW what the chain alone holds. Content a party withheld costs the
    //    gateway its own miss deadline, and several such misses hold every
    //    connection the browser allows one host; the chain's graphs never wait
    //    on them.
    onChainProjection?.(projectWith(new Map(), new Set(), true));

    // 3. RECOVER — substance at the edge, newest first and capped.
    const contents = new Map<string, Hex>();
    const recover = async (wanted: readonly UniverseAttestationEvent[]): Promise<CorpusPass> => {
        const read = await recoverAttestationContents(wanted, { readContent: fetchWitnessContent });
        for (const [contentRef, content] of read.contents) contents.set(contentRef, content);
        const unread = wanted.filter(({ contentRef }) => read.unread.has(contentRef.toLowerCase()));
        return {
            corpus: projectWith(contents, read.unread, false),
            readUnreadAgain: unread.length > 0 ? () => recover(unread) : null,
        };
    };
    return recover(attempted);
}

/**
 * The projection of one pass's chain reads, for any set of recovered content:
 * each graph carries its own truth boundary. The token metadata is read once,
 * since no denomination depends on content.
 */
async function corpusProjector(input: {
    client: PublicClient;
    chainId: number;
    scope: ReadScope | null;
    processDesigns: readonly CorpusProcessDesign[];
    core: CoreEvents;
    attestations: readonly UniverseAttestationEvent[];
    fundingLegs: readonly VenueEvent<SwapLeg>[];
    fundingUnread: FundingLegsUnread;
    /** The attestations whose content this pass reads. */
    attempted: readonly UniverseAttestationEvent[];
}): Promise<(contents: ReadonlyMap<string, Hex>, unread: ReadonlySet<string>, recovering: boolean) => GraphCorpus> {
    const { client, chainId, scope, processDesigns, core, attestations, fundingLegs, fundingUnread, attempted } = input;
    const specs = specSource();
    const pinsByDesign = new Map<string, readonly string[]>();
    for (const design of processDesigns) {
        pinsByDesign.set(design.processDesignHash.toLowerCase(), readUtilityTokenPins(design.clauseSets, specs).map((pin) => pin.toLowerCase()));
    }
    const pins = readUtilityTokenPins(processDesigns.flatMap((a) => a.clauseSets), specs);
    const graphsWith = (contents: ReadonlyMap<string, Hex>) => projectCorpusGraphs({ core, attestations, contents, specs, fundingLegs, pins });
    const tokenMeta = await readTokenMeta(client, graphsWith(new Map()).valueFlow.nodes.map((n) => n.token));
    const processDesignNames = new Map(processDesigns.map(({ processDesignHash, name }) => [processDesignHash.toLowerCase(), name]));

    return (contents, unread, recovering) => {
        const graphs = graphsWith(contents);
        const attribution = attributeProcessDesigns({ overlays: graphs.overlays, designs: processDesigns });
        const attributionByProcess = new Map<string, string>();
        for (const [processId, { processDesignHash }] of attribution.byProcess) {
            attributionByProcess.set(processId, processDesignHash.toLowerCase());
        }
        const designByProcess = new Map<string, DesignedEdges>();
        for (const processId of graphs.process.processes.keys()) {
            const design = designLinkOf(processId, attributionByProcess, processDesigns);
            if (design) designByProcess.set(processId.toLowerCase(), design);
        }
        const among = (references: { has(contentRef: string): boolean }) =>
            attempted.filter(({ contentRef }) => references.has(contentRef.toLowerCase())).length;
        return {
            chainId,
            scope,
            ...graphs,
            substance: { attempted: attempted.length, recovered: among(contents), unread: among(unread), total: attestations.length, recovering },
            tokenMeta,
            fundingUnread,
            processDesignNames,
            attributionByProcess,
            pinsByDesign,
            contestedProcesses: attribution.contested,
            designByProcess,
        };
    };
}

/**
 * Whether the corpus read's two off-chain inputs have finished loading: the
 * clause-spec cache's load pass finished (`loaded`), and every published
 * process design's hydration reached a terminal state — loaded or error, never
 * still loading. A failed process-design-registry read counts as finished too:
 * attribution is then absent, which the read states, and the rest of the
 * corpus still renders.
 *
 * The read waits for this because every pass recovers substance from the
 * gateway, and a withheld attestation (its content never pinned, by its
 * party's choice) costs the gateway's own miss timeout per pass. Restarting
 * the read on each process design's landing — the process design, then every agreement's
 * agreement — stacks those timeouts and the corpus never lands.
 */
export function corpusInputsLoaded(
    processDesigns: readonly { state: "loading" | "loaded" | "error" }[] | null,
    processDesignsFailed: boolean,
    specsLoaded: boolean,
): boolean {
    if (!specsLoaded) return false;
    if (processDesignsFailed) return true;
    if (processDesigns === null) return false;
    return processDesigns.every((a) => a.state !== "loading");
}

/**
 * The explorer's corpus, read once its inputs have loaded (`corpusInputsLoaded`)
 * and re-read when the clause-spec cache warms further (a spec resolving on a
 * re-read pass turns a fingerprint-only overlay into a decoded one, and can
 * turn an unattributed process into an attributed one).
 *
 * The corpus is a `NetworkRead`: pending while the first read is in flight,
 * failed when the event read failed (a surface says the network could not be
 * read, and shows no graph),
 * present once projected — an empty corpus is the network's own answer.
 */
export function useGraphCorpus(): NetworkRead<GraphCorpus> {
    const { version: specVersion, loaded: specsLoaded, failed: specsFailed, readFailed: specsReadFailed } = useClauseSpecs();
    const { read: choicesRead } = useProcessDesignChoices();
    const choices = presentValue(choicesRead);
    const processDesignsFailed = choicesRead.status === "absent" || choicesRead.status === "failed";
    const [corpus, setCorpus] = useState<NetworkRead<GraphCorpus>>(PENDING);
    // Display: a disagreement found after the graphs were drawn reads them
    // again, and that read fails.
    const disagreed = useHistoryDisagreements();

    // The loaded process designs, in the minimal shape the read needs: the
    // registered identity + name, and each agreement's composed clause values
    // (where the designer's utility-token pin lives).
    const processDesigns = useMemo<CorpusProcessDesign[]>(
        () =>
            (choices ?? [])
                .flatMap((a) => (a.hydratedProcessDesign === null ? [] : [{ a, hydrated: a.hydratedProcessDesign }]))
                .map(({ a, hydrated }) => ({
                    processDesignHash: a.processDesignHash,
                    agreementHashes: hydrated.processDesign.agreements.map((entry) => entry.agreementHash),
                    name: a.name,
                    entries: hydrated.processDesign.agreements.map((entry) => ({ id: entry.id, follows: [...(entry.follows ?? [])] })),
                    clauseSets: designClauseSets(hydrated),
                })),
        [choices],
    );

    const inputsLoaded = corpusInputsLoaded(choices, processDesignsFailed, specsLoaded);

    // A failed clause-registry read: nothing is known of the terms the corpus
    // reads, so the corpus is failed (absent when there was nothing to read),
    // not pending for ever. Set during render,
    // on the render the registry read fails (`useDepsChanged`).
    const specsFailedChanged = useDepsChanged([specsFailed]);
    if (specsFailedChanged && specsFailed) setCorpus(specsReadFailed ? FAILED : ABSENT);

    useEffect(() => {
        if (specsFailed || !inputsLoaded) return;
        let canceled = false;
        // The chain's projection lands first; the projection with the
        // recovered content replaces it when the gateway has answered.
        const drawn = (corpusSoFar: GraphCorpus) => {
            if (!canceled) setCorpus(present(corpusSoFar));
        };
        // A content no gateway answered for is asked for again, on the
        // content-retry schedule, for as long as the explorer is open.
        const retries = new Set<ReturnType<typeof setTimeout>>();
        const landed = ({ corpus: read, readUnreadAgain }: CorpusPass, attempt: number) => {
            drawn(read);
            if (canceled || !readUnreadAgain) return;
            scheduleContentRetry(retries, attempt, () => void readUnreadAgain().then((next) => landed(next, attempt + 1)));
        };
        const cleanup = applyUntilCleanup(readNetwork("useGraphCorpus", () => readGraphCorpus({ processDesigns }, drawn)), (pass) => {
            if (pass.status === "present") landed(pass.value, 0);
            else setCorpus(pass);
        });
        return () => {
            canceled = true;
            cleanup();
            for (const timer of retries) clearTimeout(timer);
        };
        // `specVersion` bumps as clause specs resolve from IPFS: overlays
        // decode and provenance attributions appear without a reload.
    }, [specsFailed, inputsLoaded, processDesigns, specVersion, disagreed]);

    return corpus;
}
