/**
 * `/members/review` shows the accepted set the member page will show once the
 * draft is published: the tokens the profile declares, plus the token each
 * process design the draft binds pins. A design the draft does not bind adds
 * nothing; a registry read that failed adds nothing, and nothing stands in.
 */
import React from "react";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import "../support/mounted";
import { review } from "../support/onboardingReviewQuiet";
import { render, screen } from "@testing-library/react";
import { ERROR_TEXT } from "../support/readStates";
import type { HydratedProcessDesign } from "@figaro-protocol/sdk";
import {
    _resetClauseSpecCache_TESTING_ONLY,
} from "@/lib/shared/clauseSpecSource";
import { pinSpec } from "../lib/primeClauseSpecs";

const TOKEN_A = "0x1111111111111111111111111111111111111111";
const TOKEN_B = "0x2222222222222222222222222222222222222222";
const TOKEN_C = "0x3333333333333333333333333333333333333333";
const BOUND = "0x" + "aa".repeat(32);
const UNBOUND = "0x" + "bb".repeat(32);

const m = vi.hoisted(() => ({
    choices: { status: "pending" } as { status: string; value?: unknown },
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock());
vi.mock("@/lib/registries/useMembersRegistry", () => ({
    useMemberProfile: () => ({ read: { status: "pending" } }),
    useRegistrationDeposit: () => ({ status: "pending" }),
    useWithdrawalCooldown: () => ({ data: 60n }),
}));
// The registry's published process designs: the read is the transport.
vi.mock("@/lib/registries/assemblyChoices", () => ({
    useAssemblyChoices: () => ({ read: m.choices, refetch: vi.fn() }),
}));
vi.mock("@/lib/registries/useClauseSpecs", () => ({
    useClauseSpecs: () => ({ loaded: true, failed: false, version: 0 }),
}));
vi.mock("@/hooks/useTokenSymbol", () => ({
    useTokenSymbol: (address: string) => ({ data: address.toLowerCase() === TOKEN_B ? "BBB" : undefined }),
}));

import { OnboardingReview } from "@/components/members/OnboardingReview";
import { loadPinned } from "../support/pinnedSpec";

const canonical = JSON.parse(readFileSync(path.resolve(process.cwd(), "../clauses/figaro-utility-token.json"), "utf8"));
// The canonical spec declares `currency` as the designer's fill: a pin.
const PIN = pinSpec(canonical);

/** A loaded published process design whose design-scoped clauses pin `currency`. */
function choice(processDesignHash: string, currency: string) {
    const hydratedAssembly = {
        assembly: { name: "d", agreements: [], processClauses: { [PIN.clauseKey]: { currency } } },
        agreements: {},
    } as unknown as HydratedProcessDesign;
    return { processDesignHash, hydratedAssembly, state: "loaded" };
}

describe("/members/review — the accepted tokens", () => {
    beforeAll(async () => {
        _resetClauseSpecCache_TESTING_ONLY();
        await loadPinned(PIN, "pin.json");
    });
    afterAll(() => _resetClauseSpecCache_TESTING_ONLY());
    beforeEach(() => {
        review.state = {
            profile: { name: "Seller", defaultTokenAddress: TOKEN_A, acceptedTokens: [{ address: TOKEN_A, symbol: "AAA" }] },
            assemblies: [{ processDesignHash: BOUND, bindingId: "b" }],
        };
    });

    it("shows the declared token and the token the bound process design pins; an unbound design adds nothing", () => {
        m.choices = { status: "present", value: [choice(BOUND, TOKEN_B), choice(UNBOUND, TOKEN_C)] };
        render(<OnboardingReview />);
        expect(screen.getByTestId("review-accepted-tokens").textContent).toBe("AAA, BBB");
    });

    it.each([
        ["with nothing to read", { status: "absent" }],
        ["that failed", { status: "failed" }],
        ["in flight", { status: "pending" }],
        ["that answered with no process design", { status: "present", value: [] }],
    ])("a registry read %s adds nothing, and nothing stands in: no pinned token, no error text, no loading line", (_state, read) => {
        m.choices = read;
        const { container } = render(<OnboardingReview />);
        expect(screen.getByTestId("review-accepted-tokens").textContent).toBe("AAA");
        expect(screen.queryByTestId("accepted-token-pinned")).toBeNull();
        expect(container.textContent ?? "").not.toMatch(ERROR_TEXT);
        expect(container.textContent ?? "").not.toMatch(/Loading/);
    });
});
