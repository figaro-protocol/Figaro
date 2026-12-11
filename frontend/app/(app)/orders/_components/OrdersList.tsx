"use client";

/**
 * OrdersList — the connected wallet's single orders surface at `/orders`,
 * actor-neutral: every order the wallet is on, whether it is buyer or seller,
 * plus anything that order needs from it. There is no separate "inbox" — buyer
 * and seller are the same wallet reading the same network state; splitting them
 * by role was the closed-world mistake.
 *
 * Sections, top to bottom:
 *   1. Your turn           — relayed commitments awaiting THIS wallet's
 *                            counter-signature (accept / dismiss). The only
 *                            off-chain action-required state; derived from the
 *                            coordination channel, never stored.
 *   2. Signed, not yet sent — commitments this wallet signed but has not
 *                            relayed (kept for the tab; Send / Discard).
 *   3. Awaiting acceptance — commitments this wallet signed and relayed,
 *                            waiting on the counterparty (Dismiss). A sealed
 *                            order never comes back to its sender, so the
 *                            row reads the tab's own sent copy
 *                            (`useSentOrders`) beside the channel.
 *      Signed by both     — a sent copy that carries both signatures (a
 *                            race winner's) while the chain read says its
 *                            order is not committed; the chain's row takes
 *                            its place once the commit is read. Before its
 *                            deadline, by the chain's time, the party may
 *                            send it itself (Send to the chain).
 *   4. In progress         — active on-chain processes (buyer OR seller).
 *   5. Completed           — resolved processes (buyer OR seller).
 *
 * "Needs my action" is a DERIVED view, not a notification system. The header
 * `YourTurnBadge` (a count) and an agent's event subscription read the same
 * derived signal through device-appropriate transports.
 */

import Link from "@/components/shared/Link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useAccount, useBlock, useChainId, usePublicClient, useWalletClient } from "wagmi";
import { useViewedWallet } from "@/lib/shared/viewedWallet";
import { calculateBonds } from "@figaro-protocol/sdk";
import { tokenFigure } from "@/lib/shared/utils";
import { hexEqual } from "@/lib/shared/evm";
import { truncateHex } from "@/lib/shared/formatHex";
import { formatBlockTimestamp } from "@/lib/shared/formatTimestamp";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { WalletGate } from "@/components/runtime/WalletGate";
import { OneWalletBothSidesNote } from "@/components/runtime/OneWalletBothSidesNote";
import { awaitsOwnSellerSignature } from "@/lib/checkout/signState";
import { useWalletProcessRows, type WalletCommitmentRow } from "@/lib/core/walletProcessQueries";
import { commitBroadcastCall, useOrderCommitmentFlow } from "@/lib/checkout/orderCommitmentFlow";
import { shareSignedOrder } from "@/lib/checkout/orderSignedAndShared";
import {
    forgetSentOrder,
    forgetSignedUnsent,
    keepSentOrder,
    useSentOrders,
    useSignedUnsentOrders,
    type SignedOrderCopy,
} from "@/lib/checkout/signedUnsentOrders";
import { useRuntimeServices } from "@/lib/data/runtimeServicesContext";
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";
import {
    NoSealingKeyError,
    SealingKeyReadFailedError,
    UnboundSealingKeyError,
    orderLinkText,
    prepareOrder,
    sealingKeyReaderFor,
    type SealingKeyReader,
} from "@/lib/data/handoff/sealedOrders";
import { copyToClipboard } from "@/lib/shared/clipboard";
import { extractErrorMessage } from "@/lib/shared/errors";
import { CONTRACTS } from "@/lib/core/contracts";
import { commitmentOrderHash } from "@/lib/core/signedCommitment";
import {
    usePendingSellerSignature,
    useCommitmentPayloadInbox,
    useIsUncommitted,
    awaitsMyCounterSign,
    awaitsCounterpartySignature,
    awaitsMyBroadcast,
} from "@/lib/checkout/orderPendingSellerSignature";
import { useMemberListings } from "@/lib/registries/useMemberListings";
import { displayNameForAddress } from "@/lib/registries/memberListing";
import type { Listing } from "@/lib/registries/memberListing";
import { isE2EMockSession } from "@/lib/shared/e2e";
import { useMounted } from "@/lib/shared/useMounted";
import useTokenDecimals from "@/lib/core/useTokenDecimals";
import useTokenApproval from "@/lib/core/useTokenApproval";
import { usePayloadPath } from "@/lib/checkout/pathChoice";
import { useCheckedRelay } from "@/lib/registries/useCheckedRelay";
import { namedPathContract } from "@/lib/core/signedCommitment";
import type { KnownRelay } from "@/lib/core/useRelayActions";
import { RelayPanel } from "@/components/runtime/RelayPanel";
import { TokenContractPanel } from "@/components/runtime/TokenContractPanel";
import { GasCostLine } from "@/components/runtime/GasCostLine";
import type { ContractCall } from "@/lib/shared/contractWrite";
import { useApproveThenAct } from "@/hooks/useApproveThenAct";
import { FAILED, PENDING, present, unreadOf, type NetworkRead } from "@/lib/shared/networkRead";
import { NetworkReadFailedNotice } from "@/components/shared/NetworkReadFailedNotice";



// ── Your-turn card: a relayed order whose next act is mine ──
// Two acts reach this card, and they differ only in their words:
//   accept — an incoming order awaiting my counter-signature (Your turn): as
//            the seller of a buyer's order, or as the buyer of an order a
//            seller originated (`awaitsMyCounterSign` is symmetric);
//   submit — fully signed and relayed back to me (the dispatch race's last
//            mile): the buyer signed my countersigned draft, and I broadcast.
// Either act pulls my own bond, 2 × payment as buyer or 2 × cumulative value
// as seller, so the Core must be allowed to pull it from this wallet. The approval runs INSIDE the act's flow, after its confirm and
// before the broadcast: a seller who reads the terms and declines has sent no
// transaction and left no allowance. A prior max approval just makes
// needsApproval false → no-op.
const TURN_WORDS = {
    accept: {
        cardTestId: "order-your-turn-card",
        heading: "New order to accept",
        bondNote: "(returned at resolution)",
        actTestId: "btn-accept-order",
        act: "Accept order",
        acting: "Signing…",
        dismissTestId: "btn-dismiss-order",
    },
    submit: {
        cardTestId: "order-ready-to-submit-card",
        heading: "Fully signed — submit on-chain",
        bondNote: "(locked at submit, returned at resolution)",
        actTestId: "btn-submit-ready-order",
        act: "Submit on-chain",
        acting: "Submitting…",
        dismissTestId: "btn-dismiss-ready-order",
    },
} as const;

