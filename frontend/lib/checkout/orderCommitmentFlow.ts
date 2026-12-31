"use client";

/**
 * orderCommitmentFlow.ts — the SIGN step of the order flow (+ share / commit).
 *
 * Preview and APPROVE happen first and TOGETHER, OUTSIDE this hook: the page
 * builds the preview (the SDK walk (processDesignCheckout)) and approves the bond via
 * `useTokenApproval`, wired beside the preview so the approval can never be
 * forgotten. This hook owns only the deliberate SIGN step that follows, plus
 * the share / commit it leads into:
 *
 *   buyer:  signAndShare(preview) → sign → relay to the seller
 *   seller: acceptOrder(payload)  → sign → [beforeBroadcast] → broadcast on-chain
 *   either: commitOrder(signed)   → confirm → [beforeBroadcast] → broadcast on-chain
 *
 * Every seller accept path — `acceptOrder`, `counterSignAndReturn`,
 * `quoteAndReturn`, `answerAndReturn` — first reads the seller's OWN profile (MembersRegistry →
 * metadataURI → IPFS, at accept time) and refuses an order under a
 * process design that profile does not bind, or one naming no process design
 * (`checkSellerBindsProcessDesign`).
 *
 * It owns the EIP-712 domain and the confirm gate — before every sign, and
 * before the standalone commit broadcast (`commitOrder`). It does NOT approve
 * — that is `useTokenApproval`'s job, wired beside the preview.
 *
 * Right after each confirm, and before anything is asked of the wallet (a
 * signature, the bond approval of `beforeBroadcast`, the commit), the order's
 * deadline is held against the chain's latest block once more
 * (`assertDeadlineStands`): past it, or with the chain's time unread, the act
 * stops there.
 */
import { useCallback, useState } from "react";
import {
    useAccount,
    useChainId,
    usePublicClient,
    useWalletClient,
    useSignTypedData,
} from "wagmi";
import {
    COMMITMENT_TYPES,
    buildDomain,
    checkSellerBindsProcessDesign,
    computeCheckoutHash,
    followedOrderIssues,
    hashCommitmentStruct,
    type ResolutionUniverse,
    type Agreement,
    type Commitment,
    type Hex,
    type PresentationAttachment,
    type SwapFundingLeg,
    type FollowedOrderRead,
} from "@figaro-protocol/sdk";
import { formatValidationErrors } from "@figaro-protocol/sdk/clauses";
import { CONTRACTS } from "@/lib/core/contracts";
import { REGISTRY_CONTRACTS } from "@/lib/registries/contracts";
import { cachedGetContractEvents, historyDisagreements, historyRead } from "@/lib/core/eventCache";
import { disagreementsAmong } from "@/lib/core/useHistoryDisagreements";
import { historyDisagreementSentence } from "@/lib/shared/historyDisagreementText";
import { getCoreEvents, processPath } from "@/lib/core/indexer";
import { fetchAgreement } from "@/lib/core/agreementFetch";
import type { WitnessHolder } from "@/lib/shared/holderStorage";
import { assertAgreementSignable, isNewProcessId, type HydratedProcessDesign } from "@figaro-protocol/sdk";
import { specSource } from "@/lib/shared/clauseSpecSource";
import { loadAgreementSpecs } from "@/lib/registries/agreementSpecs";
import { fetchHydratedProcessDesignByHash } from "@/lib/registries/useProcessDesignRegistry";
import { getProcessDesignRefusal, processDesignRefusedText } from "@/lib/registries/useAgreementRegistry";
import { coreCommitCall, useFigaroActions } from "@/lib/core/useFigaroActions";
import { useRuntimeServices } from "@/lib/data/runtimeServicesContext";
import { hexEqual, isValidAddress, ZERO_ADDRESS } from "@/lib/shared/evm";
import { extractErrorMessage, ZERO_PAYMENT_MESSAGE, BOTH_SIGNATURES_REQUIRED, ORDER_COMMITTED_TEXT } from "@/lib/shared/errors";
import { bondOfRole, counterpartyOf, partyRoleOf, type PartyRole } from "@/lib/core/walletProcessQueries";
import {
    requestSignConfirmation,
    requestCommitConfirmation,
    type OrderPreview,
    type SwapConfirmationDetails,
} from "@/lib/checkout/orderPreview";
import { assertDeadlineStands } from "@/lib/checkout/commitDeadline";
import { shareSignedOrder } from "@/lib/checkout/orderSignedAndShared";
import { relayCommitmentPayload } from "@/lib/data/handoff/relayChannel";
import { NoPushChannelError } from "@/lib/data/handoff/nullChannel";
import { answerDestination, NoSealingKeyError, SealingKeyReadFailedError, sealingKeyReaderFor } from "@/lib/data/handoff/sealedOrders";
import { keepSentOrder, rememberSignedUnsent } from "@/lib/checkout/signedUnsentOrders";
import { keepCommittedPrivateClauses, keepOwnPresentations } from "@/lib/core/witnessContent";
import { availabilityAnswer, buildCounterDraft, validateDraft, validatePublicDraft, type CommitmentPayload } from "@figaro-protocol/sdk/agent";
import { commitSignedOrder } from "@/lib/core/orderCommitted";
import { sealingKeyHoldOf } from "@/lib/shared/sealingKeyHoldLine";
import { committedRowCommitment, commitmentOrderHash, commitmentOrderHashes, pathContract } from "@/lib/core/signedCommitment";
import { signedContract } from "@/lib/core/relayTransport";
import { payloadContract } from "@/lib/checkout/pathChoice";
import { commitThroughRelay, type KnownRelay, type RelayReceipt } from "@/lib/core/useRelayActions";
import { carriedLegRefusal, quoteFundingLeg, signFundingLeg, type FundingQuote, type QuoteFundingLegArgs } from "@/lib/composability/swapFunding";
import { swapAndCommitCall, useSwapAndCommitActions } from "@/lib/composability/useSwapAndCommitActions";
import type { ContractCall } from "@/lib/shared/contractWrite";
import { quoteOrderFee, type OrderFeeConfirmation } from "@/lib/fee/orderFee";
import { priceBatchOrder, type BatchPayer, type PricedBatchOrder } from "@/lib/fee/batchPayment";
import { profileReaderForChain } from "@/lib/registries/profileFetcher";

/** The buyer's checkout-time choice to fund their bond by swap: which
 *  accepted token to fund from. Threaded through the sign step so EVERY
 *  payload the checkout produces (root and sub-orders alike) carries its own
 *  witness-signed leg. */
/** Why a signed sub-order was kept and not sent (`signAndShare`'s
 *  `onNotSent`): no push channel is open for this wallet, its seller publishes
 *  no sealing key, or its
 *  seller's member profile could not be read. */
export type NotSentReason = "no-push-channel" | "no-sealing-key" | "unbound-sealing-key" | "key-read-failed";

export interface BuyerFundingRequest {
    inputToken: Hex;
    /** The slippage margin the buyer set in the funding-token chooser, in
     *  basis points; absent, the venue's own. */
    slippageBps?: number;
    /** What the party has authorized Permit2 to pull of the funding token
     *  (its allowance, in that token's units). A fresh quote whose cap exceeds
     *  it is refused before the wallet opens: the price moved since the party
     *  authorized, and the commit would revert at Permit2. */
    approvedInput?: bigint;
    /** Each order's leg of one checkout, quoted before its first signature
     *  (`quoteBuyerFunding`), by the hash of the order's commitment struct.
     *  Each swap pulls its whole cap through Permit2
     *  (`WitnessSwapAndCommitCoordinator._fund`), one commit after another,
     *  so the allowance covers the caps together, and the sum was checked
     *  against `approvedInput` before anything was signed. A sign takes its
     *  order's quote from here and quotes nothing; an order missing from it
     *  is refused. */
    legs?: ReadonlyMap<Hex, FundingQuote>;
}

