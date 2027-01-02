/**
 * `CommerceProvider` and `useCommerce` (`lib/checkout/CommerceProvider.tsx`):
 * the wallet identity the checkout and the member page read.
 *
 * Under the provider, `useCommerce` answers with wagmi's connected address.
 * With no provider above it, it answers as with no wallet: no address.
 */
import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { CommerceProvider, useCommerce } from "@/lib/checkout";
import { WALLET } from "../support/parties";

const m = vi.hoisted(() => ({ address: undefined as string | undefined }));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({
    address: () => m.address,
}));

const underProvider = ({ children }: { children: ReactNode }) => <CommerceProvider>{children}</CommerceProvider>;

describe("useCommerce", () => {
    it("with no provider above it answers as with no wallet", () => {
        m.address = WALLET;
        expect(renderHook(() => useCommerce()).result.current).toEqual({ address: undefined });
    });

    it("under the provider answers with the connected wallet's address", () => {
        m.address = WALLET;
        expect(renderHook(() => useCommerce(), { wrapper: underProvider }).result.current)
            .toEqual({ address: WALLET });
    });

    it("under the provider with no wallet connected has no address", () => {
        m.address = undefined;
        expect(renderHook(() => useCommerce(), { wrapper: underProvider }).result.current)
            .toEqual({ address: undefined });
    });

    it("follows the wallet when it connects, and keeps one identity object while nothing changes", () => {
        m.address = undefined;
        const { result, rerender } = renderHook(() => useCommerce(), { wrapper: underProvider });
        const before = result.current;
        rerender();
        expect(result.current).toBe(before);
        m.address = WALLET;
        rerender();
        expect(result.current).toEqual({ address: WALLET });
    });
});
