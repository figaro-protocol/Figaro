"use client";

/**
 * Process evidence display.
 *
 * A forum-agnostic, embeddable reader of a Figaro process's on-chain evidence
 * timeline. Any arbitration forum (e.g. Kleros's Dispute Resolver) can iframe
 * this page so a reviewer sees every lifecycle event without leaving the forum
 * UI; it is equally a standalone public reader by URL. Figaro renders the
 * evidence — it does not run the forum.
 *
 * A deliberate orphan: no page links it, since a forum composes its URL, so
 * `app/sitemap.ts` leaves it out and a reachability check does not flag it.
 *
 * Query params:
 *   - processId:            The Figaro process ID (bytes32-hex)   [required]
 *   - coreAddress:          FigaroCore contract address (the core the process resolved on)
 *   - chainID:              Chain ID (e.g. 31337, 1, 100)
 *   - arbitrableJsonRpcUrl: RPC URL to read events from (the page errors without it)
 *   - coordinatorAddress:   (optional) the AttestationCoordinator of that core — a
 *                           core other than the page's deployment's has its attestations read
 *                           only when the link names its coordinator (the Core holds
 *                           no pointer to it); the page's deployment's own is read by default
 *   - fromBlock:            (optional) the block that core was deployed at — a core
 *                           other than the page's deployment's is scanned from genesis without it
 *   - disputeID:            (optional) a forum-side dispute reference, shown for context
 */

import { Suspense, useMemo } from "react";
import { readNetwork } from "@/lib/shared/networkRead";
import { useNetworkRead } from "@/lib/shared/useNetworkRead";
import { useSearchParams } from "next/navigation";
import { createPublicClient, isAddress } from "viem";
import { mockAwareHttp } from "@/lib/shared/mockTransport";
import { attestationPathLabel } from "@/lib/core/attestationPath";
import { buildProcessTimeline, type ProcessTimeline, type TimelineEvent } from "@/lib/data/audit/processTimeline";
import { truncateHex } from "@/lib/shared/formatHex";
import { formatBlockTimestamp } from "@/lib/shared/formatTimestamp";
import { CONTRACTS } from "@/lib/core/contracts";
import { activeChain } from "@/lib/shared/chains";
import { pageRpcUrl } from "@/lib/shared/publicClient";
import { hexEqual } from "@/lib/shared/evm";
import { NetworkReadFailedNotice } from "@/components/shared/NetworkReadFailedNotice";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Timeline entries carry block time as ISO — render via the one shared
 *  chain-time formatter, seconds precision. */
function formatTimestamp(iso: string): string {
    return formatBlockTimestamp(Date.parse(iso) / 1000, {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
    });
}

/** Color map for the event names `buildProcessTimeline` emits.
 *
 *  Deliberately OUTSIDE the status-token system: these are
 *  a CATEGORICAL encoding — one theme token per event kind, needing
 *  mutual distinguishability, not a good/bad reading. Mapping them onto
 *  success/warning/error would assert a valence the timeline does not have. */
const EVENT_COLORS: Record<string, string> = {
    OrderCommitted: "bg-accent",
    Attestation: "bg-info",
    OrderResolved: "bg-success",
};

/** An RPC's origin, for comparing the link's endpoint with the site's own. */
function rpcOrigin(url: string | null): string {
    try {
        return url ? new URL(url).origin : "";
    } catch {
        return "";
    }
}

