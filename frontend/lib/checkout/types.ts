/**
 * Commerce service types — the abstraction boundary between UI and chain.
 *
 * Components consume `useCommerce()` for identity and `useCheckout(token)` for
 * the full checkout lifecycle. Nothing downstream of these hooks imports from
 * wagmi directly.
 */

import type { OrderPreview } from "@/lib/checkout/orderPreview";
import type { ContractCall } from "@/lib/shared/contractWrite";
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";
import type { BuyerFundingRequest, NotSentReason, OrderFlowStep } from "@/lib/checkout/orderCommitmentFlow";

// ── Identity ────────────────────────────────────────────────────


export interface CommerceIdentity {
    address: `0x${string}` | undefined;
    isConnected: boolean;
    chainId: number;
}

// ── Token state ─────────────────────────────────────────────────

interface TokenState {
    balance: bigint | undefined;
    decimals: number | undefined;
}

// ── Authorization (ERC-20 approve) ──────────────────────────────

interface AuthorizationState {
    isPending: boolean;
    isConfirming: boolean;
    isSuccess: boolean;
    /** The latest authorization ended without confirming (refused or failed). */
    isError: boolean;
}

// ── Order flow ──────────────────────────────────────────────────

interface OrderFlowState {
    step: OrderFlowStep;
    error: string | null;
    payload: CommitmentPayload | null;
}

// ── useCheckout return type ─────────────────────────────────────

export interface CheckoutHandle {
    // Token state
    balance: bigint | undefined;
    /** The token's on-chain `decimals()`; undefined until the chain has answered. Nothing is
     *  priced, parsed or shown as a magnitude before it lands. */
    decimals: number | undefined;

    // Authorization
    needsAuthorization: (amount: bigint) => boolean;
    authorize: (amount: bigint) => void;
    /** The approve call `authorize` sends for `amount`, whose gas cost the
     *  page shows before the act; null while the token, the spender or the
     *  wallet is unknown. */
    authorizationCall: (amount: bigint) => ContractCall | null;
    authorization: AuthorizationState;

    // Order placement — the buyer signs each previewed order through the SAME
    // confirm gate the seller's accept uses (no checkout-only bypass):
    //   signRoot:     signs the root and surfaces its payload to the share
    //                 panel; the buyer relays it (XMTP / QR / copy) from there.
    //   signAndShare: signs + relays a sub-order to its bound seller in one step.
    // The optional funding request attaches a witness-signed swap-funded bond
    // leg to the payload (the buyer swaps into their bond from another accepted
    // token; broadcast routes through the swap-and-commit coordinator).
    // signAndShare's opts carry a race winner's countersignature — the relayed
    // payload then holds BOTH signatures and arrives commit-ready; their
    // `onNotSent` is told of a sub-order signed and kept, not sent, and why
    // (`NotSentReason`).
    signRoot: (preview: OrderPreview, funding?: BuyerFundingRequest) => Promise<CommitmentPayload>;
    signAndShare: (preview: OrderPreview, funding?: BuyerFundingRequest, opts?: { sellerSig?: `0x${string}`; onNotSent?: (payload: CommitmentPayload, reason: NotSentReason) => void }) => Promise<CommitmentPayload>;
    // Quotes the swap leg of every order of one checkout before its first
    // signature and refuses a sum of caps above the allowance; the returned
    // request carries each order's quote to its sign.
    quoteBuyerFunding: (previews: readonly OrderPreview[], funding: BuyerFundingRequest) => Promise<BuyerFundingRequest>;

    // Order status
    order: OrderFlowState;
    resetOrder: () => void;
}
