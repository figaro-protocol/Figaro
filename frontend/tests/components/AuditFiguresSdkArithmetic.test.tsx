/**
 * The bond and payout figures of `/audit/view` and of the evidence file (the
 * PDF) are the SDK's arithmetic: `calculateBonds` for the bonds the Core
 * locks, `calculateResolution` for what resolution pays and refunds.
 *
 * The process has two orders. The root order's running total equals its
 * payment; the sub-order's running total (5) is not its payment (2), so its
 * seller's bond is twice the running total (10), never twice the payment (4).
 * A formula that doubles the payment for the seller fails here.
 *
 * The orders enter through `orderFromSdk` (lib/core/store.ts, by `madeUpOrder`), the one mapping
 * every order read shares, from the SDK's order shape the event fold builds.
 * `/audit/view` draws the statements through its real `ProcessFinancialsView`
 * and `DocumentView`; the evidence file's documents come from the real
 * `buildAuditBundleData`.
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { BUYER, PROCESS, TOKEN, SELLER_2 } from "../support/parties";
import { render, waitFor, within } from "@testing-library/react";
import { calculateBonds, calculateResolution, OrderState, type Order as SdkOrder } from "@figaro-protocol/sdk";

const m = vi.hoisted(() => ({ orders: [] as unknown[], fees: (async () => ({ byOrder: new Map(), missing: [] })) as () => Promise<unknown> }));
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock());
// The order fees the commits paid, as the page's reader gives them.
vi.mock("@/lib/data/audit/orderFeesPaid", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/data/audit/orderFeesPaid")>()),
    readOrderFeesPaid: () => m.fees(),
}));
vi.mock("@/components/runtime/DownloadAuditBundleButton", () => ({ DownloadAuditBundleButton: () => null }));

import { orderFromSdk, type Order } from "@/lib/core/store";
import { madeUpOrder } from "../support/madeUpOrder";
import { ProcessFinancialsView } from "@/app/(app)/audit/_components/ProcessFinancialsView";
import { buildAuditBundleData } from "@/lib/data/audit/auditBundlePdf";
import { DocumentView } from "@/app/(app)/audit/_components/DocumentView";
import type { RenderedDocument } from "@/lib/data/audit/documentProjection";
import { shownEntry, shownLine } from "../support/statementRows";

const ROOT_SELLER = "0x00000000000000000000000000000000000000a1" as const;

/** The two orders of one process, as the event fold builds them. */
function orders(state: OrderState): Order[] {
    const at = (orderHash: string, seller: string, payment: bigint, runningTotal: bigint, blockNumber: number) =>
        madeUpOrder({ orderHash, processId: PROCESS, buyer: BUYER, seller, token: TOKEN, payment, runningTotal, state, blockNumber });
    return [
        at(`0x${"01".repeat(32)}`, ROOT_SELLER, 3n, 3n, 4),
        at(`0x${"02".repeat(32)}`, SELLER_2, 2n, 5n, 5),
    ];
}

/** The SDK's figures for the same two orders. */
const ROOT = calculateBonds(3n, 3n);
const SUB = calculateBonds(5n, 2n);
const ROOT_RESOLUTION = calculateResolution(3n, ROOT.sellerBond, ROOT.buyerBond);
const SUB_RESOLUTION = calculateResolution(2n, SUB.sellerBond, SUB.buyerBond);

it("the fixture's sub-order separates the running total from the payment", () => {
    expect(SUB.sellerBond).toBe(10n);
    expect(SUB.sellerBond).not.toBe(2n * 2n);
});

