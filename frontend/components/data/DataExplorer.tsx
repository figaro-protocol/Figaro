"use client";

/**
 * The data explorer — `/data/explore`. The human's instrument for asking
 * questions of the PUBLIC GRAPHS, with an analyst's help where a reader has
 * one configured.
 *
 * The IA is `docs/DATA_LAYER.md` § "Truth boundaries": one
 * layer at a time, each carrying its own truth boundary, so a Core guarantee
 * and an institution's declaration are never rendered as the same kind of
 * fact. The rows inside a layer are derived from the data — the overlay list
 * is a census of the clause families this corpus contains, never a menu this
 * component knows in advance, and a family whose spec will not resolve is a
 * row that says so rather than a row that is dropped.
 *
 * WALLETLESS by construction: like `/audit`, every view here reads from the
 * chain through the standalone client and no view is gated on a connected
 * wallet. The wallet-data view takes ANY address — a spectator reads a
 * stranger's public data exactly as they read a stranger's process.
 * It also draws that wallet's belonging rosette (`WalletBelonging`), from the
 * corpus read here, the wallet's member profile where it has one, and one
 * balance for each token those two name.
 *
 * The URL query is the state (`lib/data/explorer.ts` parses and serializes
 * it), so every view and every wallet subject is a permalink.
 */

import Link from "@/components/shared/Link";
import { useMemo } from "react";
import { useUrlQueryState } from "@/lib/shared/useUrlQueryState";
import {
    commitOrder,
    projectFinancialStatements,
    walletLedger,
    walletRecord,
    type LedgerSide,
    type LedgerTotals,
    type ReadScope,
    type TruthBoundary,
    type ValueFlowEdge,
} from "@figaro-protocol/sdk/derive";
import { Breadcrumb } from "@/components/shared/Breadcrumb";
import { Card } from "@/components/ui/Card";
import { Tabs } from "@/components/ui/Tabs";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { AnalystPrompt } from "@/components/data/AnalystPrompt";
import { RowBoundary } from "@/components/data/RowBoundary";
import { ProcessAuditOpen } from "@/app/(app)/audit/_components/ProcessAuditOpen";
import { DocumentView } from "@/app/(app)/audit/_components/DocumentView";
import { UnreadParts } from "@/app/(app)/audit/_components/UnreadParts";
import { EndpointCrossCheckLine } from "@/components/data/EndpointCrossCheckLine";
import { statementsDocument } from "@/lib/data/audit/documentProjection";
import { useGraphCorpus, type GraphCorpus } from "@/lib/data/graphCorpus";
import {
    BOUNDARY_GLOSS,
    GRAPH_LAYERS,
    dataExplorerBreadcrumb,
    denominationRows,
    drawMarkets,
    filterRows,
    graphLayer,
    marketRows,
    MARKET_GROUPINGS,
    MARKET_SORTS,
    memberCover,
    overlayRows,
    overlaysForMarket,
    parseDataExplorerQuery,
    processAuditHref,
    processRowsForMarket,
    PROCESS_ROW_CAP,
    WALLET_ROW_CAP,
    serializeDataExplorerQuery,
    sortMarketRows,
    venuePosture,
    venuePostureNote,
    walletOrderRows,
    walletRecordSummary,
    type DataExplorerQuery,
    type DesignedEdges,
    type GraphView,
    type MarketDrawing,
    type MarketGrouping,
    type MarketRow,
    type MarketSort,
    type ProcessRow,
} from "@/lib/data/explorer";
import { isValidAddress } from "@/lib/shared/evm";
import { truncateHex } from "@/lib/shared/formatHex";
import { presentValue } from "@/lib/shared/networkRead";
import { formatToken, plural } from "@/lib/shared/utils";
import { NetworkReadFailedNotice } from "@/components/shared/NetworkReadFailedNotice";
import { ContentImage } from "@/components/shared/ContentImage";
import { useMemberBranding } from "@/lib/registries/useMemberBranding";
import { WalletBelonging } from "@/components/members/MemberBelonging";

/** An amount in its own denomination — the token's decimals when the token
 *  answered, else base units against the address. Amounts in different
 *  denominations never sum, so every figure carries its token. */
function Amount({ value, token, corpus }: { value: bigint; token: string; corpus: GraphCorpus }) {
    const meta = corpus.tokenMeta.get(token.toLowerCase());
    return (
        <span className="tabular-nums">
            {meta ? `${formatToken(value, meta.decimals)} ${meta.symbol}` : `${value.toString()} (base units of ${truncateHex(token)})`}
        </span>
    );
}

/** A token as a row names it: its symbol when the token answered, else its short address. */
function tokenLabel(corpus: GraphCorpus, token: string): string {
    return corpus.tokenMeta.get(token.toLowerCase())?.symbol ?? truncateHex(token);
}

/** A layer's search box over its rows: the query rides in the address (`state.q`). */
function SearchBox({ what, testId, state, onQuery }: { what: string; testId: string; state: DataExplorerQuery; onQuery: (p: Partial<DataExplorerQuery>) => void }) {
    return (
        <Input
            type="search"
            value={state.q}
            onChange={(e) => onQuery({ q: e.target.value })}
            placeholder={`Search ${what}…`}
            aria-label={`Search ${what}`}
            data-testid={testId}
            className="max-w-sm"
        />
    );
}

/** The layer row, as the shared WAI-ARIA tab set's items. */
const LAYER_TABS = GRAPH_LAYERS.map((l) => ({ value: l.view, label: l.label, testId: `graph-view-${l.view}` }));

