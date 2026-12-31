"use client";

/**
 * OrderTimelineView — per-order page at `/orders/view?process=<processId>`.
 *
 * This surface NAMES NO CLAUSE. It renders only:
 *   - CORE state — placed / active / completed, from the commit + process
 *     state (the bilateral commit IS the order's arrival and the seller's
 *     approval; nobody "marks it received").
 *   - the GENERIC timeline — every attestation on the process, labeled
 *     straight from its clause's off-chain spec (`describeAttestation`), the
 *     clauseId taken from the event DATA.
 *   - the ATTESTATIONS COMPARED reader — for any process-design-scoped clause's
 *     declared stage, whether the parties' filings agree (derived, never stored).
 *   - the PRIVATE FILINGS panel — per order this wallet is a party to, the
 *     request for the counterparty's private filings and the sealed send of
 *     its own (`PrivateFilingsPanel`), and, where the process carries a
 *     private filing, the wallet's own export, import and removal of the
 *     private content this browser keeps for it (`KeptPrivateContentPanel`).
 *   - the PARTY TRANSFER panel — for a party of an open process, a transfer
 *     in the process's token from its own wallet to another party of the
 *     process (`PartyTransferPanel`): the wallet spending its own balance,
 *     outside the Core; it moves no bond. Names no clause.
 *   - the CAPABILITY rail — every action the buyer/seller can take, DERIVED by
 *     the builder (`deriveProcessModelFromRuntime`) from the clauses the
 *     agreement carries + the attestation state, executed through one path
 *     (`executeCapability`). Add a clause → its capability surfaces here with
 *     no edit to this page. (Enforced by `lint-no-clause-names`.)
 *
 * The resolution panel (FigaroCore proceeds — names no clause) renders once the
 * process is resolved. This page does NOT replace `/audit/view?process=<processId>`.
 */

import Link from "@/components/shared/Link";
import { buttonVariants } from "@/components/ui/Button";
import { useCallback, useMemo, useState, type ComponentProps, type LiHTMLAttributes, type ReactNode } from "react";
import { useAccount } from "wagmi";
import { ResolutionProceedsPanel } from "@/components/runtime/ResolutionProceedsPanel";
import { PayoutRoutingPanel } from "@/components/runtime/PayoutRoutingPanel";
import { PartyTransferPanel } from "@/components/runtime/PartyTransferPanel";
import { CapabilityRail } from "@/components/runtime/CapabilityRail";
import { GasCostLine } from "@/components/runtime/GasCostLine";
import { RelayPanel } from "@/components/runtime/RelayPanel";
import { OrderInteractionSurfaces } from "@/components/runtime/OrderInteractionSurfaces";
import { PrivateFilingsPanel } from "@/components/runtime/PrivateFilingsPanel";
import { privateFilingsInPlay } from "@/lib/data/handoff/privateFilings";
import { KeptPrivateContentPanel } from "@/components/runtime/KeptPrivateContentPanel";
import { useWitnessHolder } from "@/lib/core/useWitnessHolder";
import { encodedSetPrivacy } from "@/lib/core/witnessContent";
import { heldPresentationPresets } from "@/lib/checkout/presentationCheck";
import { attestationPathLabel } from "@/lib/core/attestationPath";
import { StageAttestationComparison } from "@/components/runtime/StageAttestationComparison";
import { RowBoundary } from "@/components/data/RowBoundary";
import { useSemanticProcessWorkspace } from "@/hooks/useSemanticProcessWorkspace";
import useProcessResolveCapacity from "@/hooks/useProcessResolveCapacity";
import { useMemberListings } from "@/lib/registries/useMemberListings";
import { displayNameForAddress } from "@/lib/registries/memberListing";
import { describeAttestation } from "@/lib/shared/clauseSpecSource";
import { truncateHex, shortHash } from "@/lib/shared/formatHex";
import { hexEqual } from "@/lib/shared/evm";
import { nearResolveCeiling } from "@/lib/shared/resolveCeiling";
import { counterpartyOf, partyRoleOf } from "@/lib/core/walletProcessQueries";
import { StatusPill, processTone } from "./StatusPill";
import { PAGE_UNREAD_FRAME, PageEyebrow, PageUnread } from "@/components/shared/PageUnread";
import { HistoryDisagreementNotice } from "@/components/runtime/HistoryDisagreementNotice";
import { getBatchVerifiers, isRetiredBatchVerifier } from "@/lib/core/batchVerifiers";
import { getAttestationCoordinator, getBatchVerifier } from "@/lib/core/contracts";
import { presentValue } from "@/lib/shared/networkRead";

