/**
 * What the party sees in the checkout's signing modal before the wallet opens:
 * the token, the payment and the bond, from the real AgreementReview inside the
 * real modal. The seller's bond is twice the running total; the buyer's is
 * twice the payment.
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { calculateBonds, ZERO_BYTES32 } from "@figaro-protocol/sdk";
import { reviewedCommitment } from "../support/reviewedCommitment";

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock());
vi.mock("@/components/ui/ModalChrome", () => ({
    ModalChrome: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/lib/core/useTokenDecimals", async () => (await import("../support/tokenDecimalsMock")).tokenDecimalsMock(6));

import { AgreementPreviewModal } from "@/components/runtime/AgreementPreviewModal";

// Earlier orders added 3 to the running total before this one.
const commitment = reviewedCommitment({ processId: `0x${"cd".repeat(32)}`, payment: 1_000_000n, runningTotal: 4_000_000n, salt: 7n });

describe("the signing modal shows the token, the payment and the bonds", () => {
    it("shows each before the wallet opens", () => {
        expect(commitment.processId).not.toBe(ZERO_BYTES32);
        render(<AgreementPreviewModal commitment={commitment} agreement={null} intent="sign" onConfirm={() => {}} onCancel={() => {}} />);
        expect(screen.getByTestId("preview-token").textContent).toBe(commitment.token);
        expect(screen.getByTestId("preview-payment").textContent).toContain("1");
        expect(screen.getByTestId("preview-payment").textContent).toContain("raw: 1000000");
        // buyer bond: twice the payment; seller bond: twice the running total
        expect(screen.getByTestId("preview-buyer-bond").textContent).toMatch(/^2 .*raw: 2000000/);
        expect(screen.getByTestId("preview-seller-bond").textContent).toMatch(/^8 .*raw: 8000000/);
    });

    it("each bond is the SDK's calculateBonds over the running total and the payment", () => {
        const bonds = calculateBonds(commitment.runningTotal, commitment.payment);
        expect(bonds.sellerBond).not.toBe(commitment.payment * 2n);
        render(<AgreementPreviewModal commitment={commitment} agreement={null} intent="sign" onConfirm={() => {}} onCancel={() => {}} />);
        expect(screen.getByTestId("preview-seller-bond").textContent).toContain(`raw: ${bonds.sellerBond}`);
        expect(screen.getByTestId("preview-buyer-bond").textContent).toContain(`raw: ${bonds.buyerBond}`);
    });
});
