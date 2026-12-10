/**
 * CommitmentSharePanel — displays a signed EIP-712 commitment and the ways to
 * hand it to the counterparty (a send over the message channel open between
 * the two wallets, or the text a party copies or shows as a QR code, which
 * `/sign` reads). The panel names no carrier: the channel factory picks the
 * first registered transport that serves the pair (`lib/data/handoff/channel.ts`),
 * and when none serves, its links-only floor refuses the send
 * (`NoPushChannelError`), and the panel says the order goes as a link.
 *
 * Flow:
 *   1. A party signs the order → the panel shows its details.
 *   2. The panel reads the counterparty's member profile for its sealing key
 *      (`lib/data/handoff/sealedOrders.ts`). With a key, every way out carries
 *      the order sealed to it: the send, the copied text and the QR code.
 *      With none, nothing leaves: the panel says that the counterparty must
 *      publish its sealing key first, and offers a read again. A read that
 *      failed says so and offers a retry. No way out carries the order
 *      unsealed.
 *   3. The counterparty counter-signs and commits on-chain (in its /orders list).
 *
 * Where the signed agreement asks this wallet, by a presentation request's own
 * `holder`, to present a credential, the panel takes the presentation before
 * the order leaves (`PresentationAttachPanel`): the order is signed, so its
 * challenge is fixed. Every way out then carries it with the order
 * (`withPresentations`), and the counterparty checks it before it signs.
 */

"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { drawQrCode } from "@/lib/shared/qrCode";
import { useDepsChanged } from "@/lib/shared/useDepsChanged";
import Image from "next/image";
import { useAccount, useChainId, usePublicClient, useWalletClient } from "wagmi";
import { tokenFigure } from "@/lib/shared/utils";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import {
    shareSignedOrder,
} from "@/lib/checkout/orderSignedAndShared";
import { keepSentOrder } from "@/lib/checkout/signedUnsentOrders";
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";
import type { PresentationAttachment } from "@figaro-protocol/sdk";
import { presentationRequestsHeldBy, withPresentations, type PresentationHolder } from "@/lib/checkout/presentationCheck";
import { usePayloadPath } from "@/lib/checkout/pathChoice";
import { namedPathContract } from "@/lib/core/signedCommitment";
import { PresentationAttachPanel } from "@/components/runtime/PresentationAttachPanel";
import type { OrderFlowStep } from "@/lib/checkout/orderCommitmentFlow";
import { ZERO_PROCESS_ID, hexEqual } from "@/lib/shared/evm";
import { extractErrorMessage } from "@/lib/shared/errors";
import { copyToClipboard } from "@/lib/shared/clipboard";
import { useRuntimeServices } from "@/lib/data/runtimeServicesContext";
import { truncateHex } from "@/lib/shared/formatHex";
import {
    checkedSealingKey,
    orderLinkText,
    prepareOrder,
    sealingKeyReaderFor,
} from "@/lib/data/handoff/sealedOrders";
import type { MemberSealingKey } from "@figaro-protocol/sdk";
import { commitmentOrderHash } from "@/lib/core/signedCommitment";
import { PENDING, type NetworkRead } from "@/lib/shared/networkRead";
import { NoPushChannelError } from "@/lib/data/handoff/nullChannel";

/** Send state machine for the outbound share: idle → sending → sent | error. */
type TransportStatus = "idle" | "sending" | "sent" | "error";

function resolveRecipientAddress(
    payload: CommitmentPayload,
    currentAddress?: string,
): string | null {
    if (hexEqual(currentAddress, payload.commitment.buyer)) {
        return payload.commitment.seller;
    }

    if (hexEqual(currentAddress, payload.commitment.seller)) {
        return payload.commitment.buyer;
    }

    if (payload.buyerSig && !payload.sellerSig) {
        return payload.commitment.seller;
    }

    if (payload.sellerSig && !payload.buyerSig) {
        return payload.commitment.buyer;
    }

    return null;
}

// ── Props ──────────────────────────────────────────────────────