function BoundaryLine({ view }: { view: GraphView }) {
    const layer = graphLayer(view);
    return (
        <div className="space-y-2">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h2 className="text-heading-h3 text-ink-heading">{layer.label}</h2>
                {layer.boundary ? (
                    <span className="text-xs text-ink-muted" data-testid="layer-boundary">
                        <span className="font-mono">{layer.boundary}</span> &mdash; {BOUNDARY_GLOSS[layer.boundary]}
                    </span>
                ) : null}
            </div>
            <p className="text-sm text-ink-body leading-relaxed max-w-3xl">{layer.statement}</p>
        </div>
    );
}

export function DataExplorer() {
    const [state, setState] = useUrlQueryState(parseDataExplorerQuery, serializeDataExplorerQuery);

    const corpusRead = useGraphCorpus();
    const corpus = presentValue(corpusRead);

    return (
        <div className="space-y-8">
            <Breadcrumb items={dataExplorerBreadcrumb(state)} />

            <p className="text-sm text-ink-muted leading-relaxed max-w-3xl">
                Every graph below is projected in this browser from the network&apos;s own event
                data &mdash; no account, no wallet, no server in between. What each layer
                is <em>for</em> lives on{" "}
                <Link href="/data" className="text-ink-heading hover:underline">/data</Link>;
                this page is where you query it.
            </p>

            {/* ── Layers ──────────────────────────────────────────────── */}
            <Tabs
                label="Graph layer"
                tabs={LAYER_TABS}
                selected={state.view}
                onSelect={(view) => setState({ view, q: "" })}
                panelClassName="space-y-8"
            >
                <BoundaryLine view={state.view} />

                {/* A failed read says that the network could not be read and
                    shows no graph; one with nothing to read shows nothing. */}
                {corpusRead.status === "failed" ? (
                    <NetworkReadFailedNotice what="the data" testId="corpus-read-failed" />
                ) : corpusRead.status === "absent" ? null : !corpus ? (
                    <p className="text-sm text-ink-muted" data-testid="corpus-loading">
                        Reading the data and projecting the graphs&hellip;
                    </p>
                ) : (
                    <>
                        <CorpusLine corpus={corpus} />
                        <EndpointCrossCheckLine scope={corpus.scope} />
                        {state.view === "market" ? <MarketView corpus={corpus} state={state} onQuery={setState} /> : null}
                        {state.view === "overlays" ? <OverlaysView corpus={corpus} state={state} onQuery={setState} /> : null}
                        {state.view === "value-flow" ? <ValueFlowView corpus={corpus} /> : null}
                        {state.view === "wallet" ? <WalletView corpus={corpus} state={state} onQuery={setState} /> : null}
                        {state.view === "trade" ? <TradeView /> : null}
                    </>
                )}
            </Tabs>

            <AnalystPrompt />
        </div>
    );
}

/** What this reader can see, stated before anything derived from it — the
 *  browser-side twin of the analyst's `/status`. */
function CorpusLine({ corpus }: { corpus: GraphCorpus }) {
    const attestations = corpus.overlays.reduce((n, g) => n + g.entries.length, 0);
    return (
        <p className="text-xs text-ink-muted leading-relaxed" data-testid="corpus-line">
            {plural(corpus.process.processes.size, "process", "processes")} ·{" "}
            {plural(corpus.resolution.chains.size, "order chain", "order chains")} ·{" "}
            {plural(attestations, "attestation", "attestations")} across{" "}
            {plural(corpus.overlays.length, "clause family", "clause families")} ·{" "}
            {corpus.substance.recovering ? "recovering the substance of" : `substance recovered for ${corpus.substance.recovered} of`}{" "}
            the {corpus.substance.attempted} most recent
            {corpus.substance.total > corpus.substance.attempted ? ` (of ${corpus.substance.total})` : ""}
            {corpus.substance.recovering ? "…" : "."}
            {" "}Order and process events are read from FigaroCore and from FigaroBatchVerifier,
            which emits the same events for a batched trade, so both paths reach these
            graphs.{" "}
            {corpus.scope ? <ReadScopeText scope={corpus.scope} /> : "The block range this browser read is not known."}
        </p>
    );
}

/** Where a figure was read: the endpoint's host, the chain, the block range
 *  and the contracts whose logs were read over it. */
function ReadScopeText({ scope }: { scope: ReadScope }) {
    return (
        <span data-testid="read-scope">
            Read through {scope.endpoint} on chain {scope.chainId}, blocks {scope.fromBlock.toString()} to{" "}
            {scope.toBlock.toString()}, from the logs of{" "}
            {scope.contracts.map((c, i) => (
                <span key={c}>
                    {i > 0 ? " and " : ""}
                    <code className="font-mono">{truncateHex(c)}</code>
                </span>
            ))}
            .
        </span>
    );
}

// ── Market shape ────────────────────────────────────────────────────────────

/** The groupings and orders the reader picks from, in the words the page uses. */
const GROUPING_LABEL: Record<MarketGrouping, string> = {
    design: "process design",
    token: "token",
    "design-token": "process design and token",
};
const SORT_LABEL: Record<MarketSort, string> = {
    first: "first commit block, earliest first",
    name: "name",
    processes: "number of processes",
    orders: "number of orders",
    pairs: "number of buyer→seller pairs",
};

/** What stands behind a market row's grouping. A market drawn by token alone
 *  is grouped by a field every commitment signs, so its rows are the process
 *  graph's own; one drawn with a process design is grouped by a declaration. */
function marketBacking(corpus: GraphCorpus, drawing: MarketDrawing): { boundary: TruthBoundary; source: string } {
    if (drawing.grouping === "token") {
        return { boundary: corpus.process.boundary, source: "derived at read time from the order events, grouped by the token each commitment carries" };
    }
    return {
        boundary: drawing.shape.boundary,
        source: drawing.grouping === "design"
            ? "derived at read time from the order events, grouped by the buyer's provenance attestation"
            : "derived at read time from the order events, grouped by the buyer's provenance attestation and the token each commitment carries",
    };
}

