/**
 * useTokenContractRead — the SDK's `readTokenReport` as a `NetworkRead`:
 * absent while no token is named, pending while waiting or in flight,
 * failed when the read throws or reaches no block, present otherwise; the
 * probe is handed to the SDK as given, and a new token is read again.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

const TOKEN_A = `0x${"aa".repeat(20)}` as `0x${string}`;
const TOKEN_B = `0x${"bb".repeat(20)}` as `0x${string}`;
const HOLDER = `0x${"cd".repeat(20)}` as `0x${string}`;

const m = vi.hoisted(() => ({
    client: { request: () => undefined },
    read: vi.fn(),
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ client: () => m.client }));
vi.mock("@figaro-protocol/sdk", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@figaro-protocol/sdk")>()),
    readTokenReport: (...args: unknown[]) => m.read(...args),
}));

import { useTokenContractRead } from "@/lib/core/useTokenContractRead";
import { contentRetryDelayMs } from "@/lib/shared/ipfsService";
import { deferred, flushReads } from "../support/readStates";

async function flush() {
    await act(() => flushReads());
}

const ok = (token: `0x${string}`) => ({ token, block: 7n, findings: [], truthBoundary: "composition-derived" });

afterEach(() => { m.read.mockReset(); });

describe("useTokenContractRead", () => {
    it("no token named: absent, and no read", async () => {
        const { result } = renderHook(() => useTokenContractRead(undefined, undefined));
        await flush();
        expect(result.current).toEqual({ status: "absent" });
        expect(m.read).not.toHaveBeenCalled();
    });

    it("in flight: pending; answered: present, read with the probe as given", async () => {
        const inFlight = deferred<unknown>();
        m.read.mockReturnValue(inFlight.promise);
        const probe = { holder: HOLDER, amount: 5n };
        const { result } = renderHook(() => useTokenContractRead(TOKEN_A, probe));
        expect(result.current).toEqual({ status: "pending" });
        await act(async () => { inFlight.resolve(ok(TOKEN_A)); });
        await flush();
        expect(result.current).toEqual({ status: "present", value: ok(TOKEN_A) });
        expect(m.read).toHaveBeenCalledWith(m.client, TOKEN_A, probe);
    });

    it("not ready: pending, and no read until it is", async () => {
        m.read.mockResolvedValue(ok(TOKEN_A));
        const { result, rerender } = renderHook(({ ready }) => useTokenContractRead(TOKEN_A, undefined, ready), { initialProps: { ready: false } });
        await flush();
        expect(result.current).toEqual({ status: "pending" });
        expect(m.read).not.toHaveBeenCalled();
        rerender({ ready: true });
        await flush();
        expect(result.current.status).toBe("present");
    });

    it("the chain's block could not be read: failed, never a report of undetermined properties", async () => {
        m.read.mockResolvedValue({
            token: TOKEN_A, block: null, truthBoundary: "composition-derived",
            findings: [{ property: "pause", certainty: "not-determined", reason: "eth_blockNumber failed: HTTP request failed", readFailed: true }],
        });
        const { result } = renderHook(() => useTokenContractRead(TOKEN_A, undefined));
        await flush();
        expect(result.current).toEqual({ status: "failed" });
    });

    it.each([
        ["a finding whose read of the chain failed is read again", true, 2],
        ["a finding the chain answered and did not determine is not", false, 1],
    ])("%s", async (_name, readFailed, reads) => {
        vi.useFakeTimers();
        try {
            const unread = { ...ok(TOKEN_A), findings: [{ property: "pause", certainty: "not-determined", reason: "said", readFailed }] };
            m.read.mockResolvedValueOnce(unread).mockResolvedValue(ok(TOKEN_A));
            const { result } = renderHook(() => useTokenContractRead(TOKEN_A, undefined));
            await act(() => vi.advanceTimersByTimeAsync(0));
            expect(result.current).toEqual({ status: "present", value: unread });
            await act(() => vi.advanceTimersByTimeAsync(contentRetryDelayMs(0)));
            expect(m.read).toHaveBeenCalledTimes(reads);
            expect(result.current).toEqual({ status: "present", value: readFailed ? ok(TOKEN_A) : unread });
        } finally {
            vi.useRealTimers();
        }
    });

    it("the read throws: failed", async () => {
        m.read.mockRejectedValue(new Error("boom"));
        const { result } = renderHook(() => useTokenContractRead(TOKEN_A, undefined));
        await flush();
        expect(result.current).toEqual({ status: "failed" });
    });

    it("a new token is read again, and the old answer never stands for it", async () => {
        m.read.mockImplementation(async (_c: unknown, token: `0x${string}`) => ok(token));
        const { result, rerender } = renderHook(({ token }) => useTokenContractRead(token, undefined), { initialProps: { token: TOKEN_A } });
        await flush();
        expect(result.current).toEqual({ status: "present", value: ok(TOKEN_A) });
        rerender({ token: TOKEN_B });
        expect(result.current).toEqual({ status: "pending" });
        await flush();
        expect(result.current).toEqual({ status: "present", value: ok(TOKEN_B) });
    });
});
