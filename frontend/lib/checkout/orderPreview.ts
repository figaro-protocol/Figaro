/**
 * orderPreview.ts — the BUYER's preview, before signing.
 *
 * Turns a localStorage draft into the order the buyer is about to sign: it
 * builds the agreement and its merkle root LOCALLY and assembles the UNSIGNED
 * commitment (chain-time deadline + salt). It is NOT final, so it is NOT pinned
 * to IPFS — pinning happens only once the order is signed (orderSignedAndShared).
 *
 * This file also owns the CONFIRM GATE: the singleton that pauses signing —
 * and the standalone commit broadcast — until the human has seen the
 * human-readable terms next to the 32-byte checkoutHash they bind to. The
 * gate is SHARED — the buyer's preview here, the seller's preview
 * (orderPendingSellerSignature), and the both-sigs broadcast are the same
 * gate over different term sources.
 */
import {
    computeDeadline,
    type Agreement,
    type Commitment,
    type Hex,
    type ResolutionUniverse,
} from "@figaro-protocol/sdk";
import { publicClient } from "@/lib/shared/publicClient";
import type { OrderFeeConfirmation } from "@/lib/fee/orderFee";

// ── The buyer's preview (what the confirm gate + sign flow consume) ─────────
// Built by the checkout walk (`assemblyCheckout` drives the SDK's
// reconstructOrdersFromProcessDesign and shapes each realized order into this).

export interface OrderPreview {
    agreement: Agreement;
    checkoutHash: Hex;
    /** The unsigned commitment the buyer is about to sign. */
    commitment: Commitment;
    /** The public forms of the agreements of the orders this one follows,
     *  relayed beside it so its seller can check its edges
     *  (`CommitmentPayload.followed`). Absent for an order that follows none. */
    followed?: Agreement[];
    /** The path the buyer picked at checkout (`offeredPaths`): its contract's
     *  EIP-712 domain is the one the order is signed under. Absent, the
     *  direct path. */
    path?: ResolutionUniverse;
}

/**
 * Commitment deadline from CHAIN time. `block.timestamp` is the clock FigaroCore
 * checks (FigaroCore's DeadlineExpired guard); a wall-clock deadline silently
 * expires whenever the device clock and the chain disagree (a skewed device on
 * mainnet; a time-traveled devnet). NO wall-clock fallback:
 * if the chain can't be read, the order can't be built either —
 * fail loudly here rather than sign a deadline FigaroCore may judge by a
 * different clock.
 */
export async function chainDeadline(ttlSeconds = 3600n): Promise<bigint> {
    const block = await publicClient.getBlock({ blockTag: "latest" });
    return block.timestamp + ttlSeconds;
}

// ── Confirm gate (shared: sign AND commit, both parties) ────────────────────
//
// Threat-model 🟡 (UI ↔ wallet). The wallet prompt for an EIP-712 Commitment
// shows only the checkoutHash (a 32-byte merkle root); the prompt for the
// commit broadcast shows an opaque transaction. Neither lets the party verify
// the terms they're binding to. This store + its Provider + Modal close the
// gap: every sign goes through `requestSignConfirmation` and every standalone
// broadcast through `requestCommitConfirmation`; each posts a pending preview;
// the Provider renders the human-readable terms next to the hash; the user
// confirms or cancels; only then does the wallet open.
// Singleton + global Provider avoids placing a modal at every call site.

/** Which wallet act the confirmation gates — the modal words itself by this. */
export type ConfirmationIntent = "sign" | "commit";

/** A swap-funded bond leg, surfaced in the SAME confirm as the agreement so
 *  `maxInput` (the Permit2 cap) is reviewed on the Figaro side, not only in
 *  the wallet's native prompt: the leg the party is about to witness-sign, or
 *  a leg already signed that the send carries. */
export interface SwapConfirmationDetails {
    inputToken: string;
    currency: string;
    /** The maximum input the swap may consume — the figure being authorized. */
    maxInput: bigint;
    /** The slippage margin `maxInput` carries over the venue's quote, in basis
     *  points: set by the party in the funding-token chooser before the quote,
     *  shown here read-only so what is reviewed is what is signed. Absent on
     *  a leg already signed: the margin is no witness field, so the leg does
     *  not carry it. */
    slippageBps?: number;
    /** The party the leg pulls from, whose input-token balance the modal
     *  shows against `maxInput` (the coordinator pulls the whole cap through
     *  Permit2). */
    party: string;
}

export interface PendingPreview {
    id: number;
    intent: ConfirmationIntent;
    commitment: Commitment;
    /** May be null when the agreement isn't recoverable; the modal still shows
     *  the commitment fields and the hash, and should warn when it's missing. */
    agreement: Agreement | null;
    /** Present when this order's bond is swap-funded — the modal shows the swap
     *  leg alongside the agreement so one confirm covers both signatures. */
    swap?: SwapConfirmationDetails | null;
    /** The legs already signed that the send carries — every one is shown. */
    carriedSwaps?: readonly SwapConfirmationDetails[];
    /** The order fee this site sends with a direct-path commit from this
     *  wallet, its shares and how each recipient was checked. Absent when
     *  this wallet sends no commit (a sign whose send is the counterparty's,
     *  or the batch path). */
    fee?: OrderFeeConfirmation | null;
}