function MarketView({ corpus, state, onQuery }: { corpus: GraphCorpus; state: DataExplorerQuery; onQuery: (p: Partial<DataExplorerQuery>) => void }) {
    const drawing = useMemo(
        () => drawMarkets(corpus.process, corpus.attributionByProcess, state.by),
        [corpus, state.by],
    );
    const rows = useMemo(
        () => sortMarketRows(
            marketRows(drawing, {
                designName: (design) => corpus.processDesignNames.get(design.toLowerCase()),
                tokenSymbol: (token) => corpus.tokenMeta.get(token.toLowerCase())?.symbol,
                pinsByDesign: corpus.pinsByDesign,
            }),
            state.sort,
        ),
        [corpus, drawing, state.sort],
    );
    const shown = filterRows(rows, state.q);
    const unattributed = drawing.shape.unattributedProcessCount;
    const byDesign = state.by !== "token";
    const backing = marketBacking(corpus, drawing);
    return (
        <div className="space-y-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                <label className="text-xs text-ink-muted space-y-1">
                    <span className="block">Draw a market by</span>
                    <Select
                        value={state.by}
                        onChange={(e) => onQuery({ by: e.target.value as MarketGrouping })}
                        data-testid="market-grouping"
                    >
                        {MARKET_GROUPINGS.map((g) => <option key={g} value={g}>{GROUPING_LABEL[g]}</option>)}
                    </Select>
                </label>
                <label className="text-xs text-ink-muted space-y-1">
                    <span className="block">Order the rows by</span>
                    <Select
                        value={state.sort}
                        onChange={(e) => onQuery({ sort: e.target.value as MarketSort })}
                        data-testid="market-sort"
                    >
                        {MARKET_SORTS.map((o) => <option key={o} value={o}>{SORT_LABEL[o]}</option>)}
                    </Select>
                </label>
                <SearchBox what="markets" testId="market-search" state={state} onQuery={onQuery} />
            </div>
            <p className="text-sm text-ink-body" data-testid="market-count">
                {plural(shown.length, "market", "markets")}{byDesign ? " attributed" : ", one for each token a process is in"}
                {unattributed > 0 ? `; ${plural(unattributed, "process", "processes")} unattributed` : ""}
                .
            </p>
            {unattributed > 0 ? (
                <p className="text-xs text-ink-muted leading-relaxed max-w-3xl" data-testid="market-unattributed">
                    A process is attributed to a process design when the provenance its agreement
                    carries was attested, by a party to one of its orders or, for an order a batch
                    carried, by the batch verifier &mdash; that attestation is public, and its
                    fingerprint names the process design. Where neither is
                    recoverable here, the process is counted and left unattributed: the
                    resolution skeleton is public, the body that says <em>which</em> composition
                    produced it stays party-private until someone discloses or sells it. Drawn by
                    token alone, every process stands in a market.
                </p>
            ) : null}
            {byDesign && corpus.contestedProcesses.size > 0 ? (
                <p className="text-xs text-ink-muted leading-relaxed max-w-3xl" data-testid="market-contested">
                    {corpus.contestedProcesses.size} of the unattributed process
                    {corpus.contestedProcesses.size === 1 ? " is" : "es are"} contested: attestations
                    name two process designs for it, so no process design is shown for it.
                </p>
            ) : null}
            {/* Unattributed is a POSTURE, not a hiding place: those processes
                resolved on the same public data, so their ids open the same
                way an attributed one's does. */}
            {unattributed > 0 ? (
                <ProcessList
                    rows={processRowsForMarket(corpus.process, drawing.keyByProcess, null, corpus.designByProcess)}
                    corpus={corpus}
                    testId="market-processes-unattributed"
                />
            ) : null}
            {shown.length === 0 ? (
                <p className="text-sm text-ink-muted" data-testid="market-empty">
                    {byDesign ? (
                        <>
                            No attributed market on the network this site reads. Absence of an
                            attribution is not absence of trade &mdash; the process graph above counts what
                            resolved.
                        </>
                    ) : (
                        <>No process on the network this site reads, so no token carries a market here.</>
                    )}
                </p>
            ) : (
                <ul className="space-y-5">
                    {shown.map((r) => (
                        <li key={r.key} className="space-y-1" data-testid={`market-row-${r.key}`}>
                            <div className="flex flex-col sm:flex-row sm:items-baseline sm:gap-3">
                                <span className="text-sm font-semibold text-ink-heading">{r.name}</span>
                                {r.design !== null && !r.nameResolved ? (
                                    <span className="text-xs text-ink-muted">
                                        process design not registered on this network &mdash; named by its hash alone
                                    </span>
                                ) : (
                                    <code className="font-mono text-xs text-ink-muted">
                                        {[r.design, r.token].filter((part): part is string => part !== null).map((part) => truncateHex(part)).join(" · ")}
                                    </code>
                                )}
                            </div>
                            <MarketTokenSourceLine row={r} corpus={corpus} />
                            <p className="text-sm text-ink-body">
                                {plural(r.processCount, "process", "processes")} ·{" "}
                                {plural(r.orderCount, "order", "orders")} ·{" "}
                                {plural(r.distinctPairCount, "distinct buyer→seller pair", "distinct buyer→seller pairs")}
                            </p>
                            {/* One line per token: amounts in two tokens are never added. */}
                            <ul className="text-sm text-ink-body">
                                {r.volumes.map((v) => (
                                    <li key={v.token} data-testid={`market-value-${r.key}-${v.token}`}>
                                        <Amount value={v.committed} token={v.token} corpus={corpus} /> committed in payments ·{" "}
                                        <Amount value={v.settled} token={v.token} corpus={corpus} /> transferred at resolution ·{" "}
                                        <Amount value={v.open} token={v.token} corpus={corpus} /> committed and not yet resolved
                                    </li>
                                ))}
                            </ul>
                            {/* The figures fold the order events; the row names what
                                its grouping rests on. */}
                            <RowBoundary boundary={backing.boundary} source={backing.source} />
                            <MarketWallets row={r} />
                            <MarketOverlays corpus={corpus} drawing={drawing} marketKey={r.key} />
                            <MarketProcesses corpus={corpus} drawing={drawing} marketKey={r.key} />
                            <p className="text-xs text-ink-muted">
                                {r.cadence.firstBlock !== null
                                    ? `commits from block ${r.cadence.firstBlock} to ${r.cadence.lastBlock}`
                                    : "no commits"}
                                {r.cadence.medianGapBlocks !== null
                                    ? ` · median ${r.cadence.medianGapBlocks} blocks between processes`
                                    : " · one process, so no cadence yet"}
                                {r.shapes.length > 0 ? " · " : ""}
                                {r.shapes
                                    .map((s) => `${s.processCount}× ${plural(s.orderCount, "order", "orders")}, depth ${s.depth}, width ${s.maxWidth}`)
                                    .join(", ")}
                            </p>
                        </li>
                    ))}
                </ul>
            )}
            <p className="text-xs text-ink-muted leading-relaxed max-w-3xl" data-testid="market-value-note">
                The value flowing through a market is the payments committed in it; the value it
                captured is the payments transferred to sellers at resolution. Bonds are not
                counted: each is locked at commit and refunded at resolution. Every amount is in its
                own token, a token is an asset, and this page holds no price, so no amount is
                converted, compared across tokens or added to one in another token. The rows stand
                in the order their first commit landed unless you choose another; no order here
                is a ranking.
            </p>
            <p className="text-xs text-ink-muted leading-relaxed max-w-3xl" data-testid="market-shapes-note">
                The order events say in which order the commits landed, by the running total
                each one carried. They never say that one order follows another, since
                FigaroCore fixes no order among sibling orders. Which order follows which is
                in each agreement&apos;s topology leaf, which no event carries and this page
                does not hold, so it names no edge between orders and counts no depth or width.
                A process linked to a registered process design by a provenance attestation shows
                that design&apos;s own edges between its entries. No entry is matched to an order.
            </p>
        </div>
    );
}

