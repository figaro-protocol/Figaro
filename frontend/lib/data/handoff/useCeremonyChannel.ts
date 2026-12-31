"use client";

/**
 * lib/data/handoff/useCeremonyChannel.ts
 *
 * The shared half of an ECDH handoff-ceremony panel (AddressDetailPanel,
 * ContentDeliveryPanel, PrivateFilingsPanel): the coordination-channel subscription with the
 * verify-and-skip authentication contract, the requested-this-session
 * bookkeeping, and the decrypt-then-verify-anchor pipeline. The panels
 * keep their codec — what a ceremony payload IS, and how its on-chain
 * anchor is derived — and their JSX.
 *
 * Channel subscription (the message-authentication path): both parties
 * send ECDH pubkeys on the same ceremony id. Transport identity is
 * UNTRUSTED — every message must pass the SDK's `verifyHandoffMessage`:
 * this ceremony, exactly this order's counterparty as sender, this wallet
 * as recipient, the order's chain and contract as the signed domain, and a
 * signed time later than the last message of its kind accepted here. So of
 * the messages a transport delivers, in any order, the counterparty's latest
 * of each kind is the one that stands: an earlier one shown again is
 * refused. Failures are SKIPPED, never terminal: the listener keeps
 * listening, so an injected message can neither impersonate the
 * counterparty nor end the ceremony. (The counterparty check also drops
 * our own messages.)
 *
 * Anchor verification: once the blob arrived, decrypt, then poll each
 * of the decrypted payload's expectations (a fingerprint, or a whole
 * attestation place) against the order's on-chain attestations — the
 * anchor tx can confirm AFTER the channel messages arrive, so the check
 * re-runs until every expectation lands (the event cache makes re-reads
 * cheap). Symmetric: either side receives this way.
 *
 * `decrypt` and `expectedAnchor` are effect dependencies — callers MUST
 * memoize them (useCallback) or the ceremony re-decrypts every render.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAccount, useChainId, useWalletClient } from "wagmi";
import { getHandoffChannel } from "@/lib/data/handoff/channel";
import {
    handoffMessageTypedData,
    verifyHandoffMessage,
    type AuthenticatedEcdhMessage,
    type HandoffChannel,
} from "@figaro-protocol/sdk/handoff";
import type { ResolutionUniverse } from "@figaro-protocol/sdk";
import type { signedSealingKey } from "@figaro-protocol/sdk/handoff";
import type { SignChannelAuth } from "@/lib/data/handoff/ceremony";
import { namedPathContract } from "@/lib/core/signedCommitment";
import { getOrderEcdhKeypair } from "@/lib/data/handoff/ecdh";
import {
    attestationAnchorMatches,
    type AnchorExpectation,
    type AnchorVerificationState,
} from "@/lib/data/handoff/handoffAnchorState";
import { hexEqual } from "@/lib/shared/evm";
import { useBusyAction } from "@/lib/shared/useBusyAction";
import { useAttestationCoordinatorActions } from "@/lib/core/useAttestationCoordinatorActions";
import { counterpartyOf, partyRoleOf, type PartyRole } from "@/lib/core/walletProcessQueries";
import type { HandoffMessageSigner } from "@/lib/data/handoff/sealedOrders";

/**
 * The one signer of a `HandoffMessage`: the connected wallet's typed-data
 * signature over a ceremony message (`handoffMessageTypedData`) or over the
 * reply key a party signs into an order it sends (`sealedReplyKeyTypedData`,
 * the same type). Either names its sender to the counterparty under the
 * order's domain; no contract accepts it, and it moves no token. Null while
 * no wallet client is connected.
 */
// lint-allow-duplicate-symbol: the hook that returns the one HandoffMessageSigner; the other name is its type
export function useHandoffMessageSigner(): HandoffMessageSigner | null {
    const { data: walletClient } = useWalletClient();
    return useMemo(
        () => (walletClient ? { sign: (typedData) => walletClient.signTypedData(typedData) } : null),
        [walletClient],
    );
}