/** What an act that commits a signed order reads before any wallet prompt:
 *  the path the order was signed for, read from its signature (the bond is
 *  approved to that path's contract, unknown until the read lands); on the
 *  batch path the relay in use (`useCheckedRelay`); and the allowance of
 *  `bond`, the connected party's own bond, which the act approves after the
 *  flow's confirm and before the broadcast. A null `bond` (a wallet that is
 *  neither party) approves nothing, since the Core pulls no bond from it. */
function useCommitActReads(payload: CommitmentPayload, address: `0x${string}` | undefined, bond: bigint | null) {
    const { commitment } = payload;
    const pathRead = usePayloadPath(payload);
    const orderPath = pathRead.status === "present" ? pathRead.value : null;
    const onBatchPath = orderPath === "batch";
    const relayParties = useMemo(() => [commitment.buyer, commitment.seller] as `0x${string}`[], [commitment.buyer, commitment.seller]);
    const relays = useCheckedRelay(relayParties, onBatchPath);
    const relay = relays.read.status === "present" ? relays.read.value.relay : null;
    // No act while the path is read, or on the batch path with no relay in use.
    const pathReady = orderPath === "direct" || (onBatchPath && relay !== null);
    const { needsApproval, approve, approveCall, isApprovePending, isApproveConfirming, isApproveSuccess, isApproveError } = useTokenApproval({
        tokenAddress: commitment.token as `0x${string}`,
        owner: bond === null ? undefined : address,
        spender: orderPath ? namedPathContract(orderPath) : undefined,
    });
    const { ensureApproval } = useApproveThenAct({ needsApproval, approve, isApproveSuccess, isApproveError });
    const isApproving = isApprovePending || isApproveConfirming;
    const approvalOwed = bond !== null && orderPath !== null && needsApproval(bond);
    const beforeBroadcast = (): Promise<void> => (bond === null ? Promise.resolve() : ensureApproval(bond));
    return { pathRead, orderPath, onBatchPath, relays, relay, pathReady, isApproving, approvalOwed, approveCall, beforeBroadcast };
}

export function YourTurnCard({ act, payload, onAct, onDismiss, isActing, sendingCall = null, listings }: {
    act: keyof typeof TURN_WORDS;
    payload: CommitmentPayload;
    /** Opens the act's flow, handing it the bond-approval step it runs after
     *  the flow's confirm and before the broadcast, and the relay a batch-path
     *  order is sent to (null on the direct path, or with none checked). */
    onAct: (beforeBroadcast: () => Promise<void>, relay: KnownRelay | null) => void;
    onDismiss: () => void;
    isActing: boolean;
    /** The transaction the act's flow is sending for this card, while it is
     *  sent: the accept's commit, which exists only once this wallet has
     *  signed (`useOrderCommitmentFlow().broadcastCall`). */
    sendingCall?: ContractCall | null;
    listings: ReadonlyArray<Listing>;
}) {
    const words = TURN_WORDS[act];
    const { commitment } = payload;
    const { address } = useAccount();
    const { decimals } = useTokenDecimals(commitment.token as `0x${string}` | undefined);
    // The bond is the acting party's own: a buyer counter-signing a
    // seller-initiated order locks 2 × payment, a seller 2 × cumulative value.
    const role = hexEqual(address, commitment.buyer) ? "buyer" : "seller";
    const bonds = calculateBonds(commitment.runningTotal, commitment.payment);
    const myBond = role === "buyer" ? bonds.buyerBond : bonds.sellerBond;
    const { orderPath, onBatchPath, relays, relay, pathReady, isApproving, approvalOwed, approveCall, beforeBroadcast } =
        useCommitActReads(payload, address, myBond);
    const handleAct = () => onAct(beforeBroadcast, relay);
    // One wallet on both sides of a buyer-signed order: this frontend cannot
    // add the seller's signature (`awaitsOwnSellerSignature`), so the card
    // says so in place of the act, before any wallet prompt.
    const ownSellerSignature = act === "accept" && awaitsOwnSellerSignature(payload, address);
    // The gas cost of the next transaction this wallet sends for the act,
    // read for the exact call the act sends: the bond approval while the
    // allowance falls short (on either path), else, for a fully signed
    // direct-path order, the broadcast itself. The batch path's commit goes
    // to the relay and the accept's broadcast waits on a signature not yet
    // made, so neither has a figure here; the accept's shows once the
    // signature exists, while it is sent (`sendingCall`).
    const gasCall = !pathReady || ownSellerSignature
        ? null
        : approvalOwed
            ? approveCall(myBond)
            : act === "submit" && orderPath === "direct"
                ? commitBroadcastCall(payload, address)
                : null;

    return (
        <Card className="rounded-lg p-5 space-y-4" data-testid={words.cardTestId}>
            <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                    <p className="text-xs font-semibold text-ink-muted mb-1">{words.heading}</p>
                    <p className="text-sm font-mono text-ink-body">
                        From {displayNameForAddress(listings, counterpartyOf(commitment, address))}
                    </p>
                </div>
                <div className="text-right shrink-0">
                    <p className="text-xs text-ink-muted">Order value</p>
                    <p className="text-sm font-semibold text-ink-primary">{tokenFigure(commitment.payment, decimals)}</p>
                </div>
            </div>
            <div className="rounded border border-default bg-subtle p-3 text-xs text-ink-body space-y-1">
                <p>
                    <span className="font-medium text-ink-body">{role === "buyer" ? "Your buyer bond:" : "Your seller bond:"}</span>{" "}
                    {tokenFigure(myBond, decimals)}
                    <span className="text-ink-muted ml-1">{words.bondNote}</span>
                </p>
            </div>
            {/* What the token's own contract can do to this party's bond,
                before the act: read-only, it blocks nothing. */}
            <TokenContractPanel
                token={commitment.token as `0x${string}`}
                holder={address}
                amount={myBond}
                path={orderPath}
                testId="orders-token-contract"
            />
            {ownSellerSignature && <OneWalletBothSidesNote testId="orders-one-wallet-both-sides" />}
            {onBatchPath && (
                <RelayPanel
                    read={relays.read}
                    setting={relays.setting}
                    onSetting={relays.setSetting}
                    onChoose={relays.choose}
                    testIdPrefix="orders"
                />
            )}
            <div className="flex gap-2">
                {!ownSellerSignature && (
                    <Button type="button" onClick={handleAct} disabled={isActing || isApproving || !pathReady} className="flex-1" data-testid={words.actTestId}>
                        {isApproving ? "Approving bond…" : isActing ? words.acting : words.act}
                    </Button>
                )}
                <Button
                    type="button"
                    variant="outline"
                    onClick={onDismiss}
                    disabled={isActing || isApproving}
                    className="rounded border-default px-3 py-2 text-ink-muted disabled:opacity-40"
                    data-testid={words.dismissTestId}
                >
                    Dismiss
                </Button>
            </div>
            {!isActing && !isApproving && <GasCostLine call={gasCall} testId="orders-gas-cost" />}
            {/* The accept's commit exists only once this wallet has signed:
                its gas cost shows from then, while the wallet asks. */}
            {isActing && <GasCostLine call={sendingCall} testId="orders-accept-broadcast-gas-cost" />}
        </Card>
    );
}