/**
 * How the token of a market's processes was fixed (`MarketTokenSource`), read
 * from the registered process designs: a designer's token gate, or no gate,
 * where each process took a token its seller's profile names. The two are
 * told apart on the row. This page reads no member profile, so it names no
 * seller's tokens and counts no seller.
 */
function MarketTokenSourceLine({ row, corpus }: { row: MarketRow; corpus: GraphCorpus }) {
    const source = row.tokenSource;
    const tokenName = (token: string) => corpus.tokenMeta.get(token.toLowerCase())?.symbol ?? truncateHex(token);
    const designName = (design: string) => corpus.processDesignNames.get(design.toLowerCase()) ?? truncateHex(design);
    if (source.kind === "unknown") return null;
    const run = row.participation.designs;
    return (
        <p className="text-xs text-ink-muted leading-relaxed max-w-3xl" data-testid={`market-token-source-${row.key}`} data-token-source={source.kind}>
            {source.kind === "gated" ? (
                <>
                    Token-gated: the designer pinned {source.pins.map(tokenName).join(" and ")} in this process design, so
                    every payment and bond of a process run from it is in that token. Each party locks its
                    bond in it, so a wallet that takes part in one signals that it takes part in this market.
                    {source.tokenMatches ? "" : " The processes of this market are in another token than the one the design pins: the attribution is a party's declaration."}
                </>
            ) : source.kind === "at-checkout" ? (
                <>
                    No token gate: this process design pins no token. Each process took its token at
                    checkout, from the tokens its seller&apos;s profile names.
                </>
            ) : source.gatedBy.length > 0 ? (
                <>
                    {plural(source.gatedBy.length, "registered process design gates", "registered process designs gate")} on this
                    token: {source.gatedBy.map(designName).join(", ")}. A process of any other design is in
                    it by the buyer&apos;s pick from the tokens its seller&apos;s profile names. This page reads no
                    member profile, so it does not show which sellers name this token in theirs.
                </>
            ) : (
                <>
                    No registered process design gates on this token: a process is in it by the
                    buyer&apos;s pick from the tokens its seller&apos;s profile names. This page reads no member
                    profile, so it does not show which sellers name this token in theirs.
                </>
            )}
            {source.kind === "token" && run.length > 0
                ? ` Processes here are attributed to ${plural(run.length, "process design", "process designs")}: ${run.map(designName).join(", ")}.`
                : ""}
        </p>
    );
}

/** The wallets that took part in ONE market, as the order events this page
 *  read name them: a fact of participation, in address order, each opening
 *  its own public data. No wallet is ranked, none is shown as a member of
 *  anything, and a wallet not listed is one this page did not read, never
 *  one that stands outside the market. */
function MarketWallets({ row }: { row: MarketRow }) {
    const { buyers, sellers, wallets } = row.participation;
    const shown = wallets.slice(0, WALLET_ROW_CAP);
    return (
        <p className="text-xs text-ink-muted" data-testid={`market-wallets-${row.key}`}>
            {plural(wallets.length, "wallet", "wallets")} took part in the orders this page read: {buyers.length} as
            buyer, {sellers.length} as seller.{" "}
            {shown.map((wallet, i) => (
                <span key={wallet}>
                    {i > 0 ? ", " : ""}
                    <Link href={`/data/explore?view=wallet&wallet=${wallet}`} className="font-mono underline hover:text-ink-heading">
                        {truncateHex(wallet)}
                    </Link>
                </span>
            ))}
            {wallets.length > shown.length ? ` (${shown.length} of ${wallets.length}, in address order)` : ""}
        </p>
    );
}