interface CommitmentSharePanelProps {
    payload: CommitmentPayload | null;
    step: OrderFlowStep;
    /** Token decimals for formatting payment display. */
    tokenDecimals?: number;
    /** Called when the user copies the share link. */
    onCopyLink?: () => void;
    /** QR code size in px. */
    qrSize?: number;
}

// ── Component ──────────────────────────────────────────────────

export function CommitmentSharePanel({
    payload,
    step,
    tokenDecimals,
    onCopyLink,
    qrSize = 200,
}: CommitmentSharePanelProps) {
    const { address } = useAccount();
    const { data: walletClient } = useWalletClient();
    const chainId = useChainId();
    const publicClient = usePublicClient();
    const { handoffMessaging, evidenceTransport } = useRuntimeServices();
    const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
    const [qrUnavailable, setQrUnavailable] = useState(false);
    const [copied, setCopied] = useState(false);
    const [transportStatus, setTransportStatus] = useState<TransportStatus>("idle");
    const [transportError, setTransportError] = useState<string | null>(null);
    const [transportRecipient, setTransportRecipient] = useState<string | null>(null);

    const recipientAddress = payload ? resolveRecipientAddress(payload, address) : null;

    // This wallet's part in the order: one side only. A wallet on both sides
    // presents nothing to itself.
    const isBuyer = !!payload && hexEqual(address, payload.commitment.buyer);
    const isSeller = !!payload && hexEqual(address, payload.commitment.seller);
    const role: PresentationHolder | null = isBuyer && !isSeller ? "buyer" : isSeller && !isBuyer ? "seller" : null;
    const presents = !!payload && !!role && presentationRequestsHeldBy(payload, role).length > 0;
    // The contract the order is signed for, read from its signature: the
    // presentation's audience names it.
    const pathRead = usePayloadPath(presents ? payload : null);
    const signedContract = pathRead.status === "present" ? namedPathContract(pathRead.value) : undefined;
    // This wallet's presentations, made for the order on screen: dropped when
    // another order is shown.
    const [ownPresentations, setOwnPresentations] = useState<PresentationAttachment[] | null>(null);
    const payloadChanged = useDepsChanged([payload]);
    if (payloadChanged) setOwnPresentations(null);
    // What leaves the page: the order, with this wallet's presentations.
    const outgoing = useMemo(() => (payload ? withPresentations(payload, ownPresentations) : null), [payload, ownPresentations]);

    // The counterparty's sealing key, read from its own member profile while
    // the order waits for it; `failed` is never read as "no key". A key
    // its wallet did not sign is `unbound`, and nothing is sealed to it.
    const [keyRead, setKeyRead] = useState<NetworkRead<string> | { status: "unbound" }>(PENDING);
    // The key as published, signature and all: what the SDK checks again
    // where it seals (`prepareForCarrier`).
    const [publishedKey, setPublishedKey] = useState<MemberSealingKey | null>(null);
    const [keyReadRound, setKeyReadRound] = useState(0);
    // What leaves the page: the sealed message. Null until it can go.
    const [linkText, setLinkText] = useState<string | null>(null);
    const awaiting = step === "awaiting-seller";
    const keyInputsChanged = useDepsChanged([payload, recipientAddress, awaiting, chainId, keyReadRound]);
    if (keyInputsChanged) {
        setKeyRead(PENDING);
        setPublishedKey(null);
        setLinkText(null);
    }
    useEffect(() => {
        if (!awaiting || !recipientAddress) return;
        let canceled = false;
        void sealingKeyReaderFor(publicClient, chainId)(recipientAddress).then(async (read) => {
            const checked = await checkedSealingKey(read, recipientAddress, chainId);
            if (canceled) return;
            setPublishedKey(read.status === "present" ? read.value : null);
            setKeyRead(checked);
        });
        return () => { canceled = true; };
        // publicClient is read once per round: a fresh client object for the
        // same chain must not start another read.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [awaiting, recipientAddress, chainId, keyReadRound]);
    const canSend = keyRead.status === "present";
    useEffect(() => {
        if (!outgoing || !recipientAddress || !canSend) return;
        let canceled = false;
        const known = publishedKey;
        // Inside the try: an order hash that cannot be derived leaves
        // nothing to copy, and never breaks the page.
        const prepare = async (): Promise<void> => {
            try {
                const form = await prepareOrder({
                    payload: outgoing,
                    recipientAddress,
                    readKey: async () => (known ? { status: "present", value: known } : { status: "absent" }),
                    chainId,
                    orderId: commitmentOrderHash(outgoing.commitment, chainId),
                });
                if (!canceled) setLinkText(orderLinkText(form));
            } catch {
                if (!canceled) setLinkText(null);
            }
        };
        void prepare();
        return () => { canceled = true; };
    }, [outgoing, recipientAddress, canSend, publishedKey, chainId]);
    const serialized = linkText;

    // A new payload or recipient starts the transport afresh, reset during
    // render on the render it changes (`useDepsChanged`).
    const shareTargetChanged = useDepsChanged([payload, recipientAddress]);
    if (shareTargetChanged) {
        setTransportStatus("idle");
        setTransportError(null);
        setTransportRecipient(null);
    }

    // Generate QR when payload is ready and waiting for counter-party. With
    // nothing to show, the QR is cleared during render on the render the
    // inputs change (`useDepsChanged`); the effect generates only.
    const qrInputsChanged = useDepsChanged([serialized, step, qrSize]);
    // The QR code encodes what the copy button copies: the sealed message.
    // A sealed order is usually past the
    // code's capacity; the copy button then stands in for it.
    if (qrInputsChanged && (!serialized || step !== "awaiting-seller")) {
        setQrDataUrl(null);
        setQrUnavailable(false);
    }
    useEffect(() => {
        if (!serialized || step !== "awaiting-seller") return;

        let canceled = false;
        drawQrCode(serialized, qrSize)
            .then((url) => {
                if (!canceled) {
                    setQrDataUrl(url);
                    setQrUnavailable(false);
                }
            })
            .catch(() => {
                if (!canceled) {
                    setQrDataUrl(null);
                    setQrUnavailable(true);
                }
            });

        return () => { canceled = true; };
    }, [serialized, step, qrSize]);

    const handleCopy = useCallback(async () => {
        if (!serialized) return;
        if (!(await copyToClipboard(serialized))) return;
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
        onCopyLink?.();
    }, [serialized, onCopyLink]);

    const handleSendToWallet = useCallback(async () => {
        if (!outgoing || !address || !recipientAddress) {
            setTransportStatus("error");
            setTransportError("Could not determine the counterparty's wallet to send the order to.");
            return;
        }

        setTransportStatus("sending");
        setTransportError(null);
        try {
            await shareSignedOrder({
                payload: outgoing,
                recipientAddress,
                senderAddress: address,
                walletClient,
                chainId,
                handoffMessaging,
                evidenceTransport,
                readKey: sealingKeyReaderFor(publicClient, chainId),
            });
            // Sent: the tab keeps its own copy, which the sender cannot read back
            // from the channel, so /orders shows it until the counterparty answers.
            keepSentOrder({ address, chainId, payload: outgoing });
            setTransportRecipient(recipientAddress);
            setTransportStatus("sent");
        } catch (error) {
            setTransportStatus("error");
            // The links-only floor: no channel is open between the two
            // wallets, so the order goes as the copied link.
            setTransportError(error instanceof NoPushChannelError
                ? `No message channel is open between your wallet and ${truncateHex(recipientAddress)}, so nothing was sent. Copy the order and give it to them as a link.`
                : extractErrorMessage(error, "Failed to send the order."));
        }
    }, [address, chainId, handoffMessaging, evidenceTransport, outgoing, recipientAddress, walletClient, publicClient]);

    if (!payload) return null;

    const commitment = payload.commitment;
    const isRoot = commitment.processId === ZERO_PROCESS_ID;
    const hasBuyerSig = !!payload.buyerSig;
    const hasSellerSig = !!payload.sellerSig;

    return (
        <Card className="p-4 space-y-4">
            <h3 className="text-sm font-semibold text-ink-primary">
                {isRoot ? "Order Commitment" : "Sub-Order Commitment"}
            </h3>

            {/* Commitment details */}
            <div className="text-xs space-y-1 text-ink-body">
                <div className="flex justify-between">
                    <span>Buyer</span>
                    <span className="font-mono">{truncateHex(commitment.buyer)}</span>
                </div>
                <div className="flex justify-between">
                    <span>Seller</span>
                    <span className="font-mono">{truncateHex(commitment.seller)}</span>
                </div>
                <div className="flex justify-between">
                    <span>Payment</span>
                    <span>{tokenFigure(commitment.payment, tokenDecimals)} tokens</span>
                </div>
                {!isRoot && (
                    <div className="flex justify-between">
                        <span>Process</span>
                        <span className="font-mono">
                            {truncateHex(commitment.processId, { head: 10, tail: 0 })}
                        </span>
                    </div>
                )}
                <div className="flex justify-between">
                    <span>Deadline</span>
                    <span>{new Date(Number(commitment.commitDeadline) * 1000).toLocaleTimeString()}</span>
                </div>
            </div>

            {/* Signature status */}
            <div className="flex gap-2 text-xs">
                <span className={`px-2 py-0.5 rounded ${hasBuyerSig ? "bg-success/20 text-success-fg" : "bg-warning/20 text-warning-fg"}`}>
                    Buyer: {hasBuyerSig ? "Signed" : "Pending"}
                </span>
                <span className={`px-2 py-0.5 rounded ${hasSellerSig ? "bg-success/20 text-success-fg" : "bg-warning/20 text-warning-fg"}`}>
                    Seller: {hasSellerSig ? "Signed" : "Pending"}
                </span>
            </div>

            {/* This wallet's credential presentations, taken before the order
                leaves: the signature fixes the challenge. */}
            {step === "awaiting-seller" && presents && role && signedContract && (
                <PresentationAttachPanel
                    payload={payload}
                    chainId={chainId}
                    contract={signedContract}
                    role={role}
                    onAttachments={setOwnPresentations}
                    testId="share-own-presentations"
                />
            )}

            {/* QR code (shown when awaiting the seller's counter-signature) */}
            {step === "awaiting-seller" && (
                <div className="flex flex-col items-center gap-2">
                    <p className="text-xs text-ink-muted">
                        Share with the counter-party to collect their signature.
                        Send it sealed to their wallet over a message channel open between your
                        two wallets, or copy the order as a link for the{" "}
                        <a href="/sign" target="_blank" rel="noopener noreferrer" className="text-ink-heading hover:text-ink-body underline">/sign</a>{" "}
                        page.
                    </p>
                    {recipientAddress && keyRead.status === "pending" && (
                        <p className="text-xs text-ink-muted text-center max-w-sm" role="status" data-testid="commitment-sealing-pending">
                            Reading {truncateHex(recipientAddress)}&apos;s member profile for its sealing key.
                        </p>
                    )}
                    {recipientAddress && keyRead.status === "present" && (
                        <p className="text-xs text-ink-body text-center max-w-sm" data-testid="commitment-sealing-sealed">
                            The order is sealed to {truncateHex(recipientAddress)}&apos;s published key. Whoever carries it,
                            or holds the copied text, reads none of its terms.
                        </p>
                    )}
                    {recipientAddress && keyRead.status === "failed" && (
                        <div className="flex flex-col items-center gap-1" data-testid="commitment-sealing-failed">
                            <p className="text-xs text-warning-fg text-center max-w-sm">
                                {truncateHex(recipientAddress)}&apos;s member profile could not be read, so it is not known
                                whether it publishes a sealing key. Nothing is sent until it is read.
                            </p>
                            <Button size="sm" variant="secondary" onClick={() => setKeyReadRound((n) => n + 1)} data-testid="commitment-sealing-retry">
                                Read again
                            </Button>
                        </div>
                    )}
                    {recipientAddress && keyRead.status === "unbound" && (
                        <div className="flex flex-col items-center gap-1" data-testid="commitment-sealing-unbound">
                            <p className="text-xs text-warning-fg text-center max-w-sm">
                                This order is not sent: the sealing key in {truncateHex(recipientAddress)}&apos;s member profile is not
                                signed by its wallet, so it may not be theirs. They must publish it again from their member profile&apos;s Agents page.
                            </p>
                            <Button size="sm" variant="secondary" onClick={() => setKeyReadRound((n) => n + 1)} data-testid="commitment-sealing-retry">
                                Read again
                            </Button>
                        </div>
                    )}
                    {recipientAddress && keyRead.status === "absent" && (
                        <div className="flex flex-col items-center gap-1" data-testid="commitment-sealing-absent">
                            <p className="text-xs text-warning-fg text-center max-w-sm">
                                This order is not sent: {truncateHex(recipientAddress)} must publish its sealing key in its member profile first.
                            </p>
                            <Button size="sm" variant="secondary" onClick={() => setKeyReadRound((n) => n + 1)} data-testid="commitment-sealing-retry">
                                Read again
                            </Button>
                        </div>
                    )}
                    {qrDataUrl && (
                        <Image
                            src={qrDataUrl}
                            alt="Commitment QR"
                            width={qrSize}
                            height={qrSize}
                            unoptimized
                            data-testid="commitment-qr"
                        />
                    )}
                    {qrUnavailable && (
                        <p className="text-xs text-warning-fg text-center" data-testid="commitment-qr-unavailable">
                            QR sharing is unavailable for this payload size. Use the copy button instead.
                        </p>
                    )}
                    <div className="flex flex-wrap items-center justify-center gap-2">
                        <Button
                            size="sm"
                            variant="secondary"
                            onClick={handleCopy}
                            disabled={!serialized}
                            data-testid="copy-commitment-link"
                        >
                            {copied ? "Copied!" : "Copy the order"}
                        </Button>
                        <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => {
                                void handleSendToWallet();
                            }}
                            // Closed while the channel holds the send: a second
                            // click would relay the same order twice.
                            disabled={transportStatus === "sending" || !canSend}
                            data-testid="send-commitment-sealed"
                        >
                            {transportStatus === "sending" ? "Sending…" : "Send to their wallet"}
                        </Button>
                    </div>
                    {transportStatus === "sending" && recipientAddress && (
                        <p
                            className="text-[11px] text-ink-muted text-center max-w-sm"
                            role="status"
                            data-testid="commitment-send-pending"
                        >
                            Sending the signed order to {truncateHex(recipientAddress)}. Waiting for the channel to accept it.
                        </p>
                    )}
                    {transportStatus === "sent" && transportRecipient && (
                        <p
                            className="text-[11px] text-success-fg text-center max-w-sm"
                            data-testid="commitment-send-status"
                        >
                            The order was sent sealed to {truncateHex(transportRecipient)}&apos;s wallet over the channel open between your wallets.
                        </p>
                    )}
                    {transportStatus === "error" && transportError && (
                        <p
                            className="text-[11px] text-warning-fg text-center max-w-sm"
                            data-testid="commitment-send-status"
                        >
                            {transportError}
                        </p>
                    )}
                </div>
            )}

            {/* Signing state */}
            {step === "signing" && (
                <p className="text-xs text-info-fg animate-pulse">
                    Waiting for wallet signature…
                </p>
            )}

            {/* Done — the seller has counter-signed and committed on-chain. */}
            {step === "done" && (
                <p className="text-xs text-success-fg font-medium">
                    Commitment submitted successfully.
                </p>
            )}

            {/* Error */}
            {step === "error" && (
                <p className="text-xs text-error-fg">
                    Commitment failed. Check console for details.
                </p>
            )}
        </Card>
    );
}