/** The seller's accept-time choice to fund their bond by swap: which token
 *  to on-ramp from into the process denomination. Built and witness-signed
 *  at accept, riding the same atomic `swapAndCommit`. */
export interface SellerFundingRequest {
    inputToken: Hex;
    /** The slippage margin the seller set in the funding-token chooser, in
     *  basis points; absent, the venue's own. */
    slippageBps?: number;
    /** What the party has authorized Permit2 to pull of the funding token
     *  (its allowance, in that token's units). A fresh quote whose cap exceeds
     *  it is refused before the wallet opens: the price moved since the party
     *  authorized, and the commit would revert at Permit2. */
    approvedInput?: bigint;
}

export type OrderFlowStep =
    | "idle"
    | "signing"
    | "sharing"
    | "awaiting-seller"
    /** A race candidate countersigned an unsigned draft and returned it — now
     *  awaiting the buyer's selection (the buyer signs exactly one winner). */
    | "awaiting-buyer"
    | "committing"
    | "done"
    | "error";

/** The funding legs a direct-path broadcast carries, each only when enabled;
 *  null when it carries none and goes straight to FigaroCore's `commit`. The
 *  one routing of the send (`broadcasterFor`) and of the call a page prices
 *  before the send (`commitBroadcastCall`). */
export function broadcastFundingLegs(
    payload: Pick<CommitmentPayload, "buyerFunding">,
    sellerFunding?: SwapFundingLeg,
): { buyer?: SwapFundingLeg; seller?: SwapFundingLeg } | null {
    const buyerFunding = payload.buyerFunding;
    if (!buyerFunding?.enabled && !sellerFunding?.enabled) return null;
    return {
        ...(buyerFunding?.enabled ? { buyer: buyerFunding } : {}),
        ...(sellerFunding?.enabled ? { seller: sellerFunding } : {}),
    };
}

/** The direct-path broadcast of a payload that carries both signatures, sent
 *  from `account`, with the seller's funding leg signed at accept when there
 *  is one: the committing call `commitOrder` and `acceptOrder` send there,
 *  inside the order fee's Multicall3 transaction (`sendWithOrderFee`), whose
 *  gas cost a page shows before the send. Null without both signatures, without
 *  an account, or for a funded payload where no coordinator is configured.
 *  The batch path has no such call: the relay takes the signed order, and
 *  its operator draws the order's cost (`priceBatchOrder`). */
export function commitBroadcastCall(payload: CommitmentPayload, account: Hex | undefined, sellerFunding?: SwapFundingLeg): ContractCall | null {
    if (!account || !payload.buyerSig || !payload.sellerSig) return null;
    const { commitment, buyerSig, sellerSig } = payload;
    const legs = broadcastFundingLegs(payload, sellerFunding);
    const call = legs
        ? swapAndCommitCall(commitment, buyerSig as Hex, sellerSig as Hex, legs.buyer, legs.seller)
        : coreCommitCall(commitment, buyerSig as Hex, sellerSig as Hex);
    return call ? { ...call, account } : null;
}

/** Project a funding quote to the confirm-gate's swap summary, with the
 *  signing party whose balance the modal reads (null passes through — no
 *  swap leg, no swap clause in the modal). */
function swapDetails(
    quote: { inputToken: string; token: string; maxInput: bigint; slippageBps: number } | null,
    party: string,
): SwapConfirmationDetails | null {
    if (!quote) return null;
    return { inputToken: quote.inputToken, token: quote.token, maxInput: quote.maxInput, slippageBps: quote.slippageBps, party };
}

/** The legs already signed that a payload carries to the broadcast — today
 *  the buyer's relayed leg — projected for the confirm. The broadcast takes
 *  its legs from the same payload field (`broadcasterFor`), so the confirm
 *  shows every leg the send carries. A leg carries no margin: it is no
 *  witness field. */
function carriedSwapDetails(payload: CommitmentPayload): SwapConfirmationDetails[] {
    const leg = payload.buyerFunding;
    if (!leg?.enabled) return [];
    return [{ inputToken: leg.inputToken, token: payload.commitment.token, maxInput: leg.maxInput, party: payload.commitment.buyer }];
}

/** Quote one party's swap-funded bond leg for `commitment`: the venue quote
 *  and exact route for the party's FigaroCore pull, no signature yet.
 *  The bond is the party's own (`bondOfRole`): the buyer's is 2×payment,
 *  the seller's 2×runningTotal, and on a sub-order the two differ, so a
 *  swap quoted for the other's mis-quotes FigaroCore's pull and
 *  swapAndCommit reverts at simulate. */
function quoteBondFundingLeg(
    publicClient: QuoteFundingLegArgs["publicClient"] | undefined,
    chainId: number,
    funding: BuyerFundingRequest | SellerFundingRequest,
    commitment: Commitment,
    party: PartyRole,
): Promise<FundingQuote> {
    if (!publicClient) throw new Error("No chain connection — cannot quote the funding swap.");
    return quoteFundingLeg({
        publicClient,
        chainId,
        inputToken: funding.inputToken,
        token: commitment.token as Hex,
        bondAmount: bondOfRole(party, commitment),
        deadline: commitment.commitDeadline,
        slippageBps: funding.slippageBps,
    }).then((quote) => {
        if (funding.approvedInput !== undefined && quote.maxInput > funding.approvedInput) {
            throw new Error("The swap's maximum input is above what you authorized. Authorize the funding token for the new maximum.");
        }
        return quote;
    });
}

/** The quote `quoteBuyerFunding` made for this order. An order the checkout
 *  did not quote with the others is refused: its cap was never counted
 *  against the allowance. */
function quotedLeg(legs: ReadonlyMap<Hex, FundingQuote>, commitment: Commitment): FundingQuote {
    const quote = legs.get(hashCommitmentStruct(commitment));
    if (!quote) throw new Error("This order's swap was not quoted with the checkout's other orders, so its maximum input was not counted against what you authorized.");
    return quote;
}

function assertSigningDomain(core: string | undefined, chainId: number): asserts core is `0x${string}` {
    if (!core || core === ZERO_ADDRESS || !isValidAddress(core)) {
        throw new Error(
            "Refusing to sign: FigaroCore address is missing or invalid. " +
            "Check NEXT_PUBLIC_FIGARO_CORE in your environment.",
        );
    }
    if (!chainId) {
        throw new Error("Refusing to sign: no chain detected. Connect a wallet first.");
    }
}

/** The design the agreement names in its provenance leaf, read from the
 *  chain and IPFS and verified against its process design hash and every
 *  registered agreement's hash — the input the sign gate checks the
 *  designer's values against. Null when the agreement names none, the read
 *  fails or the SDK refuses the design (`getProcessDesignRefusal`); the gate
 *  then refuses an agreement naming one (never signed or broadcast). */
async function readSigningDesign(agreement: Agreement): Promise<HydratedProcessDesign | null> {
    const provenance = agreement.provenance;
    if (!provenance) return null;
    try {
        return await fetchHydratedProcessDesignByHash(provenance.processDesignHash);
    } catch {
        return null;
    }
}

/** The members registry's events a seller's binding is read from. */
const MEMBER_PROFILE_EVENTS = ["MemberRegistered", "MemberProfileUpdated", "MemberWithdrawalRequested"] as const;

