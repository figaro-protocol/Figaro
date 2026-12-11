"use client";

/**
 * /sign — Counter-sign an incoming commitment.
 *
 * The initiating party (typically the buyer) shares a signed order over a
 * message channel open between the two wallets, as a QR code or as copied
 * text. The page names no carrier: the channel factory picks the transport
 * (`lib/data/handoff/channel.ts`). The counter-party opens this page, pastes the
 * text or follows the link, reviews the terms, counter-signs with their
 * wallet, and broadcasts the fully-signed commitment.
 *
 * An order sealed to the connected wallet's sealing key is opened here with
 * the sealing keys this browser keeps for the wallet (`openOrderText`,
 * `lib/data/handoff/sealedOrders.ts`); a linked order is opened again when
 * the wallet or the chain changes. The page says when no wallet is connected
 * to open it with, when this browser keeps no key that opens it, and why any
 * other sealed order was not opened. Before a seller signs an answer to a draft or a quote request, the
 * page shows where the answer goes (`AnswerDestinationNotice`).
 *
 * A `/sign?payload=` link carries a sealed order only; a link whose text is
 * an order that is not sealed is refused, and nothing of it is read or put in
 * the paste box. A race draft or a quote request in its public form (a
 * private clause withheld) is answered unsigned (`answerAndReturn`): no
 * approval, no signature. After that answer the page goes back to listening
 * and skips the public form it answered, so the whole draft that reaches a
 * winner under the same order id is read (`receivedOrderKey`).
 */

import { Suspense, useState, useEffect, useMemo, useRef, useCallback } from "react";
import { useDepsChanged } from "@/lib/shared/useDepsChanged";
import { useSearchParams } from "next/navigation";
import { useAccount, useChainId, usePublicClient } from "wagmi";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { chainStanding, chooseReceivedOrder, deriveSignState, receivedOrderKey, type ReceivedCandidate, type ReceivedOpening } from "@/lib/checkout/signState";
import { commitBroadcastCall, readFollowedOrders, readSellerBinding, readSigningInputs, useOrderCommitmentFlow } from "@/lib/checkout/orderCommitmentFlow";
import {
    deserializeCommitmentPayload,
    type CommitmentPayload,
} from "@figaro-protocol/sdk/agent";
import { hexEqual } from "@/lib/shared/evm";
import { useTokenSymbol } from "@/hooks/useTokenSymbol";
import { extractErrorMessage } from "@/lib/shared/errors";
import { followedOrderIssues, validateCommitmentAgreement, validatePublicFormAgreement, type FollowedOrderRead, type HydratedProcessDesign, type ResolutionUniverse } from "@figaro-protocol/sdk";
import { specSource } from "@/lib/shared/clauseSpecSource";
import { TokenApprovalFlow } from "@/components/runtime/TokenApprovalFlow";
import { TokenContractPanel } from "@/components/runtime/TokenContractPanel";
import { GasCostLine } from "@/components/runtime/GasCostLine";
import { RelayPanel, relayReceiptLine } from "@/components/runtime/RelayPanel";
import { usePayloadPath } from "@/lib/checkout/pathChoice";
import { useCheckedRelay } from "@/lib/registries/useCheckedRelay";
import { namedPathContract } from "@/lib/core/signedCommitment";
import { OneWalletBothSidesNote } from "@/components/runtime/OneWalletBothSidesNote";
import { SwapFundingPanel } from "@/app/(app)/s/checkout/_components/SwapFundingPanel";
import { useSwapFunding, fundingBlocksTheAct } from "@/lib/composability/useSwapFunding";
import { useFundingMargin, marginBlocksTheAct } from "@/lib/composability/useFundingMargin";
import useTokenBalance from "@/lib/core/useTokenBalance";
import { useMemberProfile } from "@/lib/registries/useMembersRegistry";
import { fetchMemberProfile } from "@/lib/registries/profileFetcher";
import type { MemberProfileMetadata } from "@/lib/registries/memberProfileMetadata";
import { AgreementReview, pricedLineItems } from "@/components/runtime/AgreementReview";
import { useRegisteredCatalogs } from "@/lib/registries/useRegisteredCatalogs";
import useTokenDecimals from "@/lib/core/useTokenDecimals";
import useProcessResolveCapacity from "@/hooks/useProcessResolveCapacity";
import { parseToken, tokenFigure } from "@/lib/shared/utils";
import { useCommitmentPayloadInbox, useIsUncommitted, type InboxEntry } from "@/lib/checkout/orderPendingSellerSignature";
import { CONTRACTS } from "@/lib/core/contracts";
import { isE2EMockSession } from "@/lib/shared/e2e";
import { truncateHex } from "@/lib/shared/formatHex";
import { StepIndicator } from "@/components/shared/StepIndicator";
import { TransactionExplorerLink } from "@/components/shared/TransactionExplorerLink";
import { sellerSignStrip } from "@/lib/checkout/checkoutSteps";
import {
    answerDestination,
    openOrderText,
    sealedMessageFromText,
    sealedOpeningLine,
    unopenedSealedLine,
    type SealedUnopenedReason,
    sealingKeyReaderFor,
    type AnswerDestination,
} from "@/lib/data/handoff/sealedOrders";
import { AnswerDestinationNotice } from "@/components/runtime/AnswerDestinationNotice";
import { commitmentOrderHash } from "@/lib/core/signedCommitment";
import type { PresentationAttachment } from "@figaro-protocol/sdk";
import { PresentationCheck } from "@/components/runtime/PresentationCheck";
import { PresentationAttachPanel } from "@/components/runtime/PresentationAttachPanel";
import { presentationRequestsHeldBy, withPresentations } from "@/lib/checkout/presentationCheck";

/** The reasons a sealed order that reached the wallet was not opened, in
 *  the order /sign states them. */
const UNOPENED_REASONS: readonly SealedUnopenedReason[] = ["no-key", "refused", "no-deployment", "no-chain", "failed"];

/** What the page says of a link whose text is not a sealed order. */
const UNSEALED_LINK_LINE =
    "This link carries an order that is not sealed, so this page does not read it. A link carries only an order sealed to your wallet's published sealing key: ask the sender to send it again sealed.";

/** Read text as an order: a sealed order is opened with this browser's kept
 *  key for the connected wallet first. A payload with no signatures is a race
 *  draft, derived from signature absence downstream (`deriveSignState`). */
async function readOrderText(
    serialized: string,
    address: `0x${string}` | undefined,
    chainId: number,
): Promise<{ ok: true; payload: CommitmentPayload } | { ok: false; error: string }> {
    try {
        const opening = await openOrderText(serialized, address ? { address, chainId } : null);
        if (opening.status !== "readable" && opening.status !== "opened") {
            return { ok: false, error: sealedOpeningLine(opening, address) };
        }
        const p = deserializeCommitmentPayload(opening.text);
        if (!p.commitment?.buyer || !p.commitment?.seller) {
            throw new Error("Invalid commitment: missing buyer or seller");
        }
        return { ok: true, payload: p };
    } catch (e: unknown) {
        return { ok: false, error: extractErrorMessage(e, "Invalid payload") };
    }
}

