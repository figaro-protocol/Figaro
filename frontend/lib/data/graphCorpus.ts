"use client";

/**
 * graphCorpus — the explorer's READ: chain events in, projected graphs out.
 *
 * The four steps are the analyst runnable's own
 * (`ecosystem-agents/runtime/analyst.mjs`), performed in the browser against
 * the same SDK: FETCH the events, RECOVER what substance is publicly
 * recoverable, PROJECT the graphs, and let the caller ANSWER. Nothing is
 * re-derived here — the projections are `@figaro-protocol/sdk/derive`'s and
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
 *   fingerprint alone; a withheld, private, erased or unserved payload
 *   resolves to nothing and its entry stays fingerprint-only.
 *
 *   process-design attribution is the SDK's (`attributeProcessDesigns`):
 *   the counter's `ProcessAttributed` first, else a
 *   party's attestation of the agreement format's provenance leaf
 *   (`PROVENANCE_LEAF_KEY`), never a clause name. Two attestations naming
 *   two designs leave the process contested, and a contested process is
 *   unattributed: neither design stands in. A process neither source names
 *   is counted as unattributed and said to be.
 *
 *   no edge between two orders is read here. Which order follows which is
 *   each agreement's topology leaf, which no event carries and this reader
 *   does not hold, and FigaroCore fixes no order among sibling orders, so a
 *   commit's position names no edge. Every order's edges are unknown, and the
 *   market shape counts its process as unshaped. A process attributed to a
 *   registered process design the page loaded carries that design's own
 *   edges between its entries, which name no order.
 */

import { useEffect, useMemo, useState } from "react";
import { decodeEventLog, type Hex, type PublicClient } from "viem";
import {
    USAGE_COUNTER_ABI,
    readSwapCoordinatorContracts,
    type Address,
    type OrderCommittedEvent,
} from "@figaro-protocol/sdk";
import {
    attributeProcessDesigns,
    extractOverlays,
    marketShape,
    projectProcessGraph,
    projectResolutionGraph,
    projectValueFlow,
    readCommitFundingLegs as readCommitFundingLegsFrom,
    type MarketShape,
    type OverlayGraph,
    type ProcessGraph,
    type ReadScope,
    type ReceiptLogInput,
    type RecoveredAttestation,
    type ResolutionGraph,
    type SwapLeg,
    type ValueFlowGraph,
    type VenueEvent,
} from "@figaro-protocol/sdk/derive";
import {
    coreReadScope,
    getCoreEvents,
    getReceiptLogsOf,
    type IndexedLog,
} from "@/lib/core/indexer";
import { getAllAttestationRecords } from "@/lib/core/attestationIndexer";
import { cachedGetContractEvents, openHistoryView, type HistoryView } from "@/lib/core/eventCache";
import { useHistoryDisagreements } from "@/lib/core/useHistoryDisagreements";
import { fetchWitnessContent } from "@/lib/core/witnessContent";
import { ERC20_ABI } from "@/lib/core/contracts";
import { getUsageCounter } from "@/lib/rewards/contracts";
import { specSource } from "@/lib/shared/clauseSpecSource";
import { readTokenSymbolAndDecimals, type TokenSymbolAndDecimals } from "@/lib/shared/tokenSymbolAndDecimals";
import { activeChain } from "@/lib/shared/chains";
import { useAssemblyChoices } from "@/lib/registries/assemblyChoices";
import { useClauseSpecs } from "@/lib/registries/useClauseSpecs";
import { designClauseSets, readAssemblyUtilityTokenPins } from "@/lib/registries/sellerAcceptedTokens";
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
    /** Per-assembly aggregates, keyed by declared processDesignHash. */
    market: MarketShape;
    /** How much attested substance this pass recovered, and how much it tried.
     *  `recovering` is true on the projection drawn from the chain alone, before
     *  the gateway has answered for the content (`recovered` is then 0). */
    substance: { attempted: number; recovered: number; total: number; recovering: boolean };
    /** Lowercased token address → metadata, absent when unreadable. */
    tokenMeta: Map<string, TokenMeta>;
    /** The commit transactions whose funding legs this pass did not read
     *  (`readCommitFundingLegs`): shown as unread, never as no swap. */
    fundingUnread: FundingLegsUnread;
    /** processDesignHash (lowercased) → registered assembly name. */
    assemblyNames: Map<string, string>;
    /** processId (lowercased) → the processDesignHash (lowercased) the SDK's
     *  `attributeProcessDesigns` names for it. A process absent from this map
     *  is the honest unattributed case, counted in
     *  `market.unattributedProcessCount`. */
    attributionByProcess: Map<string, string>;
    /** processIds (lowercased) two attestations name two designs for, and the
     *  counter names none: absent from `attributionByProcess`, so they are
     *  unattributed, with no design in their place. */
    contestedProcesses: Set<string>;
    /** processId (lowercased) → the edges of the loaded registered process
     *  design the process is linked to, between the design's entries. They are
     *  the design's, and name no order of the process. */
    designByProcess: Map<string, DesignedEdges>;
}

