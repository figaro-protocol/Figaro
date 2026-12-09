/**
 * useWithdrawGate verifies an in-flight order only through the pointer the
 * connected wallet itself keeps.
 *
 * The address of a committed agreement is the witnessing wallet's own, kept
 * under its chain and address (`agreementFetch.ts`). The gate reads it for the
 * wallet connected, on the page's chain (`useWitnessHolder`):
 *
 * - the designer that took part in the order (here, as its buyer) keeps the
 *   pointer, so its gate verifies the order and blocks the reclaim;
 * - a pointer kept by another wallet in the same browser is not the
 *   designer's: the order is unverified, a caveat that never blocks, exactly
 *   as for a designer in another browser;
 * - with no wallet connected nothing is read, and the order is unverified.
 *
 * Fails under either mutation: the gate reads the pointer with no holder
 * (`witnessedAgreementUri(null, …)` in `resolveInFlightAgreements`), and the
 * first case no longer blocks; the pointer's key leaves out its holder
 * (`uriKey` in `agreementFetch.ts`), and the second case blocks on another
 * wallet's pointer.
 *
 * Stood in for: the order scan (one in-flight order) and the IPFS read of the
 * agreement body (`fetchAgreement`). The pointer store is the real one, in
 * this browser's local storage.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import type { Agreement } from "@figaro-protocol/sdk";
import { connectUnitWallet } from "../support/unitWallet";

const DESIGNER = "0x00000000000000000000000000000000000000d1";
const OTHER = "0x00000000000000000000000000000000000000b1";
const SELLER = "0x00000000000000000000000000000000000000a1";
const AGREEMENT_HASH = `0x${"a9".repeat(32)}` as const;
const DESIGN_HASH = `0x${"d9".repeat(32)}` as const;
const CHECKOUT = `0x${"cd".repeat(32)}` as const;
// `useChainId` answers 1 in the shared setup (`tests/setup.ts`).
const CHAIN = 1;

const AGREEMENT = {
    version: "a1",
    buyer: DESIGNER,
    seller: SELLER,
    clauses: [],
    provenance: { agreementHash: AGREEMENT_HASH, processDesignHash: DESIGN_HASH },
} as unknown as Agreement;

const mocks = vi.hoisted(() => ({ fetchAgreement: vi.fn() }));

vi.mock("@/lib/core/contracts", () => ({
    CONTRACTS: { core: "0x2222222222222222222222222222222222222222", batchVerifier: "" },
}));
vi.mock("@/lib/core/indexer", () => ({
    getCoreEvents: async () => ({ events: { orderCommitted: [], orderResolved: [], processResolved: [] }, committedLogs: [] }),
}));
vi.mock("@/lib/core/agreementFetch", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/core/agreementFetch")>()),
    fetchAgreement: (...a: unknown[]) => mocks.fetchAgreement(...a),
}));
vi.mock("@figaro-protocol/sdk/derive", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@figaro-protocol/sdk/derive")>()),
    deriveInFlightOrders: () => [{ orderHash: `0x${"0a".repeat(32)}`, processId: `0x${"ab".repeat(32)}`, checkoutHash: CHECKOUT }],
}));

import { useWithdrawGate } from "@/lib/registries/withdrawGate";
import { saveAgreementUri } from "@/lib/core/agreementFetch";

const TARGET = { kind: "agreement", agreementHash: AGREEMENT_HASH } as const;

async function readGate() {
    const { result } = renderHook(() => useWithdrawGate(TARGET));
    await waitFor(() => expect(result.current.gate.status).toBe("present"));
    const gate = result.current.gate;
    if (gate.status !== "present") throw new Error("unreachable");
    return gate.value;
}

describe("useWithdrawGate reads only the connected wallet's own pointer", () => {
    beforeEach(() => {
        window.localStorage.clear();
        mocks.fetchAgreement.mockResolvedValue({ status: "present", value: AGREEMENT });
    });
    afterEach(() => vi.clearAllMocks());

    it("the designer that took part in the order keeps the pointer: the order is verified and blocks the reclaim", async () => {
        saveAgreementUri({ address: DESIGNER, chainId: CHAIN }, CHECKOUT, "ipfs://QmDesignerWitnessed");
        connectUnitWallet(DESIGNER);
        const gate = await readGate();
        expect(gate).toEqual({ canWithdraw: false, inFlightCount: 1, unverifiedCount: 0 });
        const [, , options] = mocks.fetchAgreement.mock.calls[0] as [string, null, { holder: { address: string; chainId: number } }];
        expect(options.holder).toEqual({ address: DESIGNER, chainId: CHAIN });
    });

    it("a pointer another wallet keeps in the same browser is not the designer's: the order is unverified and never read", async () => {
        saveAgreementUri({ address: OTHER, chainId: CHAIN }, CHECKOUT, "ipfs://QmOtherWitnessed");
        connectUnitWallet(DESIGNER);
        const gate = await readGate();
        expect(gate).toEqual({ canWithdraw: true, inFlightCount: 0, unverifiedCount: 1 });
        expect(mocks.fetchAgreement).not.toHaveBeenCalled();
    });

    it("with no wallet connected nothing is read: the order is unverified", async () => {
        saveAgreementUri({ address: DESIGNER, chainId: CHAIN }, CHECKOUT, "ipfs://QmDesignerWitnessed");
        const gate = await readGate();
        expect(gate).toEqual({ canWithdraw: true, inFlightCount: 0, unverifiedCount: 1 });
        expect(mocks.fetchAgreement).not.toHaveBeenCalled();
    });
});