/** A refusal of the seller-binding gate, with the reason the gate could not
 *  be decided when the page's endpoint and the wallet's service disagree on
 *  the members registry's events: the profile read then fails, and the gate
 *  refuses, since the chain never checks the binding again. */
function bindingRefusal(reason: string | undefined): string | undefined {
    const split = disagreementsAmong(historyDisagreements(), MEMBER_PROFILE_EVENTS, [REGISTRY_CONTRACTS.membersRegistry]);
    return split.length === 0
        ? reason
        : `${reason ? `${reason}. ` : ""}Whether the seller has bound this process design could not be decided. ${historyDisagreementSentence(split)}`;
}

/** The seller-binding gate of an order (`checkSellerBindsProcessDesign`):
 *  the seller's own profile, read now from the members registry, binds the
 *  process design the agreement names, on `path` when one is given. A refusal
 *  carries its reason as the person reads it (`bindingRefusal`). It needs no
 *  signature, so `/sign` reads it before it offers the bond's approval, and
 *  `acceptOrder` reads it again before its signature. */
export async function readSellerBinding(
    agreement: Agreement,
    seller: Hex,
    chainId: number,
    path?: ResolutionUniverse,
): Promise<{ ok: true } | { ok: false; reason: string }> {
    const bound = await checkSellerBindsProcessDesign(agreement, seller, profileReaderForChain(chainId), path);
    return bound.ok ? { ok: true } : { ok: false, reason: `Refusing this order — ${bindingRefusal(bound.reason)}` };
}

/** The counter-signer's own read of each order the agreement's topology leaf
 *  names (`FollowedOrderRead`): the process the chain holds it in
 *  (`OrderCommitted`, from every order emitter, so both paths), and its
 *  agreement — the one the payload carries (`CommitmentPayload.followed`)
 *  or `holder`, the counter-signing wallet, witnessed (`fetchAgreement`),
 *  taken only when its merkle
 *  root equals the `checkoutHash` the chain holds. An order the chain does
 *  not hold is left out, and so is a row whose fields do not hash to its own
 *  order hash (`committedRowCommitment`); an agreement not read is null. A
 *  failed chain read reads nothing, and `followedOrderIssues` then refuses
 *  every edge. */
export async function readFollowedOrders(
    payload: Pick<CommitmentPayload, "agreement" | "followed">,
    chainId: number,
    holder: WitnessHolder | null | undefined,
): Promise<FollowedOrderRead[]> {
    const follows = payload.agreement.follows;
    if (!Array.isArray(follows) || follows.length === 0) return [];
    let committed: { orderHash: Hex; processId: Hex; checkoutHash: Hex }[];
    try {
        // The counter-signer's own act, a signature over a running total the
        // chain refuses when it is wrong: a disagreement with a second reading
        // never fails this read (`HistoryReadOptions`). Each row is kept only
        // when its own fields hash to the order hash it names.
        committed = (await getCoreEvents(chainId, { ownAct: true })).byPath.flatMap(({ path, events }) =>
            events.orderCommitted.filter((e) => {
                try { return committedRowCommitment(e, chainId, path) !== null; } catch { return false; }
            }));
    } catch {
        return [];
    }
    const carriedRoot = (a: Agreement): Hex | null => {
        try { return computeCheckoutHash(a); } catch { return null; }
    };
    const reads: FollowedOrderRead[] = [];
    for (const edge of follows) {
        const event = committed.find((e) => hexEqual(e.orderHash, edge));
        if (!event) continue;
        let agreement: Agreement | null = payload.followed?.find((a) => {
            const root = carriedRoot(a);
            return root !== null && hexEqual(root, event.checkoutHash);
        }) ?? null;
        if (agreement === null) {
            const fetched = await fetchAgreement(event.checkoutHash, null, { holder });
            agreement = fetched.status === "present" ? fetched.value : null;
        }
        reads.push({ orderHash: event.orderHash, processId: event.processId, agreement });
    }
    return reads;
}

/** The bond-approval step a caller hands the flow. It runs `beforeApproval`
 *  when, and only when, it is about to send an approval; a throw there sends
 *  none. */
export type BeforeBroadcast = (beforeApproval: () => Promise<void>) => Promise<void>;

/** Refuses an order the chain already holds committed, when a bond approval is
 *  about to be sent: the Core would refuse its commit, and the approval would
 *  be gas paid for nothing. With no approval to send it is not asked, and the
 *  Core's own refusal reaches the page from the simulation. The read is `useIsUncommitted`'s (every order emitter,
 *  each one's order id). A read that fails decides nothing here: the path's
 *  contract refuses. */
async function assertNotCommitted(commitment: Commitment, chainId: number): Promise<void> {
    let committed: Set<string>;
    try {
        const { events } = await getCoreEvents(chainId, { ownAct: true });
        committed = new Set(events.orderCommitted.map((e) => e.orderHash.toLowerCase()));
    } catch {
        return;
    }
    if (commitmentOrderHashes(commitment, chainId).some((h) => committed.has(h.toLowerCase()))) {
        throw new Error(ORDER_COMMITTED_TEXT);
    }
}

/** What the sign gate reads before it judges an agreement: its clause specs,
 *  resolved through the list of keys under the clause kind into the cache (`readSigningSpecs`),
 *  then the design its provenance leaf names (`readSigningDesign`). Every
 *  sign, the commit broadcast and the `/sign` review call this one read, so
 *  the review's verdict is the one the action's gate would give. Returns the
 *  design, null when none is named or it could not be read; a spec that
 *  cannot be loaded stays unloaded, and the gate refuses its clause. */
export async function readSigningInputs(
    agreement: Agreement,
    chainId: number,
): Promise<HydratedProcessDesign | null> {
    await loadAgreementSpecs(agreement, chainId);
    return readSigningDesign(agreement);
}

/** `readSigningInputs` for an action that signs or broadcasts: a design the
 *  SDK refuses for what it holds stops the action here, in the refusal's own
 *  words, where the gate would otherwise say the design was not read. */
async function signingInputsOrRefuse(agreement: Agreement, chainId: number): Promise<HydratedProcessDesign | null> {
    const design = await readSigningInputs(agreement, chainId);
    const named = agreement.provenance?.processDesignHash;
    const reason = design === null && named ? getProcessDesignRefusal(named) : undefined;
    if (named && reason !== undefined) throw new Error(`Refusing this order — ${processDesignRefusedText(named, reason)}`);
    return design;
}

/** The draft gate of an answer: the signing inputs are read, `validate` checks
 *  the draft against them, and a draft it refuses stops the action in the
 *  refusal's words. */
async function checkDraftOrRefuse(
    validate: typeof validateDraft | typeof validatePublicDraft,
    incoming: CommitmentPayload,
    address: `0x${string}`,
    chainId: number,
): Promise<void> {
    const design = await signingInputsOrRefuse(incoming.agreement, chainId);
    const check = await validate(incoming, address, undefined, specSource(), design, profileReaderForChain(chainId));
    if (!check.ok) throw new Error(`Refusing this draft — ${bindingRefusal(check.reason)}`);
}

/** A batch-path order goes to a relay that lands at the verifier the order
 *  is signed for: the live verifier, or one the deployment replaced for an
 *  order the parties sign for it: the two who sign an order choose where it
 *  is signed, and the page says when that verifier was replaced. A relay for
 *  another verifier would
 *  take a commitment its verifier cannot prove, so the order is refused here,
 *  before anything is signed or sent. A relay the check gave no verifier
 *  lands at the live one. */