function SignPageContent() {
    const { address } = useAccount();
    const searchParams = useSearchParams();
    const { acceptOrder, counterSignAndReturn, quoteAndReturn, answerAndReturn, commitOrder, step, error: commitError, relayReceipt, commitHash, broadcastCall, reset } = useOrderCommitmentFlow();
    const publicClient = usePublicClient();
    const chainId = useChainId();
    const hydratedPayloadRef = useRef<string | null>(null);
    // The received orders this page has put on screen, by `receivedOrderKey`.
    const [receivedKeys, setReceivedKeys] = useState<ReadonlySet<string>>(new Set());

    const [rawInput, setRawInput] = useState("");
    const [parsed, setParsed] = useState<CommitmentPayload | null>(null);
    const [parseError, setParseError] = useState<string | null>(null);
    const [approvalDone, setApprovalDone] = useState(false);
    const [loadedFromChannel, setLoadedFromChannel] = useState(false);

    // Reset approval state when a new commitment is parsed: during render, on
    // the render it is parsed in (`useDepsChanged`).
    // The presentations this wallet attaches to its answer, made for the order
    // on screen: dropped when another order is parsed.
    const [ownPresentations, setOwnPresentations] = useState<PresentationAttachment[] | null>(null);
    const parsedChanged = useDepsChanged([parsed]);
    if (parsedChanged) {
        setApprovalDone(false);
        setOwnPresentations(null);
    }

    // A pasted or linked order: read, and shown or its refusal said.
    const parseSerializedPayload = useCallback(async (serialized: string) => {
        setParseError(null);
        const read = await readOrderText(serialized, address, chainId);
        if (read.ok) {
            setParsed(read.payload);
            return read.payload;
        }
        setParseError(read.error);
        setParsed(null);
        return null;
    }, [address, chainId]);

    const handleParse = async () => {
        setLoadedFromChannel(false);
        await parseSerializedPayload(rawInput.trim());
    };

    // The link is read once per payload, wallet and chain: a sealed order
    // opened before the wallet connects (or on another wallet or chain) is
    // opened again when the wallet that holds its key connects. A link carries
    // a sealed order only: any other text is neither read nor put in the
    // paste box (`linkRefused` says why).
    useEffect(() => {
        const linkedPayload = searchParams.get("payload");
        const readFor = `${linkedPayload}\n${address?.toLowerCase() ?? ""}\n${chainId}`;
        if (!linkedPayload || hydratedPayloadRef.current === readFor || !sealedMessageFromText(linkedPayload)) {
            return;
        }

        hydratedPayloadRef.current = readFor;
        setLoadedFromChannel(false);
        setRawInput((current) => current || linkedPayload);
        void parseSerializedPayload(linkedPayload);
    }, [parseSerializedPayload, searchParams, address, chainId]);

    // A link whose text is no sealed order is refused, and the page says so
    // until an order is read from elsewhere.
    const linkRefused = useMemo(() => {
        const linked = searchParams.get("payload");
        return !!linked && !sealedMessageFromText(linked);
    }, [searchParams]);
    const shownParseError = parseError ?? (linkRefused && !parsed ? UNSEALED_LINK_LINE : null);

    // Listening: a connected wallet with nothing pasted, linked or parsed.
    // The page reads the wallet's ONE shared coordination-channel inbox
    // (`useCommitmentPayloadInbox`): every payload this wallet is a party to.
    // With the dispatch race, k drafts are in flight at once, each naming a
    // different candidate; every candidate parses THEIR draft, since the inbox
    // keeps only payloads naming this wallet. Each listening spell reads the
    // inbox afresh and opens every payload not yet loaded. It shows the
    // newest by arrival that opened and whose commit the chain does not hold,
    // once every newer one has finished opening and the chain read answers
    // (`chooseReceivedOrder`), and says how many others wait. An opening
    // that finishes late, or fails, never replaces or clears the order on screen, and an order the user
    // pasted or linked is never replaced: the page listens only while
    // nothing is pasted, linked or shown.
    //
    // A public form this wallet answered is skipped for the life of the page
    // (`answeredKeys`), and the page listens again after the answer, the
    // linked order's included: the whole draft a winner receives arrives
    // under the same order id, in the other form (`receivedOrderKey`).
    const [answeredKeys, setAnsweredKeys] = useState<ReadonlySet<string>>(new Set());
    const [answered, setAnswered] = useState<{ count: number; linkAnswered: boolean }>({ count: 0, linkAnswered: false });
    const listening = !!address && !parsed && !rawInput.trim() && (!searchParams.get("payload") || answered.linkAnswered);
    const inbox = useCommitmentPayloadInbox(listening);
    const readEntriesRef = useRef<WeakSet<InboxEntry>>(new WeakSet());
    const wasListeningRef = useRef(false);
    // The openings of one listening spell, by entry. A spell ends when the
    // page stops listening: its openings are dropped on that render, and a
    // late result of it is dropped by its spell number.
    const [openings, setOpenings] = useState<{ spell: number; byEntry: ReadonlyMap<InboxEntry, ReceivedOpening> }>({ spell: 0, byEntry: new Map() });
    const listeningChanged = useDepsChanged([listening]);
    if (listeningChanged && !listening) setOpenings({ spell: openings.spell + 1, byEntry: new Map() });
    const spell = openings.spell;
    // A received order already put on screen, or a public form already
    // answered, is not opened again.
    const skippedReceived = useCallback((entry: InboxEntry) => {
        const key = receivedOrderKey(entry.orderId, entry.payload);
        return receivedKeys.has(key) || answeredKeys.has(key);
    }, [receivedKeys, answeredKeys]);
    useEffect(() => {
        if (!listening) {
            wasListeningRef.current = false;
            return;
        }
        if (!wasListeningRef.current) {
            wasListeningRef.current = true;
            readEntriesRef.current = new WeakSet();
        }
        for (const entry of inbox.entries) {
            if (readEntriesRef.current.has(entry)) continue;
            readEntriesRef.current.add(entry);
            if (skippedReceived(entry)) continue;
            void readOrderText(entry.json, address, chainId).then((read) => {
                const finished: ReceivedOpening = read.ok ? { status: "opened", payload: read.payload } : { status: "failed" };
                setOpenings((prev) => (prev.spell === spell ? { spell, byEntry: new Map(prev.byEntry).set(entry, finished) } : prev));
            });
        }
    }, [listening, inbox.entries, address, chainId, spell, skippedReceived]);

    // Which received orders the chain already holds, read as `/orders` reads
    // it (`useIsUncommitted`): a committed order is not offered for
    // counter-signature, and while the read is in flight or has failed no
    // received order is chosen.
    const { isUncommitted, known: uncommittedKnown } = useIsUncommitted();
    const readsChain = !isE2EMockSession() && !!CONTRACTS.core;
    const standingOf = useCallback(
        (p: CommitmentPayload) => chainStanding(p, { readsChain, known: uncommittedKnown, isUncommitted }),
        [readsChain, uncommittedKnown, isUncommitted],
    );
    const receivedChoice = useMemo(() => {
        // Every received order not skipped is opened while the page listens:
        // one with no result yet is still opening.
        const candidates: ReceivedCandidate[] = listening
            ? inbox.entries.filter((entry) => !skippedReceived(entry)).map((entry) => ({
                key: receivedOrderKey(entry.orderId, entry.payload),
                json: entry.json,
                opening: openings.byEntry.get(entry) ?? { status: "opening" },
            }))
            : [];
        return chooseReceivedOrder(candidates, standingOf);
    }, [listening, openings, inbox.entries, standingOf, skippedReceived]);
    // The chosen order is put on screen on the render it is chosen in
    // (`useDepsChanged`); the page then stops listening.
    const [othersWaiting, setOthersWaiting] = useState(0);
    const chosenKey = receivedChoice.kind === "chosen" ? receivedChoice.key : null;
    const choiceChanged = useDepsChanged([chosenKey, listening]);
    if (choiceChanged && listening && receivedChoice.kind === "chosen") {
        setParseError(null);
        setLoadedFromChannel(true);
        setOthersWaiting(receivedChoice.others);
        setRawInput(receivedChoice.json);
        setParsed(receivedChoice.payload);
        setReceivedKeys(new Set(receivedKeys).add(receivedChoice.key));
    }
    const channelError = (listening && receivedChoice.kind === "failed"
        ? "Received an invalid commitment payload over your wallet's message channel."
        : null) ?? (inbox.status === "error" ? inbox.error : null);
    // The order on screen, when the chain read shows its commit: it is not
    // offered for counter-signature or submission.
    const parsedOnChain = !!parsed && standingOf(parsed) === "committed";

    const handleCounterSign = async () => {
        if (!parsed) return;
        try {
            // acceptOrder counter-signs AND broadcasts (bond already approved
            // above). A chosen funding token adds the seller's witness-signed
            // on-ramp leg — swapped into the process denomination in the same
            // atomic swapAndCommit.
            await acceptOrder(parsed, sellerFundingToken
                ? {
                    inputToken: sellerFundingToken,
                    ...(sellerMargin.bps !== null ? { slippageBps: sellerMargin.bps } : {}),
                    ...(swapFunding.allowance !== undefined ? { approvedInput: swapFunding.allowance } : {}),
                }
                : undefined, { relay: signRelay, ownPresentations });
        } catch {
            // Error state handled by the order commitment flow.
        }
    };

    const handleCounterSignReturn = async () => {
        if (!parsed || !answerCanGo) return;
        try {
            // A race draft: counter-sign and relay BACK to the buyer — no
            // broadcast (the buyer's signature does not exist yet). The
            // countersignature is this wallet's availability answer, binding
            // only if the buyer commits it before the struct deadline.
            // The presentations this wallet attached ride the answer, in place
            // of any the payload carried for the same clause and stage.
            const returned = await counterSignAndReturn(withPresentations(parsed, ownPresentations), ownPresentations);
            setParsed(returned);
        } catch {
            // Error state handled by the order commitment flow.
        }
    };

    // The RFQ leg: this wallet names its price under the buyer's ceiling.
    const [quotePrice, setQuotePrice] = useState("");
    const handleQuoteReturn = async () => {
        if (!parsed || !answerCanGo || !quotePrice.trim() || tokenDecimals === undefined) return;
        try {
            const returned = await quoteAndReturn(parsed, parseToken(quotePrice.trim(), tokenDecimals));
            setParsed(returned);
        } catch {
            // Error state handled by the order commitment flow.
        }
    };

    // A public form (a private clause withheld): answer unsigned that this
    // wallet is available, at the drafted price or, on a quote request, at
    // its own figure. Then listen again, skipping this public form, for the
    // whole draft a winner receives.
    const handleAnswerReturn = async () => {
        if (!parsed || !answerCanGo) return;
        let quoted: bigint | undefined;
        if (parsed.quoteRequest) {
            if (!quotePrice.trim() || tokenDecimals === undefined) return;
            quoted = parseToken(quotePrice.trim(), tokenDecimals);
        }
        try {
            await answerAndReturn(parsed, quoted);
        } catch {
            // Error state handled by the order commitment flow.
            return;
        }
        const answeredKey = receivedOrderKey(commitmentOrderHash(parsed.commitment, chainId), parsed);
        setAnsweredKeys((keys) => new Set(keys).add(answeredKey));
        const fromLink = rawInput.trim() === (searchParams.get("payload") ?? "").trim() && !loadedFromChannel;
        setAnswered((a) => ({ count: a.count + 1, linkAnswered: a.linkAnswered || fromLink }));
        setRawInput("");
        setParsed(null);
        setQuotePrice("");
        setLoadedFromChannel(false);
        setOthersWaiting(0);
        reset();
    };

    const handleReset = () => {
        setRawInput("");
        setParsed(null);
        setParseError(null);
        setLoadedFromChannel(false);
        setOthersWaiting(0);
        setReceivedKeys(new Set());
        reset();
    };

    const commitment = parsed?.commitment;
    // The pure half of this surface — signature-absence semantics (draft /
    // RFQ), seat discrimination, and the seat's 2× bond — lives in
    // lib/checkout/signState; this page keeps only the React-bound rest.
    const {
        isRoot, hasBuyerSig, hasSellerSig, isDraft, quoteTerms, isQuoteRequest, isPublicForm,
        isBuyer, isSeller, needsMySignature: signatureOwed, myBondLabel, myBondAmount, awaitsOwnSellerSignature,
    } = useMemo(() => deriveSignState(parsed, address), [parsed, address]);
    // Where an answer to a draft or a quote request goes, read before the
    // seller signs it. Only a sealed destination lets the answer go.
    const answersBuyer = !!parsed && (isDraft || isQuoteRequest);
    const [answerDest, setAnswerDest] = useState<AnswerDestination | "pending">("pending");
    const [answerReadRound, setAnswerReadRound] = useState(0);
    const answerInputsChanged = useDepsChanged([parsed, chainId, answerReadRound]);
    if (answerInputsChanged) setAnswerDest("pending");
    useEffect(() => {
        if (!parsed || !answersBuyer) return;
        let canceled = false;
        void answerDestination({
            orderId: commitmentOrderHash(parsed.commitment, chainId),
            counterparty: parsed.commitment.buyer,
            readKey: sealingKeyReaderFor(publicClient, chainId),
            chainId,
        }).then((d) => { if (!canceled) setAnswerDest(d); }, () => { if (!canceled) setAnswerDest("failed"); });
        return () => { canceled = true; };
        // publicClient is read once per round.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [parsed, answersBuyer, chainId, answerReadRound]);
    const answerCanGo = answerDest === "reply-key" || answerDest === "profile-key";

    // The signature this page can add. One wallet on both sides of a
    // buyer-signed order owes the seller's, which this frontend cannot add
    // (`awaitsOwnSellerSignature`): the page says so in one line and offers
    // no authorization and no counter-sign that would end in a refusal.
    const needsMySignature = signatureOwed && !awaitsOwnSellerSignature && !parsedOnChain;
    // Sub-orders only — the hook itself returns null for roots/zero ids.
    const processCapacity = useProcessResolveCapacity(commitment?.processId);

    // The path the order was signed for, read from the signature already on
    // it: this wallet signs for the same path, approves its bond to that
    // path's contract, and on the batch path sends the order to a relay that
    // passed the check against the chain.
    const pathRead = usePayloadPath(parsed);
    // A draft carries no signature, so nothing names its path: it is drafted
    // and validated on the direct path. Any other payload's path is the read.
    const orderPath: ResolutionUniverse | null = parsed && !parsed.buyerSig && !parsed.sellerSig
        ? "direct"
        : pathRead.status === "present" ? pathRead.value : null;
    const relayParties = useMemo(
        () => (commitment ? [commitment.buyer, commitment.seller] as `0x${string}`[] : []),
        [commitment],
    );
    const signRelays = useCheckedRelay(relayParties, orderPath === "batch");
    const signRelay = signRelays.read.status === "present" ? signRelays.read.value.relay : null;
    // No act is offered while the path is read, or on the batch path while
    // the relays are checked or none is in use.
    const pathReady = orderPath === "direct" || (orderPath === "batch" && signRelay !== null);

    // Token and bond amount for approval flow
    const approvalCurrency = commitment?.token as `0x${string}` | undefined;
    const { decimals: tokenDecimals } = useTokenDecimals(approvalCurrency);
    const { data: currencySymbol } = useTokenSymbol(approvalCurrency ?? "");

    // SELLER-side swap funding — the on-ramp into the process denomination
    // (the buyer picked it; the seller can't have known in advance). The
    // candidate set is the seller's OWN accepted array (their social layer),
    // minus the denomination itself; available only where the swap
    // composition is configured. The witness-signed leg is built at accept.
    const { read: registration } = useMemberProfile(isSeller ? address : undefined);
    const ownMetadataURI = registration.status === "present" && registration.value.registered
        ? registration.value.metadataURI
        : null;
    const [ownProfile, setOwnProfile] = useState<MemberProfileMetadata | null>(null);
    const ownMetadataChanged = useDepsChanged([ownMetadataURI]);
    if (ownMetadataChanged) setOwnProfile(null);
    useEffect(() => {
        let canceled = false;
        if (!ownMetadataURI) return;
        fetchMemberProfile(ownMetadataURI)
            .then((parsed_) => { if (!canceled && parsed_) setOwnProfile(parsed_); })
            .catch(() => { /* absence — the funding panel simply doesn't render */ });
        return () => { canceled = true; };
    }, [ownMetadataURI]);
    const swapFunding = useSwapFunding({
        party: isSeller ? address : undefined,
        currency: approvalCurrency,
        acceptedTokens: ownProfile?.acceptedTokens,
    });
    const { candidates: sellerFundingCandidates, fundingToken: sellerFundingToken, setFundingToken: setSellerFundingToken } = swapFunding;
    // Progressive disclosure: the on-ramp is a TREASURY choice (which balance
    // gets locked — the denomination arrived chosen by the buyer or the pin),
    // collapsed on the common path so visibility never reads as expectation.
    // A seller SHORT of the denomination has no other way through accept, so
    // insufficiency auto-opens it.
    const [fundingOpen, setFundingOpen] = useState(false);
    const { read: myDenominationBalance } = useTokenBalance(approvalCurrency, isSeller ? address : undefined);
    // Where the chosen funding token stands with Permit2 — the one derived
    // state the funding panel shows and the counter-sign button obeys. A
    // counter-sign with a funding leg broadcasts swapAndCommit, which pulls
    // the token through Permit2 and reverts on an allowance that is short.
    // The slippage margin the seller sets in the chooser, before the quote
    // its accept signature binds.
    const sellerMargin = useFundingMargin({
        party: isSeller ? address : undefined,
        currency: approvalCurrency,
        fundingToken: sellerFundingToken,
        fundingSymbol: sellerFundingCandidates.find((t) => hexEqual(t.address, sellerFundingToken))?.symbol ?? "",
    }).marginFor(myBondAmount);
    const marginHeld = !!sellerFundingToken && marginBlocksTheAct(sellerMargin);
    // Against the swap's maximum input in the funding token's units, not the bond's.
    const sellerFunding = swapFunding.authorizationFor(sellerMargin.maxInput);
    // A seller short of the denomination has no other way through accept —
    // insufficiency auto-opens the collapsed on-ramp.
    const sellerShortOfDenomination = isSeller
        && myDenominationBalance.status === "present"
        && myDenominationBalance.value < myBondAmount;
    // What the seller lacks of its bond, in the process's token: derived from
    // the balance read and the seller's bond; null while the balance read
    // failed or is in flight, or decimals() has not answered.
    const sellerShortfall = sellerShortOfDenomination && myDenominationBalance.status === "present" && tokenDecimals !== undefined
        ? { amount: myBondAmount - myDenominationBalance.value, decimals: tokenDecimals }
        : null;
    const fundingNeedChanged = useDepsChanged([sellerShortOfDenomination, sellerFundingCandidates.length]);
    if (fundingNeedChanged && sellerShortOfDenomination && sellerFundingCandidates.length > 0) setFundingOpen(true);

    // Off-chain validation over what was pasted/relayed: does the inline agreement merkle
    // to the signed checkoutHash and conform to its clause specs? Computed at
    // review time so the party isn't reading terms that aren't the ones signed;
    // the sign/commit gates re-assert this at the exit. The review reads what
    // the action's gate reads (`readSigningInputs`): the agreement's clause
    // specs through the registry, then the design it names. The check waits
    // for both, and runs again once they have landed, so a spec that loads is
    // never reported as unloaded.
    const [designRead, setDesignRead] = useState<{ agreement: unknown; design: HydratedProcessDesign | null; followed: FollowedOrderRead[] } | null>(null);
    useEffect(() => {
        const agreement = parsed?.agreement;
        if (!parsed || !agreement) return;
        let live = true;
        void Promise.all([
            readSigningInputs(agreement, chainId),
            readFollowedOrders(parsed, chainId, address ? { address, chainId } : null),
        ]).then(([design, followed]) => {
            if (live) setDesignRead({ agreement, design, followed });
        });
        return () => { live = false; };
    }, [parsed, chainId, address]);
    const agreementCheck = useMemo(() => {
        if (!parsed?.agreement || !commitment) return null;
        if (designRead?.agreement !== parsed.agreement) return null;
        // A design the agreement names that could not be read is the
        // validator's own refusal (its verdict names the unread assembly), and
        // the review shows it before any signature: the gate refuses what it
        // cannot read, and the party reads why rather than no verdict at all.
        // A public form is checked for what a candidate can read of it
        // (`validatePublicFormAgreement`): it is answered, never signed.
        const check = (isPublicForm ? validatePublicFormAgreement : validateCommitmentAgreement)(
            parsed.agreement, commitment.checkoutHash, specSource(), commitment, designRead.design,
        );
        // The design read resolved empty: the review says which design was
        // not read, apart from the other issues. With no design in hand, the
        // validator's one `(provenance) processDesignHash` issue is that unread
        // assembly (`designIssues`), so it is the heading and not an item; a
        // malformed provenance raises no such issue and is not called unread.
        const unreadIssue = designRead.design === null
            ? check.issues.find((issue) => issue.clause === "(provenance)" && issue.path === "processDesignHash")
            : undefined;
        const unreadDesign = unreadIssue ? parsed.agreement.provenance?.processDesignHash ?? null : null;
        // A seller accepting a signed order checks the orders it follows
        // against the design, as its accept does (`followedOrderIssues`); a
        // draft is countersigned before those orders commit, so it is not.
        const followedIssues = isSeller && parsed.buyerSig
            ? followedOrderIssues(parsed.agreement, commitment, designRead.design, designRead.followed)
            : [];
        const issues = [...check.issues.filter((issue) => issue !== unreadIssue), ...followedIssues];
        // The validator compares the merkle root only when no other issue
        // stands, so only a `(merkle)` issue says the terms do not match the
        // signed checkoutHash.
        const mismatch = issues.some((issue) => issue.clause === "(merkle)");
        return { ok: check.ok && followedIssues.length === 0, unreadDesign, issues, mismatch };
    }, [parsed, commitment, designRead, isSeller, isPublicForm]);

    // The seller's own binding of the process design the order names, read
    // from its profile as its accept reads it (`readSellerBinding`): on the
    // path the buyer signed for, and with no path for a draft, which its
    // counter-sign checks the same way. It needs no signature, so it is read
    // before the bond's approval is offered: a seller the gate refuses is
    // never asked to approve.
    const bindingPath: ResolutionUniverse | undefined = parsed?.buyerSig ? orderPath ?? undefined : undefined;
    const bindingReadable = !!parsed && !!commitment && isSeller && (!parsed.buyerSig || orderPath !== null);
    const [bindingRead, setBindingRead] = useState<{ parsed: CommitmentPayload; path: ResolutionUniverse | undefined; result: Awaited<ReturnType<typeof readSellerBinding>> } | null>(null);
    useEffect(() => {
        if (!bindingReadable || !parsed || !commitment) return;
        let live = true;
        void readSellerBinding(parsed.agreement, commitment.seller as `0x${string}`, chainId, bindingPath).then((result) => {
            if (live) setBindingRead({ parsed, path: bindingPath, result });
        });
        return () => { live = false; };
    }, [bindingReadable, parsed, commitment, chainId, bindingPath]);
    const sellerBinding = bindingRead && bindingRead.parsed === parsed && bindingRead.path === bindingPath ? bindingRead.result : null;
    // What the approval waits on: the terms check, and for a seller its binding.
    // A credential presentation the agreement asks for: checked once the terms
    // check has read the specs, for the contract the order is signed for. The
    // connected wallet checks what the other party presents; one wallet on
    // both sides checks nothing against itself.
    const termsRead = !!parsed?.agreement && designRead?.agreement === parsed.agreement;
    const signedContract = orderPath ? namedPathContract(orderPath) : undefined;
    const presentedBy = isSeller && !isBuyer ? "buyer" as const : isBuyer && !isSeller ? "seller" as const : null;
    // This wallet's own side, whose requests it presents with its answer.
    const ownRole = presentedBy === "buyer" ? "seller" as const : presentedBy === "seller" ? "buyer" as const : null;
    const presentsOwn = !!parsed && !!ownRole && presentationRequestsHeldBy(parsed, ownRole).length > 0;
    const approvalOffered = !isPublicForm && agreementCheck?.ok === true && (!isSeller || sellerBinding?.ok === true);
    // A public form asks no approval and no signature: the answer is offered
    // once what can be read of it passes and the seller binds its design.
    const publicAnswerOffered = isPublicForm && isSeller && agreementCheck?.ok === true && sellerBinding?.ok === true;

    // The seller's own listed prices beside the amounts it is asked to sign,
    // when the denomination is not the token its catalog is priced in: the
    // catalog read from IPFS (the same discovery read checkout prices from),
    // each signed line item matched to its listed item by id. The seller
    // signs the amount or declines; nothing here changes it.
    const { read: catalogsRead } = useRegisteredCatalogs();
    const sellerCatalog = isSeller && commitment && catalogsRead.status === "present"
        ? catalogsRead.value.find((c) => hexEqual(c.address, commitment.seller)) ?? null
        : null;
    const listedToken = sellerCatalog?.defaultTokenAddress as `0x${string}` | undefined;
    const listedInAnotherToken = !!listedToken && !!approvalCurrency && !hexEqual(listedToken, approvalCurrency);
    const { data: listedSymbol } = useTokenSymbol(listedInAnotherToken ? listedToken : "");
    const listedBeside = listedInAnotherToken && sellerCatalog
        ? pricedLineItems(parsed?.agreement ?? null).lines.map((line) => ({
            ...line,
            listedPrice: sellerCatalog.items.find((it) => it.id === line.itemId)?.price,
        }))
        : [];

    return (
        <div className="max-w-lg mx-auto px-4 py-12 space-y-6">
            <h1 className="text-2xl font-bold text-ink-primary">Counter-Sign Commitment</h1>
            <p className="text-sm text-ink-body">
                This page listens for incoming commitment payloads on your wallet&apos;s message channel while your wallet is connected.
                You can still paste a payload manually or open a share link that preloads it.
            </p>

            {listening && (
                <Card className="p-4 space-y-2">
                    <h2 className="text-sm font-semibold text-ink-primary">Coordination channel</h2>
                    {!channelError && inbox.status === "listening" && (
                        <p className="text-xs text-info-fg" data-testid="commitment-channel-status">
                            Listening for incoming commitment payloads on your wallet&apos;s message channel…
                        </p>
                    )}
                    {!channelError && receivedChoice.kind === "waiting" && (
                        <p className="text-xs text-ink-muted" data-testid="sign-received-reading">
                            Reading the orders received and which of them the chain already holds…
                        </p>
                    )}
                    {channelError && (
                        <p className="text-xs text-warning-fg" data-testid="commitment-channel-status">
                            {channelError}
                        </p>
                    )}
                    {UNOPENED_REASONS.map((reason) => {
                        const count = inbox.unopenedSealed.filter((u) => u.reason === reason).length;
                        return count > 0 ? (
                            <p key={reason} className="text-xs text-warning-fg" data-testid="sign-sealed-unopened" data-reason={reason}>
                                {unopenedSealedLine(reason, count)}
                            </p>
                        ) : null;
                    })}
                    <p className="text-xs text-ink-muted">
                        Manual paste remains available below as a fallback.
                    </p>
                </Card>
            )}

            {answered.count > 0 && !parsed && (
                <p className="text-xs text-success-fg" data-testid="sign-answered" data-count={answered.count}>
                    {answered.count === 1 ? "Your answer went" : `${answered.count} answers went`} to the buyer, sealed.
                    If the buyer picks you, the whole order arrives here for your counter-signature. This page keeps listening.
                </p>
            )}

            {/* Step 1: Paste payload */}
            {!parsed && (
                <Card className="p-4 space-y-3">
                    <label className="block text-sm font-medium text-ink-body">
                        Commitment Payload
                    </label>
                    <Textarea
                        data-testid="input-commitment-payload"
                        className="rounded-lg font-mono resize-none"
                        rows={6}
                        placeholder='Paste the order here…'
                        value={rawInput}
                        onChange={(e) => setRawInput(e.target.value)}
                    />
                    {shownParseError && (
                        <p className="text-error-fg text-xs" data-testid="parse-error">{shownParseError}</p>
                    )}
                    <Button
                        onClick={handleParse}
                        disabled={!rawInput.trim()}
                        data-testid="btn-parse-payload"
                        className="w-full"
                    >
                        Review Commitment
                    </Button>
                </Card>
            )}

            {/* The seller's acts on this order, the one the flow is in
                marked: derived from the flow's state on the live path (a
                buyer-signed order, or an offer), stored nowhere. */}
            {parsed && isSeller && (() => {
                const strip = sellerSignStrip(step, { offer: isDraft || isQuoteRequest, approved: approvalDone });
                return <StepIndicator steps={strip.steps} currentStepId={strip.current} label="Order progress" testId="sign-step-strip" />;
            })()}

            {/* Step 2: Review & counter-sign */}
            {parsed && commitment && step !== "done" && step !== "awaiting-buyer" && (
                <Card className="p-4 space-y-4">
                    <h2 className="text-sm font-semibold text-ink-primary">
                        {isRoot ? "Order Commitment" : "Sub-Order Commitment"}
                    </h2>

                    {agreementCheck && !agreementCheck.ok && (
                        <div className="rounded border border-error/30 bg-error/10 px-3 py-2 text-xs text-error-fg" data-testid="sign-agreement-invalid">
                            {agreementCheck.unreadDesign !== null && (
                                <p className="font-semibold mb-1 break-all" data-testid="sign-agreement-unread">
                                    The process design this agreement names, {agreementCheck.unreadDesign}, was not read, so its designer values cannot be checked — do not proceed.
                                </p>
                            )}
                            {agreementCheck.issues.length > 0 && (
                                <>
                                    <p className="font-semibold mb-1" data-testid="sign-agreement-refused">
                                        {agreementCheck.mismatch
                                            ? "These terms do NOT match the signed checkoutHash — do not proceed."
                                            : "These terms are refused — do not proceed."}
                                    </p>
                                    <ul className="list-disc pl-4 space-y-0.5">
                                        {agreementCheck.issues.map((issue, i) => (
                                            <li key={i} className="break-all">
                                                {issue.clause} {issue.path}: {issue.message}
                                            </li>
                                        ))}
                                    </ul>
                                </>
                            )}
                        </div>
                    )}
                    {agreementCheck?.ok && (
                        <p className="text-xs text-success-fg" data-testid="sign-agreement-verified">
                            ✓ Terms verified — the agreement below recomputes to the signed hash.
                        </p>
                    )}

                    <AgreementReview commitment={commitment} agreement={parsed.agreement ?? null} />

                    {/* The other party's credential presentations, checked
                        before this wallet signs. The outcome gates nothing. */}
                    {termsRead && presentedBy && (
                        <PresentationCheck payload={parsed} contract={signedContract} holder={presentedBy} testId="sign-presentations" />
                    )}
                    {/* This wallet's own presentations, attached to the answer
                        it returns to a draft, or kept for its attestation when
                        it signs and submits the order itself: the struct is
                        fixed, so the challenge is too. */}
                    {termsRead && presentsOwn && ownRole && !isQuoteRequest && !isPublicForm && needsMySignature && signedContract && (
                        <PresentationAttachPanel
                            payload={parsed}
                            chainId={chainId}
                            contract={signedContract}
                            role={ownRole}
                            onAttachments={setOwnPresentations}
                            testId="sign-own-presentations"
                        />
                    )}

                    {listedInAnotherToken && (
                        <div className="text-xs space-y-1.5 text-ink-body border-t border-default pt-3" data-testid="sign-listed-prices">
                            {listedSymbol && currencySymbol && (
                                <p className="text-ink-muted">
                                    Your catalog lists in {listedSymbol}; the buyer pays in{" "}
                                    {currencySymbol} and asks you to sign these amounts. Sign them or decline.
                                </p>
                            )}
                            {listedBeside.map((line, i) => (
                                <div key={i} className="flex justify-between gap-2" data-testid={`sign-listed-price-${line.itemId ?? i}`}>
                                    <span>{line.name} × {line.quantity}</span>
                                    <span className="tabular-nums">
                                        {line.listedPrice !== undefined && (
                                            <>
                                                listed{" "}
                                                <span data-testid={`sign-listed-price-listed-${line.itemId ?? i}`}>{line.listedPrice}</span>{" "}
                                                {listedSymbol ?? ""} ·{" "}
                                            </>
                                        )}
                                        signed{" "}
                                        <span data-testid={`sign-listed-price-signed-${line.itemId ?? i}`}>
                                            {/^\d+$/.test(line.unitPrice) ? tokenFigure(BigInt(line.unitPrice), tokenDecimals) : line.unitPrice}
                                        </span>{" "}
                                        {currencySymbol ?? ""} each
                                    </span>
                                </div>
                            ))}
                            <div className="flex justify-between font-medium">
                                <span>Payment you sign</span>
                                <span className="tabular-nums" data-testid="sign-listed-prices-payment">
                                    {tokenFigure(commitment.payment, tokenDecimals)} {currencySymbol ?? ""}
                                </span>
                            </div>
                        </div>
                    )}

                    {/* This party's position — context the agreement itself doesn't carry */}
                    <div className="text-xs space-y-1.5 text-ink-body border-t border-default pt-3">
                        <div className="flex justify-between gap-2">
                            <span>Token</span>
                            <span className="font-mono break-all text-right" data-testid="sign-token">{commitment.token}</span>
                        </div>
                        <div className="flex justify-between">
                            <span>Payment</span>
                            <span data-testid="sign-payment">
                                {tokenFigure(commitment.payment, tokenDecimals)} {currencySymbol ?? ""}
                            </span>
                        </div>
                        <div className="flex justify-between">
                            <span>{myBondLabel}</span>
                            <span data-testid="sign-my-bond">
                                {tokenFigure(myBondAmount, tokenDecimals)} {currencySymbol ?? ""}
                            </span>
                        </div>
                        {!isRoot && (
                            <div className="flex justify-between">
                                <span>Process</span>
                                <span className="font-mono">
                                    {truncateHex(commitment.processId, { head: 10, tail: 0 })}
                                </span>
                            </div>
                        )}
                        {/* Resolve-ceiling position — the countersigner sees how
                            close the process is to the chain's atomic-resolve cap
                            BEFORE bonding into it (commitment.runningTotal
                            shows value; this shows depth). Absence = no read. */}
                        {!isRoot && processCapacity && (
                            <div className="flex justify-between" data-testid="sign-process-capacity">
                                <span>Process orders</span>
                                <span className={processCapacity.remaining <= Math.max(1, Math.floor(processCapacity.cap / 20))
                                    ? "text-warning-fg font-semibold"
                                    : undefined}>
                                    {processCapacity.activeOrderCount} / {processCapacity.cap} resolvable
                                </span>
                            </div>
                        )}
                    </div>

                    {/* The path the commitment is signed for, before any
                        counter-signature: read from the domain its signature
                        recovers under. A read in flight is a loading line. */}
                    {orderPath !== null ? (
                        <p className="text-xs text-ink-body" data-testid="sign-path">
                            {orderPath === "batch"
                                ? `Signed for the batch path: the batch verifier at ${namedPathContract("batch") ?? ""}. Your signature is made for the same contract, and your bond is approved to it.`
                                : `Signed for the direct path: FigaroCore at ${namedPathContract("direct") ?? ""}. Your signature is made for the same contract, and your bond is approved to it.`}
                        </p>
                    ) : pathRead.status === "pending" ? (
                        <p className="text-xs text-ink-muted" data-testid="sign-path-reading">Reading the path this commitment is signed for…</p>
                    ) : null}
                    {orderPath === "batch" && (
                        <RelayPanel
                            read={signRelays.read}
                            setting={signRelays.setting}
                            onSetting={signRelays.setSetting}
                            onChoose={signRelays.choose}
                            receipt={relayReceipt}
                            testIdPrefix="sign"
                        />
                    )}

                    {/* What the token's own contract can do to the bond,
                        before this party's signature (the seller's accept or
                        counter-sign, or the buyer's signature): read-only,
                        probed with this party's own bond. It blocks nothing. */}
                    <TokenContractPanel
                        token={approvalCurrency}
                        holder={isBuyer || isSeller ? address : undefined}
                        amount={isBuyer || isSeller ? myBondAmount : undefined}
                        path={orderPath}
                        testId="sign-token-contract"
                    />

                    {/* Signature status */}
                    <div className="flex gap-2 text-xs">
                        <span className={`px-2 py-0.5 rounded ${hasBuyerSig ? "bg-success/20 text-success-fg" : "bg-warning/20 text-warning-fg"}`}>
                            Buyer: {hasBuyerSig ? "Signed" : "Pending"}
                        </span>
                        <span className={`px-2 py-0.5 rounded ${hasSellerSig ? "bg-success/20 text-success-fg" : "bg-warning/20 text-warning-fg"}`}>
                            Seller: {hasSellerSig ? "Signed" : "Pending"}
                        </span>
                    </div>

                    {loadedFromChannel && (
                        <p className="text-xs text-success-fg rounded bg-success/10 border border-success/30 px-2 py-1">
                            Received over your wallet&apos;s message channel.
                        </p>
                    )}
                    {loadedFromChannel && othersWaiting > 0 && (
                        <p className="text-xs text-ink-body" data-testid="sign-others-waiting" data-count={othersWaiting}>
                            {othersWaiting === 1 ? "One more received order waits" : `${othersWaiting} more received orders wait`}{" "}
                            beside this one, the newest. Your{" "}
                            <a href="/orders" className="text-ink-heading underline hover:text-ink-body">Orders</a>{" "}
                            page lists each order that awaits your signature.
                        </p>
                    )}
                    {parsedOnChain && (
                        <p className="text-xs text-warning-fg" data-testid="sign-order-committed">
                            This order is already committed on the chain, so there is nothing to sign or submit.
                        </p>
                    )}

                    {/* Warning if connected wallet is not a party */}
                    {address && !isBuyer && !isSeller && (
                        <p className="text-warning-fg text-xs bg-warning/10 border border-warning/30 rounded p-2">
                            Your connected wallet ({truncateHex(address)}) is neither the buyer nor the seller in this commitment.
                        </p>
                    )}

                    {awaitsOwnSellerSignature && <OneWalletBothSidesNote testId="sign-one-wallet-both-sides" />}

                    {/* Payment authorization before counter-signing */}
                    {needsMySignature && sellerBinding && !sellerBinding.ok && (
                        <p className="rounded border border-error/30 bg-error/10 px-3 py-2 text-xs text-error-fg break-all" data-testid="sign-binding-refused">
                            {sellerBinding.reason}
                        </p>
                    )}
                    {needsMySignature && !approvalDone && approvalOffered && approvalCurrency && orderPath && namedPathContract(orderPath) && (
                        <div className="space-y-2">
                            <h3 className="text-xs font-semibold text-ink-body">Payment Authorization</h3>
                            <p className="text-xs text-ink-muted">
                                {sellerShortOfDenomination && sellerFundingCandidates.length > 0 && !sellerFundingToken
                                    ? "Your balance is short of the bond. Pick a funding token below: the swap supplies the bond when you submit, and the authorization here is what the Core pulls it with."
                                    : "Authorize the deposit for this order before signing."}
                            </p>
                            {/* A chosen funding leg supplies the bond at commit, so the
                                balance is no gate for the authorization (the buyer's
                                checkout reads the same rule). */}
                            <TokenApprovalFlow
                                tokenAddress={approvalCurrency}
                                requiredAmount={myBondAmount}
                                onApprovalComplete={() => setApprovalDone(true)}
                                fundedAtCommit={sellerFundingToken !== null}
                                spender={namedPathContract(orderPath)!}
                            />
                        </div>
                    )}

                    {/* The seller's funding leg: fund the 2× bond from another of the
                        seller's own accepted tokens — the coordinator swaps it
                        into the process denomination in the same atomic
                        swapAndCommit. Optional and collapsed by default (the
                        treasury choice); auto-opened when the seller is short
                        of the denomination. Absent when unconfigured. */}
                    {needsMySignature && isSeller && !isPublicForm && sellerFundingCandidates.length > 0 && (
                        <div className="space-y-2">
                            <Button
                                type="button"
                                variant="link"
                                size="sm"
                                onClick={() => {
                                    // Collapsing withdraws the choice — a closed
                                    // panel never engages a leg silently.
                                    if (fundingOpen) setSellerFundingToken(null);
                                    setFundingOpen(!fundingOpen);
                                }}
                                className="px-0 text-xs text-ink-muted underline hover:text-ink-body"
                                data-testid="seller-funding-toggle"
                            >
                                {fundingOpen ? "Bond from the order's token instead" : "Fund bond from another token"}
                            </Button>
                            {fundingOpen && (
                                <SwapFundingPanel
                                    candidates={sellerFundingCandidates}
                                    party={address as `0x${string}`}
                                    currencySymbol={currencySymbol ?? ""}
                                    fundingToken={sellerFundingToken}
                                    onSelect={setSellerFundingToken}
                                    authorization={sellerFunding}
                                    onAuthorize={() => swapFunding.authorize(sellerMargin.maxInput)}
                                    authorizeCall={swapFunding.authorizeCall(sellerMargin.maxInput)}
                                    margin={sellerMargin}
                                    shortfall={sellerShortfall}
                                />
                            )}
                            {fundingOpen && swapFunding.authorizeFailed && (
                                <p className="text-error-fg text-xs" data-testid="funding-authorize-error">
                                    The funding token was not authorized: the wallet refused it or the transaction reverted.
                                </p>
                            )}
                        </div>
                    )}

                    {/* A public form: a private clause is withheld, so this
                        wallet answers unsigned that it is available, at the
                        drafted price or at its own figure on a quote request.
                        Nothing is signed and no bond is approved; if the
                        buyer picks this answer, the whole order arrives here
                        and is counter-signed through the full gate. */}
                    {needsMySignature && publicAnswerOffered && pathReady && commitment && (
                        <div className="space-y-2" data-testid="sign-public-form">
                            <p className="text-xs text-ink-body">
                                The buyer holds back the private terms of this order until it picks a seller.
                                Answer that you are available. Nothing is signed now; if the buyer picks you,
                                the whole order arrives on this page for your counter-signature.
                            </p>
                            <AnswerDestinationNotice
                                destination={answerDest}
                                buyerName={truncateHex(commitment.buyer)}
                                onRetry={() => setAnswerReadRound((n) => n + 1)}
                            />
                            {isQuoteRequest && (
                                <>
                                    <p className="text-xs text-ink-body">
                                        The buyer asks for your price, at most{" "}
                                        <span className="font-semibold" data-testid="quote-ceiling">
                                            {tokenFigure(commitment.payment, tokenDecimals)} {currencySymbol}
                                        </span>.
                                    </p>
                                    <Input
                                        type="text"
                                        inputMode="decimal"
                                        value={quotePrice}
                                        onChange={(e) => setQuotePrice(e.target.value)}
                                        placeholder="Your price"
                                        className="rounded focus-visible:border-transparent"
                                        data-testid="quote-price-input"
                                    />
                                </>
                            )}
                            <Button
                                onClick={handleAnswerReturn}
                                disabled={step === "sharing" || !address || !answerCanGo
                                    || (isQuoteRequest && (!quotePrice.trim() || tokenDecimals === undefined))}
                                data-testid="btn-answer-return"
                                className="w-full"
                            >
                                {step === "sharing" ? "Answering…" : isQuoteRequest ? "Quote & Answer" : "Answer: Available"}
                            </Button>
                        </div>
                    )}

                    {/* Counter-sign button — a draft (no signatures) returns to
                        the buyer; a QUOTE REQUEST names a price first; a
                        buyer-signed order counter-signs & submits. */}
                    {needsMySignature && approvalDone && pathReady && (isQuoteRequest || isDraft) && commitment && (
                        <AnswerDestinationNotice
                            destination={answerDest}
                            buyerName={truncateHex(commitment.buyer)}
                            onRetry={() => setAnswerReadRound((n) => n + 1)}
                        />
                    )}
                    {needsMySignature && approvalDone && pathReady && (isQuoteRequest ? (
                        <div className="space-y-2">
                            <p className="text-xs text-ink-body">
                                The buyer asks for your price — at most{" "}
                                <span className="font-semibold" data-testid="quote-ceiling">
                                    {tokenFigure(commitment!.payment, tokenDecimals)} {currencySymbol}
                                </span>. Your counter-signature binds you at YOUR figure
                                if the buyer commits it before the deadline.
                            </p>
                            <Input
                                type="text"
                                inputMode="decimal"
                                value={quotePrice}
                                onChange={(e) => setQuotePrice(e.target.value)}
                                placeholder="Your price"
                                className="rounded focus-visible:border-transparent"
                                data-testid="quote-price-input"
                            />
                            <Button
                                onClick={handleQuoteReturn}
                                disabled={step === "signing" || step === "sharing" || !address || !answerCanGo || !quotePrice.trim() || tokenDecimals === undefined}
                                data-testid="btn-quote-return"
                                className="w-full"
                            >
                                {step === "signing" ? "Signing…" : step === "sharing" ? "Returning…" : "Quote & Return"}
                            </Button>
                        </div>
                    ) : isDraft ? (
                        <Button
                            onClick={handleCounterSignReturn}
                            disabled={step === "signing" || step === "sharing" || !address || !answerCanGo}
                            data-testid="btn-counter-sign-return"
                            className="w-full"
                        >
                            {step === "signing" ? "Signing…" : step === "sharing" ? "Returning…" : "Counter-Sign & Return"}
                        </Button>
                    ) : (
                        <Button
                            onClick={handleCounterSign}
                            disabled={step === "signing" || step === "committing" || !address || fundingBlocksTheAct(sellerFunding) || marginHeld}
                            data-testid="btn-counter-sign"
                            className="w-full"
                        >
                            {step === "signing" ? "Signing…"
                                : step === "committing" ? "Submitting…"
                                : sellerFunding === "needed" ? "Authorize the funding token first"
                                : fundingBlocksTheAct(sellerFunding) ? "Checking the funding authorization…"
                                : marginHeld ? "Fix the slippage margin first"
                                : "Counter-Sign & Submit"}
                        </Button>
                    ))}

                    {/* Already signed — show broadcast button if both sigs present */}
                    {!needsMySignature && !parsedOnChain && hasBuyerSig && hasSellerSig && (
                        <Button
                            onClick={() => commitOrder(parsed, { relay: signRelay })}
                            disabled={step === "committing" || !pathReady}
                            data-testid="btn-broadcast"
                            className="w-full"
                        >
                            {step === "committing" ? "Submitting…" : "Submit On-Chain"}
                        </Button>
                    )}
                    {/* The broadcast's gas cost, on the direct path only: on
                        the batch path the relay takes the order and whoever
                        submits the batch pays its gas. The commit pulls both
                        bonds, so its estimate fails, and nothing shows, until
                        both approvals are on the chain. */}
                    {!needsMySignature && !parsedOnChain && hasBuyerSig && hasSellerSig && orderPath === "direct" && (step === "idle" || step === "error") && (
                        <GasCostLine call={commitBroadcastCall(parsed, address)} testId="sign-broadcast-gas-cost" />
                    )}

                    {/* The counter-sign's commit exists only once this
                        wallet has signed: its gas cost shows from then,
                        while the wallet asks to send it. */}
                    <GasCostLine call={broadcastCall} testId="sign-accept-broadcast-gas-cost" />

                    {commitError && (
                        <p className="text-error-fg text-xs" data-testid="sign-error">{commitError}</p>
                    )}
                    {/* A countersigned reply to a draft or a quote request
                        reaches the buyer only over a push channel: the
                        buyer's race reads replies from the channel or an
                        agent endpoint, and takes no pasted reply. */}
                    {step === "error" && (isDraft || isQuoteRequest) && (
                        <p className="text-xs text-ink-body" data-testid="sign-offer-not-returned">
                            Nothing was returned to the buyer. A countersigned offer reaches the buyer only over a
                            push channel, so it cannot be handed over by copying.
                        </p>
                    )}

                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={handleReset}
                        className="px-0 text-xs text-ink-muted hover:bg-transparent hover:text-ink-body"
                    >
                        ← Start over
                    </Button>
                </Card>
            )}

            {/* Race draft returned — the countersignature is out, awaiting the
                buyer's selection. Nothing binds unless the buyer commits this
                struct before its deadline. */}
            {step === "awaiting-buyer" && (
                <Card className="p-6 text-center space-y-3">
                    <p className="text-sm font-semibold text-ink-primary" data-testid="sign-offer-returned">
                        Offer returned to the buyer.
                    </p>
                    <p className="text-xs text-ink-muted">
                        If the buyer commits you before the offer&apos;s deadline, the
                        commit-ready order appears on your Orders page. Until then
                        nothing binds either side, and the offer simply expires.
                    </p>
                    <Button
                        variant="link"
                        size="sm"
                        onClick={handleReset}
                        className="px-0 text-xs text-ink-heading hover:text-ink-body underline"
                    >
                        Listen for another commitment
                    </Button>
                </Card>
            )}

            {/* Step 3: Success */}
            {step === "done" && relayReceipt && (
                <Card className="p-6 text-center space-y-3">
                    <p className="text-sm text-ink-body" data-testid="sign-relay-receipt">{relayReceiptLine(relayReceipt)}</p>
                    <Button
                        variant="link"
                        size="sm"
                        onClick={handleReset}
                        className="px-0 text-xs text-ink-heading hover:text-ink-body underline"
                    >
                        Sign another commitment
                    </Button>
                </Card>
            )}
            {step === "done" && !relayReceipt && (
                <Card className="p-6 text-center space-y-3">
                    <p className="text-success-fg font-semibold">Commitment submitted on-chain.</p>
                    <p className="text-xs text-ink-muted">
                        Both parties&apos; bonds are now locked. The order is Active.
                    </p>
                    {commitHash && <TransactionExplorerLink hash={commitHash} testId="sign-commit-explorer-link" />}
                    <Button
                        variant="link"
                        size="sm"
                        onClick={handleReset}
                        className="px-0 text-xs text-ink-heading hover:text-ink-body underline"
                    >
                        Sign another commitment
                    </Button>
                </Card>
            )}

            {/* Not connected */}
            {!address && (
                <p className="text-sm text-ink-muted text-center">
                    Connect your wallet to counter-sign a commitment.
                </p>
            )}
        </div>
    );
}

export default function SignPage() {
    return (
        <Suspense
            fallback={
                <div className="max-w-lg mx-auto px-4 py-12 space-y-6">
                    <h1 className="text-2xl font-bold text-ink-primary">Counter-Sign Commitment</h1>
                    <p className="text-sm text-ink-body">Loading…</p>
                </div>
            }
        >
            <SignPageContent />
        </Suspense>
    );
}
