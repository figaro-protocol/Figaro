/**
 * OnboardingProfileForm — a failed `symbol()` read on an accepted-token row is
 * no verdict on the address: no "not an ERC-20" line, no "chain RPC
 * unreachable" line, and no "✓" claiming the token is valid. The row shows
 * only what the chain said: nothing.
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";

const ADDRESS = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" as const;
const TOKEN = "0x5fbdb2315678afecb367f032d93f642f64180aa3";

// The failed read: wagmi's query errored. Its error is whatever the transport
// or the node said — an unreachable RPC, a revert — and neither is a verdict.
const read = vi.hoisted(() => ({ error: new Error("unset") as Error | null, symbol: undefined as string | undefined }));
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => ADDRESS }, {
    useReadContract: () => ({ data: read.symbol, isLoading: false, isError: read.error !== null, error: read.error }),
}));
vi.mock("@/lib/shared/useMounted", () => ({ useMounted: () => true }));
vi.mock("@/hooks/useConnectInjected", () => ({ useConnectInjected: () => vi.fn() }));
vi.mock("@/components/members/IpfsImageUpload", () => ({ IpfsImageUpload: () => null }));
vi.mock("@/components/members/commonTokens", () => ({ getCommonTokens: () => [] }));
const STATE = {
    profile: {
        name: "Seller",
        acceptedTokens: [{ address: TOKEN, symbol: "" }],
        defaultTokenAddress: TOKEN,
    },
};
vi.mock("@/lib/registries/onboardingState", () => ({
    useOnboardingState: () => ({ state: STATE, loaded: true, subject: ADDRESS, update: vi.fn() }),
    onboardingNextHref: () => "/members/next",
}));

import { OnboardingProfileForm } from "@/components/members/OnboardingProfileForm";

/** The line a token row shows under its address input, or null when it shows none. */
function hintOf(container: HTMLElement): string | null {
    const row = container.querySelector(`input[value="${TOKEN}"]`)!.closest("div.space-y-1")!;
    return row.querySelector(":scope > p")?.textContent ?? null;
}

describe("OnboardingProfileForm — a failed symbol() read gives no verdict", () => {
    it("the read that answers shows its symbol on the same line a failed read leaves empty", () => {
        read.error = null;
        read.symbol = "TKN";
        const { container } = render(<OnboardingProfileForm />);
        expect(hintOf(container)).toBe("Symbol: TKN");
    });

    it.each([
        ["an unreachable RPC", "HTTP request failed. connection refused"],
        ["a reverted call", "execution reverted"],
    ])("%s: no 'not an ERC-20', no 'unreachable', no checkmark", (_label, message) => {
        read.error = new Error(message);
        read.symbol = undefined;
        const { container } = render(<OnboardingProfileForm />);
        // The row is rendered: its address input holds the token.
        expect(container.querySelector(`input[value="${TOKEN}"]`)).not.toBeNull();
        // The row says nothing at all under its input, whatever the wording.
        expect(hintOf(container)).toBeNull();
        const text = container.textContent ?? "";
        expect(text).not.toMatch(/not an ERC-20/i);
        expect(text).not.toMatch(/unreachable/i);
        expect(text).not.toContain("✓");
    });
});