/** A published assembly in the minimal shape this read needs: its registered
 *  identity and name, plus every composed clause set the designer composed
 *  (the assembly-scoped set, where a denomination pin composes once, and each
 *  agreement's own set), each keyed by clause key. */
interface CorpusAssembly {
    processDesignHash: `0x${string}`;
    /** The registered agreement each agreement binds, in assembly order. */
    agreementHashes: readonly `0x${string}`[];
    name: string;
    /** The design's entries and the entries each follows, by the design's own
     *  labels, as the registered process design declares them. */
    entries: DesignedEdges["entries"];
    clauseSets: readonly {
        clauses: Record<string, Record<string, unknown>>;
    }[];
}

/** How many commit receipts one pass reads at a time. */
const RECEIPT_READ_BATCH = 8;

/** The contracts a commit transaction's receipt names as the receiver of a
 *  party's token other than its order's: each is the contract a funding leg
 *  would run through. The contract that emitted the commit is never one: what
 *  it pulls is a bond, and on the batch path a party's other process may be in
 *  another token. */
function candidateHubs(
    logs: readonly ReceiptLogInput[],
    orders: readonly { buyer: Address; seller: Address; token: Address }[],
    emitter: string,
): Set<string> {
    const hubs = new Set<string>();
    for (const log of logs) {
        if (log.topics.length !== 3) continue;
        let transfer: { from: Address; to: Address };
        try {
            transfer = decodeEventLog({ abi: ERC20_ABI, eventName: "Transfer", data: log.data, topics: log.topics as [Hex, ...Hex[]] }).args as { from: Address; to: Address };
        } catch {
            continue;
        }
        const to = transfer.to.toLowerCase();
        if (to === emitter) continue;
        const from = transfer.from.toLowerCase();
        const fromAParty = orders.some((o) =>
            (o.buyer.toLowerCase() === from || o.seller.toLowerCase() === from) && o.token.toLowerCase() !== log.address.toLowerCase());
        if (fromAParty) hubs.add(to);
    }
    return hubs;
}