/** What `signedSealingKey` asks of a wallet: one typed-data signature. */
type SealingKeySign = Parameters<typeof signedSealingKey>[0]["sign"];

/**
 * The signer of a member's sealing key: the connected wallet's typed-data
 * signature over the key, the chain id and its own address (the SDK's
 * `sealingKeyTypedData`, a `HandoffMessage` under a domain that names no
 * contract). It binds the key to the wallet and moves no token. Null while no
 * wallet client is connected.
 */
export function useSealingKeySigner(): SealingKeySign | null {
    const { data: walletClient } = useWalletClient();
    return useMemo<SealingKeySign | null>(
        () => (walletClient ? (typedData) => walletClient.signTypedData(typedData) : null),
        [walletClient],
    );
}

export interface UseCeremonyChannelOptions<T> {
    /** The connected wallet; the ceremony idles while undefined. */
    address: `0x${string}` | undefined;
    /** False while the wallet is no party to this order — everything idles. */
    enabled: boolean;
    /** The wallet's message signer, once wagmi hands it over. A transport
     *  that needs it serves only once it is here; the subscription opens
     *  again when the signer arrives. */
    signMessage?: (message: string) => Promise<`0x${string}`>;
    /**
     * The channel topic both parties publish on — the order hash itself
     * (address ceremony) or an id derived from it (content ceremony).
     */
    ceremonyId: string;
    /** The order whose attestations anchor this ceremony's payload. */
    orderHash: string;
    /** The contract the order lives in (FigaroCore, or the batch verifier):
     *  the domain every message of the ceremony is signed under. The
     *  ceremony idles while undefined. */
    contract: `0x${string}` | undefined;
    /** The ONE wallet whose signed messages are accepted. */
    counterparty: string;
    /** Decrypt the counterparty's blob; null = undecryptable. Memoize. */
    decrypt: (args: {
        myAddress: `0x${string}`;
        blobB64: string;
    }) => Promise<T | null>;
    /**
     * What the chain must hold for a decrypted payload: one expectation (a
     * content reference, or a whole attestation place), or one per part of
     * the payload; `sender` is the counterparty whose signed messages
     * carried it. Null or an empty list skips anchor verification (e.g. the
     * declaring clause's spec isn't loaded). Memoize.
     */
    expectedAnchor: (decrypted: T, blobB64: string, sender: string) => AnchorExpectation | readonly AnchorExpectation[] | null;
}

export interface UseCeremonyChannelResult<T> {
    /** The coordination channel: the first registered transport that serves
     *  this wallet and the counterparty, or the links-only floor
     *  (`getHandoffChannel`); null until ready. */
    channel: HandoffChannel | null;
    /** The counterparty's authenticated ephemeral pubkey, once received. */
    peerPubKey: string | null;
    /** True once this session has sent a request (keypair in sessionStorage). */
    requested: boolean;
    /** True once this page sent the request. A request found only by its
     *  keypair was sent by an earlier load of this tab, or by the tab this
     *  one was duplicated from (a browser copies session storage into a
     *  duplicated tab): the page may then send it again, with the same key. */
    requestedHere: boolean;
    /** Mark the request sent from this page. */
    markRequested: () => void;
    /** The counterparty's decrypted payload, once it arrived. */
    received: T | null;
    /** The on-chain anchor verdict for `received`: verified once every
     *  expectation holds. */
    anchored: AnchorVerificationState;
    /** One verdict per expectation, in the order `expectedAnchor` returned
     *  them; empty until the first check. */
    anchoredEach: readonly boolean[];
}

