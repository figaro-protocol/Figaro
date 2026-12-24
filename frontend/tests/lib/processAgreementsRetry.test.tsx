/**
 * useProcessAgreements reads each agreement once per set of hashes. A read that
 * fails (the pin has not reached the node, or the URI pointer is written a moment
 * after the page asked) must be read again while a consumer stays mounted, so a
 * surface that waits on the agreement mounts once it lands. Without the re-read a
 * failed hash stays failed for the life of the page, as the devnet's sealed
 * hand-off specs showed: the order page drew the generic form and never the
 * clause's declared panel.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ABSENT, present } from "@/lib/shared/networkRead";

const CHECKOUT = "0x00000000000000000000000000000000000000000000000000000000000000a1";
const AGREEMENT = { clauses: [{ clause: "0xc1" }] };

const fetchAgreement = vi.fn();
vi.mock("@/lib/core/agreementFetch", () => ({ fetchAgreement: (...a: unknown[]) => fetchAgreement(...a) }));

import { useProcessAgreements } from "@/hooks/useProcessAgreements";
import { freshAgreementStores } from "../support/browserState";
import { deferred } from "../support/readStates";

describe("useProcessAgreements — a failed read is read again", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        freshAgreementStores();
        fetchAgreement.mockReset();
    });
    afterEach(() => vi.useRealTimers());

    it("holds the agreement once a later read finds it", async () => {
        fetchAgreement.mockResolvedValueOnce(ABSENT).mockResolvedValueOnce(present(AGREEMENT));
        const { result } = renderHook(() => useProcessAgreements([CHECKOUT]));
        await act(async () => { await Promise.resolve(); });
        expect(result.current.get(CHECKOUT)).toBeUndefined();
        await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
        expect(fetchAgreement).toHaveBeenCalledTimes(2);
        expect(result.current.get(CHECKOUT)).toEqual(AGREEMENT);
    });

    it("stops reading once no consumer is mounted", async () => {
        fetchAgreement.mockResolvedValue(ABSENT);
        const { unmount } = renderHook(() => useProcessAgreements([CHECKOUT]));
        await act(async () => { await Promise.resolve(); });
        unmount();
        await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
        expect(fetchAgreement).toHaveBeenCalledTimes(1);
    });

    it("reads again for a consumer still mounted when the one whose read failed has gone", async () => {
        // The first consumer's read is in flight when a second consumer mounts,
        // so the second asks for nothing; the first then unmounts, and its read
        // fails. The second must still see the agreement once it lands.
        const inFlight = deferred<unknown>();
        fetchAgreement
            .mockImplementationOnce(() => inFlight.promise)
            .mockResolvedValueOnce(present(AGREEMENT));
        const first = renderHook(() => useProcessAgreements([CHECKOUT]));
        await act(async () => { await Promise.resolve(); });
        const second = renderHook(() => useProcessAgreements([CHECKOUT]));
        await act(async () => { await Promise.resolve(); });
        expect(fetchAgreement).toHaveBeenCalledTimes(1);
        first.unmount();
        await act(async () => { inFlight.resolve(ABSENT); await Promise.resolve(); });
        await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
        expect(fetchAgreement).toHaveBeenCalledTimes(2);
        expect(second.result.current.get(CHECKOUT)).toEqual(AGREEMENT);
    });
});
