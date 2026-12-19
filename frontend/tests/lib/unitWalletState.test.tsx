/**
 * The wallet state the shared test setup (`tests/setup.ts`) answers for
 * `useAccount`, in a file that does not stand in for `wagmi` itself.
 *
 * wagmi gives an address only while a wallet is connected: disconnected, it
 * gives none. So the default is a disconnected wallet with no address, and a
 * test that means a connected wallet says so with `connectUnitWallet`, which
 * answers an address, `isConnected: true` and `status: "connected"` until the
 * test ends.
 */
import { describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import { useAccount } from "wagmi";
import { connectUnitWallet } from "../support/unitWallet";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";

const WALLET = ANVIL_ACCOUNTS[1];

describe("the shared setup's wallet", () => {
    it("is disconnected by default, with no address", () => {
        const { result } = renderHook(() => useAccount());
        expect(result.current).toMatchObject({ address: undefined, isConnected: false, status: "disconnected" });
    });

    it("is connected with the address a test names", () => {
        connectUnitWallet(WALLET);
        const { result } = renderHook(() => useAccount());
        expect(result.current).toMatchObject({ address: WALLET, isConnected: true, status: "connected" });
    });

    it("is disconnected again in the next test", () => {
        const { result } = renderHook(() => useAccount());
        expect(result.current.address).toBeUndefined();
    });
});