// The other party to the connected wallet on a commitment: the party an
// incoming order came from, or the party an outbound order goes to. A seller
// may originate and relay an order for its buyer to counter-sign, so the
// wallet that signed first is either party.
function counterpartyOf(commitment: CommitmentPayload["commitment"], address: string | undefined): string {
    return hexEqual(address, commitment.seller) ? commitment.buyer : commitment.seller;
}

/** Why a signed order did not leave: the counterparty publishes no sealing
 *  key (nothing leaves until it publishes one), or its profile could not be
 *  read (nothing leaves until it is). */
export type UnsentHold = "no-key" | "unbound-key" | "read-failed";

/** The hold a send or a copy ran into, or null for any other failure. */
export function unsentHoldOf(error: unknown): UnsentHold | null {
    if (error instanceof UnboundSealingKeyError) return "unbound-key";
    if (error instanceof NoSealingKeyError) return "no-key";
    if (error instanceof SealingKeyReadFailedError) return "read-failed";
    return null;
}

// ── Signed, not yet sent: I signed, the relay has not happened — Send / Discard ──
export function SignedUnsentRow({
    entry, address, listings, onSend, onDiscard, sending, error, readKey, hold, onHold,
}: {
    entry: SignedOrderCopy;
    address: string | undefined;
    listings: ReadonlyArray<Listing>;
    onSend: () => void;
    onDiscard: () => void;
    sending: boolean;
    error: string | null;
    /** Reads the counterparty's sealing key from its member profile. */
    readKey: SealingKeyReader;
    hold: UnsentHold | null;
    onHold: (hold: UnsentHold | null) => void;
}) {
    const { commitment } = entry.payload;
    const chainId = useChainId();
    const { decimals } = useTokenDecimals(commitment.token as `0x${string}` | undefined);
    const counterparty = counterpartyOf(commitment, address);
    const counterpartyName = displayNameForAddress(listings, counterparty);
    // The signed order as the counterparty's /sign page reads it: the way to
    // hand it over when no push channel carries it. It is the sealed message;
    // to a counterparty that publishes no sealing key nothing is copied.
    const [copied, setCopied] = useState(false);
    const handleCopy = useCallback(async () => {
        let text: string;
        try {
            text = orderLinkText(await prepareOrder({
                payload: entry.payload,
                recipientAddress: counterparty,
                readKey,
                chainId,
                orderId: entry.orderId,
            }));
        } catch (cause) {
            onHold(unsentHoldOf(cause));
            return;
        }
        onHold(null);
        if (!(await copyToClipboard(text))) return;
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
    }, [entry.payload, entry.orderId, counterparty, readKey, chainId, onHold]);
    return (
        <Card className="block rounded-lg p-4" data-testid="order-unsent-row">
            <div className="flex items-start justify-between gap-4">
                <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-3">
                        <h2 className="text-sm font-semibold text-ink-primary truncate">{counterpartyName}</h2>
                        <span
                            className="inline-flex items-center rounded-full border border-default px-2.5 py-0.5 text-xs font-semibold text-ink-muted"
                            data-testid="order-unsent-status"
                        >
                            Signed, not yet sent
                        </span>
                    </div>
                    {sending ? (
                        <p className="mt-1 text-xs text-ink-muted" role="status" data-testid="order-unsent-sending">
                            Sending the signed order to {counterpartyName}. Waiting for the channel to accept it.
                        </p>
                    ) : (
                        <p className="mt-1 text-xs text-ink-muted">
                            You signed this order; {counterpartyName} has not received it. It stays here for this tab.
                        </p>
                    )}
                    {error && <p className="mt-1 text-xs text-error-fg" data-testid="order-unsent-error">{error}</p>}
                    {hold === "read-failed" && (
                        <p className="mt-1 text-xs text-warning-fg" data-testid="order-unsent-key-read-failed">
                            {counterpartyName}&apos;s member profile could not be read, so it is not known whether it
                            publishes a sealing key. Nothing was sent or copied; try again.
                        </p>
                    )}
                    {hold === "no-key" && (
                        <p className="mt-1 text-xs text-warning-fg" data-testid="order-unsent-no-key">
                            Nothing was sent or copied: {counterpartyName} must publish its sealing key in its member profile first.
                        </p>
                    )}
                    {hold === "unbound-key" && (
                        <p className="mt-1 text-xs text-warning-fg" data-testid="order-unsent-unbound-key">
                            Nothing was sent or copied: the sealing key in {counterpartyName}&rsquo;s member profile is not signed by its wallet, so it may not be theirs. They must publish it again from their member profile&rsquo;s Agents page.
                        </p>
                    )}
                </div>
                <div className="text-right shrink-0 space-y-2">
                    <p className="text-xs text-ink-muted">Order value</p>
                    <p className="text-sm font-semibold text-ink-primary">{tokenFigure(commitment.payment, decimals)}</p>
                    <div className="flex gap-2 justify-end">
                        <Button variant="secondary" size="sm" onClick={onDiscard} disabled={sending} data-testid="btn-discard-unsent">
                            Discard
                        </Button>
                        <Button variant="secondary" size="sm" onClick={() => void handleCopy()} data-testid="btn-copy-unsent">
                            {copied ? "Copied!" : "Copy"}
                        </Button>
                        <Button size="sm" onClick={onSend} disabled={sending} data-testid="btn-send-unsent">
                            {sending ? "Sending…" : "Send"}
                        </Button>
                    </div>
                </div>
            </div>
        </Card>
    );
}

