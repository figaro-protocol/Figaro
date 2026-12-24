/**
 * The listening side of a hand-off ceremony for the tests of
 * `useCeremonyChannel`: a channel that collects the hook's two callbacks, a
 * connected chain, an anchor read that always matches, the mounted hook and
 * the delivery of a key message and a blob message to it. Importing it
 * registers the three stand-ins, so import it above the hook:
 *
 *     import { listeners, deliver, mountedCeremony, resetListeners } from "../support/ceremonyChannelHarness";
 *
 * The SDK's verifier is not stood in here: each file wraps it for what it
 * waits on. A subscription the hook closes stays in `listeners`, so a test
 * counts every subscription the hook ever opened.
 */
import { expect, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import type { AuthenticatedEcdhMessage } from "@figaro-protocol/sdk/handoff";
import { useCeremonyChannel, type UseCeremonyChannelOptions } from "@/lib/data/handoff/useCeremonyChannel";
import { TEST_DEPLOYMENT } from "./recordingChannel";

type Listener = (msg: AuthenticatedEcdhMessage) => void;

/** Every callback the hook subscribed, per kind of message. */
export const listeners = { pubkey: [] as Listener[], wrapped: [] as Listener[] };

vi.mock("wagmi", async () => (await import("./wagmiMock")).wagmiMock({ client: () => ({}) }));
vi.mock("@/lib/data/handoff/channel", () => ({
    getHandoffChannel: async () => ({
        onEcdhPubkey: (_id: string, cb: Listener) => { listeners.pubkey.push(cb); return () => undefined; },
        onWrappedKey: (_id: string, cb: Listener) => { listeners.wrapped.push(cb); return () => undefined; },
    }),
}));
vi.mock("@/lib/data/handoff/handoffAnchorState", () => ({ attestationAnchorMatches: async () => true }));

/** Forget the subscriptions of the case before. */
export function resetListeners(): void {
    listeners.pubkey.length = 0;
    listeners.wrapped.length = 0;
}

/** Hand a key message and a blob message to every subscription. */
export function deliver(key: AuthenticatedEcdhMessage, blob: AuthenticatedEcdhMessage): void {
    for (const cb of listeners.pubkey) cb(key);
    for (const cb of listeners.wrapped) cb(blob);
}

/** The hook mounted for one party of the order `ceremonyId` under the test
 *  deployment, once its subscription is open. */
export async function mountedCeremony(options: Pick<UseCeremonyChannelOptions<string>, "address" | "ceremonyId" | "counterparty" | "decrypt" | "expectedAnchor">) {
    const hook = renderHook(() => useCeremonyChannel<string>({
        ...options, enabled: true, orderHash: options.ceremonyId, contract: TEST_DEPLOYMENT.contract,
    }));
    await waitFor(() => expect(listeners.pubkey.length).toBe(1));
    return hook;
}