describe("/audit/view — the financial statements show the SDK's bonds and payouts", () => {
    it("open orders: each bond, summed, as the SDK computes them, and the balance held equal to the claims", async () => {
        m.orders = orders(OrderState.Active);
        const { findByTestId } = render(<ProcessFinancialsView processId={PROCESS} read={{ status: "present", value: m.orders } as never} />);
        const consolidated = await findByTestId("document-financial-statements-process");
        expect(shownEntry(consolidated, "Sellers' claims (Σ2G)")).toBe((ROOT.sellerBond + SUB.sellerBond).toString());
        expect(shownEntry(consolidated, "Buyer's claim (Σ2P)")).toBe((ROOT.buyerBond + SUB.buyerBond).toString());
        expect(shownEntry(consolidated, "Balance held (Σ2P + Σ2G)"))
            .toBe((ROOT.buyerBond + SUB.buyerBond + ROOT.sellerBond + SUB.sellerBond).toString());
        expect(shownEntry(consolidated, "Payment payable to sellers")).toBe("0");
        const subOrder = m.orders[1] as Order;
        expect(shownLine(consolidated, "commit-seller-deposit", subOrder.orderHash)).toBe(SUB.sellerBond.toString());
        expect(shownLine(consolidated, "commit-buyer-deposit", subOrder.orderHash)).toBe(SUB.buyerBond.toString());
    });

    it("resolved orders: the sub-order's seller payout and buyer refund, as the SDK computes them", async () => {
        m.orders = orders(OrderState.Resolved);
        const { findByTestId } = render(<ProcessFinancialsView processId={PROCESS} read={{ status: "present", value: m.orders } as never} />);
        const consolidated = await findByTestId("document-financial-statements-process");
        const subOrder = m.orders[1] as Order;
        expect(shownLine(consolidated, "resolve-seller-payout", subOrder.orderHash)).toBe(SUB_RESOLUTION.sellerPayout.toString());
        expect(shownLine(consolidated, "resolve-buyer-refund", subOrder.orderHash)).toBe(SUB_RESOLUTION.buyerPayout.toString());
    });

    it("orders of a resolved process whose own OrderResolved was not read: paid, no bond held, and the missing event named", async () => {
        m.orders = orders(OrderState.Active).map((o) => orderFromSdk({ ...o, processResolved: true } as SdkOrder));
        const { findByTestId } = render(<ProcessFinancialsView processId={PROCESS} read={{ status: "present", value: m.orders } as never} />);
        const consolidated = await findByTestId("document-financial-statements-process");
        const [root, subOrder] = m.orders as Order[];
        expect(shownEntry(consolidated, "Balance held (Σ2P + Σ2G)")).toBe("0");
        expect(shownLine(consolidated, "resolve-seller-payout", subOrder.orderHash)).toBe(SUB_RESOLUTION.sellerPayout.toString());
        expect(shownLine(consolidated, "resolve-buyer-refund", root.orderHash)).toBe(ROOT_RESOLUTION.buyerPayout.toString());
        expect(consolidated.textContent).toContain(`OrderResolved event of every order of a resolved process (${root.orderHash}, ${subOrder.orderHash})`);
    });

    it("a process known resolved by its orders' events alone: the statements name its own event, and no order as missing", async () => {
        m.orders = orders(OrderState.Resolved).map((o) => orderFromSdk({ ...o, processResolved: true, processResolutionUnread: true } as SdkOrder));
        const { findByTestId } = render(<ProcessFinancialsView processId={PROCESS} read={{ status: "present", value: m.orders } as never} />);
        const consolidated = await findByTestId("document-financial-statements-process");
        expect(consolidated.textContent).toContain(`the resolution of process ${(m.orders[0] as Order).processId}: its ProcessResolved event is not in the logs read`);
        expect(consolidated.textContent).not.toContain("the OrderResolved event of every order");
    });

    it("an observed payout that differs from the Core's arithmetic: the amount the event carries, and the order named", async () => {
        const observed = SUB_RESOLUTION.sellerPayout - 1n;
        m.orders = orders(OrderState.Resolved).map((o, i) => orderFromSdk({ ...o, ...(i === 1 && { sellerPayout: observed }) } as SdkOrder));
        const { findByTestId } = render(<ProcessFinancialsView processId={PROCESS} read={{ status: "present", value: m.orders } as never} />);
        const consolidated = await findByTestId("document-financial-statements-process");
        const subOrder = m.orders[1] as Order;
        expect(shownLine(consolidated, "resolve-seller-payout", subOrder.orderHash)).toBe(observed.toString());
        expect(consolidated.textContent).toContain(`other amounts than the Core's arithmetic gives: ${subOrder.orderHash}`);
    });

    it("the order fee a seller paid with its commit: an ETH row on that seller's statement, a leg on the process's, and no row for the process", async () => {
        m.orders = orders(OrderState.Active);
        const sub = m.orders[1] as Order;
        const FEE = 137_666_666_666_666n;
        m.fees = async () => ({ byOrder: new Map([[sub.orderHash.toLowerCase(), { payer: sub.seller, fee: FEE, transfers: [] }]]), missing: [] });
        const { findByTestId, getAllByTestId } = render(<ProcessFinancialsView processId={PROCESS} read={{ status: "present", value: m.orders } as never} />);
        const consolidated = await findByTestId("document-financial-statements-process");
        expect(shownLine(consolidated, "commit-order-fee", sub.orderHash)).toBe(FEE.toString());
        expect(within(consolidated).queryByText("Order fees paid (Σ, wei of ETH)", { exact: true })).toBeNull();
        const sellers = getAllByTestId("document-financial-statements-seller");
        const paying = sellers.filter((s) => within(s).queryAllByText("Order fees paid (Σ, wei of ETH)", { exact: true }).length > 0);
        expect(paying).toHaveLength(1);
        expect(shownEntry(paying[0], "Order fees paid (Σ, wei of ETH)")).toBe(FEE.toString());
        m.fees = async () => ({ byOrder: new Map(), missing: [] });
    });

    it("a failed read of the fees says so, and the statements still show the bonds", async () => {
        m.orders = orders(OrderState.Active);
        m.fees = async () => { throw new Error("rpc down"); };
        const { findByTestId, getByTestId } = render(<ProcessFinancialsView processId={PROCESS} read={{ status: "present", value: m.orders } as never} />);
        expect((await findByTestId("financials-fees-read-failed")).textContent).toContain("the order fees the commits paid");
        await waitFor(() => expect(shownEntry(getByTestId("document-financial-statements-process"), "Payment payable to sellers")).toBe("0"));
        m.fees = async () => ({ byOrder: new Map(), missing: [] });
    });

    it("a fee the reader could not read is named, with its reason", async () => {
        m.orders = orders(OrderState.Active);
        m.fees = async () => ({ byOrder: new Map(), missing: [{ part: "Order fee of order 0xb", reason: "the read of its commit transaction 0xc1 failed" }] });
        const { findByTestId } = render(<ProcessFinancialsView processId={PROCESS} read={{ status: "present", value: m.orders } as never} />);
        expect((await findByTestId("financials-fees-unread")).textContent).toBe("Order fee of order 0xb: the read of its commit transaction 0xc1 failed.");
        m.fees = async () => ({ byOrder: new Map(), missing: [] });
    });
});

