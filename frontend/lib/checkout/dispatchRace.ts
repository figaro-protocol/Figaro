"use client";

/**
 * dispatchRace.ts — the buyer-side dispatch race: market formation with zero
 * contracts.
 *
 * An unbound sub-order (a node the adopting seller's profile leaves without a
 * counterparty — the SAME derived absence the manual picker resolves) can be
 * filled by racing the market instead of picking by hand:
 *
 *   1. Candidates are the live discovered-seller set whose profile binds
 *      the process design (every seller in a process must have bound it — a
 *      candidate that has not would refuse the draft) and whose catalog can
 *      price the node (`resolveSubOrderPricing` — the ruled first-available-
 *      item rule, rate items included): `pricedRaceCandidates`. A registry
 *      read, never a roster; resolved-empty = nothing to race.
 *   2. One dry walk per candidate (`planProcessOrders`, fixed per-node salts
 *      + one deadline) produces that candidate's EXACT commitment struct at
 *      their own posted price. The raced node's order is the draft — relayed
 *      UNSIGNED. Nothing about a draft binds anyone, and it cannot be
 *      broadcast (FigaroCore needs both signatures).
 *   3. A draft whose agreement holds no private clause goes out whole, and
 *      candidates countersign to answer "available at my posted price" —
 *      binding only if the buyer commits it, bounded by the struct deadline.
 *      A draft holding a private clause goes out in its public form (the
 *      clause withheld, its fingerprint in place of its content): each
 *      candidate answers unsigned, and only the candidate that wins receives
 *      the draft whole, then countersigns it (the SDK's `startRace`).
 *   4. Cheapest valid answer auto-wins at window close (the buyer may pick
 *      any reply instead — buyer dominance); the checkout then executes
 *      with the winner as the node's selection, the fixed salts + deadline
 *      reproducing the drafted struct, and the winner's countersignature
 *      riding the relay — the winner receives a commit-ready order. A winner
 *      that declines the draft whole, or does not countersign it within the
 *      window, gives way to the next answer.
 *
 * The race window and the candidate count are checkout-time buyer policy —
 * never a stored field on the payload, the process design, or any profile.
 *
 * THE CHOREOGRAPHY IS THE SDK'S (`startRace` — one loop, written once):
 * this surface drafts the candidates, supplies each one's
 * channel (declared endpoint → the offer wire behind the browser-edge https
 * guard, resolved through the DID-verifying resolver when the profile
 * declares `services.did` — see `resolveAgentEndpoint`; no endpoint → the
 * relay adapter,
 * `@/lib/data/handoff/relayChannel`), renders progress, and owns the window timer
 * and the buyer's overrides. Every draft goes sealed to its candidate's
 * published key (`lib/data/handoff/sealedOrders.ts`); a candidate that
 * publishes none is sent nothing. A buyer whose profile publishes no
 * sealing key this browser keeps signs one reply key per sealed draft, before
 * the race sends it; the page says how many first. Race payloads travel INLINE over the relay —
 * deliberately NOT `shareSignedOrder` (whose documented precondition is a
 * BUYER-signed, final order): a draft or countersigned-only reply is
 * ephemeral coordination state, not evidence.
 */

import { useCallback, useRef, useState } from "react";
import { useChainId, usePublicClient, useWalletClient } from "wagmi";
import {
    processDesignHashOf,
    derivePricedFields,
    hashCommitmentStruct,
    resolveSubOrderPricing,
    agreementClauses,
    type SubOrderPricing,
} from "@figaro-protocol/sdk";
import {
    candidateForm,
    startRace,
    postOffer,
    didWebEndpointResolver,
    isDidWeb,
    type CommitmentPayload,
    type RaceOutcome,
    type RaceRun,
} from "@figaro-protocol/sdk/agent";
import type { MemberAgentServices } from "@/lib/registries/memberProfileMetadata";
import { generateSalt } from "@figaro-protocol/sdk";
import { planProcessOrders, type ProcessDesignCheckoutParams } from "@/lib/checkout/processDesignCheckout";
import { redrawNodeBlinding } from "@/lib/checkout/checkoutBlinding";
import { chainDeadline } from "@/lib/checkout/orderPreview";
import { commitmentOrderHash } from "@/lib/core/signedCommitment";
import { createRelayCoordinationChannel, type RelayCoordinationChannel, type RelayNotSent } from "@/lib/data/handoff/relayChannel";
import {
    agentOfferSending,
    NoSealingKeyError,
    readCheckedMemberProfile,
    SealingKeyReadFailedError,
    signsReplyKey,
    checkedSealingKey,
    sealingKeyOf,
    signReplyKey,
    type AgentOfferSending,
    type SealingKeyReader,
} from "@/lib/data/handoff/sealedOrders";
import type { WitnessHolder } from "@/lib/shared/holderStorage";
import { useHandoffMessageSigner } from "@/lib/data/handoff/useCeremonyChannel";
import type { SealedReplyKey } from "@figaro-protocol/sdk/handoff";
import type { MemberProfileMetadata } from "@/lib/registries/memberProfileMetadata";
import type { NetworkRead } from "@/lib/shared/networkRead";
import { NO_PUSH_CHANNEL_LINE } from "@/lib/data/handoff/nullChannel";
import { CONTRACTS } from "@/lib/core/contracts";
import { useRuntimeServices } from "@/lib/data/runtimeServicesContext";
import { specSource } from "@/lib/shared/clauseSpecSource";
import { tokenFigure } from "@/lib/shared/utils";
import { hexEqual } from "@/lib/shared/evm";
import { getE2EModeSession } from "@/lib/shared/e2e";
import { bindsProcessDesign } from "@/lib/registries/memberListing";
import { extractErrorMessage } from "@/lib/shared/errors";
import { sleep } from "@figaro-protocol/sdk";