/** One row of the timeline: its dot, title, the line under it and what backs the row. */
function TimelineRow({ title, boundary, source, children, ...li }: {
    title: string;
    boundary: ComponentProps<typeof RowBoundary>["boundary"];
    source: string;
    children: ReactNode;
} & Omit<LiHTMLAttributes<HTMLLIElement>, "title" | "children" | "className">) {
    return (
        <li className="flex items-start gap-3 rounded-tile border border-default bg-paper p-3" {...li}>
            <span className="mt-1 inline-block h-3 w-3 rounded-full border bg-success border-success" />
            <div className="flex-1">
                <p className="text-sm font-semibold text-ink-primary">{title}</p>
                <p className="text-xs text-ink-muted">{children}</p>
                <RowBoundary boundary={boundary} source={source} />
            </div>
        </li>
    );
}

interface Props {
    processId: string;
}

export function OrderTimelineView({ processId }: Props) {
    const { address } = useAccount();
    const holder = useWitnessHolder();
    const workspace = useSemanticProcessWorkspace({ processId });
    const { read: listingsRead } = useMemberListings();
    // Names come only from listings the registry returned; an absent read
    // names no one (the address itself is shown).
    const listings = presentValue(listingsRead) ?? [];
    const resolveCapacity = useProcessResolveCapacity(processId as `0x${string}`);
    const [filingsKeptRound, setFilingsKeptRound] = useState(0);
    const onFilingsKept = useCallback(() => setFilingsKeptRound((n) => n + 1), []);

    const processModel = workspace.processModel;
    // The contract a batched order's ceremony messages are signed under: the
    // verifier that holds the process, which may be one the deployment
    // replaced. Unread, or on the direct path, the path's own contract.
    const heldBy = (path: "direct" | "batch" | undefined) => (path === "batch" ? workspace.batchHolder ?? undefined : undefined);

    const rootOrder = useMemo(() => {
        if (!processModel) return null;
        // The chain's root only; no other order stands in for it.
        return processModel.orders.find((order) => order.orderId === processModel.rootOrderId) ?? null;
    }, [processModel]);

    const sellerOrder = useMemo(() => {
        if (!processModel || !address) return null;
        return processModel.orders.find((order) => hexEqual(address, order.seller)) ?? null;
    }, [processModel, address]);

    const isBuyer = !!rootOrder && hexEqual(address, rootOrder.buyer);
    const isSeller = !!sellerOrder;
    const role: "buyer" | "seller" | "spectator" = isBuyer ? "buyer" : isSeller ? "seller" : "spectator";

    const allOrders = processModel?.orders ?? [];
    const isResolved = allOrders.length > 0 && allOrders.every((order) => order.state !== "Active");

    const sellerDisplayName = rootOrder ? displayNameForAddress(listings, rootOrder.seller) : "the seller";
    const buyerDisplayName = rootOrder ? displayNameForAddress(listings, rootOrder.buyer) : "the buyer";

    // A failed read says that the network could not be read and shows no
    // order; one that answered with nothing to read renders nothing; only a
    // read in flight shows loading.
    const modelRead = workspace.processModelRead;
    if (modelRead.status === "failed" || modelRead.status === "absent") {
        return <PageUnread status={modelRead.status} what="the orders of this process" testId="order-timeline-read-failed" eyebrow="Order" />;
    }
    if (modelRead.status === "present" && !processModel) {
        return (
            <div className={PAGE_UNREAD_FRAME}>
                <PageEyebrow>Order</PageEyebrow>
                <p className="text-sm text-ink-body">
                    No order is committed under process <code className="font-mono text-xs">{shortHash(processId)}</code>.
                </p>
            </div>
        );
    }
    if (!processModel) {
        return <PageUnread status="pending" what="the orders of this process" testId="order-timeline-read-failed" eyebrow="Order" headingClassName="text-heading-h1 text-ink-heading mb-4" />;
    }

    const pillLabel = isResolved ? "Completed" : "Active";
    const headline = isResolved ? "Order completed" : "Order active";
    const subhead = isResolved
        ? "Bonds refunded. Receipt available on the audit page."
        : role === "buyer"
            ? `${sellerDisplayName} has your order. Track progress below and resolve when you have received it.`
            : role === "seller"
                ? "The order is committed. Advance it through the steps below."
                : "Read-only view of a committed process.";

    const myOrder = isSeller && sellerOrder ? sellerOrder : rootOrder;
    // A batched process's acts are offered only through a relay that passed
    // the check against the chain.
    const batchRelayKnown = processModel.onBatchPath && !!workspace.relays.relay;

    return (
        <div data-testid="order-timeline-view" className="container mx-auto px-6 py-10 max-w-3xl space-y-8">
            <header className="space-y-3">
                <p className="text-xs font-semibold text-ink-muted">Order</p>
                <div className="flex flex-wrap items-baseline gap-3">
                    <h1 className="text-heading-h1 text-ink-heading">{headline}</h1>
                    <StatusPill tone={processTone(isResolved)} size="page" testId="order-status-pill">{pillLabel}</StatusPill>
                </div>
                <p className="text-sm text-ink-body">{subhead}</p>
                {/* A replaced verifier is left over a period, not at once:
                    the parties of a process it holds are told where the
                    process stands and where the next one begins. */}
                {isRetiredBatchVerifier(workspace.batchHolder) && (
                    <p className="text-sm text-ink-body" data-testid="order-replaced-verifier-notice">
                        {isResolved
                            ? `This process was held by the batch verifier ${workspace.batchHolder}, which this deployment has since replaced.`
                            : `This process is held by the batch verifier ${workspace.batchHolder}, which this deployment has replaced. It stays there until the buyer resolves it: its orders, attestations and resolution are signed and sent for that verifier, as before. This site's checkout begins a new process on the verifier that replaced it${getBatchVerifier() ? `, ${getBatchVerifier()}` : ""}.`}
                    </p>
                )}
                {processModel.rootModality && (
                    // The committed modality, shown as the clause's own
                    // code (the agreement is the source) — read off the builder's
                    // model, never a clause or a frontend label map.
                    <p className="text-xs text-ink-body" data-testid="order-modality">
                        Modality: <span className="font-medium text-ink-primary">{processModel.rootModality}</span>
                    </p>
                )}
                {/* Resolve-ceiling position — depth vs the chain's atomic-resolve
                    cap (chain-adaptive, read live; the same ceiling the designer
                    canvas gates on). Active processes only; absence = no read. */}
                {!isResolved && resolveCapacity && (
                    <p className="text-xs text-ink-body" data-testid="order-process-capacity">
                        Process orders:{" "}
                        <span className={nearResolveCeiling(resolveCapacity)
                            ? "font-medium text-warning-fg"
                            : "font-medium text-ink-primary"}>
                            {resolveCapacity.activeOrderCount} / {resolveCapacity.cap} resolvable in one call
                        </span>
                    </p>
                )}
                <p className="text-xs text-ink-muted font-mono">
                    Process <span data-testid="order-process-id">{truncateHex(processId, { head: 10, tail: 6 })}</span>
                    {" · "}
                    {role === "buyer" && <>You are the buyer · seller: <span className="text-ink-body">{sellerDisplayName}</span></>}
                    {role === "seller" && <>You are the seller · buyer: <span className="text-ink-body">{buyerDisplayName}</span></>}
                    {role === "spectator" && <>Read-only — your wallet is neither buyer nor seller on this order</>}
                </p>
            </header>

            {/* Resolution — once resolved, what moved: the payment, and the bond refunded.
                Rendered only when the derived breakdown and the order's token are
                present — absence is absence, never a locally re-implemented 2x
                fallback and never an address standing in for the token. */}
            {isResolved && (isBuyer || isSeller) && myOrder?.token && myOrder.resolutionBreakdown?.settledAvailable && (
                <ResolutionProceedsPanel
                    sourceOrderId={myOrder.orderId}
                    token={myOrder.token}
                    isSeller={isSeller}
                    payment={myOrder.payment}
                    bondReturned={myOrder.resolutionBreakdown.settledAvailable.amount}
                />
            )}

            {/* Post-resolution payout routing — the resolved seller splits its
                own receipts onward through a payout-routing contract it names
                in its own browser. Sibling of the proceeds panel (no clause to
                key on); with none named, the panel offers the setting. An order
                with no token shows no panel. */}
            {isResolved && isSeller && myOrder?.token && (
                <PayoutRoutingPanel token={myOrder.token} />
            )}

            {/* Declared interaction surfaces — for every clause, on every order
                this wallet is a PARTY to, whose spec declares a
                block.runtime.interaction this frontend has a registered surface for
                (a QR order-identity challenge at a handoff, the private
                address ceremony on a geolocation-committed order). The buyer
                is a party to every order (the star shape); a seller to its
                own. Names no clause; the dispatch key is the spec's own
                declaration. */}
            {role !== "spectator" && processModel.orders
                .filter((order) => hexEqual(address, order.buyer) || hexEqual(address, order.seller))
                .map((order) => (
                    <div key={order.orderId} className="space-y-3">
                        <OrderInteractionSurfaces
                            processId={processId}
                            orderHash={order.orderId}
                            checkoutHash={order.checkoutHash}
                            buyer={order.buyer}
                            seller={order.seller}
                            path={order.path}
                            contract={heldBy(order.path)}
                        />
                        {/* The private filings of this order, where any
                            concern this wallet: the party that does not hold
                            the content asks, its attester sends on that
                            request alone. Names no clause. */}
                        {address && holder && workspace.processAttestations && privateFilingsInPlay(
                            order.orderId, workspace.processAttestations, holder,
                            counterpartyOf(partyRoleOf(address, order), order),
                        ) && (
                            <PrivateFilingsPanel
                                orderHash={order.orderId}
                                path={order.path}
                                contract={heldBy(order.path)}
                                buyer={order.buyer}
                                seller={order.seller}
                                attestations={workspace.processAttestations}
                                onKept={onFilingsKept}
                            />
                        )}
                    </div>
                ))}

            {/* The wallet's own copies of private content, where this process
                carries a filing whose set its clause's spec declares private:
                export, import, removal. Names no clause. */}
            {role !== "spectator" && holder && workspace.processAttestations?.some(
                (att) => encodedSetPrivacy(att.clauseId, att.stage) === true,
            ) && (
                <KeptPrivateContentPanel holder={holder} refreshKey={filingsKeptRound} onChanged={onFilingsKept} />
            )}

            {/* A process on the batch path: its acts are signed under the
                batch verifier's domain and sent to a relay the wallet knows
                and the chain checks. The relay, the checks that failed, the
                wallet's own setting and the last relay's answer. Derived from
                the emitter of the order events, in the same read as the
                orders. */}
            {role !== "spectator" && !isResolved && processModel.onBatchPath && (
                <RelayPanel
                    relays={workspace.relays}
                    receipt={workspace.relayReceipt}
                />
            )}

            {/* What you can do — every action the builder derived from the
                agreement's clauses + attestation state. One execution path
                per order's path: FigaroCore and the coordinator, or a relay
                that passed the check. */}
            {role !== "spectator" && (!processModel.onBatchPath || batchRelayKnown) && (
                <CapabilityRail
                    capabilities={workspace.runtimeCapabilities}
                    executableCapabilityIds={workspace.executableCapabilityIds}
                    executingCapabilityId={workspace.executingCapabilityId}
                    onExecute={(capability, input) => workspace.executeCapability(capability, input)}
                    contextLabel={role === "buyer" ? "Your actions" : "Next steps"}
                    gasCallFor={workspace.gasCallFor}
                    presetsFor={(capability, field) => capability.action?.executionType === "transaction" && capability.action.kind === "submit-clause-attestation"
                        ? heldPresentationPresets(holder, capability.action, field)
                        : undefined}
                />
            )}
            {/* The batch path's acts are signatures sent to a relay: the
                wallet sends no transaction, so no gas cost is shown. */}
            {role !== "spectator" && processModel.onBatchPath && batchRelayKnown && (
                <p className="text-xs text-ink-muted" data-testid="batch-path-gas-note">
                    On the batch path your wallet signs each act above and sends no transaction for it: the relay takes the signature, and the wallet that submits the batch pays its gas.
                </p>
            )}
            {workspace.actionError && (
                <p className="text-sm text-error-fg" data-testid="workspace-action-error">{workspace.actionError}</p>
            )}

            {/* Putting a problem right before the buyer resolves: a party of
                the open process sends tokens of the process's token from its
                own wallet to another party the order events name. A wallet
                spending its own balance, outside the Core: it moves no bond
                and changes no amount. A process whose orders carry no token
                shows no panel; a resolved process shows none. Names no clause:
                a report of the transfer goes through the stage cards above. */}
            {role !== "spectator" && !isResolved && address && processModel.token && (
                <PartyTransferPanel
                    token={processModel.token}
                    self={address}
                    orders={processModel.orders}
                    onBatchPath={processModel.onBatchPath}
                />
            )}

            {/* Timeline — the process's attestation log, each row labeled from
                the clause's own spec (clauseId comes from the event data). */}
            <section className="space-y-3">
                <p className="text-xs font-semibold text-ink-muted">Timeline</p>
                {/* The attestations decide nothing the chain checks, and a
                    party may resolve on them: they stay on screen, and this
                    line says that the two services disagree on them. */}
                <HistoryDisagreementNotice
                    lead="The attestations below are shown as this page's endpoint returned them."
                    eventNames={["Attestation"]}
                    contracts={[getAttestationCoordinator(), ...getBatchVerifiers()]}
                    testId="order-timeline-attestations-disagreement"
                />
                <ol className="space-y-2" data-testid="order-timeline">
                    <TimelineRow title="order placed" boundary="protocol-enforced" source="derived at read time from the order events" data-testid="timeline-placed">
                        {role === "buyer" ? `You committed to ${sellerDisplayName}.` : `${buyerDisplayName} committed.`}
                    </TimelineRow>
                    {(workspace.processAttestations ?? []).map((att) => {
                        const { clauseTitle, eventLabel, eventCode } = describeAttestation(att.clauseId, att.stage);
                        return (
                            // The row reads the event alone: its clause key, stage
                            // and block, named from the clause's registered spec.
                            <TimelineRow
                                key={`${att.clauseId}-${att.orderHash}-${att.stage}-${att.blockNumber}`}
                                title={eventLabel}
                                boundary="protocol-derived"
                                source="derived at read time from the Attestation event, named from the clause's registered spec"
                                // Stable raw event code for targeting (the humanized
                                // eventLabel is the visible text).
                                data-testid={`timeline-event-${eventCode}`}
                                data-event-code={eventCode}
                            >
                                {clauseTitle} · block {att.blockNumber} ·{" "}
                                <span data-testid="timeline-event-path" data-universe={att.universe} title={attestationPathLabel(att.universe)}>
                                    {att.universe} path
                                </span>
                            </TimelineRow>
                        );
                    })}
                    {isResolved && (
                        <TimelineRow title="order completed" boundary="protocol-enforced" source="derived at read time from the order events" data-testid="timeline-completed">
                            Bonds refunded.
                        </TimelineRow>
                    )}
                </ol>
            </section>

            {/* Attestations compared — for every process-design-scoped clause whose
                declared stage more than one party attested, whether their
                filings agree, field by field. Derived from the same log and
                the content its fingerprints resolve to; read-only, ungated. */}
            {workspace.processAttestations && (
                // Read again each time this browser keeps the counterparty's filings.
                <StageAttestationComparison key={filingsKeptRound} attestations={workspace.processAttestations} />
            )}

            {/* Secondary affordances */}
            <section className="flex flex-wrap gap-3 text-sm">
                <Link
                    href={`/audit/view?process=${processId}`}
                    className={buttonVariants({ variant: "outline" })}
                    data-testid="link-audit"
                >
                    View audit data
                </Link>
                {isResolved && (
                    <Link
                        href="/data/yours"
                        className={buttonVariants({ variant: "outline" })}
                        data-testid="link-your-data"
                    >
                        Your data
                    </Link>
                )}
            </section>
        </div>
    );
}
