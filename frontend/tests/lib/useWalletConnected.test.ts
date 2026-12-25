/**
 * `useWalletConnected` (`hooks/useWalletConnected.ts`): the header's one
 * question of the injected provider, with no wallet provider mounted.
 *
 * Until the provider reports a change, the answer is whether it has a selected
 * address. After an `accountsChanged`, the answer is whether that event named
 * an account. The module keeps the last event's answer for the tab, so each
 * case loads the module afresh.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

type Listener = (...args: unknown[]) => void;

/** An injected provider that records who listens for `accountsChanged`. */
function provider(selectedAddress: string | null) {
    const listeners = new Set<Listener>();
    return {
        selectedAddress,
        listeners,
        on: (event: string, l: Listener) => { if (event === "accountsChanged") listeners.add(l); },
        removeListener: (event: string, l: Listener) => { if (event === "accountsChanged") listeners.delete(l); },
        emit: (accounts: string[]) => { for (const l of [...listeners]) l(accounts); },
    };
}

const setEthereum = (p: unknown) => { (window as unknown as { ethereum?: unknown }).ethereum = p; };

async function mount() {
    const { useWalletConnected } = await import("@/hooks/useWalletConnected");
    return renderHook(() => useWalletConnected());
}

beforeEach(() => {
    vi.resetModules();
});

afterEach(() => {
    setEthereum(undefined);
});

describe("useWalletConnected", () => {
    it("is false in a browser with no injected provider", async () => {
        setEthereum(undefined);
        expect((await mount()).result.current).toBe(false);
    });

    it("is false while the provider has no selected address", async () => {
        setEthereum(provider(null));
        expect((await mount()).result.current).toBe(false);
    });

    it("is true when the provider has a selected address", async () => {
        setEthereum(provider("0x00000000000000000000000000000000000000a1"));
        expect((await mount()).result.current).toBe(true);
    });

    it("turns true when the provider reports an account, and false when it reports none", async () => {
        const p = provider(null);
        setEthereum(p);
        const { result } = await mount();
        act(() => p.emit(["0x00000000000000000000000000000000000000a1"]));
        expect(result.current).toBe(true);
        act(() => p.emit([]));
        expect(result.current).toBe(false);
    });

    it("answers from the last report over a selected address the provider still shows", async () => {
        const p = provider("0x00000000000000000000000000000000000000a1");
        setEthereum(p);
        const { result } = await mount();
        act(() => p.emit([]));
        expect(result.current).toBe(false);
    });

    it("stops listening when the last reader unmounts", async () => {
        const p = provider(null);
        setEthereum(p);
        const { unmount } = await mount();
        expect(p.listeners.size).toBe(1);
        unmount();
        expect(p.listeners.size).toBe(0);
    });

    it("reads a provider that offers no event methods by its selected address", async () => {
        setEthereum({ selectedAddress: "0x00000000000000000000000000000000000000a1" });
        const { result, unmount } = await mount();
        expect(result.current).toBe(true);
        expect(() => unmount()).not.toThrow();
    });
});
