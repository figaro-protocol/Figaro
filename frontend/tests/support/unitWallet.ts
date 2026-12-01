/**
 * The wallet the shared test setup (`tests/setup.ts`) answers `useAccount`
 * with, for a test that does not stand in for `wagmi` itself.
 *
 * The default is the state wagmi gives with no wallet connected: no address,
 * `isConnected: false`, `status: "disconnected"`. A test that means a
 * connected wallet calls `connectUnitWallet(address)`; the setup disconnects
 * it again after each test.
 */

let connected: string | undefined;

/** Answer `useAccount` as wagmi does with `address` connected. */
export function connectUnitWallet(address: string): void {
    connected = address;
}

/** Answer `useAccount` as wagmi does with no wallet connected. */
export function disconnectUnitWallet(): void {
    connected = undefined;
}

/** `useAccount`'s answer for the wallet the test set. */
export function unitAccount() {
    return connected === undefined
        ? { address: undefined, isConnected: false, isDisconnected: true, status: "disconnected" as const }
        : { address: connected as `0x${string}`, isConnected: true, isDisconnected: false, status: "connected" as const };
}