/**
 * The funding legs beside the commits, derived from each commit transaction
 * alone, with no list of known coordinators. Anyone may deploy a swap
 * coordinator, and the party's Permit2 signature binds the one it used, so
 * the coordinator is read from the receipt: the contract a party's other
 * token went to (`candidateHubs`). It counts as a coordinator when it answers
 * `permit2()` and `router()` from its own state (`readSwapCoordinatorContracts`);
 * the legs through it are then the SDK's `readCommitFundingLegs`. Each receipt
 * is read once through this app's receipt cache (`getReceiptLogsOf`). What is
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
    const ordersByTx = new Map<string, OrderCommittedEvent[]>();
    for (const order of orderCommitted) {
        const tx = order.transactionHash?.toLowerCase();
        if (!tx) continue;
        const sameTx = ordersByTx.get(tx);
        if (sameTx) sameTx.push(order);
        else ordersByTx.set(tx, [order]);
    }
    const receiptOf = async (tx: string): Promise<readonly ReceiptLogInput[] | null> => {
        const log = logByTx.get(tx);
        try {
            const logs = log ? await getReceiptLogsOf(chainId, log, { view }) : null;
            return logs ? (logs as unknown as readonly ReceiptLogInput[]) : null;
        } catch {
            return null;
        }
    };

    // 1. Each commit transaction's candidate coordinators, from its receipt.
    const txs = [...ordersByTx.keys()];
    const txsByHub = new Map<string, Set<string>>();
    let receipts = 0;
    for (let i = 0; i < txs.length; i += RECEIPT_READ_BATCH) {
        await Promise.all(txs.slice(i, i + RECEIPT_READ_BATCH).map(async (tx) => {
            const logs = await receiptOf(tx);
            if (!logs) {
                receipts += 1;
                return;
            }
            const emitter = String(logByTx.get(tx)?.address ?? "").toLowerCase();
            for (const hub of candidateHubs(logs, ordersByTx.get(tx) ?? [], emitter)) {
                txsByHub.set(hub, (txsByHub.get(hub) ?? new Set()).add(tx));
            }
        }));
    }

    // 2. Each candidate asked once whether it states a Permit2 and a router.
    const hubs = [...txsByHub.keys()];
    const answers = await Promise.all(hubs.map((hub) =>
        readSwapCoordinatorContracts(view.client, hub as Hex).then(() => true, () => false)));
    const unreadTxs = new Set<string>();
    const legs: VenueEvent<SwapLeg>[] = [];
    for (const [i, hub] of hubs.entries()) {
        const hubTxs = txsByHub.get(hub)!;
        if (!answers[i]) {
            for (const tx of hubTxs) unreadTxs.add(tx);
            continue;
        }
        // 3. The legs through a coordinator, read by the SDK from the
        //    receipts already cached.
        const read = await readCommitFundingLegsFrom({
            client: {
                async getTransactionReceipt({ hash }) {
                    const logs = await receiptOf(hash.toLowerCase());
                    if (!logs) throw new Error(`no receipt for ${hash}`);
                    return { logs };
                },
            },
            orderCommitted: orderCommitted.filter((o) => o.transactionHash && hubTxs.has(o.transactionHash.toLowerCase())),
            coordinator: hub as Address,
            concurrency: RECEIPT_READ_BATCH,
        });
        receipts += read.unreadReceipts;
        legs.push(...read.legs);
    }
    // In the order the legs ran on the chain.
    legs.sort((a, b) => a.blockNumber - b.blockNumber);
    return { legs, unread: { receipts, transactions: unreadTxs.size } };
}

/**
 * The counter's `ProcessAttributed` events, the SDK attribution's first
 * source: a direct call and a proved batch both emit one when a process's
 * first order names its process design, and it stands even when that
 * seller's count was refused. A deployment with no counter, or a read that
 * fails, yields none this pass: those processes keep whatever attribution
 * their provenance attestations give.
 */