type Hex = `0x${string}`;

// ── Candidate endpoint routing ──────────────────────────────────────────────

/** did:web resolution runs in the buyer's browser against a candidate-chosen
 *  host at race start — bound it, or one hostile document host stalls the
 *  whole draft phase. */
const DID_RESOLUTION_TIMEOUT_MS = 10_000;

const timedDidFetch: typeof fetch = (input, init) =>
    fetch(input, { ...init, signal: AbortSignal.timeout(DID_RESOLUTION_TIMEOUT_MS) });

/**
 * The profile-keyed routing rule's endpoint half (the channel seam):
 * a candidate declaring `services.did` (did:web) routes through
 * the DID-VERIFYING resolver — document fetched, the address binding checked
 * on this chain, the `RESTEndpoint` service extracted. A declared did:web
 * that fails any of it yields NO endpoint — the candidate races over the
 * relay instead; verification would be decorative if failure fell back to
 * the raw `services.rest` the DID was supposed to vouch for. A profile with
 * no DID (or a DID of a method this surface cannot resolve) keeps the raw
 * `services.rest`, https-guarded at the wire as before.
 */
export async function resolveAgentEndpoint(
    services: MemberAgentServices | undefined,
    candidate: Hex,
    chainId: number,
    fetchFn: typeof fetch = timedDidFetch,
): Promise<string | undefined> {
    if (services?.did && isDidWeb(services.did)) {
        const did = services.did;
        try {
            const resolve = didWebEndpointResolver(() => did, {
                serviceType: "RESTEndpoint",
                chainId,
                fetchFn,
            });
            return (await resolve(candidate)) ?? undefined;
        } catch {
            return undefined;
        }
    }
    return services?.rest;
}

export type DispatchRaceStep = "idle" | "drafting" | "signing" | "racing" | "done" | "error";

/**
 * The race's candidate set for one node: the live discovered-seller catalogs
 * whose profile binds the process design and whose catalog can price the node —
 * the same registry read the manual path uses. A candidate that has not
 * bound the process design would refuse the draft (every seller's accept gate
 * checks its own bindings), so it is never raced. The buyer's own catalog is
 * skipped (the buyer does not race itself over the channel). Sorted
 * best-priced first so the buyer's k (`maxCandidates`, a policy knob, never
 * stored) means "the k cheapest posted" — on the quotes leg the posted
 * figure is only the eligibility/ranking signal; the quote sets the price.
 */
export function pricedRaceCandidates(args: {
    checkout: Pick<ProcessDesignCheckoutParams, "buyer" | "processDesign" | "sellerCatalogs" | "tokenDecimals" | "clauseFills" | "subOrderQuantities">;
    racedNodeId: string;
    maxCandidates?: number;
}): Array<{ address: Hex; services: MemberAgentServices | undefined; pricing: SubOrderPricing }> {
    const { checkout, racedNodeId } = args;
    const hydrated = checkout.processDesign.hydratedProcessDesign;
    const node = hydrated.processDesign.agreements.find((a) => a.id === racedNodeId);
    if (!node) throw new Error(`Process design node "${racedNodeId}" not found.`);
    const specs = specSource();
    const processDesignHash = processDesignHashOf(hydrated.processDesign);
    const nodeClauses = { ...agreementClauses(hydrated, node), ...(checkout.clauseFills?.[racedNodeId] ?? {}) };
    return checkout.sellerCatalogs
        .filter((cat) => !hexEqual(cat.address, checkout.buyer) && bindsProcessDesign(cat, processDesignHash))
        .map((cat) => ({
            address: cat.address as Hex,
            services: cat.agentServices,
            pricing: resolveSubOrderPricing({
                node: { clauses: nodeClauses },
                seller: cat.address as Hex,
                sellerCatalogs: checkout.sellerCatalogs,
                tokenDecimals: checkout.tokenDecimals,
                specs,
                checkoutQuantity: checkout.subOrderQuantities?.[racedNodeId],
            }),
        }))
        .filter(({ pricing }) => pricing.item !== null && !pricing.issue && pricing.payment > 0n)
        .sort((a, b) => (a.pricing.payment < b.pricing.payment ? -1 : a.pricing.payment > b.pricing.payment ? 1 : 0))
        .slice(0, args.maxCandidates && args.maxCandidates > 0 ? args.maxCandidates : undefined);
}

