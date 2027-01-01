/**
 * OnboardingProfileForm — a failed `symbol()` read on an accepted-token row is
 * no verdict on the address: no "not an ERC-20" line, no "chain RPC
 * unreachable" line, and no "✓" claiming the token is valid. The row shows
 * only what the chain said: nothing.
 */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../support/mounted";
import { WALLET } from "../support/parties";
import { DRAFT_TOKEN, wizardDraft } from "../support/onboardingDraft";
import { fireEvent, render, screen } from "@testing-library/react";
import { zeroAddress } from "viem";

// The failed read: wagmi's query errored. Its error is whatever the transport
// or the node said — an unreachable RPC, a revert — and neither is a verdict.
const read = vi.hoisted(() => ({ error: new Error("unset") as Error | null, symbol: undefined as string | undefined }));
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => WALLET }, {
    useReadContract: () => ({ data: read.symbol, isLoading: false, isError: read.error !== null, error: read.error }),
}));
vi.mock("@/hooks/useConnectInjected", () => ({ useConnectInjected: () => vi.fn() }));
vi.mock("@/components/members/IpfsImageUpload", () => ({ IpfsImageUpload: () => null }));
vi.mock("@/components/members/commonTokens", () => ({ getCommonTokens: () => [] }));
const STATE = {
    profile: {
        name: "Seller",
        acceptedTokens: [{ address: DRAFT_TOKEN, symbol: "" }] as { address: string; symbol: string }[],
        defaultTokenAddress: DRAFT_TOKEN,
    },
};
vi.mock("@/lib/registries/onboardingState", async () => (await import("../support/onboardingDraft")).onboardingStateAloneMock(() => wizardDraft(STATE), "/members/next"));

import { OnboardingProfileForm } from "@/components/members/OnboardingProfileForm";

/** The line a token row shows under its address input, or null when it shows none. */
function hintOf(container: HTMLElement): string | null {
    const row = container.querySelector(`input[value="${DRAFT_TOKEN}"]`)!.closest("div.space-y-1")!;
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
        expect(container.querySelector(`input[value="${DRAFT_TOKEN}"]`)).not.toBeNull();
        // The row says nothing at all under its input, whatever the wording.
        expect(hintOf(container)).toBeNull();
        const text = container.textContent ?? "";
        expect(text).not.toMatch(/not an ERC-20/i);
        expect(text).not.toMatch(/unreachable/i);
        expect(text).not.toContain("✓");
    });
});

// The default pricing token is chosen among the rows the profile will carry
// (`validAcceptedTokens`): a row the save drops is never offered as the token
// the catalog is priced in.
describe("OnboardingProfileForm — the default pricing token is offered among the saved rows only", () => {
    const BAD_CHECKSUM = "0x5FbDB2315678afecb367f032d93F642f64180aa3".replace("5Fb", "5fB");
    const STORED = STATE.profile.acceptedTokens;
    afterEach(() => {
        STATE.profile.acceptedTokens = STORED;
    });
    const offered = (container: HTMLElement) =>
        [...container.querySelectorAll<HTMLInputElement>('input[name="defaultTokenAddress"]')].map((r) => r.value);

    it.each([
        ["a second row of the same token", { address: DRAFT_TOKEN, symbol: "TKN" }],
        ["the zero address", { address: zeroAddress, symbol: "ZERO" }],
        ["an address whose checksum is wrong", { address: BAD_CHECKSUM, symbol: "BAD" }],
    ])("%s is not offered", (_label, row) => {
        read.error = new Error("unanswered");
        read.symbol = undefined;
        STATE.profile.acceptedTokens = [{ address: DRAFT_TOKEN, symbol: "TKN" }, row];
        const { container } = render(<OnboardingProfileForm />);
        expect(offered(container)).toEqual([DRAFT_TOKEN]);
    });

    it("two rows of one token whose symbol is not read yet: the first is read and saved, and only the second is flagged", () => {
        const other = "0x00000000000000000000000000000000000000c7";
        read.error = null;
        read.symbol = "TKN";
        STATE.profile.acceptedTokens = [{ address: other, symbol: "TKN" }, { address: DRAFT_TOKEN, symbol: "" }, { address: DRAFT_TOKEN, symbol: "" }];
        const { container } = render(<OnboardingProfileForm />);
        expect(offered(container)).toEqual([other, DRAFT_TOKEN]);
        expect(container.textContent!.match(/You already added this token/g)).toHaveLength(1);
    });
});

describe("OnboardingProfileForm: a location read that throws", () => {
    afterEach(() => vi.unstubAllGlobals());
    it("says so beside the field, as the field of a clause does", async () => {
        vi.stubGlobal("navigator", { ...navigator, geolocation: { getCurrentPosition: () => { throw new Error("geolocation is blocked by policy"); } } });
        render(<OnboardingProfileForm />);
        fireEvent.click(screen.getByRole("button", { name: "Use device location" }));
        expect((await screen.findByRole("alert")).textContent).toContain("geolocation is blocked by policy");
    });
});