/** The state of one send of an order signed by both, held by the list. */
interface SignedByBothSendState {
    /** Opens `commitOrder` with the party's bond approval and the relay. */
    onSend: (beforeBroadcast: () => Promise<void>, relay: KnownRelay | null) => void;
    sending: boolean;
    /** The send's refusal, as readable text (the revert table's). */
    error: string | null;
    /** What the last send returned: a direct-path transaction, or the relay's
     *  receipt; null before any send. */
    sent: "chain" | "relay" | null;
}

// ── Send an order signed by both: any wallet may send it to the Core ──
// `FigaroCore.commit` recovers both signatures and asks nothing of the
// sender; each bond is pulled from its own party. So the party whose tab
// keeps the copy can finish the commit itself, through the one commit path
// (`commitOrder`). What the act rests on is read before any wallet prompt:
// the path the signatures were made for, the relay on the batch path, the
// gas of the next transaction, and the deadline against the chain's latest
// block, never the device clock.
function SignedByBothSend({ payload, address, send }: { payload: CommitmentPayload; address: string | undefined; send: SignedByBothSendState }) {
    const { commitment } = payload;
    const account = address as `0x${string}` | undefined;
    const bonds = calculateBonds(commitment.runningTotal, commitment.payment);
    // Only a party bonds: the Core pulls 2 × payment from the buyer and
    // 2 × running total from the seller, and nothing from a sender.
    const ownBond = hexEqual(address, commitment.buyer)
        ? bonds.buyerBond
        : hexEqual(address, commitment.seller) ? bonds.sellerBond : null;
    const { orderPath, onBatchPath, relays, relay, pathReady, isApproving, approvalOwed, approveCall, beforeBroadcast } =
        useCommitActReads(payload, account, ownBond);
    // The chain's time: the Core refuses a commitment whose deadline is
    // before the block that carries it.
    const latest = useBlock({ watch: true });
    const chainTime: NetworkRead<bigint> = latest.data
        ? present(latest.data.timestamp)
        : latest.isError ? FAILED : PENDING;
    const expired = chainTime.status === "present" && chainTime.value > commitment.commitDeadline;
    const offered = chainTime.status === "present" && !expired;
    const busy = send.sending || isApproving;
    const gasCall = !offered || !pathReady
        ? null
        : approvalOwed && ownBond !== null
            ? approveCall(ownBond)
            : orderPath === "direct" ? commitBroadcastCall(payload, account) : null;

    if (expired) {
        return (
            <p className="mt-3 text-xs text-ink-muted" data-testid="order-signed-both-expired">
                Its deadline has passed on the chain, so this order can no longer be sent.
            </p>
        );
    }
    return (
        <div className="mt-3 space-y-2" data-testid="order-signed-both-send">
            <p className="text-xs text-ink-muted" data-testid="order-signed-both-send-note">
                Your wallet signs nothing new: it sends the order you both signed {onBatchPath ? "to the relay" : "to the chain"}, and each party&rsquo;s bond is pulled from its own wallet.
            </p>
            {chainTime.status === "failed" && (
                <p className="text-xs text-warning-fg" data-testid="order-signed-both-time-unread">
                    The chain&rsquo;s time could not be read, so it is not known whether the deadline has passed; nothing is offered until it is read.
                </p>
            )}
            {onBatchPath && (
                <RelayPanel
                    read={relays.read}
                    setting={relays.setting}
                    onSetting={relays.setSetting}
                    onChoose={relays.choose}
                    testIdPrefix="orders-signed-both"
                />
            )}
            {onBatchPath && relays.read.status !== "pending" && relay === null && (
                <p className="text-xs text-warning-fg" data-testid="order-signed-both-no-relay">
                    This order was signed for the batch path, and no relay that passes the check is known, so it cannot be sent from here.
                </p>
            )}
            {send.sent === "chain" && (
                <p className="text-xs text-ink-muted" role="status" data-testid="order-signed-both-sent">
                    Sent. This row goes once the chain read shows the commit.
                </p>
            )}
            {send.sent === "relay" && (
                <p className="text-xs text-ink-muted" role="status" data-testid="order-signed-both-relayed">
                    The relay holds the order. It is not on the chain until a batch carries it, and the relay&rsquo;s timing can carry it past its deadline, so this row stays until the chain read shows the commit.
                </p>
            )}
            {send.error && <p className="text-xs text-error-fg" data-testid="order-signed-both-error">{send.error}</p>}
            {offered && (
                <div className="flex justify-end">
                    <Button
                        type="button"
                        size="sm"
                        onClick={() => send.onSend(beforeBroadcast, relay)}
                        disabled={busy || !pathReady}
                        data-testid="btn-send-signed-both"
                    >
                        {isApproving ? "Approving bond…" : send.sending ? "Sending…" : "Send to the chain"}
                    </Button>
                </div>
            )}
            {!busy && <GasCostLine call={gasCall} testId="orders-signed-both-gas-cost" />}
        </div>
    );
}

// ── Outbound pending row: I signed and relayed, awaiting the counterparty ──
/** A sent order: awaiting the counterparty's signature, or, with both
 *  signatures, awaiting its commit on the chain (`signedByBoth`), where
 *  `send` offers to send it. */
