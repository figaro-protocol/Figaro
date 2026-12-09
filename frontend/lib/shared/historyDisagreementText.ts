/**
 * The words a page uses when the connected wallet's service and the page's
 * endpoint return different events from the chain's history
 * (`HistoryDisagreement`, `lib/core/eventCache.ts`). Neither service is named
 * as right: the page cannot tell which is complete. Structural over the
 * disagreement, so this tier imports nothing above it.
 */

import { truncateHex } from "./formatHex";

/** One contract event two services disagree on. */
export type DisagreedEvent = { readonly eventName: string; readonly contract: string };

/** Each contract event once, by its event name and its contract's address. */
export function disagreedEventsLabel(events: readonly DisagreedEvent[]): string {
    return [...new Set(events.map((d) => `${d.eventName} of ${truncateHex(d.contract)}`))].join(", ");
}

/** What the two services do, and the way out of each case, in plain words. */
export function historyDisagreementSentence(events: readonly DisagreedEvent[]): string {
    return `Your wallet's service and this page's endpoint return different events from this chain's history: `
        + `${disagreedEventsLabel(events)}. This page cannot tell which of the two is complete. `
        + `If this page's endpoint is the one that falls short, enter your own endpoint at /endpoints. `
        + `If your wallet's service is the one that falls short, change your wallet's network endpoint or disconnect your wallet.`;
}
