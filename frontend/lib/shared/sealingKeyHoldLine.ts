/**
 * The sentence a party reads when nothing leaves because the counterparty's
 * member profile gave no usable sealing key. One read decides it
 * (`checkedSealingKey`, `lib/data/handoff/sealedOrders.ts`); every surface
 * that shows the hold takes its words from here.
 */

import { NoSealingKeyError, SealingKeyReadFailedError, UnboundSealingKeyError } from "@/lib/data/handoff/sealedOrders";

/** Why nothing leaves: the profile could not be read, it publishes no sealing
 *  key, or it publishes one its wallet did not sign. */
export type SealingKeyHold = "read-failed" | "no-key" | "unbound-key";

/** The hold a send or a copy ran into, or null for any other failure. The
 *  unsigned key's error extends the missing key's, so it is asked first. */
export function sealingKeyHoldOf(error: unknown): SealingKeyHold | null {
    if (error instanceof UnboundSealingKeyError) return "unbound-key";
    if (error instanceof NoSealingKeyError) return "no-key";
    if (error instanceof SealingKeyReadFailedError) return "read-failed";
    return null;
}

/** What a line about a seller that got nothing says of its key, by case. */
export const SELLER_KEY_LACK: Record<Exclude<SealingKeyHold, "read-failed">, string> = {
    "no-key": "the seller publishes no sealing key, and must publish one first",
    "unbound-key": "the seller publishes a sealing key its wallet did not sign, and must publish it again, signed by its wallet",
};

/** What is held back: a seller's answer before it signs (`answer`), a signed
 *  order waiting to go (`order`), or a send or copy that was just tried
 *  (`attempt`). */
export type SealingKeyHeld = "answer" | "order" | "attempt";

const NOT_SENT: Record<SealingKeyHeld, string> = {
    answer: "Your answer is not sent",
    order: "This order is not sent",
    attempt: "Nothing was sent or copied",
};

const UNREAD: Record<SealingKeyHeld, string> = {
    answer: "so it is not known where your answer would go. Nothing is signed or sent until it is read.",
    order: "so it is not known whether it publishes a sealing key. Nothing is sent until it is read.",
    attempt: "so it is not known whether it publishes a sealing key. Nothing was sent or copied; try again.",
};

/** The hold's sentence. `name` is the counterparty as the surface shows it. A
 *  member publishes its sealing key from its member profile's Agents page, so
 *  the unsigned-key remedy names that page. */
export function sealingKeyHoldLine(hold: SealingKeyHold, name: string, held: SealingKeyHeld): string {
    switch (hold) {
        case "read-failed":
            return `${name}'s member profile could not be read, ${UNREAD[held]}`;
        case "no-key":
            return `${NOT_SENT[held]}: ${name} must publish its sealing key in its member profile first.`;
        case "unbound-key":
            return `${NOT_SENT[held]}: the sealing key in ${name}'s member profile is not signed by its wallet, so it may not be theirs. They must publish it again from their member profile's Agents page.`;
    }
}