export function AwaitingAcceptanceRow({ payload, address, listings, onDismiss, signedByBoth = false, send }: { payload: CommitmentPayload; address: string | undefined; listings: ReadonlyArray<Listing>; onDismiss: () => void; signedByBoth?: boolean; send?: SignedByBothSendState }) {
    const { commitment } = payload;
    const { decimals } = useTokenDecimals(commitment.token as `0x${string}` | undefined);
    const counterpartyName = displayNameForAddress(listings, counterpartyOf(commitment, address));
    return (
        <Card className="block rounded-lg p-4" data-testid={signedByBoth ? "order-signed-both-row" : "order-pending-row"}>
            <div className="flex items-start justify-between gap-4">
                <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-3">
                        <h2 className="text-sm font-semibold text-ink-primary truncate">{counterpartyName}</h2>
                        <span
                            className="inline-flex items-center rounded-full border border-warning/30 bg-warning/10 px-2.5 py-0.5 text-xs font-semibold text-warning-fg"
                            data-testid="order-pending-status"
                        >
                            {signedByBoth ? "Signed by both" : "Awaiting acceptance"}
                        </span>
                    </div>
                    <p className="mt-1 text-xs text-ink-muted" data-testid="order-pending-no-bond">
                        {signedByBoth
                            ? <>Signed by you and {counterpartyName}, and not yet seen on the chain. Nothing has moved: no bond is locked until the order is committed.</>
                            : <>Waiting for {counterpartyName} to counter-sign. Nothing has moved: no bond is locked until the order is committed.</>}
                    </p>
                    <p className="mt-1 text-xs text-ink-muted" data-testid="order-pending-deadline">
                        After its deadline, {formatBlockTimestamp(commitment.commitDeadline)}, it can no longer be committed.
                    </p>
                </div>
                <div className="text-right shrink-0">
                    <p className="text-xs text-ink-muted">Order value</p>
                    <p className="text-sm font-semibold text-ink-primary">{tokenFigure(commitment.payment, decimals)}</p>
                </div>
            </div>
            {signedByBoth && send && <SignedByBothSend payload={payload} address={address} send={send} />}
            {signedByBoth && (
                <p className="mt-2 text-xs text-ink-muted" data-testid="order-signed-both-dismiss-note">
                    Dismiss removes this tab&rsquo;s copy and revokes no signature: whoever holds the signed order can still send it until its deadline, while both allowances stand.
                </p>
            )}
            <div className="mt-3 flex justify-end">
                <Button
                    type="button"
                    variant="outline"
                    onClick={onDismiss}
                    className="rounded border-default px-3 py-2 text-ink-muted"
                    data-testid="btn-dismiss-pending"
                >
                    Dismiss
                </Button>
            </div>
        </Card>
    );
}

