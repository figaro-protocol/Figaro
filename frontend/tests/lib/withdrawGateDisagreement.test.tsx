/**
 * The reclaim gate fails closed on a disagreement. Whether a stake may be
 * reclaimed is decided from the order events, and the chain never checks it
 * again: a reclaim opened on an `OrderCommitted` the page's endpoint dropped
 * would end the registration for good. So the gate's read is compared with
 * the connected wallet's service and fails where the two disagree.
 *
 * Proves: where the wallet's service holds an `OrderCommitted` the page's
 * endpoint lacks, the gate is `failed`, and no reclaim is open; where the two
 * agree, the gate is `present`. Does not prove: the line the page shows beside
 * the failed gate (`HistoryDisagreementNotice.test.tsx`).
 */
import { describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

import { dropped, kept, second, state } from "../support/disagreementNet";
// No order here was handed to this wallet, so no body is read; each counts unverified.
vi.mock("@/lib/core/agreementFetch", () => ({ witnessedAgreementUri: () => null, fetchAgreement: async () => null }));

import { useWithdrawGate } from "@/lib/registries/withdrawGate";
import { setSecondHistoryReader } from "@/lib/core/eventCache";

describe("useWithdrawGate, compared with the wallet's service", () => {
    it("is present where the two agree", async () => {
        state.page = [kept];
        state.second = [kept];
        setSecondHistoryReader({ id: "wallet-agrees", client: second() });
        const { result } = renderHook(() => useWithdrawGate({ kind: "clause", clauseKey: `0x${"ab".repeat(32)}` }));
        await waitFor(() => expect(result.current.gate.status).toBe("present"));
    });

    it("fails where the wallet's service holds an OrderCommitted the page's endpoint lacks", async () => {
        state.page = [kept];
        state.second = [dropped, kept];
        setSecondHistoryReader({ id: "wallet-holds-more", client: second() });
        const { result } = renderHook(() => useWithdrawGate({ kind: "clause", clauseKey: `0x${"cd".repeat(32)}` }));
        await waitFor(() => expect(result.current.gate.status).toBe("failed"));
    });
});