/** The evidence file's documents are the data `buildAuditBundleData` hands the
 *  PDF; each is drawn here through the audit page's `DocumentView`, which shows
 *  every entry and line of a document as it holds it, so the figures read are
 *  the ones the PDF is given. */
describe("the evidence file — its financial statements carry the SDK's bonds and payouts", () => {
    async function statement(state: OrderState, which: (d: RenderedDocument) => boolean): Promise<HTMLElement> {
        const data = await buildAuditBundleData(PROCESS, orders(state), 31337, new Map(), { includeTimeline: false });
        const doc = data.documents.find(which);
        expect(doc).toBeDefined();
        return render(<DocumentView document={doc!} backing={{ boundary: "protocol-enforced", source: "derived at read time from the order events" }} />).container;
    }
    const consolidated = (d: RenderedDocument) => d.genre === "financial-statements-process";

    it("open orders: the sub-order's seller statement and the consolidated one", async () => {
        expect(shownEntry(await statement(OrderState.Active, consolidated), "Sellers' claims (Σ2G)")).toBe((ROOT.sellerBond + SUB.sellerBond).toString());
        const subSeller = await statement(OrderState.Active, (d) => d.genre === "financial-statements-seller" && d.header.some((h) => h.value === SELLER_2));
        expect(shownEntry(subSeller, "Own bonds held by the Core (Σ2G)")).toBe(SUB.sellerBond.toString());
        // The buyer's bond is the buyer's: no seller's statement shows it.
        expect(within(subSeller).queryByText("Buyer's claim (Σ2P)")).toBeNull();
        expect(within(subSeller).queryByText("commit-buyer-deposit")).toBeNull();
    });

    it("resolved orders: the payout and the refund of each order", async () => {
        const shown = await statement(OrderState.Resolved, consolidated);
        const [root, sub] = orders(OrderState.Resolved);
        expect(shownLine(shown, "resolve-seller-payout", root.orderHash)).toBe(ROOT_RESOLUTION.sellerPayout.toString());
        expect(shownLine(shown, "resolve-seller-payout", sub.orderHash)).toBe(SUB_RESOLUTION.sellerPayout.toString());
        expect(shownLine(shown, "resolve-buyer-refund", sub.orderHash)).toBe(SUB_RESOLUTION.buyerPayout.toString());
    });
});
