/**
 * The preview modal states no kind of network. Every commitment signature
 * and commit broadcast passes through it; the chain the wallet is on is
 * named, by its name alone, by the shell's network line
 * (`ActiveNetworkLine.test.tsx`), which every page that writes mounts.
 */
import { describe, expect, it, vi } from "vitest";
import { previewModal } from "../support/previewModalQuiet";
import { render, screen } from "@testing-library/react";

let chainId: number | undefined = 31337;
vi.mock("wagmi", () => ({ useConnection: () => ({ chainId }), useChainId: () => 31337 }));

describe("AgreementPreviewModal — no kind of network", () => {
    it("says nothing of the kind of network with a wallet on Sepolia, at the signature or the commit", () => {
        chainId = 11155111;
        for (const intent of ["sign", "commit"] as const) {
            const { unmount } = render(previewModal(intent));
            expect(screen.getByTestId("agreement-preview-modal")).not.toHaveTextContent(/test network/i);
            expect(screen.queryByTestId("preview-testnet-notice")).toBeNull();
            unmount();
        }
    });
});