/**
 * Thrown when a confirmation is requested while another is still open. The gate
 * is a singleton (one modal at a time), so an overlapping request cannot be
 * shown — but it is NOT a user cancel, and a caller must never surface it as
 * one. Surfaced as one, the order disappears under a misleading
 * "Signing canceled by user."
 */
export class SignConfirmationBusyError extends Error {
    constructor() {
        super("A signing confirmation is already open — finish or cancel it first.");
        this.name = "SignConfirmationBusyError";
    }
}

type Subscriber = (pending: PendingPreview | null) => void;

let nextId = 1;
let current: PendingPreview | null = null;
let resolveCurrent: ((approved: boolean) => void) | null = null;
const subscribers = new Set<Subscriber>();
let testMode: "auto-approve" | "auto-reject" | null = null;

function emit(): void {
    for (const s of subscribers) s(current);
}

function requestConfirmation(
    intent: ConfirmationIntent,
    commitment: Commitment,
    agreement: Agreement | null,
    swap: SwapConfirmationDetails | null = null,
    carriedSwaps: readonly SwapConfirmationDetails[] = [],
    fee: OrderFeeConfirmation | null = null,
): Promise<boolean> {
    if (testMode === "auto-approve") return Promise.resolve(true);
    if (testMode === "auto-reject") return Promise.resolve(false);
    // Occupied: one modal at a time. Reject DISTINCTLY — never the `false` a
    // cancel returns, or the caller drops the order under a false "canceled".
    if (current !== null) return Promise.reject(new SignConfirmationBusyError());
    return new Promise<boolean>((resolve) => {
        current = { id: nextId++, intent, commitment, agreement, swap, carriedSwaps, fee };
        resolveCurrent = (approved) => {
            current = null;
            resolveCurrent = null;
            emit();
            resolve(approved);
        };
        emit();
    });
}

/**
 * Request confirmation before signing. Resolves `true` on Confirm, `false` on
 * Cancel. The Provider must be mounted; otherwise the promise pends forever.
 * When the bond is swap-funded, pass `swap` so the modal surfaces the swap leg
 * (its `maxInput`) alongside the agreement — one confirm gates BOTH the
 * commitment sign and the Permit2 witness sign that follows. Pass
 * `carriedSwaps` for every leg already signed that the send will carry, and
 * `fee` when this wallet sends the commit right after the sign.
 */
export function requestSignConfirmation(
    commitment: Commitment,
    agreement: Agreement | null,
    swap: SwapConfirmationDetails | null = null,
    carriedSwaps: readonly SwapConfirmationDetails[] = [],
    fee: OrderFeeConfirmation | null = null,
): Promise<boolean> {
    return requestConfirmation("sign", commitment, agreement, swap, carriedSwaps, fee);
}

/**
 * Request confirmation before broadcasting an already fully-signed commitment
 * on-chain — the standalone COMMIT step, the moment both bonds lock. Same
 * gate, same modal, commit wording. `carriedSwaps` lists every swap leg the
 * broadcast carries, so each is reviewed before it is sent, and `fee` the
 * order fee a direct-path commit sends with it.
 */
export function requestCommitConfirmation(
    commitment: Commitment,
    agreement: Agreement | null,
    carriedSwaps: readonly SwapConfirmationDetails[] = [],
    fee: OrderFeeConfirmation | null = null,
): Promise<boolean> {
    return requestConfirmation("commit", commitment, agreement, null, carriedSwaps, fee);
}

/** Provider calls this on Confirm. */
export function confirmPendingSign(): void {
    resolveCurrent?.(true);
}

/** Provider calls this on Cancel / dismiss. */
export function cancelPendingSign(): void {
    resolveCurrent?.(false);
}

/** Provider subscribes for `current` updates; returns an unsubscribe fn. */
export function subscribeToPendingSign(fn: Subscriber): () => void {
    subscribers.add(fn);
    fn(current);
    return () => {
        subscribers.delete(fn);
    };
}

/** Test-only: reset the singleton to a clean state. @internal */
export function _resetSignPreviewStore_TESTING_ONLY(): void {
    if (resolveCurrent) resolveCurrent(false);
    current = null;
    resolveCurrent = null;
    subscribers.clear();
    nextId = 1;
    testMode = null;
}

/** Test-only: skip the modal and resolve immediately (set in the vitest setup). @internal */
export function _setSignPreviewMode_TESTING_ONLY(
    mode: "auto-approve" | "auto-reject" | null,
): void {
    testMode = mode;
}