// ── On-chain process row (the wallet is buyer or seller on it) ──
function OrderRow({ row, listings }: { row: WalletCommitmentRow; listings: ReadonlyArray<Listing> }) {
    const { decimals } = useTokenDecimals(row.currency as `0x${string}` | undefined);
    return (
        <Link
            href={`/orders/view?process=${row.processId}`}
            className="block rounded-lg border border-default bg-paper p-4 hover:border-default-strong transition-colors"
            data-testid={`order-row-${row.processId}`}
        >
            <div className="flex items-start justify-between gap-4">
                <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-3">
                        <h2 className="text-sm font-semibold text-ink-primary truncate">
                            {displayNameForAddress(listings, row.counterparty)}
                        </h2>
                        <span
                            className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                                row.isResolved
                                    ? "border-success/30 bg-success/10 text-success-fg"
                                    : "border-info/30 bg-info/10 text-info-fg"
                            }`}
                            data-testid={`order-status-${row.processId}`}
                        >
                            {row.isResolved ? "Completed" : "In progress"}
                        </span>
                    </div>
                    <p className="mt-1 text-xs text-ink-muted font-mono">
                        Process {truncateHex(row.processId, { head: 10, tail: 6 })}
                    </p>
                </div>
                <div className="text-right shrink-0">
                    <p className="text-xs text-ink-muted">Order value</p>
                    <p className="text-sm font-semibold text-ink-primary">{tokenFigure(row.payment, decimals)}</p>
                </div>
            </div>
        </Link>
    );
}

export function OrdersList() {
    const { address, isConnected } = useAccount();
    const mounted = useMounted();
    const chainId = useChainId();
    // Reading is walletless: a reader may name any address with ?wallet=.
    // Acting (accept, counter-sign, resolve) still needs the connected wallet.
    const viewed = useViewedWallet(address);
    const buyer = useWalletProcessRows("buyer", viewed);
    const seller = useWalletProcessRows("seller", viewed);
    const { read: listingsRead } = useMemberListings();
    // Names come only from listings the registry returned; an absent read
    // names no one (the address itself is shown).
    const listings = useMemo(() => (listingsRead.status === "present" ? listingsRead.value : []), [listingsRead]);
    const isMock = isE2EMockSession();

    // Merge buyer + seller rows — the wallet sees every order it's on, deduped
    // by the committed order hash, newest first.
    // A read that failed on either side is `failed`: no rows, no empty state,
    // and the one line that says the network could not be read.
    const ordersRead = useMemo<NetworkRead<WalletCommitmentRow[]>>(() => {
        if (buyer.read.status !== "present" || seller.read.status !== "present") return unreadOf([buyer.read, seller.read]);
        const byHash = new Map<string, WalletCommitmentRow>();
        for (const r of [...buyer.read.value, ...seller.read.value]) {
            const key = r.rootOrderHash.toLowerCase();
            if (!byHash.has(key)) byHash.set(key, r);
        }
        return present([...byHash.values()].sort((a, b) => b.blockNumber - a.blockNumber));
    }, [buyer.read, seller.read]);
    const rows = ordersRead.status === "present" ? ordersRead.value : [];

    // YOUR TURN — relayed commitments awaiting my counter-signature (accept).
    const { pending: incoming, dismiss: dismissIncoming } = usePendingSellerSignature(awaitsMyCounterSign);
    const { acceptOrder, commitOrder, error: flowError, reset, step: flowStep, broadcastCall } = useOrderCommitmentFlow();
    const [acceptingIndex, setAcceptingIndex] = useState<number | null>(null);
    const [acceptError, setAcceptError] = useState<string | null>(null);

    const handleAccept = useCallback(async (index: number, beforeBroadcast: () => Promise<void>, relay: KnownRelay | null) => {
        const payload = incoming[index];
        if (!payload) return;
        // Off-chain validation (checkout-hash recompute) is enforced inside the flow's sign
        // step — acceptOrder throws on mismatch and the catch below surfaces it.
        // The seller-bond approval runs after the terms confirm (beforeBroadcast).
        setAcceptingIndex(index);
        setAcceptError(null);
        try {
            await acceptOrder(payload, undefined, { beforeBroadcast, relay });
            dismissIncoming(index);
            reset();
        } catch (cause: unknown) {
            setAcceptError(extractErrorMessage(cause, "Signing failed"));
        } finally {
            setAcceptingIndex(null);
        }
    }, [incoming, acceptOrder, reset, dismissIncoming]);

    // READY TO SUBMIT — fully-signed payloads relayed to me as seller (the
    // race's last mile): my countersigned draft came back with the buyer's
    // signature; broadcasting is mine.
    const { pending: readyToSubmit, dismiss: dismissReady } = usePendingSellerSignature(awaitsMyBroadcast);
    const [submittingIndex, setSubmittingIndex] = useState<number | null>(null);
    const [submitError, setSubmitError] = useState<string | null>(null);

    const handleSubmitReady = useCallback(async (index: number, beforeBroadcast: () => Promise<void>, relay: KnownRelay | null) => {
        const payload = readyToSubmit[index];
        if (!payload) return;
        // The seller-bond approval runs after the commit confirm (beforeBroadcast).
        setSubmittingIndex(index);
        setSubmitError(null);
        try {
            await commitOrder(payload, { beforeBroadcast, relay });
            dismissReady(index);
            reset();
        } catch (cause: unknown) {
            setSubmitError(extractErrorMessage(cause, "Submit failed"));
        } finally {
            setSubmittingIndex(null);
        }
    }, [readyToSubmit, commitOrder, dismissReady, reset]);

    // AWAITING ACCEPTANCE — commitments I relayed, waiting on the counterparty,
    // as the channel hands them back; the tab's own copies join them below.
    const { pending: outbound, dismiss: dismissOutbound } = usePendingSellerSignature(awaitsCounterpartySignature);

    // SIGNED, NOT YET SENT — the tab's copy of what I signed but never relayed.
    const unsent = useSignedUnsentOrders(address, chainId);
    const { data: walletClient } = useWalletClient();
    const publicClient = usePublicClient();
    const { handoffMessaging, evidenceTransport } = useRuntimeServices();
    const readSealingKey = useMemo(() => sealingKeyReaderFor(publicClient, chainId), [publicClient, chainId]);
    const [sendingUnsent, setSendingUnsent] = useState<string | null>(null);
    const [unsentError, setUnsentError] = useState<Record<string, string>>({});
    // Per order: why the last send or copy held it back.
    const [unsentHold, setUnsentHold] = useState<Record<string, UnsentHold>>({});
    const holdUnsent = useCallback((orderId: string, hold: UnsentHold | null) => {
        setUnsentHold((prev) => {
            const { [orderId]: _h, ...rest } = prev;
            return hold ? { ...rest, [orderId]: hold } : rest;
        });
    }, []);
    const sendUnsent = useCallback(async (entry: SignedOrderCopy) => {
        if (!address || !chainId) return;
        setSendingUnsent(entry.orderId);
        setUnsentError((prev) => { const { [entry.orderId]: _e, ...rest } = prev; return rest; });
        holdUnsent(entry.orderId, null);
        try {
            await shareSignedOrder({
                payload: entry.payload,
                recipientAddress: entry.payload.commitment.seller,
                senderAddress: address,
                walletClient,
                chainId,
                handoffMessaging,
                evidenceTransport,
                readKey: readSealingKey,
            });
            // Sent: the tab keeps its own copy, which the sender cannot read
            // back from the channel, until the counterparty answers.
            keepSentOrder({ address, chainId, payload: entry.payload });
        } catch (error) {
            const hold = unsentHoldOf(error);
            if (hold) holdUnsent(entry.orderId, hold);
            else setUnsentError((prev) => ({ ...prev, [entry.orderId]: extractErrorMessage(error, "Failed to send the order.") }));
        } finally {
            setSendingUnsent(null);
        }
    }, [address, chainId, walletClient, handoffMessaging, evidenceTransport, readSealingKey, holdUnsent]);

    // The pending lists above already drop every payload whose order is on-chain
    // (`usePendingSellerSignature`); the tab's copies go through the same
    // predicate.
    const { isUncommitted, known: uncommittedKnown } = useIsUncommitted();
    const orderHashOf = useCallback((p: CommitmentPayload): string | null => {
        if (!chainId) return null;
        try { return commitmentOrderHash(p.commitment, chainId).toLowerCase(); } catch { return null; }
    }, [chainId]);

    // AWAITING ACCEPTANCE, from the tab's own sent copies: an order sent sealed
    // never comes back to its sender. A copy is shown while its signatures
    // say it awaits the counterparty and its order is off-chain.
    const sent = useSentOrders(address, chainId);
    const { entries: inbox } = useCommitmentPayloadInbox(!isMock);
    // The counterparty's answer: a witnessed payload in the inbox for the
    // same order that carries the counterparty's signature.
    const answeredIds = useMemo(() => {
        const ids = new Set<string>();
        if (!address) return ids;
        for (const e of inbox) {
            if (!e.witnessed) continue;
            const id = orderHashOf(e.payload);
            const theirSig = hexEqual(address, e.payload.commitment.buyer) ? e.payload.sellerSig : e.payload.buyerSig;
            if (id && theirSig) ids.add(id);
        }
        return ids;
    }, [inbox, address, orderHashOf]);
    // A copy whose order is committed is forgotten, and so is a copy that
    // awaited the counterparty once its answer arrived. A copy that already
    // carries both signatures awaits no answer, so an answer in the inbox
    // (a race winner's countersigned draft, under the same order hash) leaves
    // it. A page that reads nothing from the chain (a mock session, or no
    // Core named for the chain) forgets no copy for being committed.
    const readsChain = !isMock && !!CONTRACTS.core;
    useEffect(() => {
        if (!address || !chainId) return;
        for (const copy of sent) {
            const committed = readsChain && uncommittedKnown && !isUncommitted(copy.payload);
            const answered = awaitsCounterpartySignature(copy.payload, address) && answeredIds.has(copy.orderId.toLowerCase());
            if (committed || answered) forgetSentOrder({ address, chainId, orderId: copy.orderId });
        }
    }, [sent, address, chainId, readsChain, uncommittedKnown, isUncommitted, answeredIds]);

    // SIGNED BY BOTH, from the tab's own sent copies: both signatures are in
    // the copy and the chain read says its order is not committed. Until the
    // read answers, nothing is shown; once it reads the commit, the copy is
    // forgotten above and the chain's row stands in its place.
    const signedByBoth = useMemo(
        () => sent.filter((copy) => !!copy.payload.buyerSig && !!copy.payload.sellerSig && isUncommitted(copy.payload)),
        [sent, isUncommitted],
    );
    // Send a copy signed by both through the one commit path (`commitOrder`):
    // it reads the path from the buyer's signature, refuses a wrong path or a
    // missing relay, checks a carried swap leg on the direct path, shows the
    // confirm, then runs the party's bond approval and sends. The copy stays
    // until the chain read returns the commit, which forgets it above.
    const [sendingBoth, setSendingBoth] = useState<string | null>(null);
    const [sendBothError, setSendBothError] = useState<Record<string, string>>({});
    const [sentBoth, setSentBoth] = useState<Record<string, "chain" | "relay">>({});
    const sendSignedByBoth = useCallback(async (copy: SignedOrderCopy, beforeBroadcast: () => Promise<void>, relay: KnownRelay | null) => {
        setSendingBoth(copy.orderId);
        setSendBothError((prev) => { const { [copy.orderId]: _e, ...rest } = prev; return rest; });
        try {
            const result = await commitOrder(copy.payload, { beforeBroadcast, relay });
            setSentBoth((prev) => ({ ...prev, [copy.orderId]: typeof result === "string" ? "chain" : "relay" }));
            reset();
        } catch (cause: unknown) {
            setSendBothError((prev) => ({ ...prev, [copy.orderId]: extractErrorMessage(cause, "Sending the order failed.") }));
        } finally {
            setSendingBoth(null);
        }
    }, [commitOrder, reset]);

    // One row per order: the tab's copy, and a channel entry for an order the
    // tab does not hold (another builder's sender may relay one unsealed, and
    // the channel hands it back). Dismiss is bound to the order, and clears
    // both sources.
    const awaiting = useMemo(() => {
        if (!address) return [];
        const rows = new Map<string, { payload: CommitmentPayload; copyId: string | null; channelIndex: number | null }>();
        for (const copy of sent) {
            const id = copy.orderId.toLowerCase();
            if (answeredIds.has(id) || !awaitsCounterpartySignature(copy.payload, address) || !isUncommitted(copy.payload)) continue;
            rows.set(id, { payload: copy.payload, copyId: copy.orderId, channelIndex: null });
        }
        outbound.forEach((payload, index) => {
            const id = orderHashOf(payload) ?? `channel-${index}`;
            const row = rows.get(id);
            if (row) row.channelIndex = index;
            else rows.set(id, { payload, copyId: null, channelIndex: index });
        });
        return [...rows.entries()].map(([id, row]) => ({ id, ...row }));
    }, [address, sent, answeredIds, isUncommitted, outbound, orderHashOf]);
    const dismissAwaiting = useCallback((row: { copyId: string | null; channelIndex: number | null }) => {
        if (row.copyId && address && chainId) forgetSentOrder({ address, chainId, orderId: row.copyId });
        if (row.channelIndex !== null) dismissOutbound(row.channelIndex);
    }, [address, chainId, dismissOutbound]);

    const relayedIds = new Set(awaiting.map((row) => row.id));
    const visibleUnsent = unsent.filter((e) => isUncommitted(e.payload) && !relayedIds.has(e.orderId.toLowerCase()));

    const activeRows = rows.filter((r) => !r.isResolved);
    const completedRows = rows.filter((r) => r.isResolved);
// The empty state needs every read it rests on to have answered: the orders and the
    // pending predicate's read of them; a failed read of either shows no sentence.
    const nothing = ordersRead.status === "present" && uncommittedKnown && rows.length === 0 && incoming.length === 0 && awaiting.length === 0 && readyToSubmit.length === 0 && visibleUnsent.length === 0 && signedByBoth.length === 0;

    return (
        <div data-testid="orders-list" className="container mx-auto px-6 py-10 max-w-3xl space-y-8">
            <header>
                <h1 className="text-3xl font-bold text-ink-primary">Orders</h1>
                <p className="mt-2 text-sm text-ink-body">
                    Every order you&apos;re on — buyer or seller — and anything that needs you.
                </p>
            </header>

            {/* The list is one address's orders. With neither a wallet nor
                `?wallet=`, its place says so in one line, with the connect
                control beside it, since connecting is one way to name an
                address; no read starts. Branch on mounted: the server renders
                this line, so the first client render must too (wagmi restores
                the connection synchronously from storage — branching on it
                during hydration is React #418/#423/#425). */}
            {!mounted || (!isConnected && !viewed) ? (
                <WalletGate
                    data-testid="orders-no-address"
                    className="flex flex-wrap items-center gap-3 text-sm text-ink-muted"
                    hint="These are the orders of one address, and this page names none: connect a wallet, or add ?wallet=0x… to the address. Every order is public."
                >
                    {null}
                </WalletGate>
            ) : (
                <>
                    {!isMock && incoming.length > 0 && (
                        <section className="space-y-3" data-testid="orders-your-turn-section">
                            <p className="text-xs font-semibold text-ink-muted">Your turn</p>
                            <div className="space-y-3">
                                {incoming.map((payload, index) => (
                                    <YourTurnCard
                                        key={index}
                                        act="accept"
                                        payload={payload}
                                        onAct={(beforeBroadcast, relay) => void handleAccept(index, beforeBroadcast, relay)}
                                        onDismiss={() => dismissIncoming(index)}
                                        isActing={acceptingIndex === index || flowStep === "signing" || flowStep === "committing"}
                                        sendingCall={acceptingIndex === index ? broadcastCall : null}
                                        listings={listings}
                                    />
                                ))}
                            </div>
                            {(acceptError ?? flowError) && (
                                <p className="text-sm text-error-fg" data-testid="orders-your-turn-error">{acceptError ?? flowError}</p>
                            )}
                        </section>
                    )}

                    {!isMock && readyToSubmit.length > 0 && (
                        <section className="space-y-3" data-testid="orders-ready-section">
                            <p className="text-xs font-semibold text-ink-muted">Ready to submit</p>
                            <div className="space-y-3">
                                {readyToSubmit.map((payload, index) => (
                                    <YourTurnCard
                                        key={`ready-${index}`}
                                        act="submit"
                                        payload={payload}
                                        onAct={(beforeBroadcast, relay) => void handleSubmitReady(index, beforeBroadcast, relay)}
                                        onDismiss={() => dismissReady(index)}
                                        isActing={submittingIndex === index}
                                        listings={listings}
                                    />
                                ))}
                            </div>
                            {submitError && (
                                <p className="text-sm text-error-fg" data-testid="orders-ready-error">{submitError}</p>
                            )}
                        </section>
                    )}

                    {visibleUnsent.length > 0 && address && (
                        <section className="space-y-3" data-testid="orders-unsent-section">
                            <p className="text-xs font-semibold text-ink-muted">Signed, not yet sent</p>
                            <ul className="space-y-3" data-testid="orders-unsent">
                                {visibleUnsent.map((entry) => (
                                    <li key={`unsent-${entry.orderId}`}>
                                        <SignedUnsentRow
                                            entry={entry}
                                            address={address}
                                            listings={listings}
                                            sending={sendingUnsent === entry.orderId}
                                            error={unsentError[entry.orderId] ?? null}
                                            onSend={() => void sendUnsent(entry)}
                                            readKey={readSealingKey}
                                            hold={unsentHold[entry.orderId] ?? null}
                                            onHold={(hold) => holdUnsent(entry.orderId, hold)}
                                            onDiscard={() => chainId && forgetSignedUnsent({ address, chainId, orderId: entry.orderId })}
                                        />
                                    </li>
                                ))}
                            </ul>
                        </section>
                    )}

                    {awaiting.length > 0 && (
                        <section className="space-y-3" data-testid="orders-pending-section">
                            <p className="text-xs font-semibold text-ink-muted">Awaiting acceptance</p>
                            <ul className="space-y-3" data-testid="orders-pending">
                                {awaiting.map((row) => (
                                    <li key={`pending-${row.id}`}>
                                        <AwaitingAcceptanceRow payload={row.payload} address={address} listings={listings} onDismiss={() => dismissAwaiting(row)} />
                                    </li>
                                ))}
                            </ul>
                        </section>
                    )}

                    {signedByBoth.length > 0 && address && (
                        <section className="space-y-3" data-testid="orders-signed-both-section">
                            <p className="text-xs font-semibold text-ink-muted">Signed by both, not yet on the chain</p>
                            <ul className="space-y-3" data-testid="orders-signed-both">
                                {signedByBoth.map((copy) => (
                                    <li key={`signed-both-${copy.orderId}`}>
                                        <AwaitingAcceptanceRow
                                            payload={copy.payload}
                                            address={address}
                                            listings={listings}
                                            signedByBoth
                                            send={isMock ? undefined : {
                                                onSend: (beforeBroadcast, relay) => void sendSignedByBoth(copy, beforeBroadcast, relay),
                                                sending: sendingBoth === copy.orderId,
                                                error: sendBothError[copy.orderId] ?? null,
                                                sent: sentBoth[copy.orderId] ?? null,
                                            }}
                                            onDismiss={() => chainId && forgetSentOrder({ address, chainId, orderId: copy.orderId })}
                                        />
                                    </li>
                                ))}
                            </ul>
                        </section>
                    )}

                    {nothing ? (
                        <div className="rounded-lg border border-default bg-paper p-6 space-y-3" data-testid="orders-empty">
                            <p className="text-sm text-ink-body">You haven&apos;t placed or received any orders yet.</p>
                            <Link
                                href="/discover"
                                className="inline-block rounded border border-ink-heading px-4 py-2 text-sm font-semibold text-ink-primary hover:bg-subtle"
                                data-testid="link-discover-from-orders-empty"
                            >
                                Browse sellers →
                            </Link>
                        </div>
                    ) : ordersRead.status === "failed" ? (
                        <NetworkReadFailedNotice what="the orders of this address" testId="orders-read-failed" />
                    ) : ordersRead.status === "absent" ? null : (
                        <>
                            <section className="space-y-3" data-testid="orders-active-section">
                                <p className="text-xs font-semibold text-ink-muted">In progress</p>
                                {ordersRead.status === "pending" ? (
                                    <p className="text-sm text-ink-muted" data-testid="orders-loading">Loading…</p>
                                ) : activeRows.length === 0 ? (
                                    <div className="rounded-lg border border-default bg-paper p-5 text-sm text-ink-muted" data-testid="orders-active-empty">
                                        No orders in progress.
                                    </div>
                                ) : (
                                    <ul className="space-y-3" data-testid="orders-active">
                                        {activeRows.map((row) => (
                                            <li key={row.processId}><OrderRow row={row} listings={listings} /></li>
                                        ))}
                                    </ul>
                                )}
                            </section>

                            {completedRows.length > 0 && (
                                <section className="space-y-3" data-testid="orders-completed-section">
                                    <p className="text-xs font-semibold text-ink-muted">Completed</p>
                                    <ul className="space-y-3" data-testid="orders-completed">
                                        {completedRows.map((row) => (
                                            <li key={row.processId}><OrderRow row={row} listings={listings} /></li>
                                        ))}
                                    </ul>
                                </section>
                            )}
                        </>
                    )}
                </>
            )}
        </div>
    );
}