/**
 * One dry walk per candidate: the raced node's order IS the candidate's
 * draft. Each draft draws its own blinding value for each private clause of
 * the raced node (`redrawNodeBlinding`): a losing candidate receives the
 * draft's public form, whose fingerprint covers that value, so a value
 * shared across drafts would give every candidate the winner's fingerprint
 * of the same content. Every other node keeps the checkout's values, since
 * no candidate receives them. On the
 * quotes leg every draft prices at the buyer's CEILING: the quote moves the
 * commitment's payment, and the copies of the figure inside the clauses
 * (derived from the built agreement by the same spec-routed lookup the fills
 * use, possibly none) are attached as the quote request's terms.
 */
export async function draftRaceCandidates(args: {
    checkout: Omit<ProcessDesignCheckoutParams, "salt" | "deadline" | "subOrderRace">;
    racedNodeId: string;
    candidates: ReadonlyArray<{ address: Hex; endpoint: string | undefined; pricing: SubOrderPricing }>;
    quote?: { ceiling: bigint };
    salt: (nodeId: string) => bigint;
    deadline: bigint;
    chainId: number;
}): Promise<RaceCandidateState[]> {
    const { checkout, racedNodeId, chainId } = args;
    const hydrated = checkout.processDesign.hydratedProcessDesign;
    const specs = specSource();
    const drafts: RaceCandidateState[] = [];
    for (const { address: candidate, endpoint, pricing } of args.candidates) {
        const item = { id: pricing.item!.id, name: pricing.item!.name };
        const price = tokenFigure(args.quote?.ceiling ?? pricing.payment, checkout.tokenDecimals);
        const redrawn = redrawNodeBlinding(hydrated, checkout.clauseFills ?? {}, racedNodeId, specs);
        const orders = await planProcessOrders({
            ...checkout,
            clauseFills: redrawn.fills,
            subOrderSelections: {
                ...checkout.subOrderSelections,
                [racedNodeId]: { seller: candidate, price, item },
            },
            salt: args.salt,
            deadline: args.deadline,
        }, { chainId });
        const order = orders.find((o) => o.nodeId === racedNodeId);
        if (!order) throw new Error(`The walk produced no order for node "${racedNodeId}".`);
        let payload: CommitmentPayload = { commitment: order.commitment, agreement: order.agreement };
        if (args.quote) {
            payload = { ...payload, quoteRequest: { pricedFields: derivePricedFields(order.agreement.clauses, specs) } };
        }
        drafts.push({
            address: candidate,
            item,
            payment: order.payment,
            price,
            draft: payload,
            blinding: redrawn.drawn,
            structHash: hashCommitmentStruct(order.commitment) as Hex,
            orderId: commitmentOrderHash(order.commitment, chainId),
            endpoint,
        });
    }
    return drafts;
}

/** A candidate in the running: their drafted struct + reply state (render model). */
export interface RaceCandidateView {
    address: Hex;
    itemName: string;
    payment: bigint;
    replied: boolean;
}

/** What the checkout needs to execute with the race's winner: the node's
 *  selection (the pick IS the winner), the reproduction inputs (salts +
 *  deadline), and the winner's countersignature keyed to the drafted struct.
 *  `endpoint` is present when the winner is an AGENT candidate (an endpoint
 *  from `resolveAgentEndpoint`) — the fully-signed payload is ALSO delivered
 *  there, so a wallet with no browser open still receives its commit-ready
 *  order and broadcasts it itself. */
export interface DispatchRaceResult {
    nodeId: string;
    selection: { seller: Hex; price: string; item: { id: string; name: string } };
    race: { structHash: Hex; sellerSig: Hex };
    /** The winner's countersigned reply as it arrived, with any credential
     *  presentations it carries, which the buyer checks before it places the
     *  order (`PresentationCheck`). */
    reply: CommitmentPayload;
    salt: (nodeId: string) => bigint;
    deadline: bigint;
    /** The blinding values the winner's draft was built with, for the raced
     *  node (clause key → field → value). The checkout keeps them for that
     *  node, so the signed agreement carries the values the winner saw. */
    blinding: Record<string, Record<string, unknown>>;
    endpoint?: string;
}

