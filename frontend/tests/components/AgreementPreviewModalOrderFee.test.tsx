/**
 * Before this wallet sends a direct-path commit, the confirm shows the order
 * fee the send carries: the total, each share with its recipient's address,
 * and how the page checked each address. A designer the order lacks shows no
 * address, and its share is shown at its own amount with the words that it
 * goes to the DAO. On the batch path it shows the
 * fee, the order's share of the batch's gas and the allowance the wallet is
 * asked for next. With no fee (a sign whose send is the counterparty's), the
 * confirm shows none.
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { orderFeeShares } from "@figaro-protocol/sdk";

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock());
vi.mock("@/components/runtime/AgreementReview", () => ({ AgreementReview: () => <div data-testid="review-stub" /> }));
vi.mock("@/components/ui/ModalChrome", () => ({
    ModalChrome: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import { AgreementPreviewModal } from "@/components/runtime/AgreementPreviewModal";
import type { OrderFeeConfirmation } from "@/lib/fee/orderFee";

const DESIGNER = "0x00000000000000000000000000000000000de501" as const;
const DAO = "0x00000000000000000000000000000000000da001" as const;
const FOUNDER = "0x00000000000000000000000000000000000f0de5" as const;
const FEE_WEI = 10n ** 15n;

function fee(designer: boolean): OrderFeeConfirmation {
    return {
        feeWei: FEE_WEI,
        shares: orderFeeShares(FEE_WEI, { designer: designer ? DESIGNER : undefined, dao: DAO, founder: FOUNDER }),
        checks: [
            designer
                ? { role: "designer", address: DESIGNER, how: "registered this order's process design in the list of keys, read from the chain" }
                : { role: "designer", address: null, how: "the order names no process design, so this share goes to the DAO" },
            { role: "dao", address: DAO, how: "the DAO treasury the deployment record names, a contract on this chain" },
            { role: "founder", address: FOUNDER, how: "stated in deployments/31337.expected.json, released with this site" },
        ],
    };
}

const modal = (intent: "sign" | "commit", orderFee: OrderFeeConfirmation | null) => (
    <AgreementPreviewModal commitment={{} as never} agreement={null} intent={intent} fee={orderFee} onConfirm={() => {}} onCancel={() => {}} />
);

describe("the confirm shows the order fee a direct-path commit carries", () => {
    it("shows the total and each recipient's share, address and check", () => {
        render(modal("commit", fee(true)));
        expect(screen.getByTestId("preview-order-fee-total").textContent).toBe("0.001 ETH");
        const designer = screen.getByTestId("preview-order-fee-designer").textContent ?? "";
        expect(designer).toContain("0.0006 ETH");
        expect(designer).toContain(DESIGNER);
        expect(designer).toContain("list of keys");
        const dao = screen.getByTestId("preview-order-fee-dao").textContent ?? "";
        expect(dao).toContain("0.0003 ETH");
        expect(dao).toContain(DAO);
        expect(dao).toContain("deployment record");
        const founder = screen.getByTestId("preview-order-fee-founder").textContent ?? "";
        expect(founder).toContain("0.0001 ETH");
        expect(founder).toContain(FOUNDER);
        expect(founder).toContain("deployments/31337.expected.json");
    });

    it("with no designer, shows the designer's share at its own amount as going to the DAO, the DAO's own beside it, the same total, and no designer address", () => {
        render(modal("sign", fee(false)));
        expect(screen.getByTestId("preview-order-fee-total").textContent).toBe("0.001 ETH");
        const designer = screen.getByTestId("preview-order-fee-designer").textContent ?? "";
        expect(designer).not.toContain("0x");
        expect(designer).toContain("0.0006 ETH");
        expect(designer).toContain("goes to the DAO");
        expect(screen.getByTestId("preview-order-fee-dao").textContent).toContain("0.0003 ETH");
        expect(screen.getByTestId("preview-order-fee-founder").textContent).toContain("0.0001 ETH");
    });

    it("on the batch path, shows the fee, the gas share and the allowance to the operator, and no send in the same transaction", () => {
        const batch = { operator: "0x00000000000000000000000000000000000000e1" as const, gasShareWei: 2n * 10n ** 15n, allowanceWei: 6n * 10n ** 15n, landingSecs: 3600 };
        render(modal("sign", { ...fee(true), batch }));
        expect(screen.getByTestId("preview-order-fee-total").textContent).toBe("0.001 ETH");
        expect(screen.getByTestId("preview-order-gas-share").textContent).toBe("0.002 ETH");
        expect(screen.getByTestId("preview-order-allowance").textContent).toBe("0.006 ETH");
        const text = screen.getByTestId("preview-order-fee-batch").textContent ?? "";
        expect(text).toContain(batch.operator);
        expect(text).toContain("60 minutes");
        expect(screen.getByTestId("preview-order-fee").textContent).not.toContain("in the same transaction");
        expect(screen.getByTestId("preview-order-fee-designer").textContent).toContain("0.0006 ETH");
    });

    it("on the batch path, an order the operator is a party of is said to be paid by the operator, with no allowance", () => {
        render(modal("sign", { ...fee(true), batch: { operator: DAO, gasShareWei: 1n, allowanceWei: null, landingSecs: 3600 } }));
        expect(screen.queryByTestId("preview-order-allowance")).toBeNull();
        expect(screen.getByTestId("preview-order-gas-share")).toBeTruthy();
        const text = screen.getByTestId("preview-order-fee-operator-pays").textContent ?? "";
        expect(text).toContain(`The relay's operator ${DAO} is a party of this order, so it pays this fee from its own account`);
        expect(screen.getByTestId("preview-order-fee-batch").textContent).not.toContain("from your wallet");
    });

    it("shows no fee when the send carries none", () => {
        render(modal("commit", null));
        expect(screen.queryByTestId("preview-order-fee")).toBeNull();
    });
});
