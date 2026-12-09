/**
 * useProcessAgreementReads — the read of each committed agreement, in the
 * four states of a network read (docs/OPEN_WORLD.md § 1): pending while the
 * fetch is in flight, failed once the fetch failed, absent once it found no
 * agreement that hashes
 * to the checkoutHash, present with the agreement once it loaded. The audit
 * page lists a failed or absent agreement as lacking and shows a loading line for a
 * pending one, so the two are never folded together.
 */
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { ABSENT, FAILED, present, type NetworkRead } from "@/lib/shared/networkRead";
import { computeCheckoutHash, type Agreement } from "@figaro-protocol/sdk";

const m = vi.hoisted(() => ({
    fetch: vi.fn(),
}));
vi.mock("@/lib/core/agreementFetch", () => ({ fetchAgreement: (hash: string) => m.fetch(hash) }));

import { useProcessAgreementReads, useProcessAgreements } from "@/hooks/useProcessAgreements";

const FAILS = `0x${"f0".repeat(32)}` as `0x${string}`;
const ZERO = `0x${"00".repeat(32)}`;
/** A committed agreement, and the checkoutHash its order carries: the key the hook reads it under. */
const AGREEMENT: Agreement = {
    version: "a1",
    buyer: "0x00000000000000000000000000000000000000b1",
    seller: "0x00000000000000000000000000000000000000a1",
    clauses: [{ clause: `0x${"0a".repeat(32)}`, data: { note: "a" } }],
};
const LOADS = computeCheckoutHash(AGREEMENT);

/** A fetch the test settles by hand. */
function deferred() {
    let settle: (read: NetworkRead<unknown>) => void = () => undefined;
    const promise = new Promise<NetworkRead<unknown>>((r) => { settle = r; });
    return { promise, settle };
}

/** A consumer asks for `hash`, its fetch fails, and it unmounts: the store keeps the failure. */
async function failedBefore(hash: string) {
    m.fetch.mockImplementationOnce(async () => FAILED);
    const earlier = renderHook(() => useProcessAgreementReads([hash]));
    await waitFor(() => expect(earlier.result.current.get(hash)?.status).toBe("failed"));
    earlier.unmount();
    m.fetch.mockClear();
}