export function useCeremonyChannel<T>(
    options: UseCeremonyChannelOptions<T>,
): UseCeremonyChannelResult<T> {
    const { address, enabled, ceremonyId, orderHash, contract, counterparty, decrypt, expectedAnchor, signMessage } = options;
    const chainId = useChainId();
    // The subscription opens again when the signer arrives, never on every
    // render in between (the signer's identity changes with each render).
    const signMessageRef = useRef(signMessage);
    useEffect(() => {
        signMessageRef.current = signMessage;
    }, [signMessage]);
    const hasSigner = !!signMessage;

    // Every received or verified value is tagged with the ceremony it belongs
    // to — wallet, ceremony id, counterparty, order. A change of any is a new
    // ceremony: a value tagged with another one reads as absent, so nothing
    // received, decrypted or verified carries over (and an in-flight answer
    // for the old ceremony lands under its own tag, never the new one).
    const ceremonyKey = `${address?.toLowerCase() ?? ""}|${ceremonyId}|${counterparty.toLowerCase()}|${orderHash.toLowerCase()}|${chainId}|${contract?.toLowerCase() ?? ""}`;
    type Tagged<V> = { key: string; value: V } | null;
    const current = <V,>(tagged: Tagged<V>, absent: V): V => (tagged && tagged.key === ceremonyKey ? tagged.value : absent);

    const [channelTagged, setChannel] = useState<Tagged<HandoffChannel>>(null);
    const [peerTagged, setPeerPubKey] = useState<Tagged<string>>(null);
    const [blobTagged, setBlob] = useState<Tagged<string>>(null);
    const [requested, setRequested] = useState(false);
    const [requestedHere, setRequestedHere] = useState(false);
    const markRequested = useCallback(() => {
        setRequested(true);
        setRequestedHere(true);
    }, []);
    const [receivedTagged, setReceived] = useState<Tagged<T | null>>(null);
    const [anchoredTagged, setAnchored] = useState<Tagged<readonly boolean[]>>(null);
    // The signed time of the last message of each kind accepted in this
    // ceremony: only a later one replaces what is shown. It is kept per
    // ceremony, beside what it guards, so a subscription opened again for the
    // same ceremony (the signer arriving) still refuses an earlier message.
    const latestRef = useRef<{ key: string; latest: Partial<Record<AuthenticatedEcdhMessage["type"], number>> }>({ key: "", latest: {} });
    const channel = current(channelTagged, null);
    const peerPubKey = current(peerTagged, null);
    const blob = current(blobTagged, null);
    const received = current(receivedTagged, null);
    const anchoredEach = current<readonly boolean[]>(anchoredTagged, NO_VERDICTS);
    const anchored: AnchorVerificationState =
        anchoredEach.length === 0 ? "unknown" : anchoredEach.every(Boolean) ? "verified" : "missing";

    // The channel + subscriptions, under the verify-and-skip contract
    // documented above.
    useEffect(() => {
        if (!address || !enabled || !contract) return;
        const key = ceremonyKey;
        let disposed = false;
        const unsubs: Array<() => void> = [];
        if (latestRef.current.key !== key) latestRef.current = { key, latest: {} };
        const latest = latestRef.current.latest;
        const acceptFromCounterparty = async (msg: AuthenticatedEcdhMessage): Promise<boolean> => {
            const verdict = await verifyHandoffMessage(msg, {
                deployment: { chainId, contract },
                ceremony: ceremonyId,
                sender: counterparty as `0x${string}`,
                recipient: address,
                after: latest[msg.type],
            });
            if (!verdict.accepted) return false;
            // Two messages verify at once: the later one stands, whichever
            // finished first.
            const last = latest[msg.type];
            if (last !== undefined && msg.ts <= last) return false;
            latest[msg.type] = msg.ts;
            return true;
        };
        void getHandoffChannel(address, signMessageRef.current, counterparty).then((ch) => {
            if (disposed) return;
            setChannel({ key, value: ch });
            unsubs.push(ch.onEcdhPubkey(ceremonyId, (msg) => {
                void acceptFromCounterparty(msg).then((ok) => {
                    if (ok && !disposed) setPeerPubKey({ key, value: msg.pubKeyHex });
                });
            }));
            unsubs.push(ch.onWrappedKey(ceremonyId, (msg) => {
                void acceptFromCounterparty(msg).then((ok) => {
                    if (ok && !disposed) setBlob({ key, value: msg.wrappedKeyB64 });
                });
            }));
        });
        // A keypair in sessionStorage marks a request already sent this session.
        setRequested(getOrderEcdhKeypair(address, ceremonyId) !== null);
        setRequestedHere(false);
        return () => {
            disposed = true;
            for (const u of unsubs) u();
        };
    }, [address, enabled, ceremonyId, counterparty, ceremonyKey, hasSigner, chainId, contract]);

    // Decrypt once the blob arrived, then poll the expected fingerprint
    // against the on-chain anchor until it lands.
    useEffect(() => {
        if (!enabled || !address || !blob) return;
        const key = ceremonyKey;
        let canceled = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        void (async () => {
            const decrypted = await decrypt({
                myAddress: address, blobB64: blob,
            });
            if (canceled) return;
            setReceived({ key, value: decrypted });
            if (!decrypted) return;
            const expected = expectedAnchor(decrypted, blob, counterparty);
            const expectations: readonly AnchorExpectation[] =
                expected === null ? [] : Array.isArray(expected) ? expected : [expected as AnchorExpectation];
            if (expectations.length === 0) return;
            const checkAnchor = async () => {
                if (canceled) return;
                const each = await Promise.all(
                    expectations.map((e) => attestationAnchorMatches(chainId, orderHash, e)),
                );
                if (canceled) return;
                setAnchored({ key, value: each });
                if (!each.every(Boolean)) timer = setTimeout(() => void checkAnchor(), ANCHOR_RECHECK_MS);
            };
            await checkAnchor();
        })();
        return () => {
            canceled = true;
            if (timer) clearTimeout(timer);
        };
    }, [enabled, address, blob, orderHash, counterparty, chainId, decrypt, expectedAnchor, ceremonyKey]);

    return { channel, peerPubKey, requested, requestedHere, markRequested, received, anchored, anchoredEach };
}

