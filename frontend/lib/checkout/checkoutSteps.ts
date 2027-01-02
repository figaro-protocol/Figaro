/**
 * checkoutSteps.ts — the strip of an order's acts, derived from the order
 * flow's state (`OrderFlowStep`, `orderCommitmentFlow.ts`) and stored
 * nowhere. The checkout draws the buyer's strip, `/sign` the seller's, both
 * through the one `StepIndicator`.
 *
 * What the strip does not show: the flow has one state for the whole
 * checkout, so the sub-orders a checkout signs in walk order
 * (`processDesignCheckout.ts`) and a swap-funded bond's leg have no act of their
 * own here. `error` is no act: on an error the strip marks none, and the
 * error line beside it says what failed.
 */
import type { OrderFlowStep } from "@/lib/checkout/orderCommitmentFlow";

export interface OrderActsStrip {
    steps: readonly { id: string; label: string }[];
    /** The act the flow is in; null when it is in none (an error). */
    current: string | null;
}

const APPROVE = { id: "approve", label: "Approve your bond" } as const;
/** The last act as a seller reads it. */
const BUYER_CLOSES = { id: "close", label: "Buyer closes the process" } as const;

const BUYER_ACTS = [
    APPROVE,
    { id: "sign", label: "Sign the order" },
    { id: "send", label: "Send it to the seller" },
    { id: "seller", label: "Seller signs, order committed" },
    { id: "close", label: "You close the process" },
] as const;

/** The buyer's acts at checkout. The buyer signs, then sends the signed
 *  order from the share panel (`awaiting-seller`); the seller counter-signs
 *  and the order is committed; the buyer closes the process later, on the
 *  order's page. */
export function buyerCheckoutStrip(step: OrderFlowStep, approving: boolean): OrderActsStrip {
    const current = ((): string | null => {
        switch (step) {
            case "idle": return "approve";
            case "signing": return "sign";
            case "sharing":
            case "awaiting-seller": return "send";
            case "committing": return "seller";
            case "done": return "close";
            // A race's returned offer waits on the buyer's choice at /sign's
            // candidate side, never on this page; an error is no act.
            case "awaiting-buyer":
            case "error": return null;
        }
    })();
    return { steps: BUYER_ACTS, current: approving ? "approve" : current };
}

const SELLER_ACTS = [
    APPROVE,
    { id: "sign", label: "Counter-sign" },
    { id: "commit", label: "Order committed" },
    BUYER_CLOSES,
] as const;

const OFFER_ACTS = [
    APPROVE,
    { id: "sign", label: "Counter-sign the offer" },
    { id: "return", label: "Return it to the buyer" },
    { id: "buyer", label: "Buyer chooses and commits" },
    BUYER_CLOSES,
] as const;

/** The seller's acts at `/sign`, on the live path: a buyer-signed order
 *  (counter-sign, and the order is committed) or an offer (a race draft or a
 *  request for a quote: counter-sign, return it, and the buyer chooses and
 *  commits). `approved` is true once the page has seen the bond's approval
 *  land. */
export function sellerSignStrip(
    step: OrderFlowStep,
    { offer, approved }: { offer: boolean; approved: boolean },
): OrderActsStrip {
    const current = ((): string | null => {
        switch (step) {
            case "idle": return approved ? "sign" : "approve";
            case "signing": return "sign";
            case "sharing": return offer ? "return" : null;
            case "awaiting-buyer": return offer ? "buyer" : null;
            case "committing": return offer ? "buyer" : "commit";
            case "done": return "close";
            case "awaiting-seller":
            case "error": return null;
        }
    })();
    return { steps: offer ? OFFER_ACTS : SELLER_ACTS, current };
}