/**
 * Deliver a payload to an agent candidate's declared REST endpoint — the SAME
 * wire `HttpChannel` speaks (POST the serialized envelope; 200 = countersigned
 * reply, 204 = declined, anything else = refusal). This is what makes MIXED
 * pairings work: a human buyer's browser and an agent's service exchange the
 * same artifacts, only the transport differs per candidate.
 */
export async function postToAgentEndpoint(
    endpoint: string,
    payload: CommitmentPayload,
    sending: AgentOfferSending,
): Promise<CommitmentPayload | null> {
    // `endpoint` comes from an attacker-authorable, permissionless member
    // profile (raw `services.rest`, or a DID document's `RESTEndpoint` — a
    // consistent DID vouches for the binding, not for the host) — the buyer's
    // browser POSTs to it. Restrict to https so it
    // can't be aimed at an internal/loopback/link-local host or a non-http
    // scheme (SSRF-shaped fan-out). new URL() rejects
    // malformed values; the CORS preflight already blocks reading a cross-origin
    // response, this stops the request from firing at a non-web target at all.
    // The e2e agent runs an http-loopback node server — relaxed ONLY inside a
    // test session, which getE2EModeSession() forces null in a production build
    // (so the loopback carve-out cannot exist in prod).
    let parsed: URL;
    try {
        parsed = new URL(endpoint);
    } catch {
        throw new Error(`Agent endpoint is not a valid URL: ${endpoint}`);
    }
    const testSession = getE2EModeSession() !== null;
    if (parsed.protocol !== "https:" && !testSession) {
        throw new Error(`Agent endpoint must be https — refusing ${parsed.protocol}//`);
    }
    // The wire itself is the SDK's — one implementation of the offer POST
    // (204 = decline, capped read, empty = decline), and so is the seal
    // (`prepareOffer`): the offer goes sealed to the seller's published key,
    // and a seller with none is sent nothing. Only the browser-edge https
    // policy above is this caller's own.
    return postOffer(endpoint, payload, await agentOfferSending(payload.commitment.seller, sending));
}

interface RaceCandidateState {
    address: Hex;
    item: { id: string; name: string };
    payment: bigint;
    price: string;
    draft: CommitmentPayload;
    /** The blinding values this candidate's draft was built with, for the
     *  raced node (clause key → field → value): drawn for this draft alone,
     *  and kept by the checkout when this candidate wins, so the commit walk
     *  rebuilds the struct it countersigned. */
    blinding: Record<string, Record<string, unknown>>;
    structHash: Hex;
    orderId: string;
    /** The candidate's declared agent REST endpoint — present makes them an
     *  AGENT candidate: drafts POST there (request/reply in one round-trip)
     *  instead of relaying over the wallet coordination channel. */
    endpoint?: string;
}

const DEFAULT_RACE_WINDOW_MS = 30_000;

/**
 * What a race that ends with no winner says. A draft the relay adapter could
 * not send because no push channel is open for this wallet
 * (`RelayCoordinationChannel.noPushChannel`) never reached its seller, so the
 * race says that, never that the seller did not answer. `anyEndpoint`: some
 * candidate was raced at its agent endpoint, which needs no push channel.
 */
export function raceNoWinnerMessage(args: { noPushChannel: boolean; anyEndpoint: boolean; noSealingKey?: number; keyReadFailed?: number }): string {
    const unsent = [
        args.noSealingKey ? `${args.noSealingKey === 1 ? "1 draft was" : `${args.noSealingKey} drafts were`} not sent: the seller publishes no sealing key signed by its wallet, and must publish one before it can be sent a draft.` : "",
        args.keyReadFailed ? `${args.keyReadFailed === 1 ? "1 draft was" : `${args.keyReadFailed} drafts were`} not sent: the seller's member profile could not be read.` : "",
    ].filter(Boolean).join(" ");
    const tail = unsent ? ` ${unsent}` : "";
    if (!args.noPushChannel) return `No candidate countersigned within the race window — try again, or pick a seller directly.${tail}`;
    return args.anyEndpoint
        ? `No candidate countersigned. The sellers with no agent endpoint could not be reached: ${NO_PUSH_CHANNEL_LINE} Pick a seller directly.${tail}`
        : `No seller could be reached: ${NO_PUSH_CHANNEL_LINE} Pick a seller directly.${tail}`;
}

