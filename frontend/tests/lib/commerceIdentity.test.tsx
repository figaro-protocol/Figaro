/**
 * `CommerceProvider` and `useCommerce` (`lib/checkout/CommerceProvider.tsx`):
 * the wallet identity the checkout and the member page read.
 *
 * Under the provider, `useCommerce` answers with wagmi's connected address,
 * its connection flag and its chain id. With no provider above it, it answers
 * as with no wallet: no address, not connected.
 */
import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { CommerceProvider, useCommerce } from "@/lib/checkout";

const WALLET = "0x00000000000000000000000000000000000000b2";
const m = vi.hoisted(() => ({ address: undefined as string | undefined }));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({
    address: () => m.address,
    chainId: 11155111,
}));

const underProvider = ({ children }: { children: ReactNode }) => <CommerceProvider>{children}</CommerceProvider>;

describe("useCommerce", () => {
    it("with no provider above it answers as with no wallet", () => {
        m.address = WALLET;
        expect(renderHook(() => useCommerce()).result.current).toEqual({ address: undefined, isConnected: false, chainId: 1 });
    });

    it("under the provider answers with the connected wallet and wagmi's chain", () => {
        m.address = WALLET;
        expect(renderHook(() => useCommerce(), { wrapper: underProvider }).result.current)
            .toEqual({ address: WALLET, isConnected: true, chainId: 11155111 });
    });

    it("under the provider with no wallet connected has no address and is not connected", () => {
        m.address = undefined;
        expect(renderHook(() => useCommerce(), { wrapper: underProvider }).result.current)
            .toEqual({ address: undefined, isConnected: false, chainId: 11155111 });
    });

    it("follows the wallet when it connects, and keeps one identity object while nothing changes", () => {
        m.address = undefined;
        const { result, rerender } = renderHook(() => useCommerce(), { wrapper: underProvider });
        const before = result.current;
        rerender();
        expect(result.current).toBe(before);
        m.address = WALLET;
        rerender();
        expect(result.current).toEqual({ address: WALLET, isConnected: true, chainId: 11155111 });
    });
});
