/**
 * The disagreements the event cache found between the page's endpoint and
 * the connected wallet's service (`lib/core/eventCache.ts`), for a React
 * reader. Imports no wallet code.
 *
 * A reader whose rows are display, never a party's act, passes the array to
 * its read effect's dependencies (`useHistoryDisagreements()`): a disagreement
 * found after its rows were shown makes it read again, and that read fails
 * (`HistoryDisagreementError`), so rows a later comparison put in doubt leave
 * the screen. A reader that serves a party's act does not, and keeps its rows.
 */

import { useMemo, useSyncExternalStore } from "react";
import { hexEqual } from "@/lib/shared/evm";
import { historyDisagreements, subscribeHistoryDisagreements, type HistoryDisagreement } from "./eventCache";

const NONE: readonly HistoryDisagreement[] = [];
const none = () => NONE;

/** Every disagreement found with the present second reader; a new array each
 *  time one is found or forgotten. */
// lint-allow-duplicate-symbol: the React subscription over the event cache's `historyDisagreements`, which holds the state
export function useHistoryDisagreements(): readonly HistoryDisagreement[] {
    return useSyncExternalStore(subscribeHistoryDisagreements, historyDisagreements, none);
}

/** The disagreements over the events named `eventNames`, of the contracts
 *  `contracts` when given (any contract when not). */
export function disagreementsAmong(
    all: readonly HistoryDisagreement[],
    eventNames: readonly string[],
    contracts?: readonly (string | null | undefined)[],
): HistoryDisagreement[] {
    return all.filter((d) =>
        eventNames.includes(d.eventName)
        && (contracts === undefined || contracts.some((c) => !!c && hexEqual(c, d.contract))));
}

/** `useHistoryDisagreements`, narrowed to some events (`disagreementsAmong`). */
export function useHistoryDisagreementsAmong(
    eventNames: readonly string[],
    contracts?: readonly (string | null | undefined)[],
): HistoryDisagreement[] {
    const all = useHistoryDisagreements();
    const namesKey = eventNames.join(",");
    const contractsKey = contracts?.map((c) => c ?? "").join(",");
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return useMemo(() => disagreementsAmong(all, eventNames, contracts), [all, namesKey, contractsKey]);
}