/** The reply-key signatures one race asks of the buyer's wallet, counted
 *  under the condition the signing code uses (`signsReplyKey`): one for each
 *  seller reached through the channel whose profile publishes a sealing key,
 *  asked before the race starts; one for each agent seller whose profile
 *  publishes one, asked by the SDK as the draft goes to its endpoint during
 *  the race; where any such agent seller is in a race whose drafts go out in
 *  their public form, one more if it wins, asked when the draft whole goes to
 *  its endpoint for its countersignature; and, where any such agent seller is
 *  in the race, one more if it wins, asked when the signed order is delivered
 *  to its endpoint. A seller reached through the channel is sent the draft
 *  whole under the reply key signed before the race. */
export interface ReplySignatureCount {
    beforeRace: number;
    duringRace: number;
    atConfirmation: number;
    atDelivery: number;
}

const NO_REPLY_SIGNATURES: ReplySignatureCount = { beforeRace: 0, duringRace: 0, atConfirmation: 0, atDelivery: 0 };

/**
 * The reply-key signatures a race asks of the buyer's wallet, counted where
 * they are signed (`ReplySignatureCount`), and the sellers reached through
 * the channel whose draft carries one. None when the buyer's own profile
 * publishes a key this browser keeps (`signsReplyKey`). A seller counts only
 * when the read of its profile found a key: one with no key, or whose read
 * failed, is sent nothing.
 */
export async function countReplySignatures<D extends { address: string; endpoint?: string | undefined }>(
    holder: WitnessHolder,
    drafts: readonly D[],
    readKey: SealingKeyReader,
    publicFormRace = false,
): Promise<{ count: ReplySignatureCount; channelKeyed: D[] }> {
    const count = { ...NO_REPLY_SIGNATURES };
    const channelKeyed: D[] = [];
    if (!(await signsReplyKey(holder, await readKey(holder.address)))) return { count, channelKeyed };
    for (const d of drafts) {
        // A draft goes only to a key its seller's wallet signed.
        if ((await checkedSealingKey(await readKey(d.address), d.address, holder.chainId)).status !== "present") continue;
        if (d.endpoint) count.duringRace += 1;
        else channelKeyed.push(d);
    }
    count.beforeRace = channelKeyed.length;
    count.atConfirmation = publicFormRace && count.duringRace > 0 ? 1 : 0;
    count.atDelivery = count.duringRace > 0 ? 1 : 0;
    return { count, channelKeyed };
}

const signatures = (n: number) => `${n} signature${n === 1 ? "" : "s"}`;

/** The line that states every reply-key signature a race may ask, before
 *  the first is asked; empty when it asks none. */
export function replyKeySignaturesLine(count: ReplySignatureCount): string {
    const parts: string[] = [];
    if (count.beforeRace > 0) {
        parts.push(`Before the race starts, your wallet asks ${signatures(count.beforeRace)}, one for each seller without an agent endpoint whose profile publishes a sealing key.`);
    }
    if (count.duringRace > 0) {
        parts.push(`${count.beforeRace > 0 ? "During the race it asks" : "During the race your wallet asks"} ${signatures(count.duringRace)}, one for each agent seller whose profile publishes a sealing key, as the draft goes to its endpoint.`);
    }
    if (count.atConfirmation > 0) {
        parts.push("If an agent seller wins, your wallet asks one more signature when the whole order goes to its endpoint for its countersignature.");
    }
    if (count.atDelivery > 0) {
        parts.push("If an agent seller wins, your wallet asks one more signature when the signed order is delivered to its endpoint.");
    }
    if (parts.length === 0) return "";
    parts.push("Each signs a reply key, so the answer comes back sealed to you. None moves any token.");
    return parts.join(" ");
}

/** The line the checkout shows right before the wallet signs the reply key
 *  of the signed order it delivers to an agent winner. */
export const AGENT_DELIVERY_SIGNATURE_LINE =
    "Your wallet now asks one signature: a reply key for the signed order going to the winning agent's endpoint, so its answer comes back sealed to you. It moves no token.";

/** Why the signed order did not reach an agent winner's endpoint, as the
 *  checkout states it: nothing was sent to the endpoint in any of these. */
export function agentDeliveryFailureLine(cause: unknown): string {
    if (cause instanceof SealingKeyReadFailedError) {
        return "The signed order was not delivered to the winning agent's endpoint: the seller's member profile could not be read, so it is not known whether it publishes a sealing key. Nothing was sent to the endpoint.";
    }
    if (cause instanceof NoSealingKeyError) {
        return "The signed order was not delivered to the winning agent's endpoint: the seller's member profile publishes no sealing key, and the seller must publish one first. Nothing was sent to the endpoint.";
    }
    return `The signed order did not reach the winning agent's endpoint: ${extractErrorMessage(cause, "the delivery failed")}.`;
}

