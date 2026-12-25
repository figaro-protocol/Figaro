/**
 * `HistoryDisagreementNotice`: the line one place of a page shows when the
 * connected wallet's service and the page's endpoint return different events
 * that place reads.
 *
 * Proves: with no disagreement nothing renders; a disagreement over another
 * event, or over the same event of another contract, renders nothing; a
 * disagreement over an event the place reads renders the lead, the event and
 * its contract, that the page cannot tell which is complete, and both ways
 * out, naming neither service as right; it goes when the disagreement goes;
 * with no contracts given, any contract's event counts. Does not prove: which
 * page places it where (`OrderTimelineView`, `ReclaimStakeRow`,
 * `ViewProcessDesignClient`).
 */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";

type D = { contract: string; eventName: string; report: unknown };
const store = vi.hoisted(() => ({ all: [] as D[], listeners: new Set<() => void>() }));

vi.mock("@/lib/core/eventCache", () => ({
    historyDisagreements: () => store.all,
    subscribeHistoryDisagreements: (l: () => void) => {
        store.listeners.add(l);
        return () => store.listeners.delete(l);
    },
}));

import { HistoryDisagreementNotice } from "@/components/runtime/HistoryDisagreementNotice";

const COORD = "0x00000000000000000000000000000000000a7701";
const OTHER = "0x00000000000000000000000000000000000a7702";

function set(next: D[]) {
    act(() => {
        store.all = next;
        for (const l of store.listeners) l();
    });
}

afterEach(() => {
    store.all = [];
});

const notice = (contracts?: string[]) => (
    <HistoryDisagreementNotice
        lead="The attestations below are shown as this page's endpoint returned them."
        eventNames={["Attestation"]}
        contracts={contracts}
        testId="notice"
    />
);

describe("HistoryDisagreementNotice", () => {
    it("renders nothing while the two agree", () => {
        render(notice([COORD]));
        expect(screen.queryByTestId("notice")).toBeNull();
    });

    it("renders nothing for another event, or for the same event of another contract", () => {
        render(notice([COORD]));
        set([{ contract: COORD, eventName: "OrderCommitted", report: {} }, { contract: OTHER, eventName: "Attestation", report: {} }]);
        expect(screen.queryByTestId("notice")).toBeNull();
    });

    it("names the event and its contract, names neither as right, gives both ways out, and goes with the disagreement", () => {
        render(notice([COORD]));
        set([{ contract: COORD.toUpperCase().replace("0X", "0x"), eventName: "Attestation", report: {} }]);
        const line = screen.getByTestId("notice");
        expect(line).toHaveTextContent("The attestations below are shown as this page's endpoint returned them.");
        expect(line).toHaveTextContent("return different events from this chain's history: Attestation of 0x0000…7701.");
        expect(line).toHaveTextContent("This page cannot tell which of the two is complete.");
        expect(line).toHaveTextContent("enter your own endpoint at /endpoints");
        expect(line).toHaveTextContent("change your wallet's network endpoint or disconnect your wallet");
        set([]);
        expect(screen.queryByTestId("notice")).toBeNull();
    });

    it("counts any contract's event when no contracts are given", () => {
        render(notice());
        set([{ contract: OTHER, eventName: "Attestation", report: {} }]);
        expect(screen.getByTestId("notice")).toBeInTheDocument();
    });
});