/** Validate an RPC URL to prevent SSRF via attacker-controlled endpoints. */
function isAllowedRpcUrl(url: string): boolean {
    try {
        const parsed = new URL(url);
        // Allow only http/https schemes (no file://, ftp://, etc.)
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
        // Allow localhost/127.0.0.1 for dev, and any https endpoint for prod
        if (parsed.protocol === "https:") return true;
        if (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost") return true;
        return false;
    } catch {
        return false;
    }
}

/** What backs a row: the contract whose log the chain holds for it. Every
 *  row of this page is such a log, never a pinned file or a party's held
 *  copy. The batch path's rows are the batch verifier's logs; on the direct
 *  path an attestation is the coordinator's log, and a commit or a
 *  resolution is the Core's. */
function backingOf(event: TimelineEvent, timeline: ProcessTimeline): { contract: string; address: string | null } {
    if (event.universe === "batch") return { contract: "FigaroBatchVerifier", address: timeline.batchVerifierAddress };
    if (event.eventName === "Attestation") return { contract: "AttestationCoordinator", address: timeline.coordinatorAddress };
    return { contract: "FigaroCore", address: timeline.coreAddress };
}

// ---------------------------------------------------------------------------
// Timeline Event Card
// ---------------------------------------------------------------------------

function TimelineEventCard({ event, index, timeline }: { event: TimelineEvent; index: number; timeline: ProcessTimeline }) {
    const backing = backingOf(event, timeline);
    const dotColor = EVENT_COLORS[event.eventName] ?? "bg-ink-faint";
    const detailEntries = Object.entries(event.details).filter(([, v]) => v !== "");

    return (
        <div className="relative pl-8 pb-6 last:pb-0">
            {/* Vertical connector line */}
            <div className="absolute left-[11px] top-6 bottom-0 w-px bg-default last:hidden" />

            {/* Dot */}
            <div className={`absolute left-1 top-1.5 w-[14px] h-[14px] rounded-full border-2 border-paper ${dotColor} shadow-sm`} />

            {/* Content */}
            <div className="bg-paper border border-default rounded-lg p-3 shadow-sm">
                <div className="flex items-center justify-between mb-1">
                    <span className="text-sm font-semibold text-ink-primary">
                        {event.label}
                    </span>
                    <span className="text-xs text-ink-muted font-mono">
                        #{index + 1}
                    </span>
                </div>

                <div className="text-xs text-ink-muted mb-2">
                    {formatTimestamp(event.iso)} · Block {event.blockNumber.toString()}
                    {" · "}
                    <span data-testid="evidence-event-path" data-universe={event.universe}>{attestationPathLabel(event.universe)}</span>
                </div>

                {/* Event details */}
                {detailEntries.length > 0 && (
                    <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
                        {detailEntries.map(([key, val]) => (
                            <div key={key} className="contents">
                                <span className="text-ink-muted font-mono">{key}</span>
                                <span className="text-ink-body font-mono truncate" title={val}>
                                    {key.toLowerCase().includes("address") || key === "buyer" || key === "seller"
                                        ? truncateHex(val)
                                        : val}
                                </span>
                            </div>
                        ))}
                    </div>
                )}

                {/* Tx hash link */}
                <div className="mt-2 text-xs text-ink-muted font-mono truncate" title={event.txHash}>
                    tx: {event.txHash}
                </div>
                <div className="mt-1 text-xs text-ink-muted" data-testid="evidence-event-backing" data-backing="chain">
                    Backed by the chain: the {event.eventName} log of {backing.contract}
                    {backing.address ? <span className="font-mono" title={backing.address}> {truncateHex(backing.address)}</span> : null}
                </div>
            </div>
        </div>
    );
}

// ---------------------------------------------------------------------------
// Summary Bar
// ---------------------------------------------------------------------------

function SummaryBar({ timeline }: { timeline: ProcessTimeline }) {
    const s = timeline.summary;
    return (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mb-6">
            {[
                { label: "Orders", value: s.orderCount },
                { label: "Resolved", value: s.resolvedCount },
                { label: "Total Payment", value: s.totalPayment },
            ].map(({ label, value }) => (
                <div key={label} className="bg-subtle rounded-lg p-2 text-center">
                    <div className="text-xs text-ink-muted">{label}</div>
                    <div className="text-sm font-semibold text-ink-body">{String(value)}</div>
                </div>
            ))}
        </div>
    );
}

/** The parts the read lacks, each with the reason the reader gave, in the
 *  words the evidence file lists them in. Nothing for a whole read. */
function UnreadParts({ missing }: { missing: ProcessTimeline["missing"] }) {
    if (missing.length === 0) return null;
    return (
        <section className="mb-6 text-xs text-ink-body" data-testid="evidence-unread">
            <h2 className="font-semibold text-ink-muted uppercase tracking-wide mb-1">What this read lacks</h2>
            <ul className="space-y-1">
                {missing.map((m, i) => (
                    <li key={i}>
                        {m.part}
                        {m.orderHash && <span className="font-mono break-all"> {m.orderHash}</span>}: {m.reason}
                    </li>
                ))}
            </ul>
        </section>
    );
}

// ---------------------------------------------------------------------------
// Main Page
// ---------------------------------------------------------------------------

function EvidenceDisplayContent() {
    const searchParams = useSearchParams();

    const processId = searchParams.get("processId") as `0x${string}` | null;
    const chainIdRaw = searchParams.get("chainID");
    const coreAddressParam = searchParams.get("coreAddress") as `0x${string}` | null;
    const coordinatorParam = searchParams.get("coordinatorAddress") as `0x${string}` | null;
    const fromBlockRaw = searchParams.get("fromBlock");
    const rpcUrl = searchParams.get("arbitrableJsonRpcUrl");
    const disputeIdRaw = searchParams.get("disputeID");

    // RA-3: Validate chainID, fromBlock and disputeID as positive integers
    const chainIdParam = chainIdRaw && /^\d{1,10}$/.test(chainIdRaw) ? chainIdRaw : null;
    const fromBlockParam = fromBlockRaw && /^\d{1,15}$/.test(fromBlockRaw) ? BigInt(fromBlockRaw) : undefined;
    const disputeID = disputeIdRaw && /^\d{1,20}$/.test(disputeIdRaw) ? disputeIdRaw : null;

    const clientError = useMemo(() => {
        if (!rpcUrl) return null;
        return isAllowedRpcUrl(rpcUrl)
            ? null
            : "Untrusted RPC URL — only HTTPS or localhost endpoints are allowed.";
    }, [rpcUrl]);

    // Build a viem client from query params (may run inside a forum's iframe
    // where we cannot rely on the wagmi provider).
    const client = useMemo(() => {
        if (!rpcUrl || clientError) return null;
        return createPublicClient({ transport: mockAwareHttp(rpcUrl) });
    }, [rpcUrl, clientError]);

    // A link that cannot be read is told in the place of the timeline, and
    // nothing is read for it.
    const linkError = !processId
        ? "Missing processId query parameter."
        : clientError
          ? clientError
          : !client
            ? "Missing arbitrableJsonRpcUrl query parameter — cannot connect to chain."
            : coreAddressParam && !isAddress(coreAddressParam)
              ? "Invalid coreAddress — must be a valid EVM address."
              : coordinatorParam && !isAddress(coordinatorParam)
                ? "Invalid coordinatorAddress — must be a valid EVM address."
                : null;

    // The timeline is the read of this link's own parameters
    // (`useNetworkRead`, which needs no wallet provider): from the render they
    // change in until their answer lands the page is loading, and an earlier
    // link's timeline, failure or refusal is never shown for a later one. The
    // answer is the timeline, or the refusal of a link that names one chain
    // while its RPC answers for another.
    const read = useNetworkRead<{ timeline: ProcessTimeline } | { refusal: string }>(
        linkError || !processId || !client ? null : [client, processId, coreAddressParam, coordinatorParam, fromBlockParam, chainIdParam],
        () => readNetwork("evidence-display", async () => {
            // The RPC is the link's choice, so its logs never enter the
            // site's shared event cache; the coordinator and the first block
            // are the link's too, when it names them.
            const tl = await buildProcessTimeline(processId as `0x${string}`, coreAddressParam ?? undefined, {
                outside: client as NonNullable<typeof client>,
                ...(coordinatorParam ? { coordinatorAddress: coordinatorParam } : {}),
                ...(fromBlockParam !== undefined ? { fromBlock: fromBlockParam } : {}),
            });
            return chainIdParam && Number(chainIdParam) !== tl.chainId
                ? { refusal: `The link names chain ${chainIdParam}, but its RPC answers for chain ${tl.chainId}.` }
                : { timeline: tl };
        }),
    );
    const error = linkError ?? (read.status === "present" && "refusal" in read.value ? read.value.refusal : null);

    // ── Error state (the link's own parameters) ─────────────────────
    if (error) {
        return (
            <div className="min-h-screen bg-canvas flex items-center justify-center p-4">
                <div className="bg-paper rounded-lg border border-error/30 p-6 max-w-md text-center">
                    <h2 className="text-sm font-semibold text-error-fg mb-2">Error</h2>
                    <p className="text-xs text-ink-body">{error}</p>
                </div>
            </div>
        );
    }

    // ── Loading state ───────────────────────────────────────────────
    if (read.status === "pending") {
        return (
            <div className="min-h-screen bg-canvas flex items-center justify-center">
                <div className="text-sm text-ink-muted animate-pulse">
                    Loading process timeline…
                </div>
            </div>
        );
    }

    // A failed read shows no timeline: the page says that the network could
    // not be read.
    if (read.status === "failed") {
        return (
            <div className="min-h-screen bg-canvas p-8">
                <NetworkReadFailedNotice what="this process's timeline" testId="evidence-read-failed" />
            </div>
        );
    }

    if (read.status !== "present" || !("timeline" in read.value)) return null;
    const { timeline } = read.value;

    // ── Success ─────────────────────────────────────────────────────
    return (
        <div className="min-h-screen bg-canvas p-4 sm:p-6">
            <article className="max-w-2xl mx-auto">
                {/* Header */}
                <header className="mb-6">
                    <TimelineHeading />
                    <p className="text-xs text-ink-muted mt-1">
                        On-chain lifecycle evidence for dispute{disputeID ? ` #${disputeID}` : ""}
                    </p>
                    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-muted font-mono">
                        <span>process: {timeline.processId}</span>
                        <span>chain: {timeline.chainId}</span>
                        <span>core: {truncateHex(timeline.coreAddress)}</span>
                        <span data-testid="evidence-coordinator">
                            coordinator: {timeline.coordinatorAddress ? truncateHex(timeline.coordinatorAddress) : "none named — attestations not read"}
                        </span>
                        {timeline.batchVerifierAddress && (
                            <span data-testid="evidence-batch-verifier">batch verifier: {truncateHex(timeline.batchVerifierAddress)}</span>
                        )}
                        <span data-testid="evidence-from-block">scanned from block {timeline.scannedFromBlock.toString()}</span>
                        <span>rpc: {rpcOrigin(rpcUrl)}</span>
                        <span>generated: {formatTimestamp(timeline.generatedAt)}</span>
                    </div>
                    {(timeline.chainId !== activeChain.id ||
                        !hexEqual(timeline.coreAddress, CONTRACTS.core) ||
                        rpcOrigin(rpcUrl) !== rpcOrigin(pageRpcUrl ?? null)) && (
                        <p
                            className="mt-3 text-xs text-warning-fg bg-warning/10 border border-warning/30 rounded px-3 py-2"
                            data-testid="evidence-outside-deployment"
                        >
                            The link chose what this page reads ({rpcOrigin(rpcUrl)}), not this site&rsquo;s own
                            deployment. The events below come from the core, the coordinator, the first block and the
                            RPC the link names; check each against the chain before relying on them.
                        </p>
                    )}
                </header>
                {timeline.participants.length > 0 && (
                    <div className="mb-4">
                        <h2 className="text-xs font-semibold text-ink-muted uppercase tracking-wide mb-1">
                            Participants
                        </h2>
                        <div className="flex flex-wrap gap-1">
                            {timeline.participants.map((addr) => (
                                <span
                                    key={addr}
                                    className="inline-block bg-subtle text-ink-body rounded px-2 py-0.5 text-xs font-mono"
                                    title={addr}
                                >
                                    {truncateHex(addr)}
                                </span>
                            ))}
                        </div>
                    </div>
                )}

                {/* Summary */}
                <SummaryBar timeline={timeline} />
                <UnreadParts missing={timeline.missing} />

                {/* Timeline */}
                <div className="relative">
                    {timeline.events.length === 0 ? (
                        <p className="text-xs text-ink-muted text-center py-8">
                            No lifecycle events found for this process.
                        </p>
                    ) : (
                        timeline.events.map((ev, i) => (
                            <TimelineEventCard key={`${ev.txHash}-${ev.orderHash}-${i}`} event={ev} index={i} timeline={timeline} />
                        ))
                    )}
                </div>

                {/* Footer */}
                <footer className="mt-8 pt-4 border-t border-default text-center">
                    <p className="text-xs text-ink-muted">
                        Every row is a log the chain holds on chain {timeline.chainId}, emitted by the contract the
                        row names. No row rests on a pinned file or on a copy a party holds. Logs are immutable and
                        block-timestamped.
                    </p>
                </footer>
            </article>
        </div>
    );
}

/** The page's one top heading, on the timeline and on the prerendered loading line. */
function TimelineHeading() {
    return <h1 className="text-lg font-bold text-ink-primary">Figaro Process Timeline</h1>;
}

export default function EvidenceDisplayPage() {
    return (
        <Suspense
            fallback={
                <div className="min-h-screen flex flex-col items-center justify-center gap-2">
                    <TimelineHeading />
                    <p className="text-sm text-ink-muted">Loading…</p>
                </div>
            }
        >
            <EvidenceDisplayContent />
        </Suspense>
    );
}