async function readCounterAttributions(
    chainId: number,
    view: HistoryView,
): Promise<{ processDesignHash: Hex; processId: Hex }[]> {
    const counter = getUsageCounter();
    if (!counter) return [];
    let logs: Awaited<ReturnType<typeof cachedGetContractEvents>>;
    try {
        logs = await cachedGetContractEvents(chainId, { address: counter, abi: USAGE_COUNTER_ABI, eventName: "ProcessAttributed" }, { view });
    } catch (err) {
        console.warn("[graphCorpus] ProcessAttributed is unreadable this pass; no process is attributed by the counter:", err);
        return [];
    }
    return logs.flatMap((log) => {
        const a = log.args as { processDesignHash?: Hex; processId?: Hex } | undefined;
        if (!a?.processDesignHash || !a.processId) return [];
        return [{ processDesignHash: a.processDesignHash, processId: a.processId }];
    });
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
    assemblies: readonly Pick<CorpusAssembly, "processDesignHash" | "entries">[],
): DesignedEdges | undefined {
    const key = attributionByProcess.get(processId.toLowerCase());
    if (key === undefined) return undefined;
    const design = assemblies.find((a) => a.processDesignHash.toLowerCase() === key);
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

/**
 * One full pass. `deps` exist so the hook can hand in the assemblies it already
 * loaded. Every read of one pass, scans and point reads alike, goes through
 * one view (`openHistoryView`): one of the page's endpoints, never a wallet's,
 * which is what makes this surface walletless, and the same endpoint for
 * every row the pass joins. Internal —
 * `useGraphCorpus` is this module's contract.
 */
async function readGraphCorpus(
    deps?: {
        chainId?: number;
        assemblies?: readonly CorpusAssembly[];
    },
    onChainProjection?: (corpus: GraphCorpus) => void,
): Promise<GraphCorpus> {
    const view = await openHistoryView();
    const client = view.client;
    const chainId = deps?.chainId ?? activeChain.id;

    // 1. FETCH — the order events and the attestations, each from both emitters.
    const [{ events: core, committedLogs }, attestations, counterAttributions] = await Promise.all([
        getCoreEvents(chainId, { view }),
        getAllAttestationRecords(chainId, { view }),
        readCounterAttributions(chainId, view),
    ]);
    const scope = coreReadScope(chainId, view);
    const { legs: fundingLegs, unread: fundingUnread } = await readCommitFundingLegs(chainId, view, committedLogs, core.orderCommitted);

    const ordered = [...attestations].sort((a, b) => b.blockNumber - a.blockNumber);
    const attempted = Math.min(ordered.length, SUBSTANCE_RECOVERY_CAP);
    const projectWith = await corpusProjector({ client, chainId, scope, assemblies: deps?.assemblies ?? [], core, attestations, fundingLegs, fundingUnread, counterAttributions, attempted });

    // 2. DRAW what the chain alone holds. Content a party withheld costs the
    //    gateway its own miss deadline, and several such misses hold every
    //    connection the browser allows one host; the chain's graphs never wait
    //    on them.
    onChainProjection?.(projectWith(new Map(), true));

    // 3. RECOVER — substance at the edge, newest first and capped.
    const recoveredContent = await Promise.all(
        ordered.slice(0, attempted).map(async (event) => {
            try {
                return await fetchWitnessContent(event.contentRef);
            } catch {
                // A gateway outage is absence for THIS pass, never a
                // fabricated payload and never a failed read.
                return null;
            }
        }),
    );
    const contentByRef = new Map<string, Hex>();
    recoveredContent.forEach((content, i) => {
        if (content) contentByRef.set(ordered[i].contentRef.toLowerCase(), content as Hex);
    });
    return projectWith(contentByRef, false);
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
    assemblies: readonly CorpusAssembly[];
    core: Awaited<ReturnType<typeof getCoreEvents>>["events"];
    attestations: Awaited<ReturnType<typeof getAllAttestationRecords>>;
    fundingLegs: Awaited<ReturnType<typeof readCommitFundingLegs>>["legs"];
    fundingUnread: FundingLegsUnread;
    counterAttributions: Awaited<ReturnType<typeof readCounterAttributions>>;
    attempted: number;
}): Promise<(contentByRef: ReadonlyMap<string, Hex>, recovering: boolean) => GraphCorpus> {
    const { client, chainId, scope, core, attestations, fundingLegs, fundingUnread, counterAttributions, attempted } = input;
    const deps = { assemblies: input.assemblies };
    const specs = specSource();
    const pins = readAssemblyUtilityTokenPins(deps.assemblies, specs);
    const resolution = projectResolutionGraph(core);
    const valueFlow = projectValueFlow(resolution, fundingLegs, pins);
    const tokenMeta = await readTokenMeta(client, valueFlow.nodes.map((n) => n.token));
    return (contentByRef, recovering) => projectCorpus({ chainId, scope, deps, core, attestations, counterAttributions, attempted, specs, resolution, valueFlow, tokenMeta, fundingUnread, contentByRef, recovering });
}

