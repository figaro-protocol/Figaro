/**
 * What the party is shown is what the wallet is asked to sign.
 *
 * The real flow (`useOrderCommitmentFlow.signCommitment`) posts its commitment
 * to the real confirm gate (`lib/checkout/orderPreview.ts`), the real provider
 * shows it in the real modal, and the wallet is asked only after Confirm. The
 * shared setup approves the gate for every other test; here the gate waits.
 *
 * Proves: before Confirm the wallet is asked nothing; the modal shows the
 * token, the payment, the running total and both bonds of the commitment the
 * flow holds; after Confirm the wallet is asked for that same commitment, field
 * by field; after Cancel the wallet is never asked. The payment (100) and the
 * running total (300) differ, so a figure read from the wrong one shows.
 */
import React from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { buildOrderAgreement, computeCheckoutHash, type Commitment, type Hex } from "@figaro-protocol/sdk";
import { keyOf, primeClauseSpecs } from "../lib/primeClauseSpecs";
import { specSource } from "@/lib/shared/clauseSpecSource";

const BUYER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as Hex;
const SELLER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" as Hex;
const CURRENCY = `0x${"ab".repeat(20)}` as Hex;

const s = vi.hoisted(() => ({ typedData: [] as Array<{ primaryType: string; message: Record<string, unknown> }> }));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", client: () => ({ chain: { id: 31337 } }) }, {
    useWalletClient: () => ({ data: null }),
    useSignTypedData: () => ({
        signTypedDataAsync: async (typedData: { primaryType: string; message: Record<string, unknown> }) => {
            s.typedData.push(typedData);
            return `0x${"11".repeat(65)}`;
        },
    }),
}));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { core: "0x00000000000000000000000000000000000000c0" }));
vi.mock("@figaro-protocol/sdk", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@figaro-protocol/sdk")>()),
    checkSellerBindsProcess: async () => ({ ok: true }),
}));
// The draft gate is held by its own tests; here a draft passes it.
vi.mock("@figaro-protocol/sdk/agent", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@figaro-protocol/sdk/agent")>()),
    validateDraft: async () => ({ ok: true }),
}));
vi.mock("@/lib/core/useFigaroActions", () => ({ useFigaroActions: () => ({ commit: vi.fn() }) }));
vi.mock("@/lib/composability/useSwapAndCommitActions", () => ({ useSwapAndCommitActions: () => ({ swapAndCommit: vi.fn() }) }));
vi.mock("@/lib/data/runtimeServicesContext", () => ({ useRuntimeServices: () => ({}) }));
vi.mock("@/lib/core/useTokenDecimals", async () => (await import("../support/tokenDecimalsMock")).tokenDecimalsMock(0));
vi.mock("@/components/ui/ModalChrome", () => ({
    ModalChrome: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import { useOrderCommitmentFlow } from "@/lib/checkout/orderCommitmentFlow";
import { _resetSignPreviewStore_TESTING_ONLY, _setSignPreviewMode_TESTING_ONLY } from "@/lib/checkout/orderPreview";
import { CommitmentSignPreviewProvider } from "@/components/runtime/CommitmentSignPreviewProvider";

function preview() {
    const { agreement } = buildOrderAgreement(BUYER, SELLER, {
        [keyOf("figaro-commerce")]: { lineItems: [{ itemId: "item-1", name: "Item", quantity: 1, unitPrice: "100" }] },
    }, specSource());
    const commitment: Commitment = {
        processId: `0x${"0f".repeat(32)}` as Hex,
        buyer: BUYER, seller: SELLER, token: CURRENCY,
        payment: 100n, runningTotal: 300n, checkoutHash: computeCheckoutHash(agreement), salt: 9n, commitDeadline: 9_999_999_999n,
    };
    return { agreement, checkoutHash: commitment.checkoutHash, commitment };
}

beforeAll(async () => { await primeClauseSpecs(["figaro-commerce"]); });
beforeEach(() => {
    s.typedData = [];
    _resetSignPreviewStore_TESTING_ONLY();
    // The gate waits for the modal's Confirm or Cancel.
    _setSignPreviewMode_TESTING_ONLY(null);
});

async function startSigning() {
    const p = preview();
    render(<CommitmentSignPreviewProvider />);
    const { result } = renderHook(() => useOrderCommitmentFlow());
    let outcome: Promise<unknown> = Promise.resolve();
    await act(async () => {
        outcome = result.current.signCommitment(p).then((v) => v, (e: unknown) => ({ refused: e }));
        await Promise.resolve();
    });
    await screen.findByTestId("preview-confirm");
    return { p, outcome };
}

describe("the confirm modal stands between the flow and the wallet", () => {
    it("shows the commitment the flow holds, and asks the wallet nothing before Confirm", async () => {
        const { p } = await startSigning();
        expect(s.typedData).toEqual([]);
        expect(screen.getByTestId("preview-buyer").textContent).toBe(p.commitment.buyer);
        expect(screen.getByTestId("preview-seller").textContent).toBe(p.commitment.seller);
        expect(screen.getByTestId("preview-token").textContent).toBe(p.commitment.token);
        expect(screen.getByTestId("preview-payment").textContent).toContain("raw: 100)");
        expect(screen.getByTestId("preview-cumulative").textContent).toContain("raw: 300 ");
        expect(screen.getByTestId("preview-buyer-bond").textContent).toContain("raw: 200 ");
        expect(screen.getByTestId("preview-seller-bond").textContent).toContain("raw: 600 ");
        expect(screen.getByTestId("preview-process").textContent).toBe(p.commitment.processId);
    });

    it("after Confirm, the wallet is asked for the commitment the modal showed, field by field", async () => {
        const { p, outcome } = await startSigning();
        await act(async () => { fireEvent.click(screen.getByTestId("preview-confirm")); await outcome; });
        expect(s.typedData.map((t) => t.primaryType)).toEqual(["Commitment"]);
        expect(s.typedData[0]!.message).toEqual({ ...p.commitment });
        expect(screen.queryByTestId("preview-confirm")).toBeNull();
        expect(await outcome).toMatchObject({ commitment: p.commitment, buyerSig: `0x${"11".repeat(65)}` });
    });

    it("after Cancel, the wallet is never asked and the flow returns no signature", async () => {
        const { outcome } = await startSigning();
        await act(async () => { fireEvent.click(screen.getByTestId("preview-cancel")); await outcome; });
        expect(s.typedData).toEqual([]);
        expect(screen.queryByTestId("preview-confirm")).toBeNull();
        expect(await outcome).not.toMatchObject({ buyerSig: expect.anything() });
    });
});