/** The overlays ONE market draws — derived from what its processes actually
 *  attested, so a family this codebase has never seen lists itself here, and a
 *  family whose spec has not resolved lists its key. */
function MarketOverlays({ corpus, drawing, marketKey }: { corpus: GraphCorpus; drawing: MarketDrawing; marketKey: string }) {
    const rows = useMemo(
        () => overlaysForMarket(corpus.overlays, drawing.keyByProcess, marketKey),
        [corpus, drawing, marketKey],
    );
    if (rows.length === 0) {
        return (
            <p className="text-xs text-ink-muted" data-testid={`market-overlays-${marketKey}`}>
                No attestation recorded under this market&apos;s processes &mdash; its clauses commit
                terms without anything having been attested against them yet.
            </p>
        );
    }
    return (
        <p className="text-xs text-ink-muted" data-testid={`market-overlays-${marketKey}`}>
            Overlays in use:{" "}
            {rows.map((o, i) => (
                <span key={o.clauseKey}>
                    {i > 0 ? ", " : ""}
                    {o.clauseId ?? o.title} ({o.entryCount}
                    {o.posture === "fingerprint-only" ? ", fingerprint-only" : ""})
                </span>
            ))}
        </p>
    );
}

/** The processes ONE market holds, each openable. Derived from the same key
 *  map the market counts with, so a row here and the count above can never
 *  disagree. */
function MarketProcesses({ corpus, drawing, marketKey }: { corpus: GraphCorpus; drawing: MarketDrawing; marketKey: string }) {
    const rows = useMemo(
        () => processRowsForMarket(corpus.process, drawing.keyByProcess, marketKey, corpus.designByProcess),
        [corpus, drawing, marketKey],
    );
    return <ProcessList rows={rows} corpus={corpus} testId={`market-processes-${marketKey}`} />;
}

/**
 * A list of processes, each carrying its OWN id and the one link that opens
 * it at `/audit/view` — the surface that already narrates a process whole
 * (timeline, financials, clause evidence, signature verdicts). Without this a
 * reader can count the processes in the data but cannot open one: the ids
 * are derivable from the same events every figure above is derived from, so
 * withholding them would be the surface's choice, not the data's.
 *
 * Capped at `PROCESS_ROW_CAP` with the window STATED — never silently
 * truncated.
 */
function ProcessList({ rows, corpus, testId }: { rows: readonly ProcessRow[]; corpus: GraphCorpus; testId: string }) {
    if (rows.length === 0) return null;
    const shown = rows.slice(0, PROCESS_ROW_CAP);
    return (
        <div className="text-xs text-ink-muted" data-testid={testId}>
            <ul className="mt-1 space-y-1">
                {shown.map((r) => (
                    <li key={r.processId} data-testid={`process-row-${r.processId.toLowerCase()}`}>
                        {/* The FULL processId, not a truncation: it is the id
                            `/audit/view` takes, and a reader recording one for
                            their own books needs all of it. */}
                        <Link
                            href={processAuditHref(r.processId)}
                            className="font-mono underline break-all hover:text-ink-heading"
                            data-testid={`process-audit-link-${r.processId.toLowerCase()}`}
                        >
                            {r.processId}
                        </Link>
                        {" · "}
                        {plural(r.orderCount, "order", "orders")}
                        {" · "}
                        <Amount value={r.runningTotal} token={r.currency} corpus={corpus} /> cumulative
                        {" · "}
                        {r.resolved ? "resolved" : "active"}
                        {r.firstBlock !== null ? ` · from block ${r.firstBlock}` : ""}
                        <RowBoundary boundary={corpus.process.boundary} source="derived at read time from the order events" />
                        {r.designedEdges ? <DesignedEdgesLine edges={r.designedEdges} processId={r.processId} corpus={corpus} /> : null}
                    </li>
                ))}
            </ul>
            <p className="mt-1">
                {rows.length > shown.length
                    ? `${shown.length} of ${rows.length} processes, most recent first.`
                    : `${plural(rows.length, "process", "processes")}, most recent first.`}
                {" "}Each opens its own data at <code className="font-mono">/audit/view</code>.
            </p>
        </div>
    );
}

/** The edges of the registered process design a process is linked to, between
 *  the design's entries by the design's own labels. They are the design's,
 *  never what the parties signed, and no entry is named as an order. */
function DesignedEdgesLine({ edges, processId, corpus }: { edges: DesignedEdges; processId: string; corpus: GraphCorpus }) {
    const name = corpus.processDesignNames.get(edges.processDesignHash.toLowerCase());
    const following = edges.entries.filter((e) => e.follows.length > 0);
    return (
        <span className="block" data-testid={`process-designed-edges-${processId.toLowerCase()}`}>
            The registered process design {name ?? <code className="font-mono">{truncateHex(edges.processDesignHash)}</code>}, between its entries:{" "}
            {following.map((e, i) => (
                <span key={e.id}>
                    {i > 0 ? "; " : ""}&ldquo;{e.id}&rdquo; follows {e.follows.map((f) => `“${f}”`).join(" and ")}
                </span>
            ))}
            {following.length === 0 ? "no entry follows another" : ""}. These are the design&apos;s edges, not
            what the parties signed, and no entry is matched to an order.
        </span>
    );
}

// ── Attestation overlays ────────────────────────────────────────────────────