export function useDispatchRace() {
    const chainId = useChainId();
    const publicClient = usePublicClient();
    const { data: walletClient } = useWalletClient();
    const handoffSigner = useHandoffMessageSigner();
    const services = useRuntimeServices();
    // How many reply keys the wallet is asked to sign for this run, and
    // when, stated on the page before the first is asked.
    const [replySignatures, setReplySignatures] = useState<ReplySignatureCount>(NO_REPLY_SIGNATURES);

    const [step, setStep] = useState<DispatchRaceStep>("idle");
    const [error, setError] = useState<string | null>(null);
    const [candidates, setCandidates] = useState<RaceCandidateView[]>([]);
    const [result, setResult] = useState<DispatchRaceResult | null>(null);

    // The choreography lives in the SDK's race engine (`startRace` — the one
    // loop, written once); these refs hold only SURFACE state:
    // the drafted candidates (render + winner mapping), the run handle (buyer
    // overrides call its finish), the relay adapter (closed on cleanup), and
    // the window timer (window duration is checkout policy).
    const draftsRef = useRef<RaceCandidateState[]>([]);
    const runRef = useRef<RaceRun | null>(null);
    const relayRef = useRef<RelayCoordinationChannel | null>(null);
    /** The agent endpoints' drafts this run held back: no sealing key, or a
     *  profile that could not be read. */
    const agentNotSentRef = useRef({ noSealingKey: 0, keyReadFailed: 0 });
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    // The wait for a winner's countersignature over the draft whole (a draft
    // that went out in its public form): one window, then the next answer.
    const confirmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [confirming, setConfirming] = useState<Hex | null>(null);
    const ctxRef = useRef<{ nodeId: string; salts: Map<string, bigint>; deadline: bigint; decimals: number } | null>(null);
    const finishedRef = useRef(false);
    // The quotes leg: same choreography, the CANDIDATE sets the price.
    // Set for the run by start(); rendered so the panel can label rows.
    const [quoting, setQuoting] = useState(false);

    const cleanup = useCallback(() => {
        relayRef.current?.close();
        relayRef.current = null;
        if (timerRef.current !== null) {
            clearTimeout(timerRef.current);
            timerRef.current = null;
        }
        if (confirmTimerRef.current !== null) {
            clearTimeout(confirmTimerRef.current);
            confirmTimerRef.current = null;
        }
    }, []);

    /** Render the engine's outcome: the winner becomes the node selection.
     *  Losing countersignatures need no cancellation — they expire inert at
     *  the struct deadline. */
    const applyOutcome = useCallback((outcome: RaceOutcome) => {
        if (finishedRef.current) return;
        finishedRef.current = true;
        // Read before cleanup releases the adapter: whether a draft was never
        // sent because no push channel is open for this wallet.
        const relayNotSent: RelayNotSent = relayRef.current?.notSent() ?? { noPushChannel: false, noSealingKey: 0, keyReadFailed: 0 };
        // The agent endpoints' drafts held back for the same two reasons.
        const notSent: RelayNotSent = {
            noPushChannel: relayNotSent.noPushChannel,
            noSealingKey: relayNotSent.noSealingKey + agentNotSentRef.current.noSealingKey,
            keyReadFailed: relayNotSent.keyReadFailed + agentNotSentRef.current.keyReadFailed,
        };
        const noPushChannel = notSent.noPushChannel;
        cleanup();
        setConfirming(null);
        const ctx = ctxRef.current;
        const winner = outcome.winner;
        if (!ctx || !winner || !winner.reply.sellerSig) {
            setError(raceNoWinnerMessage({
                noPushChannel,
                anyEndpoint: draftsRef.current.some((d) => d.endpoint),
                noSealingKey: notSent.noSealingKey,
                keyReadFailed: notSent.keyReadFailed,
            }));
            setStep("error");
            return;
        }
        const state = draftsRef.current.find((d) => hexEqual(d.address, winner.draft.commitment.seller as Hex));
        if (!state) {
            setError("The winning reply does not match any drafted candidate.");
            setStep("error");
            return;
        }
        // The committed figures come from the winner's REPLY: identical to the
        // draft on the race leg (exact-match verification), the candidate's
        // quote on the quotes leg (reconstruction-verified). The final walk
        // rebuilds at this price and must hash to this struct.
        setResult({
            nodeId: ctx.nodeId,
            selection: {
                seller: state.address,
                price: tokenFigure(winner.reply.commitment.payment, ctx.decimals),
                item: state.item,
            },
            race: { structHash: hashCommitmentStruct(winner.reply.commitment) as Hex, sellerSig: winner.reply.sellerSig as Hex },
            reply: winner.reply,
            salt: (nodeId: string) => {
                const s = ctx.salts.get(nodeId);
                if (s === undefined) throw new Error(`No race salt for process design node "${nodeId}" — the race fixed a salt for every node at draft time.`);
                return s;
            },
            deadline: ctx.deadline,
            blinding: state.blinding,
            endpoint: state.endpoint,
        });
        setStep("done");
    }, [cleanup]);

    /**
     * Run the race for ONE unbound node. `checkout` must already carry the
     * buyer's selections for every OTHER unbound node (the dry walk refuses a
     * node with no counterparty) — racing several positions is sequential
     * composition: each winner enters `subOrderSelections` before the next
     * race starts.
     *
     * All knobs are checkout-time buyer policy, never stored: `windowMs` (how
     * long to wait), `maxCandidates` (race only the k best-priced), and
     * `quote` — the RFQ leg: drafts go out at the buyer's CEILING with the
     * priced fields derived from the built agreement (spec-routed, no clause
     * named), candidates set the price, and replies verify by
     * reconstruction instead of exact match.
     */
    const start = useCallback(async (args: {
        checkout: Omit<ProcessDesignCheckoutParams, "salt" | "deadline" | "subOrderRace">;
        racedNodeId: string;
        windowMs?: number;
        maxCandidates?: number;
        quote?: { ceiling: bigint };
    }) => {
        const { checkout, racedNodeId } = args;
        const core = CONTRACTS.core as Hex | undefined;
        if (!core) throw new Error("Core contract address is not configured.");
        setError(null);
        setResult(null);
        finishedRef.current = false;
        runRef.current = null;
        try {
            setStep("drafting");
            const hydrated = checkout.processDesign.hydratedProcessDesign;
            const specs = specSource();

            // The candidate set, resolved fresh here: the members whose
            // profiles bind this process design and whose catalogs can price the node.
            const priced = pricedRaceCandidates({ checkout, racedNodeId, maxCandidates: args.maxCandidates });
            if (priced.length === 0) {
                throw new Error("No registered member that has bound this process design lists an item that prices this order — nothing to race.");
            }
            // Route each candidate — through the DID-verifying resolver where a
            // DID is declared — in parallel: a slow or hostile document host
            // costs its own candidate the endpoint, never the race.
            const routed = await Promise.all(priced.map(async (c) => ({
                ...c,
                endpoint: await resolveAgentEndpoint(c.services, c.address, chainId),
            })));
            setQuoting(!!args.quote);

            // Fix the reproduction inputs ONCE: a salt per process design node and a
            // single deadline. Every dry walk and the final checkout use them.
            const deadline = await chainDeadline();
            const salts = new Map<string, bigint>(
                hydrated.processDesign.agreements.map((a) => [a.id, generateSalt()]),
            );
            const saltFn = (nodeId: string) => {
                const s = salts.get(nodeId);
                if (s === undefined) throw new Error(`No race salt for process design node "${nodeId}".`);
                return s;
            };
            ctxRef.current = { nodeId: racedNodeId, salts, deadline, decimals: checkout.tokenDecimals };

            const drafts = await draftRaceCandidates({
                checkout, racedNodeId, candidates: routed, quote: args.quote, salt: saltFn, deadline, chainId,
            });
            draftsRef.current = drafts;
            setCandidates(drafts.map((d) => ({ address: d.address, itemName: d.item.name, payment: d.payment, replied: false })));

            // Each member's profile is read once for the run: the sealing key
            // each draft is sealed to, and the buyer's own.
            const holder = { address: checkout.buyer, chainId };
            agentNotSentRef.current = { noSealingKey: 0, keyReadFailed: 0 };
            const profiles = new Map<string, Promise<NetworkRead<MemberProfileMetadata>>>();
            const readProfile = (member: string) => {
                const key = member.toLowerCase();
                let read = profiles.get(key);
                if (!read) {
                    read = readCheckedMemberProfile(publicClient, chainId, member);
                    profiles.set(key, read);
                }
                return read;
            };
            const readKey = async (member: string) => sealingKeyOf(await readProfile(member));
            // A buyer whose profile publishes no sealing key this browser
            // keeps signs a reply key for each sealed draft: before the race
            // for a seller reached through the channel, during it (by the
            // SDK, `agentOfferSending`) for an agent seller, and once more at
            // the delivery of the signed order to an agent winner. The page
            // states every one before the wallet asks the first, counted under
            // the condition the signing code uses (`signsReplyKey`).
            const replies = new Map<string, SealedReplyKey>();
            const { count, channelKeyed } = await countReplySignatures(
                holder,
                drafts,
                readKey,
                drafts.some((d) => candidateForm(d.draft, specs) !== d.draft),
            );
            if (count.beforeRace + count.duringRace > 0) {
                if (!handoffSigner) throw new Error("Connect a wallet that can sign: each sealed draft carries a reply key your wallet signs.");
                setReplySignatures(count);
                setStep("signing");
                // Let the line render before the wallet asks.
                await sleep(0);
                for (const d of channelKeyed) {
                    replies.set(d.address.toLowerCase(), await signReplyKey({ payload: d.draft, holder, recipientAddress: d.address, signer: handoffSigner }));
                }
            }
            const agentSending: AgentOfferSending = {
                readProfile,
                holder,
                signer: handoffSigner,
            };

            // THE race — the SDK engine runs the one choreography
            // (fan-out, verification, arrival-order accumulation, selection);
            // this surface supplies only the per-candidate channel and renders
            // progress. Candidate routing is the profile-keyed rule:
            //   - AGENT candidate (an endpoint from `resolveAgentEndpoint` —
            //     DID-verified where declared): the offer wire — POST to it
            //     behind the browser-edge https guard. Mixed pairings are
            //     exactly this branch.
            //   - wallet candidate: the relay adapter — the handoff family's
            //     pre-commit cell speaking `CoordinationChannel`.
            setStep("racing");
            const relay = createRelayCoordinationChannel({
                handoffMessaging: services.handoffMessaging,
                senderAddress: checkout.buyer,
                walletClient: walletClient ?? null,
                chainId,
                readKey,
                replyFor: (seller) => replies.get(seller.toLowerCase()),
            });
            relayRef.current = relay;
            const channelFor = (draft: CommitmentPayload) => {
                const d = draftsRef.current.find((s) => s.draft === draft);
                if (d?.endpoint) {
                    const endpoint = d.endpoint;
                    return {
                        sendOffer: async (_seller: Hex, dr: CommitmentPayload) => {
                            try {
                                return await postToAgentEndpoint(endpoint, dr, agentSending);
                            } catch (cause) {
                                // Nothing left the page: counted, so the
                                // race's end says why this seller had no draft.
                                if (cause instanceof NoSealingKeyError) agentNotSentRef.current.noSealingKey += 1;
                                else if (cause instanceof SealingKeyReadFailedError) agentNotSentRef.current.keyReadFailed += 1;
                                throw cause;
                            }
                        },
                    };
                }
                return relay;
            };
            const windowMs = args.windowMs ?? DEFAULT_RACE_WINDOW_MS;
            // `specs` says which clauses are private: a draft holding one
            // goes to each candidate in its public form, and only the winner
            // receives it whole (`startRace`).
            const run = startRace(channelFor, drafts.map((d) => d.draft), { chainId, core, specs }, {
                quote: !!args.quote,
                onConfirming: (seller) => {
                    setConfirming(seller as Hex);
                    if (confirmTimerRef.current !== null) clearTimeout(confirmTimerRef.current);
                    confirmTimerRef.current = setTimeout(() => run.skip(), windowMs);
                },
                onReply: (r) => {
                    const seller = r.draft.commitment.seller as Hex;
                    setCandidates((prev) => prev.map((c) =>
                        hexEqual(c.address, seller)
                            ? { ...c, replied: true, payment: r.reply.commitment.payment }
                            : c,
                    ));
                },
            });
            runRef.current = run;
            // A reset or a new start drops this run: its outcome, still to
            // come while a winner is confirmed, renders nothing.
            void run.done.then((outcome) => { if (runRef.current === run) applyOutcome(outcome); });
            timerRef.current = setTimeout(() => run.finish(), windowMs);
        } catch (e: unknown) {
            cleanup();
            finishedRef.current = true;
            setError(extractErrorMessage(e, "The race could not start"));
            setStep("error");
        }
    }, [chainId, publicClient, walletClient, handoffSigner, services, applyOutcome, cleanup]);

    /** Buyer override: close the race now on the best reply so far. */
    const selectNow = useCallback(() => { runRef.current?.finish(); }, []);
    /** Buyer override: choose a specific countersigner instead of the cheapest. */
    const pick = useCallback((candidate: Hex) => { runRef.current?.finish(candidate); }, []);

    const reset = useCallback(() => {
        cleanup();
        finishedRef.current = false;
        draftsRef.current = [];
        runRef.current = null;
        ctxRef.current = null;
        setStep("idle");
        setError(null);
        setCandidates([]);
        setResult(null);
        setQuoting(false);
        setConfirming(null);
        setReplySignatures(NO_REPLY_SIGNATURES);
    }, [cleanup]);

    const repliedCount = candidates.filter((c) => c.replied).length;
    return { step, error, candidates, repliedCount, result, quoting, confirming, replySignatures, start, selectNow, pick, reset };
}