describe("useProcessAgreementReads", () => {
    beforeEach(() => {
        delete (window as unknown as { __FIGARO_AGREEMENT_STORES__?: unknown }).__FIGARO_AGREEMENT_STORES__;
        m.fetch.mockReset();
    });
    afterEach(() => {
        delete (window as unknown as { __FIGARO_AGREEMENT_STORES__?: unknown }).__FIGARO_AGREEMENT_STORES__;
    });

    it("pending while the fetch is in flight, then present or absent by its answer", async () => {
        const loads = deferred();
        const fails = deferred();
        m.fetch.mockImplementation((hash: string) => (hash === LOADS ? loads.promise : fails.promise));
        const { result } = renderHook(() => useProcessAgreementReads([LOADS, FAILS]));
        expect(result.current.get(LOADS)?.status).toBe("pending");
        expect(result.current.get(FAILS)?.status).toBe("pending");

        await act(async () => { loads.settle(present(AGREEMENT)); });
        await waitFor(() => expect(result.current.get(LOADS)).toEqual(present(AGREEMENT)));
        expect(result.current.get(FAILS)?.status).toBe("pending");

        await act(async () => { fails.settle(ABSENT); });
        await waitFor(() => expect(result.current.get(FAILS)?.status).toBe("absent"));
    });

    it("a fetch that failed reads failed, apart from one that found no agreement", async () => {
        m.fetch.mockImplementation(async (hash: string) => (hash === LOADS ? ABSENT : FAILED));
        const { result } = renderHook(() => useProcessAgreementReads([LOADS, FAILS]));
        await waitFor(() => expect(result.current.get(FAILS)?.status).toBe("failed"));
        expect(result.current.get(LOADS)?.status).toBe("absent");
    });

    it("a hash that failed before reads pending, never absent, while its retry is in flight, then present", async () => {
        // An earlier consumer's fetch of the hash failed, and that consumer left.
        await failedBefore(FAILS);
        const retry = deferred();
        m.fetch.mockImplementation(() => retry.promise);
        const seen: string[] = [];
        const { result } = renderHook(() => {
            const reads = useProcessAgreementReads([FAILS]);
            seen.push(reads.get(FAILS)?.status ?? "none");
            return reads;
        });
        expect(m.fetch).toHaveBeenCalledTimes(1);
        expect(result.current.get(FAILS)?.status).toBe("pending");
        expect(seen).not.toContain("absent");
        expect(seen).not.toContain("failed");

        await act(async () => { retry.settle(present(AGREEMENT)); });
        await waitFor(() => expect(result.current.get(FAILS)).toEqual(present(AGREEMENT)));
        expect(seen).not.toContain("absent");
        expect(seen).not.toContain("failed");
    });

    it("an answer lands in the store after the asking component unmounted, and a second consumer reads it", async () => {
        const slow = deferred();
        m.fetch.mockImplementation(() => slow.promise);
        const first = renderHook(() => useProcessAgreementReads([LOADS]));
        expect(first.result.current.get(LOADS)?.status).toBe("pending");
        first.unmount();

        await act(async () => { slow.settle(present(AGREEMENT)); });
        const second = renderHook(() => useProcessAgreementReads([LOADS]));
        expect(second.result.current.get(LOADS)).toEqual(present(AGREEMENT));
        // The second consumer found it in the store: one fetch in all.
        expect(m.fetch).toHaveBeenCalledTimes(1);
    });

    it("a zero checkoutHash names no agreement: absent, and nothing is fetched", () => {
        const { result } = renderHook(() => useProcessAgreementReads([ZERO]));
        expect(result.current.get(ZERO)?.status).toBe("absent");
        expect(m.fetch).not.toHaveBeenCalled();
    });

    it("a changed list of hashes: the hash it adds is fetched once and reads pending until its answer, never absent from an earlier failure; the hash it keeps is not fetched again", async () => {
        // An earlier consumer's fetch of the hash failed, and that consumer left.
        await failedBefore(FAILS);
        const retry = deferred();
        m.fetch.mockImplementation(async (hash: string) => (hash === LOADS ? present(AGREEMENT) : retry.promise));
        const seen: string[] = [];
        const { result, rerender } = renderHook(({ hashes }: { hashes: string[] }) => {
            const reads = useProcessAgreementReads(hashes);
            seen.push(reads.get(FAILS)?.status ?? "none");
            return reads;
        }, { initialProps: { hashes: [LOADS] } });
        await waitFor(() => expect(result.current.get(LOADS)).toEqual(present(AGREEMENT)));

        rerender({ hashes: [LOADS, FAILS] });
        expect(result.current.get(FAILS)?.status).toBe("pending");
        expect(result.current.get(LOADS)).toEqual(present(AGREEMENT));
        expect(seen).not.toContain("absent");
        expect(seen).not.toContain("failed");
        expect(m.fetch.mock.calls.map(([h]) => h)).toEqual([LOADS, FAILS]);

        await act(async () => { retry.settle(present(AGREEMENT)); });
        await waitFor(() => expect(result.current.get(FAILS)).toEqual(present(AGREEMENT)));
        expect(seen).not.toContain("absent");
        expect(seen).not.toContain("failed");
        // A list that only reorders the same hashes asks for nothing.
        rerender({ hashes: [FAILS, LOADS] });
        expect(m.fetch).toHaveBeenCalledTimes(2);
    });

    it("two consumers mounted together share one fetch per hash and read the same answer", async () => {
        const slow = deferred();
        m.fetch.mockImplementation(() => slow.promise);
        const { result } = renderHook(() => ({
            a: useProcessAgreementReads([LOADS]),
            b: useProcessAgreementReads([LOADS]),
        }));
        expect(result.current.a.get(LOADS)?.status).toBe("pending");
        expect(result.current.b.get(LOADS)?.status).toBe("pending");
        expect(m.fetch).toHaveBeenCalledTimes(1);

        await act(async () => { slow.settle(present(AGREEMENT)); });
        await waitFor(() => expect(result.current.a.get(LOADS)).toEqual(present(AGREEMENT)));
        expect(result.current.b.get(LOADS)).toEqual(present(AGREEMENT));
        expect(m.fetch).toHaveBeenCalledTimes(1);
    });

    it("under StrictMode's double effects: one fetch, the answer reaches the consumer, and unmounting leaves no subscriber", async () => {
        const slow = deferred();
        m.fetch.mockImplementation(() => slow.promise);
        const { result, unmount } = renderHook(() => useProcessAgreementReads([LOADS]), { wrapper: StrictMode });
        expect(result.current.get(LOADS)?.status).toBe("pending");
        expect(m.fetch).toHaveBeenCalledTimes(1);

        await act(async () => { slow.settle(present(AGREEMENT)); });
        await waitFor(() => expect(result.current.get(LOADS)).toEqual(present(AGREEMENT)));
        unmount();
        const store = (window as unknown as { __FIGARO_AGREEMENT_STORES__: Map<string, { subscribers: Set<unknown> }> }).__FIGARO_AGREEMENT_STORES__.get("")!;
        expect(store.subscribers.size).toBe(0);
    });

    it("the agreements map holds only the loaded agreements", async () => {
        m.fetch.mockImplementation(async (hash: string) => (hash === LOADS ? present(AGREEMENT) : ABSENT));
        const { result } = renderHook(() => ({
            reads: useProcessAgreementReads([LOADS, FAILS]),
            agreements: useProcessAgreements([LOADS, FAILS]),
        }));
        await waitFor(() => expect(result.current.reads.get(FAILS)?.status).toBe("absent"));
        expect(result.current.agreements.get(LOADS)).toEqual(AGREEMENT);
        expect(result.current.agreements.has(FAILS)).toBe(false);
    });
});