function OverlaysView({ corpus, state, onQuery }: { corpus: GraphCorpus; state: DataExplorerQuery; onQuery: (p: Partial<DataExplorerQuery>) => void }) {
    const rows = useMemo(() => overlayRows(corpus.overlays), [corpus]);
    const shown = filterRows(rows, state.q);
    return (
        <div className="space-y-5">
            <SearchBox what="overlays" testId="overlay-search" state={state} onQuery={onQuery} />
            <p className="text-sm text-ink-body" data-testid="overlay-count">
                {plural(shown.length, "overlay", "overlays")} in this corpus.
            </p>
            {shown.length === 0 ? (
                <p className="text-sm text-ink-muted" data-testid="overlay-empty">
                    No attestation has been recorded on the network this site reads. The list is
                    event-driven &mdash; a clause family draws its own overlay the first time
                    someone attests it, including a family registered after this page was written.
                </p>
            ) : (
                <ul className="space-y-4">
                    {shown.map((r) => (
                        <li key={r.clauseKey} className="space-y-1" data-testid={`overlay-row-${r.clauseKey}`}>
                            <div className="flex flex-col sm:flex-row sm:items-baseline sm:gap-3">
                                <span className="text-sm font-semibold text-ink-heading">{r.title}</span>
                                <code className="font-mono text-xs text-ink-muted">
                                    {r.clauseId ?? truncateHex(r.clauseKey)}
                                </code>
                            </div>
                            <p className="text-sm text-ink-body">
                                {plural(r.entryCount, "attestation", "attestations")} ·{" "}
                                {plural(r.processCount, "process", "processes")} ·{" "}
                                {plural(r.attesterCount, "attester", "attesters")} ·{" "}
                                {r.universes.join(" + ")} resolution
                                {r.universes.length === 1 ? "" : "s"}
                                {r.firstBlock !== null ? ` · blocks ${r.firstBlock}–${r.lastBlock}` : ""}
                            </p>
                            <p className="text-xs text-ink-muted leading-relaxed">
                                {!r.specResolved ? (
                                    <span data-testid="overlay-unresolved">
                                        This family&apos;s spec has not resolved from the registry here, so its
                                        rows carry the on-chain anchor and nothing else &mdash; the identity it
                                        has, never a name or a field it does not.
                                    </span>
                                ) : r.posture === "fingerprint-only" ? (
                                    <span data-testid="overlay-fingerprint-only">
                                        Fingerprint-only: the anchors are on chain and the substance behind
                                        them is not here &mdash; withheld, private, erased, or simply not served.
                                        Absence, never a blank filled in.
                                    </span>
                                ) : (
                                    <>
                                        {r.decodedCount} of {r.entryCount} payload
                                        {r.entryCount === 1 ? "" : "s"} recovered and decoded against{" "}
                                        {r.provenanceLeaf ? "the agreement format" : "the registered spec"}. What a decoded field says is the attester&apos;s
                                        declaration; the data proves it sat under that agreement&apos;s root.
                                        What keeps it accurate is in the layer&apos;s boundary note above.
                                    </>
                                )}
                            </p>
                            <RowBoundary
                                boundary={r.boundary}
                                source={
                                    r.posture === "decoded"
                                        ? "derived at read time from the Attestation events; decoded fields read from each attester's own content"
                                        : "derived at read time from the Attestation events; no content read"
                                }
                            />
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}

// ── Value flow ──────────────────────────────────────────────────────────────

function ValueFlowView({ corpus }: { corpus: GraphCorpus }) {
    const rows = useMemo(() => denominationRows(corpus.valueFlow), [corpus]);
    const posture = useMemo(() => venuePosture(corpus.valueFlow.edges, corpus.fundingUnread), [corpus]);
    const legEdges = useMemo(
        () => corpus.valueFlow.edges.filter(
            (e): e is Extract<ValueFlowEdge, { basis: "composition-derived" }> => e.basis === "composition-derived",
        ),
        [corpus],
    );
    return (
        <div className="space-y-5">
            <section className="space-y-3">
                <h3 className="text-sm font-semibold text-ink-heading">Denominations</h3>
                {rows.length === 0 ? (
                    <p className="text-sm text-ink-muted" data-testid="denomination-empty">
                        Nothing has resolved on the network this site reads, so it names no
                        denomination yet.
                    </p>
                ) : (
                    <ul className="space-y-2">
                        {rows.map((r) => {
                            return (
                                <li key={r.token} className="text-sm text-ink-body" data-testid={`denomination-${r.token.toLowerCase()}`}>
                                    <span className="text-ink-heading">{tokenLabel(corpus, r.token)}</span>{" "}
                                    <code className="font-mono text-xs text-ink-muted">{r.token}</code>
                                    <span className="block text-xs text-ink-muted">
                                        {plural(r.processCount, "process", "processes")} ·{" "}
                                        {plural(r.settledOrderCount, "resolved order", "resolved orders")} ·{" "}
                                        <Amount value={r.settledVolume} token={r.token} corpus={corpus} /> transferred at
                                        resolution
                                        {r.pinned ? " · pinned by a designer as a process design's denomination" : ""}
                                    </span>
                                    {/* The figures fold OrderCommitted and OrderResolved, the
                                        resolution edges `projectValueFlow` marks protocol-enforced. */}
                                    <RowBoundary boundary="protocol-enforced" />
                                </li>
                            );
                        })}
                    </ul>
                )}
                <p className="text-xs text-ink-muted leading-relaxed max-w-3xl">
                    A process is monotoken by construction &mdash; <code className="font-mono">currency</code> is
                    a signed field of every commitment &mdash; so these totals are per denomination
                    and never sum across them.
                </p>
            </section>

            <section className="space-y-2">
                <h3 className="text-sm font-semibold text-ink-heading">Corridors between denominations</h3>
                <p className="text-sm text-ink-body leading-relaxed max-w-3xl" data-testid="venue-posture">
                    {venuePostureNote(posture)}
                </p>
                {/* Each swap leg is an edge between two denominations: value
                    leaving one and entering the other, at the venue named. */}
                {legEdges.length > 0 ? (
                    <ul className="space-y-2">
                        {legEdges.map((e) => {
                            return (
                                <li
                                    key={`${e.venue}-${e.tokenIn}-${e.tokenOut}`}
                                    className="text-sm text-ink-body"
                                    data-testid={`value-flow-leg-${e.tokenIn.toLowerCase()}-${e.tokenOut.toLowerCase()}`}
                                >
                                    <span className="text-ink-heading">{tokenLabel(corpus, e.tokenIn)} → {tokenLabel(corpus, e.tokenOut)}</span>
                                    <span className="block text-xs text-ink-muted">
                                        {plural(e.legCount, "leg", "legs")} ·{" "}
                                        <Amount value={e.volumeIn} token={e.tokenIn} corpus={corpus} /> in ·{" "}
                                        <Amount value={e.volumeOut} token={e.tokenOut} corpus={corpus} /> out · venue{" "}
                                        <code className="font-mono">{truncateHex(e.venue)}</code>
                                    </span>
                                    <RowBoundary boundary={e.basis} />
                                </li>
                            );
                        })}
                    </ul>
                ) : null}
            </section>
        </div>
    );
}

// ── Wallet data ────────────────────────────────────────────────────────────

/** The wallet's member cover, when its own profile names one (`memberCover`).
 *  A wallet with no cover, a read that fails, or an image that does not load
 *  shows nothing in its place. */
function MemberCover({ wallet }: { wallet: `0x${string}` }) {
    const { branding } = useMemberBranding(wallet);
    const cover = memberCover(branding);
    if (!cover) return null;
    return (
        <span className="block max-w-md" data-testid="wallet-member-cover">
            <ContentImage src={cover.uri} alt={cover.alt} className="w-full h-28 rounded object-cover" fallback={null} />
        </span>
    );
}

function WalletView({ corpus, state, onQuery }: { corpus: GraphCorpus; state: DataExplorerQuery; onQuery: (p: Partial<DataExplorerQuery>) => void }) {
    const subject = state.wallet.trim();
    const valid = isValidAddress(subject);
    const record = useMemo(
        () => (valid ? walletRecord(corpus.process, subject as `0x${string}`) : null),
        [corpus, subject, valid],
    );
    const summary = record ? walletRecordSummary(record) : null;
    const rows = record ? walletOrderRows(record) : [];

    return (
        <div className="space-y-5">
            <Input
                type="text"
                value={state.wallet}
                onChange={(e) => onQuery({ wallet: e.target.value })}
                placeholder="0x… any wallet"
                aria-label="Wallet address"
                data-testid="wallet-input"
                className="max-w-md font-mono text-xs"
            />
            {valid ? <MemberCover wallet={subject as `0x${string}`} /> : null}
            {/* The wallet's belonging rosette, for any address: a reading made
                here from signals of use, under none of this layer's rows. */}
            {valid ? (
                <WalletBelonging wallet={subject as `0x${string}`} corpus={corpus}>
                    <p className="text-xs text-ink-muted" data-testid="wallet-belonging-backing">
                        This reading is not one of this layer&apos;s rows. What a profile names is the wallet&apos;s own
                        statement; that it took part is read from the order events, and under which process design
                        from a party&apos;s provenance attestation; a balance is the token contract&apos;s answer now.
                    </p>
                </WalletBelonging>
            ) : null}
            {!subject ? (
                <p className="text-sm text-ink-muted" data-testid="wallet-prompt">
                    Paste any address. This data is public by construction, so no wallet
                    needs to be connected and no permission asked &mdash; the same posture as the
                    audit surface.
                </p>
            ) : !valid ? (
                <p className="text-sm text-ink-muted" data-testid="wallet-invalid">
                    That is not a 0x-prefixed 20-byte address.
                </p>
            ) : summary?.empty ? (
                <p className="text-sm text-ink-muted" data-testid="wallet-empty">
                    No orders for <code className="font-mono">{truncateHex(subject)}</code> in this
                    reader&apos;s data. This page reads the order events of both the direct and the
                    batch path; neither holds an order of this wallet in the block range this
                    browser scanned.
                </p>
            ) : summary ? (
                <>
                    <p className="text-sm text-ink-body" data-testid="wallet-summary">
                        {plural(summary.processesAsRootBuyer, "process", "processes")} as root buyer
                        {summary.processesAsRootBuyer > 0 ? ` (${summary.resolvedProcesses} resolved)` : ""} ·{" "}
                        {plural(summary.ordersAsBuyer, "order", "orders")} as buyer ·{" "}
                        {plural(summary.ordersAsSeller, "order", "orders")} as seller ·{" "}
                        {plural(summary.denominations.length, "denomination", "denominations")}
                    </p>
                    <WalletLedgerPanel corpus={corpus} wallet={subject as `0x${string}`} />
                    <ul className="space-y-2">
                        {rows.map((r) => (
                            <li key={`${r.orderHash}-${r.side}`} className="text-sm text-ink-body" data-testid={`wallet-row-${r.orderHash.toLowerCase()}-${r.side}`}>
                                <span className="text-ink-heading">{r.side}</span> ·{" "}
                                <Amount value={r.payment} token={r.currency} corpus={corpus} /> ·{" "}
                                {r.resolved ? "resolved" : "active"}
                                <span className="block text-xs text-ink-muted">
                                    with <code className="font-mono">{truncateHex(r.counterparty)}</code> · block{" "}
                                    {r.blockNumber} ·{" "}
                                    <Link href={processAuditHref(r.processId)} className="underline hover:text-ink-heading">
                                        open the process data
                                    </Link>
                                </span>
                                {record ? <RowBoundary boundary={record.boundary} source="derived at read time from the order events" /> : null}
                            </li>
                        ))}
                    </ul>
                </>
            ) : null}
        </div>
    );
}

/** One side's totals in one token, each with its token. */
function SideTotals({ side, totals, token, corpus }: { side: LedgerSide; totals: LedgerTotals; token: string; corpus: GraphCorpus }) {
    const moved = side === "buyer"
        ? <>paid <Amount value={totals.paid} token={token} corpus={corpus} /></>
        : <>received <Amount value={totals.received} token={token} corpus={corpus} /></>;
    return (
        <span className="block" data-testid={`wallet-ledger-${side}-${token.toLowerCase()}`}>
            as {side}: locked <Amount value={totals.locked} token={token} corpus={corpus} /> · {moved} · refunded{" "}
            <Amount value={totals.refunded} token={token} corpus={corpus} /> · still locked{" "}
            <Amount value={totals.stillLocked} token={token} corpus={corpus} />
        </span>
    );
}

/** What the statements and the ledger rest on. */
const WALLET_FIGURES_BACKING = {
    boundary: "protocol-enforced",
    source: "derived at read time from the order events, by the Core's own arithmetic",
} as const;

/**
 * The wallet's amounts across every process read: what it locked, paid,
 * received and had refunded, per token and side (`walletLedger`), and its
 * financial statements (`projectFinancialStatements`, wallet scope). Both are
 * public data, read for any address. Every figure carries the scope it was
 * read in, and what was not read is listed; where the range read is not
 * known, no figure is shown.
 */
function WalletLedgerPanel({ corpus, wallet }: { corpus: GraphCorpus; wallet: `0x${string}` }) {
    const scope = corpus.scope;
    const ledger = useMemo(() => (scope ? walletLedger(corpus.resolution, wallet, scope) : null), [corpus, wallet, scope]);
    const statements = useMemo(() => {
        if (!ledger) return null;
        // An order of a resolved process whose payout was not read stands in
        // neither figure: it is listed as unread instead.
        const unread = new Set(ledger.unread.flatMap((u) => (u.orderHash ? [u.orderHash.toLowerCase()] : [])));
        const orders = [...corpus.process.processes.values()]
            .flatMap((p) => commitOrder(p))
            .filter((o) => !unread.has(o.orderHash.toLowerCase()));
        return statementsDocument(projectFinancialStatements(orders, { kind: "wallet", wallet }));
    }, [corpus, wallet, ledger]);

    if (!scope || !ledger || !statements) {
        return (
            <p className="text-sm text-ink-muted" data-testid="wallet-ledger-no-scope">
                The block range this browser read is not known, so no amount locked, paid or refunded is shown here:
                each such figure is stated with the range it was read in.
            </p>
        );
    }
    const sidesOf = (token: string) => new Set(ledger.orders.filter((o) => o.token.toLowerCase() === token).map((o) => o.side));
    return (
        <section className="space-y-4" data-testid="wallet-ledger">
            <h3 className="text-sm font-semibold text-ink-heading">Locked, paid, received and refunded</h3>
            <ul className="space-y-2">
                {[...ledger.byToken.entries()].map(([key, t]) => {
                    const sides = sidesOf(key);
                    return (
                        <li key={key} className="text-sm text-ink-body" data-testid={`wallet-ledger-token-${key}`}>
                            {sides.has("buyer") ? <SideTotals side="buyer" totals={t.buyer} token={t.token} corpus={corpus} /> : null}
                            {sides.has("seller") ? <SideTotals side="seller" totals={t.seller} token={t.token} corpus={corpus} /> : null}
                            <RowBoundary boundary={ledger.boundary} source={WALLET_FIGURES_BACKING.source} />
                        </li>
                    );
                })}
            </ul>
            <p className="text-xs text-ink-muted leading-relaxed max-w-3xl">
                Amounts in different tokens are never added together. A refund is a bond returned at the closing;
                what a payment means in this wallet&apos;s own books is its accountant&apos;s judgment.
            </p>
            {ledger.payoutMismatches.length > 0 ? (
                <p className="text-sm text-ink-body" data-testid="wallet-ledger-mismatches">
                    {plural(ledger.payoutMismatches.length, "order", "orders")} paid out other
                    amounts than the Core&apos;s arithmetic gives: {ledger.payoutMismatches.map((h) => truncateHex(h)).join(", ")}.
                    The figures above are the amounts the events carry.
                </p>
            ) : null}
            <DocumentView document={statements} backing={WALLET_FIGURES_BACKING} />
            <UnreadParts missing={ledger.unread} heading="What these figures did not read" testId="wallet-ledger-unread" />
            <p className="text-xs text-ink-muted" data-testid="wallet-ledger-scope">
                <ReadScopeText scope={scope} />
            </p>
        </section>
    );
}

// ── Trade story ──────────────────────────────────────────────────────────────

function TradeView() {
    return (
        <Card className="p-6 space-y-4">
            <p className="text-sm text-ink-body leading-relaxed max-w-3xl">
                A process&apos;s whole story &mdash; its commits, bonds, attestation timeline,
                resolution and payouts &mdash; is already told at{" "}
                <code className="font-mono text-xs">/audit/view?process=&lt;id&gt;</code>, where every
                figure is re-derived and every signature checked. Open it there rather than
                have a second surface narrate the same data differently.
            </p>
            <ProcessAuditOpen />
        </Card>
    );
}