/** How long a receiver waits before it reads the order's attestations again. */
const ANCHOR_RECHECK_MS = 3000;

const NO_VERDICTS: readonly boolean[] = [];

type SignAuth = SignChannelAuth;

export interface UseCeremonyPanelOptions<T>
    extends Pick<UseCeremonyChannelOptions<T>, "ceremonyId" | "expectedAnchor"> {
    /** The codec's decrypt (decryptAddressDetail, decryptContentDelivery,
     *  decryptPrivateFilings) — a stable module-level function. */
    decryptBlob: (args: {
        myAddress: `0x${string}`;
        orderId: string;
        blobB64: string;
    }) => Promise<T | null>;
    orderHash: string;
    /** The path the order is on, which names the contract its messages are
     *  signed under; absent reads as the direct path. */
    path?: ResolutionUniverse;
    /** The contract that holds the order, where the caller read it: on the
     *  batch path the live verifier or one the deployment replaced. Absent
     *  reads as the path's own contract. */
    contract?: `0x${string}`;
    buyer: string;
    seller: string;
    /** The request control's words for each seat: what one seat asks for
     *  may differ from what the other asks for, the ceremony does not. */
    requestLabels: Record<PartyRole, string>;
    /** The codec's request call (requestAddressDetail, requestContentDelivery,
     *  requestPrivateFilings). */
    request: (
        channel: HandoffChannel,
        params: { myAddress: string; recipientAddress: string; orderId: string; signAuth: SignAuth },
    ) => Promise<unknown>;
}

/** What a panel's send step hands back: its result, and the attestation that
 *  anchors what it sent, where the send files one (the private filings
 *  deliver content already attested, and file none). */
export interface CeremonyDelivery<R> {
    result: R;
    attestation?: {
        /** The declaring clause's key — the attestation anchors under it. */
        clauseId: string;
        stage: number;
        content: `0x${string}`;
        anchorFailureMessage: string;
    };
}

/**
 * The whole symmetric body of a ceremony panel: the connected wallet's seat on
 * the order, the channel, the request action, and `deliver` — send over the
 * channel, then file the attestation that anchors it, where there is one. A
 * panel supplies its codec (`decrypt`, `expectedAnchor`, `request`, and the
 * `build` it passes to `deliver`) and its JSX.
 */
