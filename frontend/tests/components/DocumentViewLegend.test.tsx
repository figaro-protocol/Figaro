/**
 * DocumentView's legend — the financial statements' labels (Σ2P, Σ2G, the
 * claims, the cash-flow kinds) explained on screen, from the legend the
 * projection carries. The renderer knows no genre: a document without a
 * legend draws none.
 */
import React from "react";
import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { DocumentView } from "@/app/(app)/audit/_components/DocumentView";
import { statementsDocument } from "@/lib/data/audit/documentProjection";
import { FINANCIAL_STATEMENT_LEGEND, projectFinancialStatements } from "@figaro-protocol/sdk/derive";
import { OrderState, orderFromSdk } from "@/lib/core/store";
import type { Order as SdkOrder } from "@figaro-protocol/sdk";

const BACKING = { boundary: "protocol-enforced", source: "derived at read time from the order events" } as const;

const PROCESS = `0x${"ab".repeat(32)}` as const;
// A sub-order as the event fold builds it: its running total differs from its payment.
const orderIn = (state: OrderState) => orderFromSdk({
    orderHash: `0x${"0a".repeat(32)}`, processId: PROCESS,
    buyer: "0x00000000000000000000000000000000000000b1", seller: "0x00000000000000000000000000000000000000a1",
    token: "0x00000000000000000000000000000000000000c1", payment: 60n, runningTotal: 160n,
    checkoutHash: `0x${"cd".repeat(32)}`, salt: 1n, commitDeadline: 2_000_000_000n, state, blockNumber: 4,
} as unknown as SdkOrder);
const ORDER = orderIn(OrderState.Active);

describe("DocumentView legend", () => {
    it("renders each label the statement emits beside its description", () => {
        const document = statementsDocument(projectFinancialStatements([ORDER], { kind: "process", processId: PROCESS }));
        render(<DocumentView document={document} backing={BACKING} />);
        const legend = screen.getByTestId("document-legend-financial-statements-process");
        expect(within(legend).getByText("Legend")).toBeTruthy();
        for (const { key, description } of document.legend!) {
            expect(within(legend).getByText(key).tagName).toBe("DT");
            expect(within(legend).getByText(description).tagName).toBe("DD");
        }
        expect(within(legend).getByText("Buyer's claim (Σ2P)")).toBeTruthy();
        expect(within(legend).getByText(FINANCIAL_STATEMENT_LEGEND["Sellers' claims (Σ2G)"])).toBeTruthy();
        // An open order emits no resolve-side cash flow, so the legend omits it.
        expect(within(legend).queryByText("resolve-seller-payout")).toBeNull();
    });

    it("a resolved order adds the resolve-side cash flow to the legend", () => {
        const document = statementsDocument(projectFinancialStatements([orderIn(OrderState.Resolved)], { kind: "process", processId: PROCESS }));
        render(<DocumentView document={document} backing={BACKING} />);
        const legend = screen.getByTestId("document-legend-financial-statements-process");
        expect(within(legend).getByText("resolve-seller-payout").tagName).toBe("DT");
    });

    it("a document without a legend draws none", () => {
        render(<DocumentView document={{ genre: "packing-list", title: "Packing list", header: [] }} backing={BACKING} />);
        expect(screen.queryByTestId("document-legend-packing-list")).toBeNull();
        expect(screen.queryByText("Legend")).toBeNull();
    });
});