function projectCorpus(input: {
    chainId: number;
    scope: ReadScope | null;
    deps: { assemblies: readonly CorpusAssembly[] };
    core: Awaited<ReturnType<typeof getCoreEvents>>["events"];
    attestations: Awaited<ReturnType<typeof getAllAttestationRecords>>;
    counterAttributions: Awaited<ReturnType<typeof readCounterAttributions>>;
    attempted: number;
    specs: ReturnType<typeof specSource>;
    resolution: ResolutionGraph;
    valueFlow: ValueFlowGraph;
    tokenMeta: Map<string, TokenMeta>;
    fundingUnread: FundingLegsUnread;
    contentByRef: ReadonlyMap<string, Hex>;
    recovering: boolean;
}): GraphCorpus {
    const { chainId, scope, deps, core, attestations, counterAttributions, attempted, specs, resolution, valueFlow, tokenMeta, fundingUnread, contentByRef, recovering } = input;
    const records: RecoveredAttestation[] = attestations.map((event) => ({
        event,
        content: contentByRef.get(event.contentRef.toLowerCase()) ?? null,
    }));

    const process = projectProcessGraph(core);
    const overlays = extractOverlays(records, specs);

    const attribution = attributeProcessDesigns({ overlays, designs: deps?.assemblies ?? [], counterAttributions });
    const byProcess = new Map<string, string>();
    for (const [processId, { processDesignHash }] of attribution.byProcess) {
        byProcess.set(processId, processDesignHash.toLowerCase());
    }
    // This reader holds no agreement, so every order's edges are unknown and
    // no process takes a shape; the commit order is never read as an edge.
    const market = marketShape(process, (processId: Hex) => byProcess.get(processId.toLowerCase()), () => undefined);
    const designByProcess = new Map<string, DesignedEdges>();
    for (const processId of process.processes.keys()) {
        const design = designLinkOf(processId, byProcess, deps?.assemblies ?? []);
        if (design) designByProcess.set(processId.toLowerCase(), design);
    }

    const assemblyNames = new Map<string, string>();
    for (const assembly of deps?.assemblies ?? []) {
        assemblyNames.set(assembly.processDesignHash.toLowerCase(), assembly.name);
    }

    return {
        chainId,
        scope,
        process,
        resolution,
        overlays,
        valueFlow,
        market,
        substance: { attempted, recovered: contentByRef.size, total: attestations.length, recovering },
        tokenMeta,
        fundingUnread,
        assemblyNames,
        attributionByProcess: byProcess,
        contestedProcesses: attribution.contested,
        designByProcess,
    };
}

/**
 * Whether the corpus read's two off-chain inputs have finished loading: the
 * clause-spec cache's load pass finished (`loaded`), and every published
 * assembly's hydration reached a terminal state — loaded or error, never
 * still loading. A failed assembly-registry read counts as finished too:
 * attribution is then absent, which the read states, and the rest of the
 * corpus still renders.
 *
 * The read waits for this because every pass recovers substance from the
 * gateway, and a withheld attestation (its content never pinned, by its
 * party's choice) costs the gateway's own miss timeout per pass. Restarting
 * the read on each assembly's landing — the assembly, then every agreement's
 * agreement — stacks those timeouts and the corpus never lands.
 */
export function corpusInputsLoaded(
    assemblies: readonly { state: "loading" | "loaded" | "error" }[] | null,
    assembliesFailed: boolean,
    specsLoaded: boolean,
): boolean {
    if (!specsLoaded) return false;
    if (assembliesFailed) return true;
    if (assemblies === null) return false;
    return assemblies.every((a) => a.state !== "loading");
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
    const { read: choicesRead } = useAssemblyChoices();
    const choices = presentValue(choicesRead);
    const assembliesFailed = choicesRead.status === "absent" || choicesRead.status === "failed";
    const [corpus, setCorpus] = useState<NetworkRead<GraphCorpus>>(PENDING);
    // Display: a disagreement found after the graphs were drawn reads them
    // again, and that read fails.
    const disagreed = useHistoryDisagreements();

    // The loaded assemblies, in the minimal shape the read needs: the
    // registered identity + name, and each agreement's composed clause values
    // (where the designer's utility-token pin lives).
    const assemblies = useMemo<CorpusAssembly[]>(
        () =>
            (choices ?? [])
                .flatMap((a) => (a.hydratedAssembly === null ? [] : [{ a, hydrated: a.hydratedAssembly }]))
                .map(({ a, hydrated }) => ({
                    processDesignHash: a.processDesignHash,
                    agreementHashes: hydrated.assembly.agreements.map((entry) => entry.agreementHash),
                    name: a.name,
                    entries: hydrated.assembly.agreements.map((entry) => ({ id: entry.id, follows: [...(entry.follows ?? [])] })),
                    clauseSets: designClauseSets(hydrated),
                })),
        [choices],
    );

    const inputsLoaded = corpusInputsLoaded(choices, assembliesFailed, specsLoaded);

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
        const cleanup = applyUntilCleanup(readNetwork("useGraphCorpus", () => readGraphCorpus({ assemblies }, drawn)), setCorpus);
        return () => {
            canceled = true;
            cleanup();
        };
        // `specVersion` bumps as clause specs resolve from IPFS: overlays
        // decode and provenance attributions appear without a reload.
    }, [specsFailed, inputsLoaded, assemblies, specVersion, disagreed]);

    return corpus;
}
