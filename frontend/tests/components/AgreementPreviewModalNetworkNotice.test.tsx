/**
 * The preview modal states no kind of network. Every commitment signature
 * and commit broadcast passes through it; the chain the wallet is on is
 * named, by its name alone, by the shell's network line
 * (`ActiveNetworkLine.test.tsx`), which every page that writes mounts.
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

let chainId: number | undefined = 31337;
vi.mock("wagmi", () => ({ useConnection: () => ({ chainId }), useChainId: () => 31337 }));
vi.mock("@/components/runtime/AgreementReview", () => ({ AgreementReview: () => <div data-testid="review-stub" /> }));
vi.mock("@/components/ui/ModalChrome", () => ({
    ModalChrome: ({ children, ...rest }: { children: React.ReactNode; "data-testid"?: string }) => (
        <div data-testid={rest["data-testid"]}>{children}</div>
    ),
}));

import { AgreementPreviewModal } from "@/components/runtime/AgreementPreviewModal";

const COMMITMENT = {} as never;
const modal = (intent: "sign" | "commit") =>
    <AgreementPreviewModal commitment={COMMITMENT} agreement={null} intent={intent} onConfirm={() => {}} onCancel={() => {}} />;

describe("AgreementPreviewModal — no kind of network", () => {
    it("says nothing of the kind of network with a wallet on Sepolia, at the signature or the commit", () => {
        chainId = 11155111;
        for (const intent of ["sign", "commit"] as const) {
            const { unmount } = render(modal(intent));
            expect(screen.getByTestId("agreement-preview-modal")).not.toHaveTextContent(/test network/i);
            expect(screen.queryByTestId("preview-testnet-notice")).toBeNull();
            unmount();
        }
    });
});