export function useCeremonyPanel<T>(options: UseCeremonyPanelOptions<T>) {
    const { orderHash, path, buyer, seller, request, ceremonyId, decryptBlob, expectedAnchor, requestLabels } = options;
    const { contract: heldBy } = options;
    const { address } = useAccount();
    const chainId = useChainId();
    const contract = heldBy ?? namedPathContract(path ?? "direct");
    const { data: walletClient } = useWalletClient();
    const attestationActions = useAttestationCoordinatorActions();

    const role: PartyRole | null =
        hexEqual(address, buyer) || hexEqual(address, seller) ? partyRoleOf(address, { buyer, seller }) : null;
    const counterparty = role ? counterpartyOf(role, { buyer, seller }) : seller;
    const { busy, error, run } = useBusyAction();

    const decrypt = useCallback(
        (args: { myAddress: `0x${string}`; blobB64: string }) =>
            decryptBlob({ ...args, orderId: orderHash }),
        [decryptBlob, orderHash],
    );
    const signMessage = useMemo(
        () => (walletClient ? (message: string) => walletClient.signMessage({ message }) : undefined),
        [walletClient],
    );
    const ceremony = useCeremonyChannel<T>({
        address, enabled: role !== null, ceremonyId, orderHash, contract, counterparty, decrypt, expectedAnchor, signMessage,
    });
    // Every message is signed under the order's own domain: this chain and
    // the contract the order lives in.
    const handoffSigner = useHandoffMessageSigner();
    const signAuth = useMemo<SignAuth | undefined>(
        () => (handoffSigner && contract
            ? (fields) => handoffSigner.sign(handoffMessageTypedData(fields, { chainId, contract }))
            : undefined),
        [handoffSigner, chainId, contract],
    );
    const { channel, peerPubKey, markRequested } = ceremony;

    const handleRequest = useCallback(async () => {
        if (!channel || !address || !signAuth) return;
        await run("Request failed.", async () => {
            await request(channel, {
                myAddress: address,
                recipientAddress: counterparty,
                orderId: orderHash,
                signAuth,
            });
            markRequested();
        });
    }, [channel, address, signAuth, counterparty, orderHash, markRequested, request, run]);

    const deliver = useCallback(async <R,>(
        failureMessage: string,
        build: (ctx: {
            channel: HandoffChannel;
            address: `0x${string}`;
            /** Who sends to whom on this order, and under which signature:
             *  what every codec's send takes beside its payload. */
            envelope: {
                myAddress: `0x${string}`;
                recipientAddress: string;
                orderId: string;
                recipientPubKeyHex: string;
                signAuth: SignAuth;
            };
        }) => Promise<CeremonyDelivery<R>>,
    ): Promise<R | undefined> => {
        if (!channel || !address || !peerPubKey || !signAuth || !role) return undefined;
        return run(failureMessage, async () => {
            const { attestation, result } = await build({
                channel,
                address,
                envelope: {
                    myAddress: address, recipientAddress: counterparty, orderId: orderHash,
                    recipientPubKeyHex: peerPubKey, signAuth,
                },
            });
            if (attestation) {
                await attestationActions.submitAttestation(role, {
                    orderHash: orderHash as `0x${string}`,
                    clauseId: attestation.clauseId as `0x${string}`,
                    stage: attestation.stage,
                    content: attestation.content,
                    failureMessage: attestation.anchorFailureMessage,
                });
            }
            return result;
        });
    }, [channel, address, peerPubKey, signAuth, counterparty, orderHash, attestationActions, role, run]);

    // The waiting line names the seat the request is waiting on.
    const waitingLabel = `Requested — waiting for the ${role === "seller" ? "buyer" : "seller"}`;
    const requestLabel = role ? requestLabels[role] : "";
    return { ...ceremony, role, counterparty, busy, error, handleRequest, deliver, waitingLabel, requestLabel };
}