function assertRelayLandsAt(relay: KnownRelay | null | undefined, contract: `0x${string}`): void {
    if (!relay) return;
    const landsAt = relay.batchVerifier ?? pathContract("batch");
    if (!hexEqual(landsAt, contract)) {
        throw new Error(`This order is signed for the batch verifier ${contract}, and the relay in use lands its batches at ${landsAt}, so nothing was signed or sent. Use a relay that lands at ${contract}.`);
    }
}

/** Keep this wallet's own presentations before it signs. Where the browser
 *  refuses them, nothing is signed. */
function keepPresentationsOrRefuse(...args: Parameters<typeof keepOwnPresentations>): void {
    if (keepOwnPresentations(...args) === "refused") {
        throw new Error("This browser could not keep your credential presentation for this wallet, so nothing was signed. Connect the wallet and allow this site to store data, then sign again.");
    }
}

const CONNECT_WALLET_FIRST = "Connect a wallet first.";

export function useOrderCommitmentFlow() {
    const { address } = useAccount();
    // The page's chain, never the wallet's: wagmi's config lists one chain
    // (`lib/shared/wagmi.ts`), so `useChainId()` is always `activeChain.id`.
    // It is the `chainId` of every EIP-712 domain this flow signs (the
    // commitment's and, through the quote, the Permit2 swap witness's), and
    // wagmi's `signTypedData` takes no `chainId` of its own, so the domain is
    // what binds a signature to the page's chain. Never build a domain from
    // the wallet's chain (`useConnection().chainId`).
    const chainId = useChainId();
    const publicClient = usePublicClient();
    const { data: walletClient } = useWalletClient();
    const { signTypedDataAsync } = useSignTypedData();
    const { commit } = useFigaroActions();
    const { swapAndCommit } = useSwapAndCommitActions();
    const services = useRuntimeServices();

    const [step, setStep] = useState<OrderFlowStep>("idle");
    const [error, setError] = useState<string | null>(null);
    // What a relay answered for the last commit sent on the batch path: the
    // order is with the relay, not yet on the chain.
    const [relayReceipt, setRelayReceipt] = useState<RelayReceipt | null>(null);
    // The transaction of the last commit landed on the direct path, whose
    // receipt the broadcaster verified (`simulateWriteVerify`). The batch
    // path has none here: the relay answers with an operation, and the
    // batch's transaction exists only once a batch carries it.
    const [commitHash, setCommitHash] = useState<Hex | null>(null);
    // The direct-path commit `acceptOrder` is sending, from the moment the
    // seller's signature makes it exist until the send ends: the page shows
    // its gas cost while the wallet asks (`commitBroadcastCall`). Null at
    // every other moment, and on the batch path, where the relay takes the
    // order and this wallet sends no transaction.
    const [broadcastCall, setBroadcastCall] = useState<ContractCall | null>(null);

    const reset = useCallback(() => {
        setStep("idle");
        setError(null);
        setRelayReceipt(null);
        setCommitHash(null);
        setBroadcastCall(null);
    }, []);

    /**
     * Refuse, before anything is signed, an order on a path it cannot be
     * committed on: a sub-order whose process the chain holds on the other
     * path (the two paths share no state, so the other path's contract
     * refuses it); a swap-funded bond on the batch path (the swap
     * coordinator commits through FigaroCore); and a batch-path order with
     * no relay that passed the check against the chain.
     */
    const assertPathAccepted = useCallback(async (
        commitment: Commitment,
        path: ResolutionUniverse,
        swapFunded: boolean,
        relay: KnownRelay | null | undefined,
    ): Promise<void> => {
        if (!isNewProcessId(commitment.processId)) {
            // A read that fails decides nothing here: the path's contract,
            // or the relay's door, refuses a process it does not hold.
            // The party's own act, which the path's contract refuses when
            // it is wrong: a disagreement with a second reading never fails
            // this read (`HistoryReadOptions`).
            const held = await processPath(chainId, commitment.processId, { ownAct: true }).catch(() => null);
            if (held && held !== path) {
                throw new Error(`This order joins a process the chain holds on the ${held} path, and it was signed for the ${path} path. A process continues on the path it started on.`);
            }
        }
        if (path === "batch" && swapFunded) {
            throw new Error("A bond funded by a swap is committed through FigaroCore, so it is offered on the direct path alone.");
        }
        if (path === "batch" && !relay) {
            throw new Error("This order is signed for the batch path, and no relay that passes the check against this deployment's batch verifier is known, so nothing was signed or sent. Name a relay, or ask for the order on the direct path.");
        }
    }, [chainId]);

    /** Before a direct-path broadcast that carries the buyer's relayed leg:
     *  the leg must have been signed for the coordinator this browser sends
     *  through (`carriedLegRefusal`). A refusal throws, with nothing signed
     *  or sent. */
    const assertCarriedLegSendable = useCallback(async (payload: CommitmentPayload): Promise<void> => {
        if (!payload.buyerFunding?.enabled) return;
        if (!publicClient) throw new Error("No chain connection — cannot check the buyer's swap leg.");
        const refusal = await carriedLegRefusal(publicClient, chainId, payload.commitment, payload.buyerFunding, "buyer");
        if (refusal) throw new Error(refusal);
    }, [publicClient, chainId]);

    /** Every act of the flow runs through here: the previous error clears; a
     *  throw keeps its message (`fallback` when it carries none), moves the
     *  flow to "error" and rethrows to the caller. */
    const runStep = useCallback(async <T,>(fallback: string, act: () => Promise<T>): Promise<T> => {
        setError(null);
        try {
            return await act();
        } catch (e: unknown) {
            setError(extractErrorMessage(e, fallback));
            setStep("error");
            throw e;
        }
    }, []);

    /** Witness-sign a quoted funding leg with the connected wallet, bound to
     *  the one commitment it pays the bond of and the party's role in it. */
    const signLeg = useCallback(
        (quote: FundingQuote, commitment: Commitment, role: PartyRole) =>
            signFundingLeg(quote, { commitment, role }, (typedData) => signTypedDataAsync(typedData) as Promise<Hex>),
        [signTypedDataAsync],
    );

    // ── Sign a commitment (gated by the confirm preview) ──
    // Under the path's domain: FigaroCore's on the direct path, the batch
    // verifier's on the batch path (`pathContract`). The domain's
    // verifying contract is what the wallet's prompt names.
    const signAs = useCallback(async (
        commitment: Commitment,
        agreement: Agreement,
        swap: SwapConfirmationDetails | null = null,
        carriedSwaps: readonly SwapConfirmationDetails[] = [],
        path: ResolutionUniverse = "direct",
        fee: OrderFeeConfirmation | null = null,
        contract: `0x${string}` | null = null,
    ): Promise<Hex> => {
        // `contract` is the one the counterparty already signed for, when a
        // received order names it: on the batch path the live verifier, or
        // one the deployment replaced for a process that verifier holds.
        const verifyingContract = contract ?? pathContract(path);
        assertSigningDomain(verifyingContract, chainId);
        // The agreement's specs first: a key the cache had not warmed is read
        // through the registry; a key no registry holds stays unloaded and the
        // gate below refuses it. Then the design it names.
        const design = await signingInputsOrRefuse(agreement, chainId);
        // Off-chain validation — the FULL gate at the sign step, so no caller can bypass
        // it: every clause conforms to its clause spec AND the agreement's
        // recomputed merkle root equals the hash being signed. The /orders
        // accept card, /sign, and the buyer's checkout sign all route through
        // here — both sides of the bilateral commit get the same check. The
        // design the agreement names is read and verified here, so the
        // designer's values are checked against it.
        assertAgreementSignable(agreement, commitment.checkoutHash, specSource(), commitment, design);
        // When the bond is swap-funded, `swap` surfaces the leg's maxInput in
        // the SAME confirm — one approval covers the commitment sign AND the
        // Permit2 witness sign the caller does right after. `carriedSwaps`
        // shows every leg already signed that the caller's send carries, and
        // `fee` the order fee when this wallet sends the commit next.
        const approved = await requestSignConfirmation(commitment, agreement, swap, carriedSwaps, fee);
        if (!approved) throw new Error("Signing canceled by user.");
        // The party has confirmed: the chain's time is read again, before
        // anything is asked of the wallet. A deadline that passed while the
        // preview stood open, or a time that cannot be read, stops here, with
        // no signature made and no bond approval sent (`commitDeadline.ts`).
        await assertDeadlineStands(publicClient, commitment);
        // The party keeps its own private terms in this browser before it
        // signs: the public pin carries only their data hashes, and its
        // evidence file reads them back from here (`readHeldAgreement`).
        // Where they cannot be kept, nothing is signed.
        if (keepCommittedPrivateClauses(address ? { address, chainId } : null, agreement) === "refused") {
            throw new Error("This browser could not keep your private terms for this wallet, so nothing was signed. Connect the wallet and allow this site to store data, then sign again.");
        }
        const sig = await signTypedDataAsync({
            domain: buildDomain(chainId, verifyingContract),
            types: COMMITMENT_TYPES,
            primaryType: "Commitment",
            // The nine typed fields and nothing else: a counterparty's
            // payload may carry other keys, and the wallet is shown and sent
            // only what the signature covers.
            message: {
                processId: commitment.processId,
                buyer: commitment.buyer,
                seller: commitment.seller,
                token: commitment.token,
                payment: commitment.payment,
                runningTotal: commitment.runningTotal,
                checkoutHash: commitment.checkoutHash,
                salt: commitment.salt,
                commitDeadline: commitment.commitDeadline,
            },
        });
        return sig as Hex;
    }, [address, chainId, signTypedDataAsync, publicClient]);

    /**
     * BUYER side: sign the previewed order WITHOUT relaying it. Returns the
     * signed payload so the caller chooses the transport (the share panel's
     * XMTP / QR / copy). The sign goes through the SAME confirm gate as every
     * other order — there is no bypass. The bond is already approved (the page
     * gated this on the approval flow before calling).
     */
    const signCommitment = useCallback(async (
        preview: OrderPreview,
        funding?: BuyerFundingRequest,
    ): Promise<CommitmentPayload> => {
        if (!address) throw new Error(CONNECT_WALLET_FIRST);
        return runStep("Order failed", async () => {
            // The path the buyer picked at checkout; the direct path where
            // none was picked. A swap-funded bond is the direct path's alone
            // (`WitnessSwapAndCommitCoordinator` commits through FigaroCore).
            const path = preview.path ?? "direct";
            if (path === "batch" && funding) {
                throw new Error("A bond funded by a swap is committed through FigaroCore, so it is offered on the direct path alone.");
            }
            setStep("signing");
            // The buyer's optional swap-funded bond leg is QUOTED before the
            // sign so its maxInput rides into the SAME confirm as the agreement
            // (one approval, both signatures); it is then witness-signed against
            // that exact quote so the relayer is untrusted by construction. A
            // checkout's legs were quoted together before its first signature
            // (`quoteBuyerFunding`): this order's quote is taken from them.
            const fundingQuote = !funding ? null
                : funding.legs ? quotedLeg(funding.legs, preview.commitment)
                : await quoteBondFundingLeg(publicClient, chainId, funding, preview.commitment, "buyer");
            const buyerSig = await signAs(preview.commitment, preview.agreement, swapDetails(fundingQuote, preview.commitment.buyer), [], path);
            const buyerFunding: CommitmentPayload["buyerFunding"] = fundingQuote ? await signLeg(fundingQuote, preview.commitment, "buyer") : undefined;
            setStep("awaiting-seller");
            return {
                commitment: preview.commitment,
                agreement: preview.agreement,
                buyerSig,
                ...(buyerFunding ? { buyerFunding } : {}),
            };
        });
    }, [address, signAs, publicClient, chainId, runStep, signLeg]);

    /**
     * BUYER side: quote the swap leg of every order of one checkout before
     * its first signature. Each swap pulls its own whole cap through Permit2
     * from the one allowance, so the caps are summed and checked against
     * `approvedInput` together; a sum above it is refused here, with nothing
     * signed. Returns the request carrying each order's quote (`legs`), which
     * every sign of the checkout then takes.
     */
    const quoteBuyerFunding = useCallback(async (
        previews: readonly OrderPreview[],
        funding: BuyerFundingRequest,
    ): Promise<BuyerFundingRequest> => {
        const legs = new Map<Hex, FundingQuote>();
        let total = 0n;
        for (const preview of previews) {
            const quote = await quoteBondFundingLeg(publicClient, chainId, funding, preview.commitment, "buyer");
            legs.set(hashCommitmentStruct(preview.commitment), quote);
            total += quote.maxInput;
        }
        if (funding.approvedInput !== undefined && total > funding.approvedInput) {
            throw new Error(
                `The swaps of this checkout's ${previews.length} orders together may pull ${total} of the funding token, `
                + `above the ${funding.approvedInput} you authorized: each swap pulls its own maximum. `
                + "Authorize the funding token for their sum.",
            );
        }
        return { ...funding, legs };
    }, [publicClient, chainId]);

    /**
     * BUYER side: sign the previewed order and relay it to the seller — sign +
     * share in one step (the XMTP auto-relay path). Composes `signCommitment`
     * then pins + relays. Returns the signed payload now in flight. A
     * race-formed order passes the winner's countersignature via
     * `opts.sellerSig` — the relayed payload then carries BOTH signatures and
     * arrives commit-ready on the winner's surface.
     *
     * A share that lands keeps the sent payload for the tab
     * (`keepSentOrder`), so `/orders` shows it as awaiting acceptance: the
     * order went sealed to the seller, and no carrier hands it back to its
     * sender. A share that fails keeps the signed payload for the tab
     * (`rememberSignedUnsent`), so `/orders` lists it under "Signed, not yet
     * sent". A send that did not leave is no failure of the checkout either:
     * the seller publishes no sealing key its wallet signed (`NoSealingKeyError`,
     * `UnboundSealingKeyError` among them), or the
     * seller's profile could not be read (`SealingKeyReadFailedError`); the
     * party sends it from the share panel or /orders once the seller publishes
     * its key or the read succeeds. The links-only floor's refusal (`NoPushChannelError`: no push
     * channel is open for this wallet) is no failure of the checkout: the
     * payload is kept, `opts.onNotSent` is told, and the walk goes on. Any
     * other failure propagates after the payload is kept.
     */
    const signAndShare = useCallback(async (
        preview: OrderPreview,
        funding?: BuyerFundingRequest,
        opts?: { sellerSig?: Hex; onNotSent?: (payload: CommitmentPayload, reason: NotSentReason) => void },
    ): Promise<CommitmentPayload> => {
        if (!address) throw new Error(CONNECT_WALLET_FIRST);
        const signed = await signCommitment(preview, funding);
        // The orders it follows travel beside it, in their public form, so
        // its seller can check its edges (`acceptOrder`).
        const withFollowed = preview.followed?.length ? { ...signed, followed: preview.followed } : signed;
        const payload = opts?.sellerSig ? { ...withFollowed, sellerSig: opts.sellerSig } : withFollowed;
        return runStep("Order failed", async () => {
            setStep("sharing");
            try {
                await shareSignedOrder({
                    payload,
                    recipientAddress: preview.commitment.seller,
                    senderAddress: address,
                    walletClient: walletClient ?? null,
                    chainId,
                    handoffMessaging: services.handoffMessaging,
                    evidenceTransport: services.evidenceTransport,
                    readKey: sealingKeyReaderFor(publicClient, chainId),
                });
                keepSentOrder({ address, chainId, payload });
            } catch (cause: unknown) {
                rememberSignedUnsent({ address, chainId, payload });
                const hold = sealingKeyHoldOf(cause);
                const reason: NotSentReason | null = cause instanceof NoPushChannelError ? "no-push-channel"
                    : hold === "no-key" ? "no-sealing-key"
                    : hold === "unbound-key" ? "unbound-sealing-key"
                    : hold === "read-failed" ? "key-read-failed"
                    : null;
                if (!reason) throw cause;
                opts?.onNotSent?.(payload, reason);
            }

            setStep("awaiting-seller");
            return payload;
        });
    }, [address, chainId, walletClient, services, signCommitment, runStep, publicClient]);

    // Broadcast routing (`broadcastFundingLegs`): a payload carrying a
    // witness-signed buyer funding leg — or an accept carrying the seller's —
    // goes through the coordinator's `swapAndCommit` (which swaps each party's
    // tokens in place, then calls FigaroCore); everything else goes straight
    // to FigaroCore's `commit`. The routes are signature-bound, so either
    // party (or anyone) may safely broadcast the funded form.
    // Either is sent with the order fee; the payload's agreement names the
    // process design whose designer takes its share.
    const broadcasterFor = useCallback((payload: CommitmentPayload, sellerFunding?: SwapFundingLeg) => {
        const legs = broadcastFundingLegs(payload, sellerFunding);
        if (legs) {
            return (c: Commitment, buyerSig: Hex, sellerSig: Hex) =>
                swapAndCommit(c, buyerSig, sellerSig, payload.agreement, legs.buyer, legs.seller);
        }
        return (c: Commitment, buyerSig: Hex, sellerSig: Hex) => commit(c, buyerSig, sellerSig, payload.agreement);
    }, [commit, swapAndCommit]);

    // What this wallet pays for the commit it is about to send, shown in the
    // confirm: the order fee, at the latest base fee, and on the batch path the
    // order's share of the batch's gas and the act that has the wallet pay
    // the operator (`pay`). A chain where the fee cannot be paid (no founder
    // or DAO stated), and a wallet that cannot pay a relay's operator, are
    // refused here, before anything is signed.
    const priceCommit = useCallback(async (
        commitment: Commitment,
        agreement: Agreement,
        path: ResolutionUniverse,
        relay: KnownRelay | null | undefined,
    ): Promise<{ confirmation: OrderFeeConfirmation; pay: PricedBatchOrder["pay"] | null }> => {
        if (!publicClient) throw new Error("No chain connection — cannot read the order fee.");
        if (path !== "batch" || !relay) {
            const client = publicClient as unknown as Parameters<typeof quoteOrderFee>[0];
            return { confirmation: await quoteOrderFee(client, chainId, commitment, agreement), pay: null };
        }
        if (!address) throw new Error("Connect a wallet to send this order.");
        return priceBatchOrder(relay.client, {
            client: publicClient as unknown as BatchPayer["client"],
            chainId,
            account: address,
            wallet: (walletClient ?? null) as BatchPayer["wallet"],
        }, commitment, agreement);
    }, [publicClient, chainId, address, walletClient]);

    /**
     * COUNTER-PARTY side (usually the seller): an incoming pending payload →
     * counter-sign → broadcast on-chain. The bond's allowance is the caller's:
     * approved beforehand (/sign), or in `opts.beforeBroadcast`, which runs
     * after the terms confirm and the signature and before the broadcast, so
     * a party who declines the terms has approved nothing (the /orders accept
     * card); a throw there broadcasts nothing. A seller short of the process
     * denomination may pass `funding` — their swap-funded bond leg is quoted,
     * route-built, and witness-signed here at accept, then rides the same
     * atomic `swapAndCommit`. Returns the tx hash. On the batch path the
     * wallet is asked for the operator's allowance after it signs and
     * before the order goes to the relay, whose receipt is returned.
     */
    const acceptOrder = useCallback(async (
        incoming: CommitmentPayload,
        funding?: SellerFundingRequest,
        opts?: {
            beforeBroadcast?: BeforeBroadcast;
            relay?: KnownRelay | null;
            /** This wallet's own credential presentations for the order, kept
             *  for its later attestation (`keepOwnPresentations`) before it
             *  signs. */
            ownPresentations?: readonly PresentationAttachment[] | null;
        },
    ): Promise<Hex | RelayReceipt> => runStep("Accept failed", async () => {
        const role = partyRoleOf(address, incoming.commitment);

        // Verify the COUNTERPARTY's existing signature before we sign and
        // broadcast (acceptOrder): a relayed payload
        // carrying a forged/absent counterparty sig would revert on-chain
        // after we spent gas — refuse early with a clean error. FigaroCore
        // re-verifies; this only moves the failure off-chain. The domain it
        // verifies under is the path the counterparty signed for, and this
        // signature follows it.
        assertSigningDomain(CONTRACTS.core, chainId);
        const counterSig = role === "seller" ? incoming.buyerSig : incoming.sellerSig;
        const counterparty = counterpartyOf(role, incoming.commitment);
        const signedFor = counterSig ? await signedContract(incoming.commitment, counterSig as Hex, counterparty as Hex, chainId) : null;
        const path = signedFor?.path ?? null;
        if (!counterSig || !signedFor || !path) {
            throw new Error("The relayed order's counterparty signature is missing or invalid — refusing to counter-sign.");
        }
        await assertPathAccepted(incoming.commitment, path, funding !== undefined || !!incoming.buyerFunding?.enabled, opts?.relay);
        if (path === "batch") assertRelayLandsAt(opts?.relay, signedFor.contract);
        if (path !== "batch") await assertCarriedLegSendable(incoming);
        // A seller accepts only an order under a process design its own
        // profile binds, on a path its binding accepts — read now, from
        // the registry, never from the payload.
        if (role === "seller") {
            const bound = await readSellerBinding(incoming.agreement, incoming.commitment.seller as Hex, chainId, path);
            if (!bound.ok) throw new Error(bound.reason);
            // The seller's own check of the orders this one follows: each is
            // committed in the process this order joins and stands where the
            // design's entry says (`followedOrderIssues`). The pure sign gate
            // holds the leaf's form and count; this needs the chain.
            const followedIssues = followedOrderIssues(
                incoming.agreement,
                incoming.commitment,
                await signingInputsOrRefuse(incoming.agreement, chainId),
                await readFollowedOrders(incoming, chainId, address ? { address, chainId } : null),
            );
            if (followedIssues.length > 0) {
                throw new Error(`Refusing this order — the orders it follows do not match its design: ${formatValidationErrors(followedIssues)}`);
            }
        }

        // This wallet's own presentations, made for the contract of the path
        // it signs for: kept before it signs, so the order's committed row
        // finds them when the wallet attests.
        keepPresentationsOrRefuse(address ? { address, chainId } : null, {
            commitment: incoming.commitment, chainId, contract: signedFor.contract, attachments: opts?.ownPresentations,
        });

        setStep("signing");
        // The seller's optional on-ramp is quoted before the sign so its
        // maxInput shows in the same confirm as the agreement.
        // 2·runningTotal is FigaroCore's seller pull.
        const sellerQuote = funding && role === "seller"
            ? await quoteBondFundingLeg(publicClient, chainId, funding, incoming.commitment, "seller")
            : null;
        // The broadcast below also carries any leg already signed in the
        // payload (the buyer's relayed leg) and the order fee: the same
        // confirm shows them.
        const price = await priceCommit(incoming.commitment, incoming.agreement, path, opts?.relay);
        const sig = await signAs(
            incoming.commitment, incoming.agreement,
            swapDetails(sellerQuote, incoming.commitment.seller),
            carriedSwapDetails(incoming),
            path,
            price.confirmation,
            signedFor.contract,
        );

        const payload: CommitmentPayload = {
            ...incoming,
            buyerSig: role === "buyer" ? sig : incoming.buyerSig,
            sellerSig: role === "seller" ? sig : incoming.sellerSig,
        };

        const sellerFunding: SwapFundingLeg | undefined = sellerQuote ? await signLeg(sellerQuote, incoming.commitment, "seller") : undefined;

        await opts?.beforeBroadcast?.(() => assertNotCommitted(incoming.commitment, chainId));

        setStep("committing");
        if (path === "batch") {
            // The batch path: the wallet grants the operator's allowance, the
            // relay takes the signed commitment, and the verifier pulls both
            // bonds when its batch lands.
            const payment = await price.pay?.() ?? {};
            const receipt = await commitThroughRelay(opts?.relay ?? null, payload.commitment, payload.buyerSig as Hex, payload.sellerSig as Hex, payment);
            setRelayReceipt(receipt);
            setStep("done");
            return receipt;
        }
        // Every broadcaster `broadcasterFor` returns verifies its own receipt
        // (`simulateWriteVerify`: simulate → send → verify), so the helper
        // waits for no second one: a second `waitForTransactionReceipt` on
        // the same hash never resolves in the browser (viem's observer for
        // that hash is still registered when the first wait returns), which
        // held this step at "committing" after a mined commit. The call it
        // sends exists only now, with the seller's signature, so its gas
        // cost shows from here until the send ends.
        setBroadcastCall(commitBroadcastCall(payload, address, sellerFunding));
        let hash: Hex;
        try {
            hash = await commitSignedOrder({
                payload,
                commit: broadcasterFor(payload, sellerFunding),
                publicClient,
                waitForReceipt: false,
            });
        } finally {
            setBroadcastCall(null);
        }

        setCommitHash(hash);
        setStep("done");
        return hash;
    }), [address, broadcasterFor, priceCommit, publicClient, signAs, chainId, runStep, signLeg, assertPathAccepted, assertCarriedLegSendable]);

    /**
     * CANDIDATE side (dispatch race): an inbound UNSIGNED draft → counter-sign
     * → relay the countersigned payload BACK to the buyer. NO broadcast — a
     * draft cannot be broadcast (the buyer's signature does not exist yet),
     * which is exactly why countersigning first is safe: the countersignature
     * is the candidate's availability answer, binding only if the buyer
     * commits this struct before its deadline. The SDK's draft gate rejects a
     * tampered draft, a draft under a process design this wallet's own profile does
     * not bind — and a payload that already carries a buyer signature
     * (that is an offer; it accepts through `acceptOrder`). Signing runs the
     * SAME off-chain validation + confirm gate as every other signature. The bond is
     * already approved (the page gated this) — being committed later pulls it.
     */
    /** Before the seller signs an answer: where it would go
     *  (`answerDestination`). A failed read of the buyer's profile, a refused
     *  reply key, or no key to seal the answer to throws here, with nothing
     *  signed and nothing sent. */
    const assertAnswerCanGo = useCallback(async (incoming: CommitmentPayload) => {
        const destination = await answerDestination({
            orderId: commitmentOrderHash(incoming.commitment, chainId),
            counterparty: incoming.commitment.buyer,
            readKey: sealingKeyReaderFor(publicClient, chainId),
            chainId,
        });
        if (destination === "failed") throw new SealingKeyReadFailedError(incoming.commitment.buyer);
        if (destination === "unbound-key") throw new Error("The buyer's published sealing key is not signed by its wallet, so no answer can go to it.");
        if (destination === "reply-refused") throw new Error("The buyer's reply key failed its signature check, so no answer can go to it.");
        if (destination === "no-key") throw new NoSealingKeyError(incoming.commitment.buyer);
    }, [chainId, publicClient]);

    /** Send a candidate's answer `returned` to the buyer of `incoming`,
     *  sealed. An answer that differs from the draft it answers goes on the
     *  draft's own conversation id ("request-thread"). */
    const relayAnswer = useCallback((
        incoming: CommitmentPayload,
        returned: CommitmentPayload,
        senderAddress: string,
        thread?: "request-thread",
    ) => relayCommitmentPayload({
        payload: returned,
        recipientAddress: incoming.commitment.buyer,
        senderAddress,
        walletClient: walletClient ?? null,
        chainId,
        handoffMessaging: services.handoffMessaging,
        readKey: sealingKeyReaderFor(publicClient, chainId),
        ...(thread ? { threadOrderId: commitmentOrderHash(incoming.commitment, chainId) } : {}),
    }), [chainId, walletClient, services, publicClient]);

    const counterSignAndReturn = useCallback(async (
        incoming: CommitmentPayload,
        ownPresentations?: readonly PresentationAttachment[] | null,
    ): Promise<CommitmentPayload> => {
        if (!address) throw new Error(CONNECT_WALLET_FIRST);
        return runStep("Counter-sign failed", async () => {
            // The FULL draft gate — the specs (resolved through the registry
            // first) and the design the agreement names — so a bad request is
            // refused before the person is asked anything.
            await checkDraftOrRefuse(validateDraft, incoming, address, chainId);
            await assertAnswerCanGo(incoming);
            // This wallet's own presentations ride the answer: kept before it
            // signs, under the order's hash on the direct path a draft is
            // signed for.
            keepPresentationsOrRefuse({ address, chainId }, {
                commitment: incoming.commitment, chainId, contract: pathContract("direct"), attachments: ownPresentations,
            });
            setStep("signing");
            const sellerSig = await signAs(incoming.commitment, incoming.agreement);
            const returned: CommitmentPayload = { ...incoming, sellerSig };
            setStep("sharing");
            // The answer goes to the reply key the buyer signed into its
            // draft, else to its published key (`prepareOrder`); with
            // neither, `assertAnswerCanGo` stopped it above.
            await relayAnswer(incoming, returned, address);
            // The answer went sealed to the buyer; the tab keeps the seller's
            // own copy, so `/orders` shows it until the buyer answers.
            keepSentOrder({ address, chainId, payload: returned });
            setStep("awaiting-buyer");
            return returned;
        });
    }, [address, signAs, chainId, runStep, assertAnswerCanGo, relayAnswer]);

    /**
     * CANDIDATE side (RFQ): an inbound QUOTE REQUEST → the person names their
     * price → counter-draft at that figure → counter-sign → relay back. The
     * human entering the quote IS the pricing function, and the sign step's
     * off-chain validation + confirm gate (rendering the QUOTED agreement) replaces the
     * autonomous floors — exactly as accept does. The counter-draft is built
     * through the SDK's shared substitution, so the buyer's reconstruction
     * reproduces it hash-for-hash; a quote above the buyer's ceiling (the
     * request's payment) or below the payment floor refuses before signing.
     */
    const quoteAndReturn = useCallback(async (
        incoming: CommitmentPayload,
        quotedPayment: bigint,
    ): Promise<CommitmentPayload> => {
        if (!address) throw new Error(CONNECT_WALLET_FIRST);
        return runStep("Quote failed", async () => {
            // The FULL draft gate — the specs (resolved through the registry
            // first) and the design the agreement names — so a bad request is
            // refused before the person is asked anything.
            await checkDraftOrRefuse(validateDraft, incoming, address, chainId);
            const terms = incoming.quoteRequest;
            if (!terms) {
                throw new Error("This draft carries no quote request — counter-sign it instead.");
            }
            const refusal = quoteRefusal(quotedPayment, incoming.commitment.payment);
            if (refusal) throw new Error(refusal);
            const counter = buildCounterDraft(incoming, terms, quotedPayment);
            await assertAnswerCanGo(incoming);
            setStep("signing");
            const sellerSig = await signAs(counter.commitment, counter.agreement);
            const returned: CommitmentPayload = { commitment: counter.commitment, agreement: counter.agreement, sellerSig };
            setStep("sharing");
            // A quote is a DIFFERENT struct than the request (the whole
            // point) — it answers on the REQUEST's conversation id, where
            // the buyer is listening, and the sealed answer's route is
            // found under it.
            await relayAnswer(incoming, returned, address, "request-thread");
            keepSentOrder({ address, chainId, payload: returned });
            setStep("awaiting-buyer");
            return returned;
        });
    }, [address, signAs, chainId, runStep, assertAnswerCanGo, relayAnswer]);

    /**
     * CANDIDATE side (a race draft or a quote request in its PUBLIC form): a
     * private clause is withheld, so this wallet cannot sign under the gate.
     * It checks what it can read (`validatePublicDraft`: every clause it holds
     * whole, the design, its own binding, the root) and relays BACK an
     * unsigned answer that it is available — at the drafted price, or at
     * `quotedPayment` under the buyer's ceiling on the quote leg. Nothing is
     * signed and nothing binds. If it wins, the buyer sends the draft whole
     * under the same key, and this wallet counter-signs that through
     * `counterSignAndReturn` or `quoteAndReturn`, with the full gate.
     */
    const answerAndReturn = useCallback(async (
        incoming: CommitmentPayload,
        quotedPayment?: bigint,
    ): Promise<CommitmentPayload> => {
        if (!address) throw new Error(CONNECT_WALLET_FIRST);
        return runStep("Answer failed", async () => {
            await checkDraftOrRefuse(validatePublicDraft, incoming, address, chainId);
            if (incoming.quoteRequest) {
                if (quotedPayment === undefined) throw new Error("This draft asks for your price — name it first.");
                const refusal = quoteRefusal(quotedPayment, incoming.commitment.payment);
                if (refusal) throw new Error(refusal);
            }
            await assertAnswerCanGo(incoming);
            const returned = availabilityAnswer(incoming, incoming.quoteRequest ? quotedPayment : undefined);
            setStep("sharing");
            // The answer goes sealed, by the same rule as a countersignature:
            // to the reply key the buyer signed into its draft, else to its
            // published key (`prepareOrder`); with neither,
            // `assertAnswerCanGo` stopped it above.
            // A quoted answer carries another figure: it answers on the
            // draft's conversation id, where the buyer is listening.
            await relayAnswer(incoming, returned, address, "request-thread");
            setStep("awaiting-buyer");
            return returned;
        });
    }, [address, chainId, runStep, assertAnswerCanGo, relayAnswer]);

    /**
     * Broadcast an ALREADY fully-signed payload — no signature added. For the
     * case where both signatures are present and anyone may submit it on-chain.
     *
     * Gated like the sign step: off-chain validation first (a payload whose inline agreement
     * doesn't merkle to the signed checkoutHash is never broadcast — the chain
     * can't check it, so this is the last integrity gate), then the same
     * review-before-commit confirmation the sign step uses. The bond's
     * allowance is the caller's, as at accept: `opts.beforeBroadcast` runs
     * after the confirm and before the broadcast, so a party who declines has
     * approved nothing (the /orders ready-to-submit card); a throw there
     * broadcasts nothing.
     */
    const commitOrder = useCallback(async (
        payload: CommitmentPayload,
        opts?: { beforeBroadcast?: BeforeBroadcast; relay?: KnownRelay | null },
    ): Promise<Hex | RelayReceipt> => runStep("Commit failed", async () => {
        assertAgreementSignable(
            payload.agreement,
            payload.commitment.checkoutHash,
            specSource(),
            payload.commitment,
            await signingInputsOrRefuse(payload.agreement, chainId),
        );
        // The path both signatures were made for, read from the buyer's: the
        // order goes to that path's contract, or to a relay for the batch
        // path, and nowhere else.
        const signedFor = await payloadContract(payload, chainId);
        const path = signedFor?.path ?? null;
        if (!signedFor || !path) throw new Error("The order's buyer signature is missing or verifies under neither path's domain, so it was not sent.");
        await assertPathAccepted(payload.commitment, path, !!payload.buyerFunding?.enabled, opts?.relay);
        if (path === "batch") assertRelayLandsAt(opts?.relay, signedFor.contract);
        if (path !== "batch") await assertCarriedLegSendable(payload);
        // Every swap leg the broadcast carries is shown before it is sent,
        // and the order fee it carries.
        const price = await priceCommit(payload.commitment, payload.agreement, path, opts?.relay);
        const approved = await requestCommitConfirmation(
            payload.commitment,
            payload.agreement,
            carriedSwapDetails(payload),
            price.confirmation,
        );
        if (!approved) throw new Error("Commit canceled by user.");
        // As at the sign step: the deadline is held against the chain's time
        // once more, before the bond approval and the broadcast.
        await assertDeadlineStands(publicClient, payload.commitment);
        await opts?.beforeBroadcast?.(() => assertNotCommitted(payload.commitment, chainId));
        setStep("committing");
        if (path === "batch") {
            if (!payload.buyerSig || !payload.sellerSig) throw new Error(BOTH_SIGNATURES_REQUIRED);
            const payment = await price.pay?.() ?? {};
            const receipt = await commitThroughRelay(opts?.relay ?? null, payload.commitment, payload.buyerSig, payload.sellerSig, payment);
            setRelayReceipt(receipt);
            setStep("done");
            return receipt;
        }
        // The broadcaster verifies the receipt itself (see `acceptOrder`).
        const hash = await commitSignedOrder({
            payload,
            commit: broadcasterFor(payload),
            publicClient,
            waitForReceipt: false,
        });
        setCommitHash(hash);
        setStep("done");
        return hash;
    }), [broadcasterFor, priceCommit, publicClient, chainId, runStep, assertPathAccepted, assertCarriedLegSendable]);

    return {
        step,
        error,
        relayReceipt,
        commitHash,
        broadcastCall,
        signCommitment,
        quoteBuyerFunding,
        signAndShare,
        acceptOrder,
        counterSignAndReturn,
        quoteAndReturn,
        answerAndReturn,
        commitOrder,
        reset,
    } as const;
}

/** Why a seller's quote cannot answer a buyer's quote request, or null when it can: the Core
 *  refuses a zero payment, and the buyer named a ceiling the quote may not pass. The one check
 *  for both ways a quote is sent (`quoteAndReturn`, `answerAndReturn`). */
export function quoteRefusal(quoted: bigint, ceiling: bigint): string | null {
    if (quoted < 1n) return ZERO_PAYMENT_MESSAGE;
    if (quoted > ceiling) return "Your quote is above the buyer's ceiling — they asked for at most the figure shown.";
    return null;
}
